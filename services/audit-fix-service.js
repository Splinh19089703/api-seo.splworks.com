/**
 * SEO Audit 1-Click Fix Center Service (with Before/After Diff Preview & Undo Snapshots)
 * Học từ WriAI Fix Center + Bộ Checklist SEO 2027 (Cụm 2)
 *
 * Phân tách rõ 3 nhóm hành động thực tế từ báo cáo SEO Audit:
 *  1. 🟢 Sửa Miễn Phí 1-Click (0 tốn AI Credits — xử lý HTML chính xác bằng Cheerio):
 *     - `alt_autofill`      : Tự động điền thẻ `alt` ảnh còn thiếu từ figcaption / tiêu đề H2 gần nhất / tên file slug,
 *                             đồng thời gắn `fetchpriority="high"` (bỏ `lazy`) cho ảnh đầu bài LCP & `loading="lazy"` cho ảnh dưới.
 *     - `heading_hierarchy` : Hạ các thẻ `<h1>` thừa trong thân bài WordPress xuống `<h2>` & chuẩn hóa heading nhảy cấp (`H2 -> H4` thành `H2 -> H3`).
 *     - `link_hygiene`      : Quét link trong thân bài, gỡ thẻ `<a>` của link chết `HTTP 404/410` (giữ nguyên text) & bổ sung `rel="noopener"` an toàn.
 *  2. 🟣 Sửa Thông Minh Bằng AI (1 AI Credit/trang — có Xem trước Trước/Sau):
 *     - `ai_meta_rewrite`   : Viết lại SEO Title (40–58 ký tự) & Meta Description (120–155 ký tự) bị thiếu / quá dài / quá ngắn / trùng lặp,
 *                             đồng bộ thẳng vào cả RankMath & Yoast SEO.
 *     - `ai_thin_expand`    : Bồi đắp bài mỏng (`Thin Content < 300 từ`) bằng 1–2 mục `H2` chuyên sâu chuẩn GEO Direct Answer (40–60 từ).
 *  3. 🔗 Cứu Trang Mồ Côi (`ORPHAN_PAGE` / `NO_INTERNAL_LINKS`):
 *     - Kết nối trực tiếp sang `reverse-links-service` để tìm 3–6 bài viết liên quan trên site và cấy link ngược trỏ về trang mồ côi.
 *  4. 🛡️ Hoàn tác `Undo Snapshot` 1-Click (`post-revisions`): Lưu nguyên trạng bài viết & meta trước mọi lần ghi lên WordPress!
 */

const rawAxios = require("axios");
const cheerio = require("cheerio");
const storage = require("./storage");
const wpService = require("./wp-service");
const aiService = require("./ai-service");
const gscOptimizer = require("./gsc-optimizer-service");
const { resolveApiKeys } = require("./api-key-pool");
const {
  assertSafeExternalUrl,
  safeHttpAgent,
  safeHttpsAgent,
} = require("../utils/ssrf-guard");

const safeAxios = (rawAxios.default || rawAxios).create({
  httpAgent: safeHttpAgent,
  httpsAgent: safeHttpsAgent,
});

const REVISION_COLLECTION = "post-revisions";

const FREE_FIX_GROUPS = [
  {
    fixType: "alt_autofill",
    title: "🖼️ Tự điền Alt ảnh thiếu & Tối ưu ảnh đầu bài LCP",
    description:
      "Tự suy luận thẻ alt chuẩn ngữ cảnh (từ chú thích ảnh, mục H2 gần nhất hoặc tên file sạch), gỡ lazy-load ở ảnh đầu tiên (LCP) và bật lazy-load cho các ảnh bên dưới.",
    issueTypes: ["MISSING_IMG_ALT"],
    creditCost: 0,
  },
  {
    fixType: "heading_hierarchy",
    title: "📑 Chuẩn hóa Thẻ H1 thừa & Thứ tự Heading nhảy cấp",
    description:
      "Hạ các thẻ <h1> thừa nằm trong thân bài xuống <h2> (giữ tiêu đề bài làm H1 duy nhất) và kéo các thẻ H4/H5 nhảy cấp về đúng bậc phân cấp.",
    issueTypes: ["MULTIPLE_H1", "HEADING_SKIP_LEVEL"],
    creditCost: 0,
  },
  {
    fixType: "link_hygiene",
    title: "🧹 Dọn Link hỏng 404 (giữ chữ) & Chuẩn hóa rel an toàn",
    description:
      "Kiểm tra nhanh trạng thái HTTP các liên kết trong thân bài, tự gỡ thẻ <a> của link chết 404/410 (giữ nguyên văn bản) và bổ sung rel=\"noopener\" cho link mở tab mới.",
    issueTypes: ["TOO_MANY_LINKS", "HTTP_4XX_ERROR"],
    alwaysAvailableForPages: true,
    creditCost: 0,
  },
];

const AI_FIX_GROUPS = [
  {
    fixType: "ai_meta_rewrite",
    title: "✨ AI Viết lại SEO Title & Meta Description (RankMath / Yoast)",
    description:
      "Xử lý triệt để Title / Meta bị thiếu, quá ngắn, quá dài hoặc trùng lặp giữa các trang. Xem trước Trước/Sau rồi đẩy thẳng vào ô SEO của RankMath & Yoast.",
    issueTypes: [
      "MISSING_TITLE",
      "TITLE_TOO_LONG",
      "TITLE_TOO_SHORT",
      "DUPLICATE_TITLE",
      "MISSING_META_DESC",
      "META_DESC_TOO_LONG",
      "META_DESC_TOO_SHORT",
      "DUPLICATE_META_DESC",
    ],
    creditCost: 1,
  },
  {
    fixType: "ai_thin_expand",
    title: "📝 AI Bồi đắp Nội dung Mỏng (Thin Content < 300 từ)",
    description:
      "AI đọc chủ đề trang mỏng và viết bổ sung mục H2 chuyên sâu kèm đoạn trả lời trực tiếp 40–60 từ chuẩn GEO & danh sách thông tin giá trị.",
    issueTypes: ["THIN_CONTENT"],
    creditCost: 1,
  },
];

function normalizeUrlKey(url = "") {
  return String(url || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
}

function extractDomainHost(raw = "") {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return s.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0].toLowerCase();
  }
}

function humanizeFilenameToAlt(src = "", fallbackTopic = "") {
  try {
    const pathname = new URL(src, "https://example.com").pathname;
    const base = decodeURIComponent(pathname.split("/").pop() || "")
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/-\d+x\d+$/i, "") // bỏ hậu tố kích thước ảnh WP (-800x450)
      .replace(/[_-]+/g, " ")
      .replace(/\b(img|image|photo|pic|screenshot|untitled|scaled|copy|\d{5,})\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (base.length >= 5 && /[a-zA-ZÀ-ỹ]/.test(base)) {
      const cap = base.charAt(0).toUpperCase() + base.slice(1);
      return fallbackTopic && !cap.toLowerCase().includes(fallbackTopic.toLowerCase().slice(0, 12))
        ? `${cap} - ${fallbackTopic}`.slice(0, 125)
        : cap.slice(0, 125);
    }
  } catch {}
  return fallbackTopic || "Hình minh họa bài viết";
}

function extractJsonObject(raw = "") {
  const cleaned = String(raw || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error("AI không trả về dữ liệu JSON hợp lệ.");
  }
}

/**
 * Tổng hợp toàn bộ các lỗi có thể sửa 1-Click từ báo cáo Audit hiện tại
 */
async function getFixCenterOverview({ userId, audit }) {
  const wpMatch = await gscOptimizer.resolveWpConfigForSite(userId, audit.domain);
  const pagesByNormUrl = new Map();
  for (const p of audit.pages || []) {
    if (p?.url) pagesByNormUrl.set(normalizeUrlKey(p.url), p);
  }

  const fixedHistory = Array.isArray(audit.fixedHistory) ? audit.fixedHistory : [];
  const isFixed = (url, fixType) =>
    fixedHistory.some(
      (h) => !h.restoredAt && normalizeUrlKey(h.pageUrl) === normalizeUrlKey(url) && h.fixType === fixType
    );

  const issues = audit.issues || [];

  const buildGroupItems = (group) => {
    const byUrl = new Map();
    for (const iss of issues) {
      if (!iss.url) continue;
      if (!group.issueTypes.includes(iss.type)) continue;
      const key = normalizeUrlKey(iss.url);
      if (!byUrl.has(key)) {
        const p = pagesByNormUrl.get(key);
        byUrl.set(key, {
          url: iss.url,
          title: p?.title || iss.url,
          metaDescription: p?.metaDescription || "",
          wordCount: p?.wordCount || 0,
          imagesWithoutAlt: p?.imagesWithoutAlt || 0,
          issues: [],
          alreadyFixed: isFixed(iss.url, group.fixType),
        });
      }
      byUrl.get(key).issues.push({
        type: iss.type,
        severity: iss.severity,
        message: iss.message,
      });
    }

    // Với link_hygiene: nếu không có HTTP_4XX_ERROR nhưng có các trang bài viết có externalLinks > 0 thì liệt kê tối đa 15 trang để quét vệ sinh link
    if (group.fixType === "link_hygiene" && byUrl.size === 0) {
      for (const p of (audit.pages || []).filter((x) => (x.externalLinks || 0) > 0).slice(0, 15)) {
        const key = normalizeUrlKey(p.url);
        byUrl.set(key, {
          url: p.url,
          title: p.title || p.url,
          wordCount: p.wordCount || 0,
          issues: [
            {
              type: "EXTERNAL_LINK_CHECK",
              severity: "info",
              message: `Kiểm tra sống/chết & thuộc tính rel cho ${p.externalLinks} liên kết ngoài`,
            },
          ],
          alreadyFixed: isFixed(p.url, group.fixType),
        });
      }
    }

    const items = [...byUrl.values()];
    return {
      ...group,
      count: items.length,
      pendingCount: items.filter((i) => !i.alreadyFixed).length,
      items,
    };
  };

  const freeFixes = FREE_FIX_GROUPS.map(buildGroupItems);
  const aiFixes = AI_FIX_GROUPS.map(buildGroupItems);

  // Nhóm Trang mồ côi & thiếu Internal Links
  const orphanMap = new Map();
  for (const iss of issues) {
    if (!iss.url || !["ORPHAN_PAGE", "NO_INTERNAL_LINKS"].includes(iss.type)) continue;
    const key = normalizeUrlKey(iss.url);
    if (!orphanMap.has(key)) {
      const p = pagesByNormUrl.get(key);
      orphanMap.set(key, {
        url: iss.url,
        title: p?.title || iss.url,
        wordCount: p?.wordCount || 0,
        issues: [],
        alreadyFixed: isFixed(iss.url, "orphan_rescue"),
      });
    }
    orphanMap.get(key).issues.push({
      type: iss.type,
      severity: iss.severity,
      message: iss.message,
    });
  }
  const orphanItems = [...orphanMap.values()];

  // Lịch sử Undo Snapshot của domain này
  const allRevs = await storage.getAllForUser(REVISION_COLLECTION, userId);
  const targetHost = extractDomainHost(audit.domain);
  const revisions = allRevs
    .filter((r) => extractDomainHost(r.siteUrl || r.pageUrl) === targetHost)
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      pageUrl: r.pageUrl,
      postId: r.postId,
      actionType: r.actionType,
      summary: r.summary,
      restoredAt: r.restoredAt || null,
      createdAt: r.createdAt,
    }));

  return {
    wpConnection: {
      matched: wpMatch.matched,
      name: wpMatch.name || null,
      siteUrl: wpMatch.config?.siteUrl || null,
      source: wpMatch.source || null,
    },
    summary: {
      freePendingCount: freeFixes.reduce((s, g) => s + g.pendingCount, 0),
      aiPendingCount: aiFixes.reduce((s, g) => s + g.pendingCount, 0),
      orphanPendingCount: orphanItems.filter((i) => !i.alreadyFixed).length,
      fixedTotalCount: fixedHistory.filter((h) => !h.restoredAt).length,
    },
    freeFixes,
    aiFixes,
    orphanFixes: {
      fixType: "orphan_rescue",
      title: "🔗 Cứu Trang Mồ Côi bằng Reverse Internal Links",
      description:
        "Tự động quét các bài viết cùng chủ đề trên site và chèn liên kết ngữ cảnh trỏ ngược về các trang đang bị mồ côi (0 internal link trỏ đến).",
      count: orphanItems.length,
      pendingCount: orphanItems.filter((i) => !i.alreadyFixed).length,
      items: orphanItems,
    },
    revisions,
  };
}

/**
 * Đọc nội dung bài viết từ WordPress (ưu tiên) hoặc cào HTML thân bài thực tế (chế độ Xem trước & Copy)
 */
async function loadTargetPageContent({ userId, siteDomain, pageUrl }) {
  const wpMatch = await gscOptimizer.resolveWpConfigForSite(userId, siteDomain || pageUrl);
  if (wpMatch.matched) {
    try {
      const post = await wpService.findPostByUrl(wpMatch.config, pageUrl);
      if (post && post.id) {
        return {
          wpMatch,
          matchedPost: true,
          postId: post.id,
          postType: post.postType || "post",
          title: post.title || "",
          contentHtml: post.content || "",
          seoTitle: post.seo?.title || post.title || "",
          seoDescription: post.seo?.description || "",
          focusKeyword: post.seo?.focus_keyword || "",
        };
      }
    } catch {}
  }

  // Fallback: đọc HTML trực tiếp của trang để cho phép Xem trước & Copy HTML/Meta ngay cả khi chưa nối WP
  const safeUrl = await assertSafeExternalUrl(pageUrl);
  const resp = await safeAxios.get(safeUrl, {
    timeout: 15000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; SPLSEO-FixCenter/2.0)" },
  });
  const $ = cheerio.load(resp.data || "");
  const title = $("h1").first().text().trim() || $("title").first().text().trim();
  const seoTitle = $("title").first().text().trim();
  const seoDescription = $('meta[name="description"]').attr("content")?.trim() || "";
  const container = $("article, main, .entry-content, .post-content, .the-content").first();
  const contentHtml = container.length ? container.html() || "" : $("body").html() || "";

  return {
    wpMatch,
    matchedPost: false,
    postId: null,
    postType: "post",
    title,
    contentHtml,
    seoTitle,
    seoDescription,
    focusKeyword: "",
  };
}

/**
 * Thuật toán 1 (0 Credit): Tự điền thẻ `alt` ảnh còn thiếu & tối ưu thuộc tính LCP / Lazy-load
 */
function transformAltAndImageAttrs(html = "", postTitle = "") {
  const $ = cheerio.load(html || "", null, false);
  const changes = [];
  let imgIndex = 0;

  $("img").each((_, el) => {
    imgIndex += 1;
    const $img = $(el);
    const src = $img.attr("src") || $img.attr("data-src") || "";
    const curAlt = ($img.attr("alt") || "").trim();

    // Tìm ngữ cảnh gần nhất: figcaption -> tiêu đề H2/H3 phía trước -> tên file sạch
    if (!curAlt) {
      const figCap = $img.closest("figure").find("figcaption").first().text().trim();
      let prevHeading = "";
      const parentBlock = $img.closest("figure, p, div");
      const prevEl = (parentBlock.length ? parentBlock : $img).prevAll("h2, h3").first();
      if (prevEl.length) prevHeading = prevEl.text().trim();

      const newAlt =
        figCap ||
        (prevHeading ? `${prevHeading} - ${postTitle}`.slice(0, 120) : humanizeFilenameToAlt(src, postTitle));

      $img.attr("alt", newAlt);
      changes.push({
        kind: "alt_added",
        detail: `Ảnh #${imgIndex}: Điền alt="${newAlt}"`,
      });
    }

    // Checklist 2027 CWV: Ảnh đầu tiên không dùng loading="lazy", ưu tiên fetchpriority="high"
    if (imgIndex === 1) {
      if ($img.attr("loading") === "lazy") {
        $img.removeAttr("loading");
        changes.push({
          kind: "lcp_unlazy",
          detail: "Ảnh #1 (LCP): Gỡ loading=\"lazy\" để tăng tốc hiển thị khung hình đầu tiên",
        });
      }
      if (!$img.attr("fetchpriority")) {
        $img.attr("fetchpriority", "high");
        $img.attr("decoding", "async");
        changes.push({
          kind: "lcp_priority",
          detail: "Ảnh #1 (LCP): Gắn fetchpriority=\"high\" decoding=\"async\"",
        });
      }
    } else if (!$img.attr("loading")) {
      $img.attr("loading", "lazy");
      $img.attr("decoding", "async");
    }
  });

  return {
    changed: changes.length > 0,
    nextHtml: $.html(),
    changes,
  };
}

/**
 * Thuật toán 2 (0 Credit): Hạ H1 thừa trong thân bài xuống H2 & kéo các Heading nhảy cấp về đúng thứ tự
 */
function transformHeadingHierarchy(html = "") {
  const $ = cheerio.load(html || "", null, false);
  const changes = [];

  // 1. Trong thân bài WordPress, tiêu đề bài đã là H1 bên ngoài nên mọi <h1> bên trong post_content đều là H1 thừa -> hạ xuống <h2>
  $("h1").each((_, el) => {
    const text = $(el).text().trim();
    const inner = $(el).html();
    const attrs = el.attribs || {};
    const $h2 = $("<h2></h2>");
    for (const [k, v] of Object.entries(attrs)) $h2.attr(k, v);
    $h2.html(inner);
    $(el).replaceWith($h2);
    changes.push({
      kind: "demote_h1",
      detail: `Hạ thẻ <h1> thừa xuống <h2>: "${text.slice(0, 70)}"`,
    });
  });

  // 2. Sửa nhảy cấp (VD: H2 -> H4 mà không có H3 ở giữa thì chuẩn hóa thành H3)
  let lastLevel = 1; // Bài viết bắt đầu sau H1 tiêu đề
  $("h2, h3, h4, h5, h6").each((_, el) => {
    const tag = (el.tagName || "").toLowerCase();
    const level = parseInt(tag.replace("h", ""), 10);
    if (!level) return;

    if (level > lastLevel + 1) {
      const fixedLevel = lastLevel + 1;
      const newTag = `h${fixedLevel}`;
      const text = $(el).text().trim();
      const inner = $(el).html();
      const attrs = el.attribs || {};
      const $rep = $(`<${newTag}></${newTag}>`);
      for (const [k, v] of Object.entries(attrs)) $rep.attr(k, v);
      $rep.html(inner);
      $(el).replaceWith($rep);
      changes.push({
        kind: "fix_skip_level",
        detail: `Chuẩn hóa nhảy cấp <${tag}> → <${newTag}>: "${text.slice(0, 70)}"`,
      });
      lastLevel = fixedLevel;
    } else {
      lastLevel = level;
    }
  });

  return {
    changed: changes.length > 0,
    nextHtml: $.html(),
    changes,
  };
}

/**
 * Thuật toán 3 (0 Credit): Quét link chết 404/410 gỡ thẻ <a> giữ lại chữ + bổ sung rel="noopener" an toàn
 */
async function transformLinkHygiene(html = "", siteDomain = "") {
  const $ = cheerio.load(html || "", null, false);
  const changes = [];
  const baseHost = extractDomainHost(siteDomain);

  // Thu thập tối đa 15 URL http/https duy nhất để kiểm tra nhanh HTTP status (tránh chậm request)
  const uniqueUrls = [];
  $("a[href]").each((_, el) => {
    const href = String($(el).attr("href") || "").trim();
    if (/^https?:\/\//i.test(href) && !uniqueUrls.includes(href) && uniqueUrls.length < 15) {
      uniqueUrls.push(href);
    }
  });

  const deadUrls = new Set();
  await Promise.all(
    uniqueUrls.map(async (u) => {
      try {
        const safe = await assertSafeExternalUrl(u);
        const resp = await safeAxios.get(safe, {
          timeout: 6500,
          maxRedirects: 4,
          validateStatus: () => true,
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; SPLSEO-LinkChecker/2.0)",
            Range: "bytes=0-1024",
          },
        });
        if (resp.status === 404 || resp.status === 410) {
          deadUrls.add(u);
        }
      } catch {}
    })
  );

  $("a[href]").each((_, el) => {
    const $a = $(el);
    const href = String($a.attr("href") || "").trim();
    const anchorText = $a.text().trim();

    if (deadUrls.has(href)) {
      $a.replaceWith(anchorText || "");
      changes.push({
        kind: "unwrap_dead_link",
        detail: `Gỡ link chết 404/410 (giữ nguyên chữ "${anchorText.slice(0, 45)}"): ${href}`,
      });
      return;
    }

    const linkHost = extractDomainHost(href);
    const isExternal = /^https?:\/\//i.test(href) && linkHost && linkHost !== baseHost;
    if (isExternal || $a.attr("target") === "_blank") {
      const curRel = ($a.attr("rel") || "").trim();
      const relTokens = new Set(curRel.split(/\s+/).filter(Boolean));
      if (!relTokens.has("noopener")) {
        relTokens.add("noopener");
        $a.attr("rel", [...relTokens].join(" "));
        changes.push({
          kind: "add_rel_noopener",
          detail: `Bổ sung rel="noopener" bảo mật cho liên kết ngoài: ${href.slice(0, 65)}`,
        });
      }
    }
  });

  return {
    changed: changes.length > 0,
    nextHtml: $.html(),
    changes,
  };
}

/**
 * Xem trước chi tiết Trước / Sau (Preview Fix) cho 1 URL
 */
async function previewPageFix({ userId, audit, pageUrl, fixType }) {
  const loaded = await loadTargetPageContent({
    userId,
    siteDomain: audit.domain,
    pageUrl,
  });

  const pageIssues = (audit.issues || []).filter(
    (i) => normalizeUrlKey(i.url) === normalizeUrlKey(pageUrl)
  );

  // ── Nhóm 1: Sửa Miễn Phí 0 Credit ──
  if (fixType === "alt_autofill") {
    const res = transformAltAndImageAttrs(loaded.contentHtml, loaded.title);
    return {
      fixType,
      isAiFix: false,
      creditsUsed: 0,
      matchedPost: loaded.matchedPost,
      postId: loaded.postId,
      pageTitle: loaded.title,
      pageUrl,
      changes: res.changes,
      changed: res.changed,
      patchPayload: { contentHtml: res.nextHtml },
    };
  }

  if (fixType === "heading_hierarchy") {
    const res = transformHeadingHierarchy(loaded.contentHtml);
    return {
      fixType,
      isAiFix: false,
      creditsUsed: 0,
      matchedPost: loaded.matchedPost,
      postId: loaded.postId,
      pageTitle: loaded.title,
      pageUrl,
      changes: res.changes,
      changed: res.changed,
      patchPayload: { contentHtml: res.nextHtml },
    };
  }

  if (fixType === "link_hygiene") {
    const res = await transformLinkHygiene(loaded.contentHtml, audit.domain);
    return {
      fixType,
      isAiFix: false,
      creditsUsed: 0,
      matchedPost: loaded.matchedPost,
      postId: loaded.postId,
      pageTitle: loaded.title,
      pageUrl,
      changes: res.changes,
      changed: res.changed,
      patchPayload: { contentHtml: res.nextHtml },
    };
  }

  // ── Nhóm 2: Sửa Thông Minh Bằng AI (1 Credit) ──
  const apiKeys = await resolveApiKeys(userId);
  if (!apiKeys || apiKeys.length === 0) {
    throw new Error("Chưa có API Key AI. Vui lòng thêm API Key trong mục Cài đặt để dùng tính năng Sửa bằng AI.");
  }
  const settings = await storage.getSettingsForUser(userId);
  const currentYear = new Date().getFullYear();
  const $ = cheerio.load(loaded.contentHtml || "");
  const plainSnippet = $.text().replace(/\s+/g, " ").trim().slice(0, 1400);
  const headingsText = [];
  $("h2, h3").each((_, el) => {
    const t = $(el).text().trim();
    if (t) headingsText.push(t);
  });

  if (fixType === "ai_meta_rewrite") {
    // Lấy danh sách title của các trang khác để tuyệt đối không viết trùng lại
    const otherTitles = (audit.pages || [])
      .filter((p) => normalizeUrlKey(p.url) !== normalizeUrlKey(pageUrl) && p.title)
      .slice(0, 15)
      .map((p) => `- ${p.title}`)
      .join("\n");

    const prompt = `Bạn là Chuyên gia Tối ưu On-Page SEO & CTR cao cấp (${currentYear}).
Hãy viết lại bộ SEO Title và Meta Description chuẩn chỉnh để khắc phục các lỗi Audit sau của trang:
${pageIssues.map((i) => `- [${i.type}] ${i.message}`).join("\n") || "- Tối ưu chuẩn độ dài & tăng tỷ lệ nhấp"}

THÔNG TIN TRANG HIỆN TẠI:
- URL: ${pageUrl}
- H1 / Tiêu đề gốc: ${loaded.title}
- SEO Title hiện tại (${loaded.seoTitle.length} ký tự): "${loaded.seoTitle}"
- Meta Description hiện tại (${loaded.seoDescription.length} ký tự): "${loaded.seoDescription}"
- Các mục H2/H3 trong bài: ${headingsText.slice(0, 8).join(" | ") || "(Chưa có)"}
- Trích đoạn nội dung: "${plainSnippet.slice(0, 700)}"

TIÊU ĐỀ CÁC TRANG KHÁC TRÊN CÙNG WEBSITE (TUYỆT ĐỐI KHÔNG VIẾT TRÙNG):
${otherTitles || "(Không có)"}

YÊU CẦU NGHIÊM NGẶT:
1. SEO Title mới: dài 42–58 ký tự, chứa từ khóa chính ở nửa đầu, độc nhất 100%, không dùng dấu gạch dài "—", không viết IN HOA toàn bộ.
2. Meta Description mới: dài 125–155 ký tự, nêu trực diện giá trị/thông tin cốt lõi người đọc nhận được + lời mời tự nhiên, không sáo ngữ AI.
3. Trả về ĐÚNG JSON thuần túy (không giải thích ngoài JSON):
{
  "focusKeyword": "...",
  "seoTitle": "...",
  "seoDescription": "...",
  "reason": "Giải thích ngắn 1 câu điểm cải thiện so với bản cũ"
}`;

    const rawResp = await aiService.generate(prompt, settings, { apiKeys, skipCache: true });
    const parsed = extractJsonObject(rawResp);

    return {
      fixType,
      isAiFix: true,
      creditsUsed: 1,
      provider: aiService.lastUsedProvider || "ai",
      matchedPost: loaded.matchedPost,
      postId: loaded.postId,
      pageTitle: loaded.title,
      pageUrl,
      beforeMeta: {
        seoTitle: loaded.seoTitle,
        seoDescription: loaded.seoDescription,
      },
      afterMeta: {
        focusKeyword: parsed.focusKeyword || loaded.focusKeyword || "",
        seoTitle: parsed.seoTitle || "",
        seoDescription: parsed.seoDescription || "",
        reason: parsed.reason || "",
      },
      changed: true,
      patchPayload: {
        seoTitle: parsed.seoTitle || "",
        seoDescription: parsed.seoDescription || "",
        focusKeyword: parsed.focusKeyword || "",
      },
    };
  }

  if (fixType === "ai_thin_expand") {
    const prompt = `Bạn là Chuyên gia Nội dung SEO E-E-A-T & GEO (${currentYear}).
Trang dưới đây đang bị cảnh báo Nội dung quá mỏng (Thin Content). Hãy viết bổ sung 2 mục nội dung HTML chuyên sâu (tổng khoảng 320–450 từ) bám sát chủ đề trang để bồi đắp chiều sâu giá trị thực tế:

THÔNG TIN TRANG:
- URL: ${pageUrl}
- Tiêu đề trang: ${loaded.title}
- Các mục hiện có: ${headingsText.join(" | ") || "(Chưa có thẻ H2)"}
- Nội dung hiện tại: "${plainSnippet}"

YÊU CẦU NGHIÊM NGẶT:
1. Viết 2 mục bắt đầu bằng thẻ <h2>...</h2> (viết hoa kiểu câu, cụ thể, KHÔNG dùng "Kết luận" hay "Tổng kết", không emoji).
2. Ngay dưới mỗi thẻ <h2>, đoạn <p> ĐẦU TIÊN dài đúng 40–60 từ trả lời trực diện trọng tâm mục đó (chuẩn GEO AI Overviews & Featured Snippet).
3. Triển khai chi tiết hữu ích bằng các đoạn <p> ngắn (≤ 80 từ) kết hợp 1 danh sách <ul><li>...</li></ul> có in đậm <strong> các ý chính; không bịa số liệu ảo; không dùng từ sáo rỗng AI ("trong bối cảnh", "không thể phủ nhận", "tuyệt vời").
4. Trả về ĐÚNG JSON thuần túy (không viết chữ ngoài JSON):
{
  "summary": "Tóm tắt 1 câu 2 mục chuyên sâu vừa bổ sung",
  "addedSectionHtml": "<h2>...</h2><p>...</p><ul>...</ul><h2>...</h2><p>...</p>"
}`;

    const rawResp = await aiService.generate(prompt, settings, { apiKeys, skipCache: true });
    const parsed = extractJsonObject(rawResp);
    const addedHtml = String(parsed.addedSectionHtml || "").trim();

    return {
      fixType,
      isAiFix: true,
      creditsUsed: 1,
      provider: aiService.lastUsedProvider || "ai",
      matchedPost: loaded.matchedPost,
      postId: loaded.postId,
      pageTitle: loaded.title,
      pageUrl,
      summary: parsed.summary || "Bổ sung 2 mục H2 chuyên sâu chuẩn GEO",
      addedSectionHtml: addedHtml,
      changed: Boolean(addedHtml),
      patchPayload: {
        appendSectionHtml: addedHtml,
      },
    };
  }

  throw new Error(`Loại sửa lỗi không hợp lệ: ${fixType}`);
}

/**
 * Áp dụng bản sửa lỗi của 1 trang trực tiếp lên WordPress + lưu Snapshot Undo `post-revisions`
 */
async function applyPageFixToWp({ userId, audit, pageUrl, fixType, patchPayload = {} }) {
  const wpMatch = await gscOptimizer.resolveWpConfigForSite(userId, audit.domain || pageUrl);
  if (!wpMatch.matched) {
    throw new Error(
      "Chưa tìm thấy kết nối WordPress cho domain này. Vui lòng thêm website trong mục Cài đặt → WordPress để đẩy sửa lỗi 1-Click."
    );
  }

  const livePost = await wpService.findPostByUrl(wpMatch.config, pageUrl);
  if (!livePost || !livePost.id) {
    throw new Error(
      "Đã kết nối WordPress nhưng không tìm thấy bài viết/trang tĩnh khớp URL này."
    );
  }

  const beforeSnapshot = {
    title: livePost.title || "",
    content: livePost.content || "",
    excerpt: livePost.excerpt || "",
    seo: {
      title: livePost.seo?.title || "",
      description: livePost.seo?.description || "",
      focus_keyword: livePost.seo?.focus_keyword || "",
    },
  };

  let nextContent = livePost.content || "";
  if (patchPayload.contentHtml !== undefined) {
    nextContent = patchPayload.contentHtml;
  } else if (patchPayload.appendSectionHtml) {
    const cleanOrig = String(livePost.content || "").trim();
    const faqRx = /<h2[^>]*>[^<]*(câu hỏi thường gặp|faq|giải đáp)[^<]*<\/h2>/i;
    const faqMatch = faqRx.exec(cleanOrig);
    nextContent =
      faqMatch && faqMatch.index > 0
        ? `${cleanOrig.slice(0, faqMatch.index).trimEnd()}\n\n${patchPayload.appendSectionHtml}\n\n${cleanOrig.slice(faqMatch.index)}`
        : `${cleanOrig}\n\n${patchPayload.appendSectionHtml}`;
  }

  const nextSeo = {
    title:
      patchPayload.seoTitle !== undefined && patchPayload.seoTitle !== ""
        ? patchPayload.seoTitle
        : livePost.seo?.title || "",
    description:
      patchPayload.seoDescription !== undefined && patchPayload.seoDescription !== ""
        ? patchPayload.seoDescription
        : livePost.seo?.description || "",
    focus_keyword:
      patchPayload.focusKeyword !== undefined && patchPayload.focusKeyword !== ""
        ? patchPayload.focusKeyword
        : livePost.seo?.focus_keyword || "",
  };

  const updateBody = {
    ...(nextContent !== livePost.content ? { content: nextContent } : {}),
    ...(patchPayload.seoTitle || patchPayload.seoDescription || patchPayload.focusKeyword
      ? { seo: nextSeo }
      : {}),
    optimizedBy: `audit_fix_${fixType}`,
  };

  const wpRes = await wpService.updatePostUniversal(
    wpMatch.config,
    livePost.id,
    updateBody,
    livePost.postType || "post"
  );

  const labelMap = {
    alt_autofill: "Fix Center: Điền Alt ảnh thiếu & tối ưu LCP",
    heading_hierarchy: "Fix Center: Chuẩn hóa H1 thừa & thứ tự Heading",
    link_hygiene: "Fix Center: Dọn link chết 404 & gắn rel an toàn",
    ai_meta_rewrite: "Fix Center (AI): Cập nhật SEO Title & Meta Description",
    ai_thin_expand: "Fix Center (AI): Bồi đắp nội dung mỏng chuẩn GEO",
  };

  const revision = await storage.createForUser(
    REVISION_COLLECTION,
    {
      siteUrl: wpMatch.config.siteUrl,
      wpSiteId: wpMatch.id,
      wpSource: wpMatch.source,
      auditId: audit.id,
      pageUrl,
      postId: livePost.id,
      postType: livePost.postType || "post",
      actionType: `audit_${fixType}`,
      summary: labelMap[fixType] || `Fix Center: ${fixType}`,
      before: beforeSnapshot,
      after: {
        title: livePost.title || "",
        content: nextContent,
        excerpt: livePost.excerpt || "",
        seo: nextSeo,
      },
      restoredAt: null,
    },
    userId
  );

  // Đánh dấu đã sửa vào bản ghi Audit để giao diện hiện tích xanh ngay
  const prevHistory = Array.isArray(audit.fixedHistory) ? [...audit.fixedHistory] : [];
  prevHistory.unshift({
    pageUrl,
    fixType,
    revisionId: revision.id,
    fixedAt: new Date().toISOString(),
    restoredAt: null,
  });
  await storage.update("audits", audit.id, { fixedHistory: prevHistory });

  return {
    success: true,
    pageUrl,
    postId: livePost.id,
    via: wpRes.via,
    revisionId: revision.id,
    summary: revision.summary,
  };
}

/**
 * Sửa hàng loạt 1-Click cho nhóm Miễn Phí (0 Credit — tối đa 15 trang/lượt, mỗi trang đều có Snapshot Undo riêng!)
 */
async function applyBatchFreeFixes({ userId, audit, fixType, urls = [] }) {
  if (!["alt_autofill", "heading_hierarchy", "link_hygiene"].includes(fixType)) {
    throw new Error("Chỉ hỗ trợ sửa hàng loạt tự động cho nhóm Sửa miễn phí 0 Credit.");
  }

  const targetUrls = (urls || []).slice(0, 15);
  if (targetUrls.length === 0) {
    throw new Error("Chưa có URL nào được chọn để sửa hàng loạt.");
  }

  const fixed = [];
  const skipped = [];
  const errors = [];

  for (const url of targetUrls) {
    try {
      const preview = await previewPageFix({ userId, audit, pageUrl: url, fixType });
      if (!preview.matchedPost) {
        skipped.push({ url, reason: "Không tìm thấy bài viết WordPress tương ứng (hoặc chưa nối WP)" });
        continue;
      }
      if (!preview.changed) {
        skipped.push({ url, reason: "Nội dung thân bài trên WordPress đã chuẩn, không cần chỉnh sửa thêm" });
        continue;
      }
      // Nạp lại bản audit mới nhất để không ghi đè fixedHistory giữa các vòng lặp
      const freshAudit = await storage.getById("audits", audit.id);
      const applied = await applyPageFixToWp({
        userId,
        audit: freshAudit || audit,
        pageUrl: url,
        fixType,
        patchPayload: preview.patchPayload,
      });
      fixed.push({
        url,
        changesCount: preview.changes?.length || 1,
        revisionId: applied.revisionId,
      });
    } catch (err) {
      errors.push({ url, error: err.message });
    }
  }

  return {
    success: true,
    fixType,
    fixedCount: fixed.length,
    skippedCount: skipped.length,
    errorCount: errors.length,
    fixed,
    skipped,
    errors,
  };
}

/**
 * Hoàn tác 1-Click từ Fix Center + cập nhật trạng thái trong audit.fixedHistory
 */
async function undoAuditFix({ userId, audit, revisionId }) {
  const res = await gscOptimizer.undoOptimizationRevision({ userId, revisionId });
  if (Array.isArray(audit.fixedHistory)) {
    const nextHistory = audit.fixedHistory.map((h) =>
      h.revisionId === revisionId ? { ...h, restoredAt: res.restoredAt } : h
    );
    await storage.update("audits", audit.id, { fixedHistory: nextHistory });
  }
  return res;
}

module.exports = {
  getFixCenterOverview,
  previewPageFix,
  applyPageFixToWp,
  applyBatchFreeFixes,
  undoAuditFix,
  transformAltAndImageAttrs,
  transformHeadingHierarchy,
};

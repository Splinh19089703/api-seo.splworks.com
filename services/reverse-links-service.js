/**
 * Reverse Internal Links & Orphan Page Rescue Service (WriAI + SEO Checklist 2027 — Cụm 3)
 *
 * Chức năng:
 *  1. Quét toàn bộ kho bài viết (ưu tiên bài đã đăng trên WordPress qua Plugin / REST API + kết hợp kho bài trong Dự án)
 *     để lập đồ thị Internal Links trực tiếp và phát hiện Bài mồ côi (`Orphan Pages` — 0 link nội bộ trỏ tới).
 *  2. Reverse Internal Links (Đi link ngược ngữ cảnh):
 *     - Chọn 1 trang đích (Bài mới đăng, trang Dịch vụ / Money Page, hoặc trang Mồ côi cần cứu) + từ khóa mục tiêu.
 *     - Tự động lọc 3–8 bài cũ có độ liên quan ngữ cảnh cao nhất mà CHƯA trỏ link tới trang đích.
 *     - Chế độ Nhanh (0 AI Credits): Tự bắt đúng cụm từ khóa trong đoạn <p> tự nhiên hoặc dệt câu dẫn biên tập mượt mà.
 *     - Chế độ AI Ngữ Cảnh (1 AI Credit cho cả lô 3–8 bài): AI đọc đúng đoạn văn từng bài cũ và viết 1 câu nối tiếng Việt
 *       tự nhiên chèn anchor text chuẩn SEO (0 dấu vết spam/máy móc).
 *  3. Đẩy cập nhật 1-Click lên WordPress kèm chụp Snapshot `post-revisions` để Hoàn tác (Undo) bất cứ lúc nào!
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

const VI_STOPWORDS = new Set([
  "la", "va", "cua", "cho", "trong", "nhung", "cac", "mot", "voi", "khi",
  "duoc", "theo", "tren", "duoi", "nay", "kia", "nhu", "hay", "hoac", "neu",
  "thi", "ma", "de", "tu", "den", "tai", "ve", "qua", "rat", "nhieu", "hon",
  "nhat", "cach", "huong", "dan", "chi", "tiet", "moi", "nam", "top", "bai",
  "viet", "trang", "web", "website", "ban", "chung", "toi", "cung", "con",
]);

function normalizeTextTokens(str = "") {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !VI_STOPWORDS.has(w));
}

function normalizeComparableUrl(rawUrl = "", baseHost = "") {
  const s = String(rawUrl || "").trim();
  if (!s || s.startsWith("#") || s.startsWith("mailto:") || s.startsWith("tel:") || s.startsWith("javascript:")) {
    return "";
  }
  try {
    const u = s.startsWith("http")
      ? new URL(s)
      : baseHost
      ? new URL(s, `https://${baseHost}`)
      : null;
    if (!u) return s.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const cleanPath = decodeURIComponent(u.pathname).replace(/\/+$/, "").toLowerCase();
    return `${host}${cleanPath}`;
  } catch {
    return s.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

function extractDomainHost(raw = "") {
  const s = String(raw || "").trim().replace(/^sc-domain:/i, "https://");
  if (!s) return "";
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return s.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0].toLowerCase();
  }
}

function escapeHtmlAttr(str = "") {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeRegExp(str = "") {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractJsonArrayOrObject(raw = "") {
  const text = String(raw || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(text);
  } catch {
    const arrMatch = text.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      try {
        return JSON.parse(arrMatch[0]);
      } catch {}
    }
    const objMatch = text.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]);
      } catch {}
    }
    return null;
  }
}

/**
 * Tìm kết nối WordPress cho Dự án hoặc Domain
 */
async function resolveWpForContext({ userId, projectId = "", siteUrl = "" }) {
  let project = null;
  if (projectId) {
    project = await storage.getByIdForUser("projects", projectId, userId);
  }

  // 1. Theo wpSiteId gắn trực tiếp vào Project
  const explicitWpSiteId = project?.wpSiteId || project?.config?.publishing?.wpSiteId;
  if (explicitWpSiteId) {
    const site = await storage.getByIdForUser("wp-sites", explicitWpSiteId, userId);
    if (site && (site.pluginApiKey || (site.username && site.appPassword))) {
      return {
        matched: true,
        source: "project-wp-site",
        id: site.id,
        name: site.name || site.siteUrl,
        project,
        config: {
          siteUrl: site.siteUrl || site.url,
          username: site.username || "",
          appPassword: site.appPassword || "",
          pluginApiKey: site.pluginApiKey || null,
          connectionMode: site.connectionMode || (site.pluginApiKey ? "plugin" : "rest-api"),
        },
      };
    }
  }

  // 2. Theo cấu hình publishing.wordpress nội bộ của Project
  const projWp = project?.config?.publishing?.wordpress;
  if (projWp?.url && (projWp.pluginApiKey || (projWp.username && projWp.appPassword))) {
    return {
      matched: true,
      source: "project-config",
      id: project.id,
      name: project.name || projWp.url,
      project,
      config: {
        siteUrl: projWp.url,
        username: projWp.username || "",
        appPassword: projWp.appPassword || "",
        pluginApiKey: projWp.pluginApiKey || null,
        connectionMode: projWp.pluginApiKey ? "plugin" : "rest-api",
      },
    };
  }

  // 3. Tìm tự động theo domain của siteUrl hoặc project.domain
  const candidateDomain = siteUrl || project?.domain || "";
  if (candidateDomain) {
    const matched = await gscOptimizer.resolveWpConfigForSite(userId, candidateDomain);
    if (matched.matched) {
      return { ...matched, project };
    }
  }

  return { matched: false, project, targetHost: extractDomainHost(candidateDomain) };
}

/**
 * Tải danh sách bài viết đã đăng từ WordPress (qua Plugin hoặc WP REST API)
 */
async function fetchLiveWpPosts(wpConfig, maxPosts = 80) {
  const posts = [];
  const hasPluginKey = Boolean(wpConfig.pluginApiKey && wpConfig.pluginApiKey !== "••••••••");
  const cleanPass = (wpConfig.appPassword || "").replace(/\s+/g, "");
  const hasBasicAuth = Boolean(wpConfig.username && cleanPass && cleanPass !== "••••••••");

  // 1. Ưu tiên SPLSEO Connector Plugin nếu có
  if (hasPluginKey) {
    try {
      const perPage = Math.min(50, maxPosts);
      const listResp = await wpService.getPluginPosts(wpConfig, {
        page: 1,
        perPage,
        status: "publish",
      });
      const rawList = listResp?.posts || [];
      // Với plugin list, nếu chưa trả kèm content đầy đủ thì lấy song song theo lô nhỏ cho top bài
      const batchSize = 8;
      const subset = rawList.slice(0, maxPosts);
      for (let i = 0; i < subset.length; i += batchSize) {
        const chunk = subset.slice(i, i + batchSize);
        const detailed = await Promise.all(
          chunk.map(async (item) => {
            if (item.content && item.content.length > 80) return item;
            try {
              const full = await wpService.getPluginPost(wpConfig, item.id);
              return { ...item, ...full };
            } catch {
              return item;
            }
          })
        );
        for (const p of detailed) {
          posts.push({
            wpPostId: p.id,
            postType: "post",
            title: p.title || "",
            slug: p.slug || "",
            url: p.url || "",
            contentHtml: p.content || "",
            focusKeyword: p.seo?.focus_keyword || "",
          });
        }
      }
      if (posts.length > 0) return posts;
    } catch (err) {
      if (!hasBasicAuth) {
        console.warn("[Reverse-Links] Plugin posts fetch warning:", err.message);
      }
    }
  }

  // 2. Fallback chuẩn WP REST API (/wp/v2/posts)
  if (hasBasicAuth || hasPluginKey) {
    try {
      const safeBase = await assertSafeExternalUrl(wpConfig.siteUrl);
      const baseClean = safeBase.replace(/\/+$/, "");
      const perPage = Math.min(100, maxPosts);
      for (const ctx of ["edit", "view"]) {
        try {
          const endpoint = `${baseClean}/wp-json/wp/v2/posts?per_page=${perPage}&status=publish${
            ctx === "edit" ? "&context=edit" : ""
          }`;
          const resp = await safeAxios.get(endpoint, {
            ...wpService._authConfig(wpConfig),
            timeout: 18000,
          });
          if (Array.isArray(resp.data) && resp.data.length > 0) {
            for (const item of resp.data) {
              posts.push({
                wpPostId: item.id,
                postType: "post",
                title: item.title?.raw || cheerio.load(item.title?.rendered || "").text().trim(),
                slug: item.slug || "",
                url: item.link || "",
                contentHtml: item.content?.raw ?? item.content?.rendered ?? "",
                focusKeyword:
                  item.meta?.rank_math_focus_keyword || item.meta?.yoast_wpseo_focuskw || "",
              });
            }
            break;
          }
        } catch {}
      }
    } catch (err) {
      console.warn("[Reverse-Links] WP REST posts fetch warning:", err.message);
    }
  }

  return posts;
}

/**
 * Hợp nhất kho bài viết từ WordPress + kho bài viết trong Dự án (SPLSEO DB)
 */
async function buildUnifiedPostInventory({ userId, projectId = "", siteUrl = "", maxPosts = 80 }) {
  const wpCtx = await resolveWpForContext({ userId, projectId, siteUrl });
  const baseHost =
    extractDomainHost(wpCtx.config?.siteUrl || siteUrl || wpCtx.project?.domain || "") ||
    "local.project";

  const inventoryMap = new Map(); // normKey -> item

  // 1. Nguồn WordPress thực tế (nếu đã kết nối)
  if (wpCtx.matched && wpCtx.config) {
    const wpPosts = await fetchLiveWpPosts(wpCtx.config, maxPosts);
    for (const p of wpPosts) {
      const normUrl = normalizeComparableUrl(p.url, baseHost) || `wp:${p.wpPostId}`;
      inventoryMap.set(normUrl, {
        key: normUrl,
        source: "wordpress",
        wpPostId: p.wpPostId,
        articleId: null,
        postType: p.postType || "post",
        title: p.title,
        slug: p.slug,
        url: p.url,
        keyword: p.focusKeyword || "",
        contentHtml: p.contentHtml || "",
      });
    }
  }

  // 2. Nguồn bài viết trong Dự án (local DB)
  if (projectId) {
    const allArticles = await storage.getAllForUser("articles", userId);
    const projectArticles = allArticles.filter(
      (a) =>
        a.projectId === projectId &&
        (a.pipeline?.content?.data?.html || a.originalContent)
    );

    for (const art of projectArticles) {
      const pubUrl = art.pipeline?.publish?.wpUrl || art.wpUrl || "";
      const wpPostId = art.pipeline?.publish?.wpPostId || art.wpPostId || null;
      const fallbackUrl =
        pubUrl ||
        (baseHost !== "local.project"
          ? `https://${baseHost}/${encodeURIComponent(
              (art.keyword || art.title || art.id)
                .toLowerCase()
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/đ/g, "d")
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")
            )}/`
          : `/article/${art.id}`);

      const normKey =
        (pubUrl ? normalizeComparableUrl(pubUrl, baseHost) : "") ||
        (wpPostId
          ? [...inventoryMap.values()].find((x) => x.wpPostId === wpPostId)?.key
          : "") ||
        `art:${art.id}`;

      const html = art.pipeline?.content?.data?.html || art.originalContent || "";
      if (inventoryMap.has(normKey)) {
        const existing = inventoryMap.get(normKey);
        existing.articleId = art.id;
        if (!existing.keyword && art.keyword) existing.keyword = art.keyword;
        if (!existing.contentHtml && html) existing.contentHtml = html;
      } else {
        inventoryMap.set(normKey, {
          key: normKey,
          source: wpPostId ? "both" : "project",
          wpPostId,
          articleId: art.id,
          postType: "post",
          title: art.pipeline?.outline?.data?.title || art.title || art.keyword || "Bài viết",
          slug: "",
          url: fallbackUrl,
          keyword: art.keyword || "",
          contentHtml: html,
        });
      }
    }
  }

  const items = [...inventoryMap.values()];

  // Phân tích toàn bộ `<a href>` bên trong từng bài để lập đồ thị Internal Links
  for (const item of items) {
    const $ = cheerio.load(item.contentHtml || "");
    const outUrls = new Set();
    $("a[href]").each((_, el) => {
      const href = String($(el).attr("href") || "").trim();
      if (!href) return;
      // Hỗ trợ cả link thật trên domain và link nháp /article/<id>
      const dataArtId = $(el).attr("data-internal-link");
      if (dataArtId) {
        outUrls.add(`art:${dataArtId}`);
      }
      const hHost = extractDomainHost(href);
      if (!href.startsWith("http") || hHost === baseHost) {
        const norm = normalizeComparableUrl(href, baseHost);
        if (norm && norm !== item.key) outUrls.add(norm);
      }
    });

    const headings = [];
    $("h2, h3").each((_, el) => {
      const t = $(el).text().trim();
      if (t) headings.push(t);
    });

    const plainText = $.text().replace(/\s+/g, " ").trim();
    item.wordCount = plainText ? plainText.split(/\s+/).length : 0;
    item.headings = headings;
    item.outboundKeys = outUrls;
    item.outboundCount = outUrls.size;
    item.inboundFrom = [];
  }

  // Đếm Inbound Internal Links trỏ tới từng bài (phát hiện Orphan Pages)
  const byKey = new Map(items.map((it) => [it.key, it]));
  const byArtKey = new Map(
    items.filter((it) => it.articleId).map((it) => [`art:${it.articleId}`, it])
  );

  for (const src of items) {
    for (const targetKey of src.outboundKeys) {
      const target = byKey.get(targetKey) || byArtKey.get(targetKey);
      if (target && target.key !== src.key) {
        target.inboundFrom.push({
          title: src.title,
          url: src.url,
          wpPostId: src.wpPostId,
          articleId: src.articleId,
        });
      }
    }
  }

  return {
    wpCtx,
    baseHost,
    items,
  };
}

/**
 * Quét Radar Bài Mồ Côi (Orphan Page Rescue) & Tổng quan Sức khỏe Internal Link
 */
async function scanOrphanAndLinkGraph({ userId, projectId = "", siteUrl = "" }) {
  const { wpCtx, baseHost, items } = await buildUnifiedPostInventory({
    userId,
    projectId,
    siteUrl,
  });

  const formatted = items.map((it) => ({
    key: it.key,
    source: it.source,
    wpPostId: it.wpPostId,
    articleId: it.articleId,
    title: it.title,
    url: it.url,
    keyword: it.keyword,
    wordCount: it.wordCount,
    inboundCount: it.inboundFrom.length,
    outboundCount: it.outboundCount,
    inboundFrom: it.inboundFrom.slice(0, 5),
  }));

  const orphans = formatted
    .filter((p) => p.inboundCount === 0)
    .sort((a, b) => b.wordCount - a.wordCount);
  const weakPosts = formatted
    .filter((p) => p.inboundCount === 1)
    .sort((a, b) => b.wordCount - a.wordCount);
  const healthyCount = formatted.filter((p) => p.inboundCount >= 2).length;

  return {
    wpConnection: {
      matched: wpCtx.matched,
      name: wpCtx.name || null,
      siteUrl: wpCtx.config?.siteUrl || null,
      source: wpCtx.source || null,
    },
    baseHost,
    totalPosts: formatted.length,
    orphanCount: orphans.length,
    weakCount: weakPosts.length,
    healthyCount,
    orphans,
    weakPosts,
    posts: formatted,
  };
}

/**
 * Trích xuất các cụm từ khóa neo (anchor candidates) tự nhiên từ Tiêu đề / Keyword của bài đích
 */
function deriveTargetAnchorCandidates({ targetTitle = "", targetKeywords = [], targetUrl = "" }) {
  const candidates = [];
  for (const kw of targetKeywords) {
    const clean = String(kw || "").trim();
    if (clean.length >= 4) candidates.push(clean);
  }

  // Tách từ tiêu đề (bỏ hậu tố sau dấu ":", "|", " - ", hoặc năm 2025/2026/2027)
  if (targetTitle) {
    const core = targetTitle
      .split(/[:|–—]| - /)[0]
      .replace(/\b(top\s+\d+|hướng dẫn|chi tiết|mới nhất|năm\s+20\d\d|20\d\d)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (core.length >= 6 && core.split(/\s+/).length <= 8) {
      candidates.push(core);
    }
  }

  // Fallback từ slug URL
  if (candidates.length === 0 && targetUrl) {
    try {
      const segs = new URL(targetUrl.startsWith("http") ? targetUrl : `https://example.com/${targetUrl}`)
        .pathname.split("/")
        .filter(Boolean);
      const slug = (segs[segs.length - 1] || "").replace(/\.(html|htm|php)$/i, "").replace(/-/g, " ").trim();
      if (slug.length >= 4) candidates.push(slug);
    } catch {}
  }

  // Unique theo lowercase, ưu tiên cụm dài hơn trước để match chính xác nhất
  const seen = new Set();
  const result = [];
  for (const c of candidates.sort((a, b) => b.length - a.length)) {
    const k = c.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      result.push(c);
    }
  }
  return result;
}

/**
 * Gợi ý Reverse Internal Links từ kho bài viết cũ trỏ ngược về 1 Bài Đích
 */
async function suggestReverseLinks({
  userId,
  projectId = "",
  siteUrl = "",
  targetUrl = "",
  targetArticleId = "",
  targetTitle = "",
  targetKeywords = [],
  maxSuggestions = 6,
  useAiBridge = false,
}) {
  const { wpCtx, baseHost, items } = await buildUnifiedPostInventory({
    userId,
    projectId,
    siteUrl,
  });

  if (items.length < 2) {
    return {
      wpConnection: { matched: wpCtx.matched, name: wpCtx.name || null },
      suggestions: [],
      message:
        "Cần tối thiểu 2 bài viết (trên WordPress hoặc trong Dự án) để quét và gợi ý đi link ngược.",
    };
  }

  // Xác định bài đích
  let targetItem = null;
  if (targetArticleId) {
    targetItem = items.find((x) => x.articleId === targetArticleId) || null;
  }
  const normTargetUrl = targetUrl ? normalizeComparableUrl(targetUrl, baseHost) : "";
  if (!targetItem && normTargetUrl) {
    targetItem = items.find((x) => x.key === normTargetUrl) || null;
  }

  const finalTargetUrl = targetUrl || targetItem?.url || "";
  const finalTargetTitle = targetTitle || targetItem?.title || finalTargetUrl;
  const finalNormTarget = normalizeComparableUrl(finalTargetUrl, baseHost);

  if (!finalTargetUrl) {
    throw new Error("Vui lòng chọn bài viết đích hoặc nhập URL trang đích cần kéo Internal Link về.");
  }

  const kwList = Array.isArray(targetKeywords)
    ? targetKeywords
    : String(targetKeywords || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  if (targetItem?.keyword && !kwList.includes(targetItem.keyword)) {
    kwList.unshift(targetItem.keyword);
  }

  const anchorCandidates = deriveTargetAnchorCandidates({
    targetTitle: finalTargetTitle,
    targetKeywords: kwList,
    targetUrl: finalTargetUrl,
  });
  const primaryAnchor = anchorCandidates[0] || finalTargetTitle;
  const targetTokens = new Set(
    normalizeTextTokens(`${finalTargetTitle} ${anchorCandidates.join(" ")}`)
  );

  // Chấm điểm từng bài viết cũ chưa trỏ link tới bài đích
  const scoredCandidates = [];
  for (const post of items) {
    if (targetItem && post.key === targetItem.key) continue;
    if (finalNormTarget && post.key === finalNormTarget) continue;

    // Bỏ qua bài đã có link trỏ tới bài đích rồi!
    if (finalNormTarget && post.outboundKeys.has(finalNormTarget)) continue;
    if (targetArticleId && post.outboundKeys.has(`art:${targetArticleId}`)) continue;

    const $ = cheerio.load(post.contentHtml || "");
    const paragraphs = [];
    $("p").each((idx, el) => {
      // Bỏ qua đoạn nằm trong blockquote, table, figcaption hoặc đã có quá nhiều link (>= 2 thẻ <a>)
      if ($(el).closest("blockquote, table, figcaption, aside").length > 0) return;
      const existingLinksCount = $(el).find("a").length;
      if (existingLinksCount >= 2) return;

      const text = $(el).text().replace(/\s+/g, " ").trim();
      const innerHtml = $(el).html() || "";
      if (text.length < 70 || text.length > 900) return;
      paragraphs.push({ idx, text, innerHtml, outerHtml: $.html(el), existingLinksCount });
    });

    if (paragraphs.length === 0) continue;

    // Tính điểm trùng khớp chủ đề (Title 3x + Headings 2x + Body 1x)
    const titleTokens = normalizeTextTokens(post.title);
    const headingTokens = normalizeTextTokens((post.headings || []).join(" "));
    let overlapScore = 0;
    for (const tk of titleTokens) if (targetTokens.has(tk)) overlapScore += 12;
    for (const tk of headingTokens) if (targetTokens.has(tk)) overlapScore += 6;

    // Tìm đoạn <p> khớp nhất trong bài cũ
    let bestPara = null;
    let bestParaScore = -1;
    let matchedExactAnchor = "";

    for (const p of paragraphs) {
      let pScore = p.existingLinksCount === 0 ? 5 : 0;
      const pLower = p.text.toLowerCase();

      // Kiểm tra khớp chính xác cụm từ khóa (ngoài thẻ <a>)
      let exactHit = "";
      for (const cand of anchorCandidates) {
        if (cand.length >= 5 && pLower.includes(cand.toLowerCase())) {
          exactHit = cand;
          pScore += 45;
          break;
        }
      }

      const pTokens = normalizeTextTokens(p.text);
      const uniqueHits = new Set();
      for (const tk of pTokens) {
        if (targetTokens.has(tk)) uniqueHits.add(tk);
      }
      pScore += uniqueHits.size * 8;

      if (pScore > bestParaScore) {
        bestParaScore = pScore;
        bestPara = p;
        matchedExactAnchor = exactHit;
      }
    }

    const totalRelevance = Math.min(99, Math.round(overlapScore + Math.max(0, bestParaScore)));
    if (totalRelevance < 8 && items.length > 5) continue;

    scoredCandidates.push({
      post,
      relevanceScore: Math.max(15, totalRelevance),
      bestPara,
      matchedExactAnchor,
    });
  }

  scoredCandidates.sort((a, b) => b.relevanceScore - a.relevanceScore);
  const topCandidates = scoredCandidates.slice(0, Math.max(1, Math.min(10, Number(maxSuggestions) || 6)));

  const bridgeTemplates = [
    (href, anchor, title) =>
      `Bạn có thể tham khảo chi tiết tại <a href="${escapeHtmlAttr(href)}" title="${escapeHtmlAttr(title)}">${anchor}</a> để áp dụng hiệu quả hơn.`,
    (href, anchor, title) =>
      `Xem thêm hướng dẫn chuyên sâu về <a href="${escapeHtmlAttr(href)}" title="${escapeHtmlAttr(title)}">${anchor}</a> liên quan trực tiếp đến nội dung này.`,
    (href, anchor, title) =>
      `Để nắm rõ hơn quy trình triển khai thực tế, hãy xem thêm bài phân tích <a href="${escapeHtmlAttr(href)}" title="${escapeHtmlAttr(title)}">${anchor}</a>.`,
    (href, anchor, title) =>
      `Ngoài ra, giải pháp <a href="${escapeHtmlAttr(href)}" title="${escapeHtmlAttr(title)}">${anchor}</a> cũng là yếu tố quan trọng giúp tối ưu kết quả tổng thể.`,
  ];

  // Nếu bật chế độ AI viết câu đệm cho các bài chưa khớp chính xác cụm từ khóa (hoặc toàn bộ khi user yêu cầu)
  const aiBridgesByKey = new Map();
  let usedAiCredits = 0;

  if (useAiBridge && topCandidates.length > 0) {
    try {
      const apiKeys = await resolveApiKeys(userId);
      if (apiKeys.length > 0) {
        const settings = await storage.getSettingsForUser(userId);
        const batchPrompt = `Bạn là Biên tập viên SEO & Internal Link tiếng Việt cao cấp.
Mục tiêu: Chèn 1 liên kết nội bộ tự nhiên từ các đoạn văn bài cũ trỏ về bài viết đích:
- Tiêu đề bài đích: "${finalTargetTitle}"
- URL bài đích: "${finalTargetUrl}"
- Cụm từ khóa ưu tiên làm Anchor Text: "${primaryAnchor}"

DANH SÁCH CÁC ĐOẠN VĂN TRONG BÀI CŨ:
${topCandidates
  .map(
    (c, idx) =>
      `[${idx}] Bài cũ: "${c.post.title}"\nĐoạn văn gốc: "${c.bestPara.text}"`
  )
  .join("\n\n")}

YÊU CẦU NGHIÊM NGẶT:
1. Với mỗi mục [idx], viết ĐÚNG 1 câu nối tiếng Việt ngắn gọn (16–28 từ), ăn nhập tự nhiên với ngữ cảnh đoạn văn gốc, bên trong có chứa đúng 1 thẻ <a href="${finalTargetUrl}">anchor text tự nhiên</a>.
2. Anchor text dài 3–7 từ, tự nhiên như biên tập viên viết tay (ưu tiên xoay quanh "${primaryAnchor}"), TUYỆT ĐỐI KHÔNG dùng anchor chung chung như "tại đây", "xem thêm ở đây", "bài viết này", KHÔNG dùng dấu gạch dài "—", KHÔNG sáo ngữ AI.
3. Trả về ĐÚNG mảng JSON thuần túy theo mẫu sau (không kèm bất kỳ chữ nào ngoài JSON):
[
  { "idx": 0, "anchorText": "...", "bridgeSentenceHtml": "... <a href=\\"${finalTargetUrl}\\">...</a> ..." }
]`;

        const rawAi = await aiService.generate(batchPrompt, settings, {
          apiKeys,
          skipCache: true,
        });
        const parsed = extractJsonArrayOrObject(rawAi);
        if (Array.isArray(parsed)) {
          usedAiCredits = 1;
          for (const row of parsed) {
            if (
              typeof row?.idx === "number" &&
              topCandidates[row.idx] &&
              row.bridgeSentenceHtml &&
              row.bridgeSentenceHtml.includes("<a ")
            ) {
              aiBridgesByKey.set(topCandidates[row.idx].post.key, {
                anchorText: row.anchorText || primaryAnchor,
                bridgeSentenceHtml: String(row.bridgeSentenceHtml).trim(),
              });
            }
          }
        }
      }
    } catch (err) {
      console.warn("[Reverse-Links] AI bridge fallback to deterministic:", err.message);
    }
  }

  const suggestions = topCandidates.map((cand, idx) => {
    const beforeOuter = cand.bestPara.outerHtml;
    const innerHtml = cand.bestPara.innerHtml;
    let afterOuter = beforeOuter;
    let anchorUsed = cand.matchedExactAnchor || primaryAnchor;
    let matchType = "contextual_bridge";

    const aiItem = aiBridgesByKey.get(cand.post.key);
    if (aiItem) {
      anchorUsed = aiItem.anchorText;
      matchType = "ai_bridge";
      afterOuter = `<p>${innerHtml.trimEnd()} ${aiItem.bridgeSentenceHtml}</p>`;
    } else if (cand.matchedExactAnchor) {
      // Bọc thẻ <a> vào lần xuất hiện đầu tiên nằm NGOÀI các thẻ HTML sẵn có
      const rx = new RegExp(`(${escapeRegExp(cand.matchedExactAnchor)})(?![^<]*>|[^<>]*<\\/a>)`, "i");
      if (rx.test(innerHtml)) {
        matchType = "exact_keyword";
        const replacedInner = innerHtml.replace(rx, (m) => {
          anchorUsed = m;
          return `<a href="${escapeHtmlAttr(finalTargetUrl)}" title="${escapeHtmlAttr(finalTargetTitle)}">${m}</a>`;
        });
        afterOuter = `<p>${replacedInner}</p>`;
      }
    }

    if (afterOuter === beforeOuter) {
      const tpl = bridgeTemplates[idx % bridgeTemplates.length];
      afterOuter = `<p>${innerHtml.trimEnd()} ${tpl(finalTargetUrl, primaryAnchor, finalTargetTitle)}</p>`;
    }

    return {
      id: `rev_${idx}_${cand.post.wpPostId || cand.post.articleId || idx}`,
      source: cand.post.source,
      sourceWpPostId: cand.post.wpPostId,
      sourceArticleId: cand.post.articleId,
      sourceTitle: cand.post.title,
      sourceUrl: cand.post.url,
      relevanceScore: cand.relevanceScore,
      matchType,
      anchorText: anchorUsed,
      beforeParagraphText: cand.bestPara.text,
      beforeParagraphHtml: beforeOuter,
      afterParagraphHtml: afterOuter,
    };
  });

  return {
    wpConnection: {
      matched: wpCtx.matched,
      name: wpCtx.name || null,
      siteUrl: wpCtx.config?.siteUrl || null,
    },
    target: {
      url: finalTargetUrl,
      title: finalTargetTitle,
      primaryAnchor,
      anchorCandidates,
    },
    usedAiCredits,
    suggestions,
  };
}

/**
 * Thay thế đoạn <p> mục tiêu trong HTML một cách an toàn (khớp chính xác HTML hoặc fallback theo nội dung text sạch)
 */
function replaceParagraphInHtml(fullHtml = "", beforeParaHtml = "", afterParaHtml = "", beforeText = "") {
  if (!fullHtml || !afterParaHtml) return { changed: false, html: fullHtml };

  if (beforeParaHtml && fullHtml.includes(beforeParaHtml)) {
    return {
      changed: true,
      html: fullHtml.replace(beforeParaHtml, afterParaHtml),
    };
  }

  const $ = cheerio.load(fullHtml, null, false);
  const normBefore = String(beforeText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .toLowerCase();

  let replaced = false;
  if (normBefore) {
    $("p").each((_, el) => {
      if (replaced) return;
      const pTxt = $(el).text().replace(/\s+/g, " ").trim().toLowerCase();
      if (pTxt.startsWith(normBefore) || (normBefore.length > 40 && pTxt.includes(normBefore))) {
        $(el).replaceWith(afterParaHtml);
        replaced = true;
      }
    });
  }

  if (replaced) {
    return { changed: true, html: $.html() };
  }

  return { changed: false, html: fullHtml };
}

/**
 * Áp dụng danh sách Reverse Internal Links đã chọn lên WordPress (kèm lưu Snapshot Undo) & DB Dự án
 */
async function applyReverseLinks({
  userId,
  projectId = "",
  siteUrl = "",
  targetUrl = "",
  targetTitle = "",
  selections = [],
}) {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new Error("Vui lòng tích chọn ít nhất 1 bài viết nguồn để chèn liên kết.");
  }

  const wpCtx = await resolveWpForContext({ userId, projectId, siteUrl });
  const baseHost = extractDomainHost(wpCtx.config?.siteUrl || siteUrl || targetUrl);
  const normTarget = normalizeComparableUrl(targetUrl, baseHost);

  const applied = [];
  const errors = [];

  for (const sel of selections) {
    try {
      let wpPushed = false;
      let localUpdated = false;
      let revisionId = null;

      // 1. Đẩy trực tiếp lên WordPress nếu bài có trên WP và đã kết nối WP
      if (wpCtx.matched && wpCtx.config && (sel.sourceWpPostId || sel.sourceUrl?.startsWith("http"))) {
        let livePost = null;
        if (sel.sourceWpPostId && wpCtx.config.pluginApiKey) {
          try {
            const p = await wpService.getPluginPost(wpCtx.config, sel.sourceWpPostId);
            if (p?.id) {
              livePost = {
                id: p.id,
                postType: "post",
                title: p.title || sel.sourceTitle,
                url: p.url || sel.sourceUrl,
                content: p.content || "",
                excerpt: p.excerpt || "",
                seo: p.seo || {},
              };
            }
          } catch {}
        }
        if (!livePost && sel.sourceUrl?.startsWith("http")) {
          livePost = await wpService.findPostByUrl(wpCtx.config, sel.sourceUrl);
        }

        if (livePost && livePost.id && livePost.content) {
          // Chặn chèn trùng nếu bài đã có link tới targetUrl
          const $check = cheerio.load(livePost.content);
          let alreadyLinked = false;
          $check("a[href]").each((_, a) => {
            if (normalizeComparableUrl($check(a).attr("href"), baseHost) === normTarget) {
              alreadyLinked = true;
            }
          });

          if (!alreadyLinked) {
            const rep = replaceParagraphInHtml(
              livePost.content,
              sel.beforeParagraphHtml,
              sel.afterParagraphHtml,
              sel.beforeParagraphText
            );

            if (rep.changed) {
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

              await wpService.updatePostUniversal(
                wpCtx.config,
                livePost.id,
                {
                  content: rep.html,
                  optimizedBy: "reverse_internal_link",
                },
                livePost.postType || "post"
              );

              const rev = await storage.createForUser(
                REVISION_COLLECTION,
                {
                  siteUrl: wpCtx.config.siteUrl,
                  wpSiteId: wpCtx.id,
                  wpSource: wpCtx.source,
                  projectId: projectId || null,
                  pageUrl: livePost.url || sel.sourceUrl,
                  postId: livePost.id,
                  postType: livePost.postType || "post",
                  actionType: "reverse_internal_link",
                  summary: `Chèn link ngược "${sel.anchorText}" → ${targetTitle || targetUrl}`,
                  before: beforeSnapshot,
                  after: {
                    ...beforeSnapshot,
                    content: rep.html,
                  },
                  restoredAt: null,
                },
                userId
              );
              revisionId = rev.id;
              wpPushed = true;
            }
          }
        }
      }

      // 2. Đồng bộ luôn vào bài viết trong Dự án (SPLSEO DB) nếu có sourceArticleId
      if (sel.sourceArticleId) {
        const art = await storage.getByIdForUser("articles", sel.sourceArticleId, userId);
        if (art) {
          const curHtml = art.pipeline?.content?.data?.html || art.originalContent || "";
          const rep = replaceParagraphInHtml(
            curHtml,
            sel.beforeParagraphHtml,
            sel.afterParagraphHtml,
            sel.beforeParagraphText
          );
          if (rep.changed) {
            await storage.update("articles", art.id, {
              ...(art.originalContent && !art.pipeline?.content?.data?.html
                ? { originalContent: rep.html }
                : {}),
              pipeline: {
                ...(art.pipeline || {}),
                content: {
                  ...(art.pipeline?.content || { status: "done" }),
                  data: {
                    ...(art.pipeline?.content?.data || {}),
                    html: rep.html,
                    internalLinksApplied:
                      (art.pipeline?.content?.data?.internalLinksApplied || 0) + 1,
                  },
                },
              },
            });
            localUpdated = true;
          }
        }
      }

      if (wpPushed || localUpdated) {
        applied.push({
          sourceTitle: sel.sourceTitle,
          sourceUrl: sel.sourceUrl,
          anchorText: sel.anchorText,
          wpPushed,
          localUpdated,
          revisionId,
        });
      } else {
        errors.push({
          sourceTitle: sel.sourceTitle,
          error: "Không tìm thấy đoạn văn khớp để chèn hoặc bài viết đã có sẵn liên kết này.",
        });
      }
    } catch (err) {
      errors.push({
        sourceTitle: sel.sourceTitle || sel.sourceUrl,
        error: err.message,
      });
    }
  }

  return {
    success: true,
    appliedCount: applied.length,
    wpPushedCount: applied.filter((x) => x.wpPushed).length,
    localUpdatedCount: applied.filter((x) => x.localUpdated).length,
    applied,
    errors,
  };
}

/**
 * Lấy lịch sử Snapshot của Reverse Internal Links để Undo 1-Click
 */
async function listReverseLinkRevisions({ userId, projectId = "", siteUrl = "" }) {
  const all = await storage.getAllForUser(REVISION_COLLECTION, userId);
  const targetHost = extractDomainHost(siteUrl);
  return all
    .filter((r) => {
      if (r.actionType !== "reverse_internal_link") return false;
      if (projectId && r.projectId === projectId) return true;
      if (targetHost && extractDomainHost(r.siteUrl || r.pageUrl) === targetHost) return true;
      return !projectId && !targetHost;
    })
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      pageUrl: r.pageUrl,
      postId: r.postId,
      summary: r.summary,
      restoredAt: r.restoredAt || null,
      createdAt: r.createdAt,
    }));
}

module.exports = {
  resolveWpForContext,
  scanOrphanAndLinkGraph,
  suggestReverseLinks,
  applyReverseLinks,
  listReverseLinkRevisions,
};

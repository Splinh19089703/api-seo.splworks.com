/**
 * GSC Action Radar & 1-Click Post Optimizer Service (with Undo Snapshots)
 *
 * Biến dữ liệu Google Search Console thành hành động tăng hạng thực tế:
 *  1. Striking Distance (Position 3.5–20.5): 1-Click viết thêm mục H2 còn thiếu chuẩn GEO (40–60 từ Direct Answer)
 *  2. Content Decay (Tụt >= 25% clicks hoặc tụt >= 2.5 bậc so với kỳ trước): 1-Click làm mới số liệu & dàn ý
 *  3. Keyword Cannibalization (Ăn thịt từ khóa — >= 2 URL tranh nhau 1 truy vấn): Định vị bài chính & gợi ý xử lý
 *  4. High Impressions – Low CTR: 1-Click tạo 3 phương án Title + Meta Description kéo tỷ lệ nhấp
 *  5. Undo Snapshot (post-revisions): Lưu nguyên trạng bài viết trên WordPress trước khi sửa để 1-Click Hoàn tác
 */

const rawAxios = require("axios");
const cheerio = require("cheerio");
const storage = require("./storage");
const wpService = require("./wp-service");
const aiService = require("./ai-service");
const { resolveApiKeys } = require("./api-key-pool");
const { validateArticle } = require("./content-validator");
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

/**
 * Chuẩn hóa domain để so khớp giữa GSC property (`sc-domain:splworks.com` hoặc `https://www.splworks.com/`)
 * và cấu hình WordPress (`wp-sites`, `publishing-accounts`, `projects`)
 */
function normalizeDomainHost(rawUrlOrProperty = "") {
  const cleaned = String(rawUrlOrProperty || "")
    .trim()
    .replace(/^sc-domain:/i, "https://")
    .replace(/^\/+/, "");
  try {
    const u = new URL(cleaned.startsWith("http") ? cleaned : `https://${cleaned}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return cleaned
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0]
      .toLowerCase();
  }
}

function normalizeCanonicalPageUrl(url = "") {
  return String(url || "").replace(/#.*$/, "").replace(/\/+$/, "");
}

/**
 * Tìm cấu hình WordPress của user khớp với domain đang chọn trên GSC
 */
async function resolveWpConfigForSite(userId, gscSiteUrl) {
  const targetHost = normalizeDomainHost(gscSiteUrl);
  if (!targetHost || !userId) return { matched: false };

  // 1. Ưu tiên wp-sites (Cài đặt WordPress & SPLSEO Connector Plugin)
  const wpSites = await storage.getAllForUser("wp-sites", userId);
  for (const s of wpSites) {
    if (normalizeDomainHost(s.siteUrl) === targetHost && (s.pluginApiKey || (s.username && s.appPassword))) {
      return {
        matched: true,
        source: "wp-sites",
        id: s.id,
        name: s.name || s.siteUrl,
        config: {
          siteUrl: s.siteUrl,
          username: s.username || "",
          appPassword: s.appPassword || "",
          pluginApiKey: s.pluginApiKey || null,
          connectionMode: s.connectionMode || (s.pluginApiKey ? "plugin" : "rest-api"),
        },
      };
    }
  }

  // 2. Kiểm tra publishing-accounts (Multi-platform WordPress)
  const pubAccounts = await storage.getAllForUser("publishing-accounts", userId);
  for (const acc of pubAccounts) {
    if (acc.platform !== "wordpress") continue;
    const creds = acc.credentials || {};
    if (
      normalizeDomainHost(creds.siteUrl) === targetHost &&
      (creds.pluginApiKey || (creds.username && creds.appPassword))
    ) {
      return {
        matched: true,
        source: "publishing-accounts",
        id: acc.id,
        name: acc.name || creds.siteUrl,
        config: {
          siteUrl: creds.siteUrl,
          username: creds.username || "",
          appPassword: creds.appPassword || "",
          pluginApiKey: creds.pluginApiKey || null,
          connectionMode: creds.pluginApiKey ? "plugin" : "rest-api",
        },
      };
    }
  }

  // 3. Kiểm tra cấu hình trực tiếp trong Projects
  const projects = await storage.getAllForUser("projects", userId);
  for (const proj of projects) {
    const wp = proj.config?.publishing?.wordpress;
    if (wp?.url && normalizeDomainHost(wp.url) === targetHost && wp.username && wp.appPassword) {
      return {
        matched: true,
        source: "projects",
        id: proj.id,
        name: proj.name || wp.url,
        config: {
          siteUrl: wp.url,
          username: wp.username,
          appPassword: wp.appPassword,
          pluginApiKey: wp.pluginApiKey || null,
          connectionMode: "rest-api",
        },
      };
    }
  }

  return { matched: false, targetHost };
}

/**
 * Expected CTR benchmark curve (%) theo thứ hạng trung bình trên Google
 */
function expectedCtrForPosition(pos) {
  if (pos <= 1.5) return 15.0;
  if (pos <= 2.5) return 9.0;
  if (pos <= 3.5) return 6.0;
  if (pos <= 5.5) return 3.5;
  if (pos <= 8.5) return 2.0;
  if (pos <= 12.5) return 1.2;
  return 0.7;
}

/**
 * Tổng hợp 4 nhóm cơ hội GSC Action Radar từ dữ liệu thật của Search Console
 */
function buildActionRadar({ rowsQueryPage = [], currPageRows = [], prevPageRows = [], days = 28 }) {
  // Gom toàn bộ queries theo từng URL trang
  const pageQueriesMap = new Map(); // normPage -> { page, queries: [] }
  const queryPagesMap = new Map();  // lowerQuery -> { query, items: Map<normPage, row> }

  for (const r of rowsQueryPage) {
    const query = String(r.query || "").trim();
    const rawPage = String(r.page || "").trim();
    if (!query || !rawPage) continue;

    const normPage = normalizeCanonicalPageUrl(rawPage);
    if (!pageQueriesMap.has(normPage)) {
      pageQueriesMap.set(normPage, { page: rawPage, queries: [] });
    }
    pageQueriesMap.get(normPage).queries.push({
      query,
      clicks: r.clicks || 0,
      impressions: r.impressions || 0,
      ctr: r.ctr || 0,
      position: r.position || 0,
    });

    const qKey = query.toLowerCase();
    if (!queryPagesMap.has(qKey)) {
      queryPagesMap.set(qKey, { query, pagesMap: new Map() });
    }
    const qEntry = queryPagesMap.get(qKey);
    const existing = qEntry.pagesMap.get(normPage);
    if (!existing) {
      qEntry.pagesMap.set(normPage, {
        page: rawPage,
        clicks: r.clicks || 0,
        impressions: r.impressions || 0,
        ctr: r.ctr || 0,
        position: r.position || 0,
      });
    } else {
      const totalImpr = existing.impressions + (r.impressions || 0);
      const totalClicks = existing.clicks + (r.clicks || 0);
      existing.position =
        totalImpr > 0
          ? parseFloat(
              ((existing.position * existing.impressions + (r.position || 0) * (r.impressions || 0)) / totalImpr).toFixed(1)
            )
          : existing.position;
      existing.clicks = totalClicks;
      existing.impressions = totalImpr;
      existing.ctr = totalImpr > 0 ? parseFloat(((totalClicks / totalImpr) * 100).toFixed(2)) : 0;
    }
  }

  // ─── 1. STRIKING DISTANCE (Từ khóa Mấp mé Top: Position 3.5 – 20.5) ─────────
  const strikingDistance = [];
  for (const [, pEntry] of pageQueriesMap.entries()) {
    const strikingList = pEntry.queries
      .filter((q) => q.position >= 3.5 && q.position <= 20.5 && q.impressions >= 2)
      .sort((a, b) => b.impressions - a.impressions || a.position - b.position);

    if (strikingList.length === 0) continue;

    const totalStrikingImpressions = strikingList.reduce((s, q) => s + q.impressions, 0);
    const totalStrikingClicks = strikingList.reduce((s, q) => s + q.clicks, 0);
    const bestPosition = Math.min(...strikingList.map((q) => q.position));
    // Nếu đẩy nhóm từ khóa này lên Top 3 (ước tính CTR mục tiêu ~7%), tính số click tăng thêm tiềm năng
    const potentialExtraClicks = Math.max(
      1,
      Math.round(totalStrikingImpressions * 0.07 - totalStrikingClicks)
    );

    strikingDistance.push({
      page: pEntry.page,
      strikingCount: strikingList.length,
      totalImpressions: totalStrikingImpressions,
      totalClicks: totalStrikingClicks,
      bestPosition,
      potentialExtraClicks,
      topQueries: strikingList.slice(0, 12),
    });
  }
  strikingDistance.sort(
    (a, b) => b.potentialExtraClicks - a.potentialExtraClicks || b.totalImpressions - a.totalImpressions
  );

  // ─── 2. CONTENT DECAY (Cứu bài tụt hạng / tụt Clicks so với kỳ trước) ───────
  const currByPage = new Map();
  for (const r of currPageRows) {
    currByPage.set(normalizeCanonicalPageUrl(r.page), r);
  }
  const contentDecay = [];
  for (const prev of prevPageRows) {
    const norm = normalizeCanonicalPageUrl(prev.page);
    const curr = currByPage.get(norm) || {
      page: prev.page,
      clicks: 0,
      impressions: 0,
      ctr: 0,
      position: 99,
    };

    // Chỉ xét trang từng có lượng truy cập hoặc hiển thị đáng kể ở kỳ trước
    const hadBaseline = prev.clicks >= 3 || prev.impressions >= 50;
    if (!hadBaseline) continue;

    const clickDelta = curr.clicks - prev.clicks;
    const clickDropPct =
      prev.clicks > 0
        ? Math.round(((prev.clicks - curr.clicks) / prev.clicks) * 100)
        : prev.impressions > 0 && curr.impressions < prev.impressions * 0.65
        ? Math.round(((prev.impressions - curr.impressions) / prev.impressions) * 100)
        : 0;
    const posDelta = curr.position < 99 ? parseFloat((curr.position - prev.position).toFixed(1)) : 10;

    const isDecaying =
      (prev.clicks >= 3 && clickDropPct >= 25) ||
      (prev.impressions >= 60 && posDelta >= 2.5 && curr.clicks <= prev.clicks);

    if (!isDecaying) continue;

    const pageQ = (pageQueriesMap.get(norm)?.queries || [])
      .slice()
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 8);

    contentDecay.push({
      page: prev.page,
      prevClicks: prev.clicks,
      currClicks: curr.clicks,
      clickDelta,
      dropPct: Math.max(0, clickDropPct),
      prevImpressions: prev.impressions,
      currImpressions: curr.impressions,
      prevPosition: prev.position,
      currPosition: curr.position < 99 ? curr.position : null,
      posDelta: curr.position < 99 ? posDelta : null,
      topQueries: pageQ,
    });
  }
  contentDecay.sort((a, b) => a.clickDelta - b.clickDelta || b.dropPct - a.dropPct);

  // ─── 3. KEYWORD CANNIBALIZATION (Ăn thịt từ khóa — >= 2 URL chia sẻ 1 query) ─
  const cannibalization = [];
  for (const [, qEntry] of queryPagesMap.entries()) {
    if (qEntry.pagesMap.size < 2) continue;
    const urlItems = [...qEntry.pagesMap.values()].sort(
      (a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.position - b.position
    );
    const totalImpr = urlItems.reduce((s, x) => s + x.impressions, 0);
    const totalClicks = urlItems.reduce((s, x) => s + x.clicks, 0);
    if (totalImpr < 8) continue;

    const primary = urlItems[0];
    const competing = urlItems.slice(1).filter((u) => u.impressions >= 2 && u.impressions / totalImpr >= 0.1);
    if (competing.length === 0) continue;

    const secondaryImpr = competing.reduce((s, x) => s + x.impressions, 0);
    const splitPct = Math.round((secondaryImpr / totalImpr) * 100);

    let recommendation =
      "Tách rõ ý định tìm kiếm (Search Intent): giữ từ khóa chính cho bài dẫn đầu, đổi Title/H1 bài phụ sang ngách hẹp hơn và đặt Internal Link trỏ về bài dẫn đầu.";
    if (splitPct >= 35 && Math.abs(primary.position - competing[0].position) <= 5) {
      recommendation =
        "Xung đột mạnh (chia đều hiển thị): Nếu 2 bài trùng ý định tìm kiếm, nên gộp nội dung hay nhất về bài chính rồi Redirect 301 bài phụ sang bài chính.";
    }

    cannibalization.push({
      query: qEntry.query,
      totalClicks,
      totalImpressions: totalImpr,
      splitPct,
      urlCount: 1 + competing.length,
      primaryPage: primary,
      competingPages: competing,
      recommendation,
    });
  }
  cannibalization.sort((a, b) => b.totalImpressions * (b.splitPct / 100) - a.totalImpressions * (a.splitPct / 100));

  // ─── 4. HIGH IMPRESSIONS – LOW CTR (Cơ hội viết lại Title / Meta kéo nhấp) ──
  const lowCtr = [];
  for (const p of currPageRows) {
    if (p.position > 12.5 || p.impressions < 15) continue;
    const expectedCtr = expectedCtrForPosition(p.position);
    if (p.ctr >= expectedCtr * 0.6) continue;

    const norm = normalizeCanonicalPageUrl(p.page);
    const topQ = (pageQueriesMap.get(norm)?.queries || [])
      .slice()
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 6);

    const missedClicks = Math.max(1, Math.round(p.impressions * ((expectedCtr - p.ctr) / 100)));
    lowCtr.push({
      page: p.page,
      clicks: p.clicks,
      impressions: p.impressions,
      ctr: p.ctr,
      expectedCtr,
      position: p.position,
      missedClicks,
      topQueries: topQ,
    });
  }
  lowCtr.sort((a, b) => b.missedClicks - a.missedClicks || b.impressions - a.impressions);

  return {
    days,
    summary: {
      strikingPagesCount: strikingDistance.length,
      contentDecayCount: contentDecay.length,
      cannibalizationCount: cannibalization.length,
      lowCtrCount: lowCtr.length,
      potentialMonthlyClicksGain:
        strikingDistance.slice(0, 20).reduce((s, x) => s + x.potentialExtraClicks, 0) +
        lowCtr.slice(0, 20).reduce((s, x) => s + x.missedClicks, 0),
    },
    strikingDistance: strikingDistance.slice(0, 50),
    contentDecay: contentDecay.slice(0, 40),
    cannibalization: cannibalization.slice(0, 40),
    lowCtr: lowCtr.slice(0, 40),
  };
}

/**
 * Đọc nội dung hiện tại của trang (ưu tiên qua WordPress API, dự phòng cào HTML công khai an toàn)
 */
async function inspectPageForOptimizer({ userId, siteUrl, pageUrl }) {
  const wpMatch = await resolveWpConfigForSite(userId, siteUrl || pageUrl);
  let wpPost = null;

  if (wpMatch.matched) {
    try {
      wpPost = await wpService.findPostByUrl(wpMatch.config, pageUrl);
    } catch (err) {
      console.warn("[GSC-Optimizer] findPostByUrl warning:", err.message);
    }
  }

  let title = "";
  let metaTitle = "";
  let metaDescription = "";
  let focusKeyword = "";
  let contentHtml = "";
  let headings = [];
  let sourceMode = "public-scrape";

  if (wpPost) {
    sourceMode = `wordpress-${wpPost.via}`;
    title = wpPost.title || "";
    metaTitle = wpPost.seo?.title || wpPost.title || "";
    metaDescription = wpPost.seo?.description || wpPost.excerpt || "";
    focusKeyword = wpPost.seo?.focus_keyword || "";
    contentHtml = wpPost.content || "";

    const $ = cheerio.load(contentHtml);
    $("h1, h2, h3").each((_, el) => {
      const text = $(el).text().replace(/\s+/g, " ").trim();
      if (text) headings.push({ tag: el.tagName.toLowerCase(), text });
    });
  } else {
    // Fallback: Scrape public page safely (SSRF-guarded)
    const safeUrl = await assertSafeExternalUrl(pageUrl);
    const resp = await safeAxios.get(safeUrl, {
      timeout: 15000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36 SPLSEO/2.0",
      },
    });
    const $ = cheerio.load(String(resp.data || ""));
    metaTitle = $("title").first().text().trim();
    title = $("h1").first().text().trim() || metaTitle;
    metaDescription =
      $('meta[name="description"]').attr("content")?.trim() ||
      $('meta[property="og:description"]').attr("content")?.trim() ||
      "";

    const articleNode =
      $("article .entry-content, .entry-content, .post-content, article, main").first();
    const scope = articleNode.length ? articleNode : $("body");
    scope.find("script, style, nav, footer, form, noscript").remove();
    contentHtml = scope.html() || "";

    scope.find("h1, h2, h3").each((_, el) => {
      const text = $(el).text().replace(/\s+/g, " ").trim();
      if (text) headings.push({ tag: el.tagName.toLowerCase(), text });
    });
  }

  const quality = validateArticle(contentHtml, title || metaTitle, "guide", {
    keyword: focusKeyword,
    siteDomain: siteUrl || pageUrl,
  });

  // Lịch sử bản lưu Undo của URL này
  const revisions = await getPageRevisions(userId, pageUrl);

  return {
    pageUrl,
    sourceMode,
    wpConnected: wpMatch.matched,
    wpSiteName: wpMatch.name || null,
    wpEditable: Boolean(wpPost?.id),
    postId: wpPost?.id || null,
    postType: wpPost?.postType || "post",
    title,
    metaTitle,
    metaDescription,
    focusKeyword,
    headings,
    wordCount: quality.wordCount,
    quality,
    revisions,
  };
}

/**
 * Tách JSON an toàn từ phản hồi AI
 */
function extractJsonObject(rawText = "") {
  const cleaned = String(rawText || "")
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  return JSON.parse(cleaned);
}

/**
 * AI tạo phương án tối ưu bài viết từ dữ liệu thật của GSC
 * Modes:
 *  - striking_h2 : Viết thêm 1 mục H2 chuẩn GEO (40–60 từ Direct Answer) phủ truy vấn Top 4–20 còn thiếu
 *  - ctr_meta    : Viết 3 phương án Title + Meta Description kéo CTR
 *  - decay_refresh: Tạo khối nội dung cập nhật số liệu/xu hướng mới + làm mới Meta cứu bài tụt hạng
 */
async function generatePostOptimization({
  userId,
  license,
  pageUrl,
  mode = "striking_h2",
  targetQueries = [],
  pageContext = {},
}) {
  const settings = await storage.getSettings();
  const apiKeys = await resolveApiKeys(userId, license);
  if (!apiKeys || apiKeys.length === 0) {
    throw new Error("Chưa có API Key AI khả dụng. Vui lòng kiểm tra mục Cài đặt API Keys.");
  }

  const queriesFormatted = (targetQueries || [])
    .slice(0, 12)
    .map(
      (q, idx) =>
        `${idx + 1}. "${q.query}" — Vị trí: ${q.position}, Hiển thị: ${q.impressions}, Clicks: ${q.clicks}, CTR: ${q.ctr}%`
    )
    .join("\n");

  const existingH2s = (pageContext.headings || [])
    .filter((h) => h.tag === "h2" || h.tag === "h3")
    .map((h) => `- <${h.tag}> ${h.text}`)
    .join("\n");

  const currentYear = new Date().getFullYear();

  let prompt = "";

  if (mode === "ctr_meta") {
    prompt = `Bạn là Chuyên gia SEO Thực chiến & Tối ưu CTR trên Google Search.
Trang web dưới đây đang có lượt hiển thị (Impressions) tốt trên Google Search Console nhưng tỷ lệ nhấp (CTR) thấp hơn kỳ vọng.

THÔNG TIN TRANG HIỆN TẠI:
- URL: ${pageUrl}
- H1 / Tiêu đề bài: ${pageContext.title || ""}
- Meta Title hiện tại: ${pageContext.metaTitle || ""}
- Meta Description hiện tại: ${pageContext.metaDescription || ""}
- Các Heading hiện có:
${existingH2s || "(Chưa rõ)"}

TRUY VẤN THỰC TẾ TRÊN GOOGLE SEARCH CONSOLE:
${queriesFormatted || "(Chưa có truy vấn)"}

YÊU CẦU:
Đề xuất đúng 3 phương án cặp (Meta Title + Meta Description) tiếng Việt tự nhiên, sắc bén, đúng ý định tìm kiếm, không giật tít rẻ tiền, không dùng dấu gạch dài "—":
- Meta Title: 45–60 ký tự (chứa từ khóa có hiển thị cao nhất ở nửa đầu tiêu đề, nêu rõ lợi ích/con số cụ thể năm ${currentYear} nếu phù hợp).
- Meta Description: 130–155 ký tự (trả lời trực tiếp lợi ích người đọc nhận được + lời mời xem chi tiết tự nhiên).

TRẢ VỀ ĐÚNG ĐỊNH DẠNG JSON THUẦN TÚY SAU (không kèm giải thích ngoài JSON):
{
  "focusKeyword": "từ khóa trọng tâm",
  "analysis": "1-2 câu chẩn đoán ngắn vì sao Title/Meta cũ chưa thu hút lượt nhấp",
  "variants": [
    {
      "label": "Phương án 1: Trực diện số liệu & giải pháp",
      "metaTitle": "...",
      "metaDescription": "...",
      "reason": "..."
    },
    {
      "label": "Phương án 2: Giải quyết nỗi đau / tiết kiệm chi phí",
      "metaTitle": "...",
      "metaDescription": "...",
      "reason": "..."
    },
    {
      "label": "Phương án 3: Hướng dẫn chi tiết cập nhật ${currentYear}",
      "metaTitle": "...",
      "metaDescription": "...",
      "reason": "..."
    }
  ]
}`;
  } else if (mode === "decay_refresh") {
    prompt = `Bạn là Chuyên gia SEO Cứu Bài Tụt Hạng (Content Decay Recovery) & GEO ${currentYear}.
Bài viết dưới đây đang bị sụt giảm lượt nhấp trên Google Search Console so với chu kỳ trước.

THÔNG TIN BÀI HIỆN TẠI:
- URL: ${pageUrl}
- Tiêu đề: ${pageContext.title || ""}
- Meta Title hiện tại: ${pageContext.metaTitle || ""}
- Meta Description hiện tại: ${pageContext.metaDescription || ""}
- Cấu trúc Heading hiện có:
${existingH2s || "(Chưa có)"}

CÁC TRUY VẤN CHÍNH TRÊN GSC:
${queriesFormatted || "(Chưa có truy vấn)"}

YÊU CẦU:
1. Chỉ ra ngắn gọn nguyên nhân khiến bài có dấu hiệu cũ đi hoặc mất sức cạnh tranh.
2. Viết 1 mục nội dung HTML hoàn chỉnh (<h2>...</h2> + đoạn văn + danh sách/bảng ngắn khoảng 240–340 từ) để chèn bổ sung làm tươi bài viết cho năm ${currentYear}:
   - Tiêu đề <h2> viết hoa kiểu câu (sentence case), cụ thể, tuyệt đối KHÔNG dùng "Kết luận" hay "Tóm lại", không dùng emoji.
   - Đoạn <p> ĐẦU TIÊN ngay dưới <h2> BẮT BUỘC dài 40–60 từ trả lời trực tiếp trọng tâm để tối ưu trích dẫn AI Overviews / ChatGPT / Perplexity (GEO).
   - Không bịa đặt số liệu vô căn cứ; không dùng sáo ngữ AI ("trong bối cảnh", "bức tranh toàn cảnh", "không thể phủ nhận").
3. Đề xuất bộ Meta Title (≤ 60 ký tự) và Meta Description (≤ 155 ký tự) làm mới để tăng CTR.

TRẢ VỀ ĐÚNG JSON THUẦN TÚY SAU:
{
  "focusKeyword": "...",
  "gapSummary": "Chẩn đoán ngắn gọn điểm cần làm mới...",
  "coveredQueries": ["truy vấn 1", "truy vấn 2"],
  "newSectionHeading": "Tiêu đề H2 mới...",
  "newSectionHtml": "<h2>...</h2><p>Đoạn trả lời trực tiếp 40-60 từ...</p>...",
  "suggestedMeta": {
    "metaTitle": "...",
    "metaDescription": "..."
  }
}`;
  } else {
    // Default: striking_h2 (Từ khóa Mấp mé Top 4–20)
    prompt = `Bạn là Chuyên gia SEO Thực chiến & Tối ưu GEO (AI Overviews / ChatGPT / Perplexity).
Bài viết dưới đây đang có nhiều từ khóa đứng ở Vùng Mấp Mé Top (Vị trí 4–20) trên Google Search Console.

THÔNG TIN BÀI VIẾT HIỆN TẠI:
- URL: ${pageUrl}
- Tiêu đề H1: ${pageContext.title || ""}
- Meta Title hiện tại: ${pageContext.metaTitle || ""}
- Meta Description hiện tại: ${pageContext.metaDescription || ""}
- Các thẻ Heading H2/H3 đã có trong bài:
${existingH2s || "(Chưa rõ)"}

DANH SÁCH TRUY VẤN MẤP MÉ TOP (POSITION 4–20) TRÊN GSC:
${queriesFormatted || "(Chưa có truy vấn)"}

NHIỆM VỤ:
1. So sánh danh sách truy vấn thực tế khách đang tìm với các thẻ H2/H3 hiện có, chọn ra nhóm truy vấn tiềm năng cao nhất mà bài viết chưa trả lời sâu bằng một mục H2 riêng.
2. Viết 1 mục HTML hoàn chỉnh (khoảng 230–340 từ) bắt đầu bằng thẻ <h2>...</h2> để chèn bổ sung vào bài viết nhằm kéo các truy vấn này vào Top 1–3:
   - Tiêu đề <h2> chứa tự nhiên truy vấn mục tiêu, viết hoa kiểu câu (chỉ viết hoa chữ đầu câu và tên riêng), KHÔNG emoji, KHÔNG đặt kiểu "Kết luận".
   - Đoạn <p> ĐẦU TIÊN ngay dưới <h2> BẮT BUỘC dài 40–60 từ trả lời trực tiếp, súc tích câu hỏi/nhu cầu của truy vấn (chuẩn Featured Snippet & AI Overviews).
   - Phần tiếp theo triển khai chi tiết thực tế bằng đoạn văn ngắn kết hợp <ul> hoặc <table> (nếu có tiêu chí đối chiếu cụ thể), in đậm tối đa 2–3 cụm từ khóa/thông số thật sự đắt giá, 0 dấu gạch dài "—", 0 từ sáo rỗng AI.
3. Đề xuất tinh chỉnh nhẹ Meta Title (≤ 60 ký tự) và Meta Description (≤ 155 ký tự) nếu giúp bao phủ tốt hơn truy vấn mấp mé Top.

TRẢ VỀ ĐÚNG ĐỊNH DẠNG JSON THUẦN TÚY SAU (không viết chữ nào ngoài JSON):
{
  "focusKeyword": "truy vấn mục tiêu chính",
  "gapSummary": "Giải thích ngắn 1-2 câu khoảng trống nội dung vừa phát hiện từ dữ liệu GSC",
  "coveredQueries": ["truy vấn 1", "truy vấn 2"],
  "newSectionHeading": "Tiêu đề H2 mới...",
  "newSectionHtml": "<h2>...</h2><p>...</p>...",
  "suggestedMeta": {
    "metaTitle": "...",
    "metaDescription": "..."
  }
}`;
  }

  const rawResp = await aiService.generate(prompt, settings, {
    apiKeys,
    skipCache: true,
  });

  const parsed = extractJsonObject(rawResp);
  return {
    mode,
    provider: aiService.lastUsedProvider || "ai",
    model: aiService.lastUsedModel || "",
    ...parsed,
  };
}

/**
 * Chèn thông minh mục H2 mới vào nội dung HTML sẵn có của bài viết:
 *  - Nếu bài có mục FAQ ("Câu hỏi thường gặp" / "FAQ"), chèn ngay TRƯỚC mục FAQ đó.
 *  - Ngược lại chèn gọn vào cuối bài viết.
 */
function mergeNewSectionIntoHtml(originalHtml = "", newSectionHtml = "") {
  const cleanOriginal = String(originalHtml || "").trim();
  const cleanAddition = String(newSectionHtml || "").trim();
  if (!cleanAddition) return cleanOriginal;
  if (!cleanOriginal) return cleanAddition;

  const faqRegex = /<h2[^>]*>[^<]*(câu hỏi thường gặp|faq|giải đáp thắc mắc)[^<]*<\/h2>/i;
  const faqMatch = faqRegex.exec(cleanOriginal);
  if (faqMatch && faqMatch.index > 0) {
    return (
      cleanOriginal.slice(0, faqMatch.index).trimEnd() +
      "\n\n" +
      cleanAddition +
      "\n\n" +
      cleanOriginal.slice(faqMatch.index)
    );
  }

  return `${cleanOriginal}\n\n${cleanAddition}`;
}

/**
 * Lấy danh sách các bản lưu Snapshot (Undo) của 1 trang thuộc user
 */
async function getPageRevisions(userId, pageUrl) {
  const all = await storage.getAllForUser(REVISION_COLLECTION, userId);
  const normTarget = normalizeCanonicalPageUrl(pageUrl);
  return all
    .filter((r) => !pageUrl || normalizeCanonicalPageUrl(r.pageUrl) === normTarget)
    .slice(0, 15)
    .map((r) => ({
      id: r.id,
      pageUrl: r.pageUrl,
      postId: r.postId,
      actionType: r.actionType,
      summary: r.summary || "",
      restoredAt: r.restoredAt || null,
      createdAt: r.createdAt,
      beforeMeta: {
        title: r.before?.title || "",
        seoTitle: r.before?.seo?.title || "",
        seoDescription: r.before?.seo?.description || "",
      },
      afterMeta: {
        title: r.after?.title || "",
        seoTitle: r.after?.seo?.title || "",
        seoDescription: r.after?.seo?.description || "",
      },
    }));
}

/**
 * Áp dụng tối ưu thẳng lên WordPress + tự động lưu bản gốc vào `post-revisions` để Undo 1-Click
 */
async function applyOptimizationToWp({
  userId,
  siteUrl,
  pageUrl,
  actionType = "striking_h2",
  newSectionHtml = "",
  metaTitle,
  metaDescription,
  focusKeyword,
}) {
  const wpMatch = await resolveWpConfigForSite(userId, siteUrl || pageUrl);
  if (!wpMatch.matched) {
    throw new Error(
      "Chưa tìm thấy kết nối WordPress cho tên miền này. Hãy thêm website trong mục Cài đặt → WordPress (hoặc cài Plugin SPLSEO Connector) để cập nhật 1-Click."
    );
  }

  const livePost = await wpService.findPostByUrl(wpMatch.config, pageUrl);
  if (!livePost || !livePost.id) {
    throw new Error(
      "Đã kết nối WordPress nhưng không tìm thấy bài viết khớp với URL này (có thể là trang tĩnh đặc biệt hoặc archive)."
    );
  }

  // 1. Lưu Snapshot nguyên trạng TRƯỚC khi ghi đè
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

  const nextContent = newSectionHtml
    ? mergeNewSectionIntoHtml(livePost.content, newSectionHtml)
    : livePost.content;

  const nextSeo = {
    title: metaTitle !== undefined && metaTitle !== "" ? metaTitle : livePost.seo?.title || "",
    description:
      metaDescription !== undefined && metaDescription !== ""
        ? metaDescription
        : livePost.seo?.description || "",
    focus_keyword:
      focusKeyword !== undefined && focusKeyword !== ""
        ? focusKeyword
        : livePost.seo?.focus_keyword || "",
  };

  const updatePayload = {
    ...(newSectionHtml ? { content: nextContent } : {}),
    seo: nextSeo,
    optimizedBy: `gsc_${actionType}`,
  };

  // 2. Đẩy cập nhật lên WordPress
  const wpResult = await wpService.updatePostUniversal(
    wpMatch.config,
    livePost.id,
    updatePayload,
    livePost.postType
  );

  // 3. Lưu vào bảng post-revisions để hỗ trợ Undo bất cứ lúc nào
  const summaryParts = [];
  if (newSectionHtml) summaryParts.push("Chèn mục H2 mới chuẩn GEO");
  if (metaTitle && metaTitle !== beforeSnapshot.seo.title) summaryParts.push("Cập nhật Meta Title");
  if (metaDescription && metaDescription !== beforeSnapshot.seo.description) {
    summaryParts.push("Cập nhật Meta Description");
  }

  const revision = await storage.createForUser(
    REVISION_COLLECTION,
    {
      siteUrl: siteUrl || wpMatch.config.siteUrl,
      wpSiteId: wpMatch.id,
      wpSource: wpMatch.source,
      pageUrl,
      postId: livePost.id,
      postType: livePost.postType,
      actionType,
      summary: summaryParts.join(" + ") || "Tối ưu từ GSC Action Radar",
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

  const updatedQuality = validateArticle(nextContent, livePost.title, "guide", {
    keyword: nextSeo.focus_keyword,
    siteDomain: siteUrl || pageUrl,
  });

  return {
    success: true,
    postId: livePost.id,
    postUrl: wpResult.url || livePost.url || pageUrl,
    via: wpResult.via,
    revisionId: revision.id,
    summary: revision.summary,
    updatedQuality,
  };
}

/**
 * Hoàn tác 1-Click (Undo): Khôi phục chính xác nội dung & thẻ SEO trên WordPress về bản Snapshot trước khi sửa
 */
async function undoOptimizationRevision({ userId, revisionId }) {
  const rev = await storage.getByIdForUser(REVISION_COLLECTION, revisionId, userId);
  if (!rev) {
    throw new Error("Không tìm thấy bản lưu hoàn tác (Snapshot) hợp lệ.");
  }

  const wpMatch = await resolveWpConfigForSite(userId, rev.siteUrl || rev.pageUrl);
  if (!wpMatch.matched) {
    throw new Error("Không tìm thấy cấu hình kết nối WordPress để hoàn tác.");
  }

  await wpService.updatePostUniversal(
    wpMatch.config,
    rev.postId,
    {
      title: rev.before.title,
      content: rev.before.content,
      excerpt: rev.before.excerpt,
      seo: rev.before.seo,
      optimizedBy: "gsc_undo",
    },
    rev.postType || "post"
  );

  const restoredAt = new Date().toISOString();
  await storage.update(REVISION_COLLECTION, rev.id, { restoredAt });

  return {
    success: true,
    revisionId: rev.id,
    pageUrl: rev.pageUrl,
    postId: rev.postId,
    restoredAt,
  };
}

module.exports = {
  resolveWpConfigForSite,
  buildActionRadar,
  inspectPageForOptimizer,
  generatePostOptimization,
  applyOptimizationToWp,
  getPageRevisions,
  undoOptimizationRevision,
};

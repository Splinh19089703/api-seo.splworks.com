/**
 * Content Validator Service (v2.0 — GEO / AI Search 2027 + Anti-AI Footprint)
 * Kiểm tra chất lượng bài viết toàn diện trước khi đăng & khi tối ưu bài viết:
 *  - Độ dài, cấu trúc Heading (không nhảy cấp H2→H4, 0 thẻ H1 thừa trong thân bài)
 *  - GEO Direct Answer (đoạn trả lời trực tiếp 40–60 từ ngay sau H2 cho AI Overviews / ChatGPT / Perplexity)
 *  - Anti-AI Footprint (từ sáo rỗng AI, tiêu đề rập khuôn "Kết luận", lạm dụng gạch dài "—", bold spam)
 *  - Kiểm tra ảnh, liên kết nội bộ, liên kết thương mại thiếu rel="sponsored" và kiểm tra link ngoài HTTP 200
 */

const rawAxios = require("axios");
const {
  assertSafeExternalUrl,
  safeHttpAgent,
  safeHttpsAgent,
} = require("../utils/ssrf-guard");

const safeAxios = (rawAxios.default || rawAxios).create({
  httpAgent: safeHttpAgent,
  httpsAgent: safeHttpsAgent,
});

const COMMERCIAL_LINK_PATTERNS = [
  /shopee\.vn/i,
  /lazada\.vn/i,
  /tiki\.vn/i,
  /tiktok\.com\/@/i,
  /amzn\.to/i,
  /amazon\./i,
  /accesstrade/i,
  /masoffer/i,
  /[?&](aff|affiliate|ref|utm_affiliate|click_id)=/i,
];

const ANTI_AI_CLICHES = [
  "trong bối cảnh",
  "thời đại số",
  "kỷ nguyên số",
  "không thể phủ nhận",
  "bức tranh toàn cảnh",
  "chìa khóa vàng",
  "đánh dấu bước ngoặt",
  "nâng tầm trải nghiệm",
  "mang đến trải nghiệm vượt trội",
  "hãy cùng tìm hiểu",
  "dưới đây là bài viết",
  "hy vọng bài viết hữu ích",
  "bài viết này sẽ giúp bạn khám phá",
  "điều quan trọng cần lưu ý là",
];

/**
 * Validate HTML content quality (Synchronous core check)
 * @param {string} htmlContent - HTML content to validate
 * @param {string} title - Article title
 * @param {string} contentAngle - Content type/angle (guide, list, review, etc.)
 * @param {object} options - Additional options ({ keyword, siteDomain })
 * @returns {object}
 */
function validateArticle(htmlContent = "", title = "", contentAngle = "guide", options = {}) {
  const safeHtml = String(htmlContent || "");
  const safeTitle = String(title || "");
  const issues = [];   // Lỗi nghiêm trọng — phải fix
  const warnings = []; // Cảnh báo — nên fix
  let score = 100;

  // Clean HTML tags for word counting
  const cleanText = safeHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const wordCount = cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0;
  const keyword = options.keyword || "";
  const siteDomain = String(options.siteDomain || "")
    .replace(/^https?:\/\//i, "")
    .replace(/^sc-domain:/i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

  // ============================================================
  // 0. KIỂM TRA PLACEHOLDER LỖI & PROMPT INJECTION ẨN (CAM-024)
  // ============================================================
  const errorPlaceholders = [
    /\[Lỗi tạo nội dung/i,
    /\[Lỗi tạo/i,
    /Nội dung đang được cập nhật/i,
    /\[INTERNAL_LINK[^\]]*\]/i,
    /\[IMG[^\]]*\]/i,
    /\[TODO[^\]]*\]/i,
  ];
  const foundPlaceholders = errorPlaceholders.filter((rx) => rx.test(safeHtml));
  if (foundPlaceholders.length > 0) {
    issues.push(
      `Bài chứa ${foundPlaceholders.length} placeholder lỗi chưa được xử lý (ví dụ: [Lỗi tạo nội dung], [INTERNAL_LINK...])`
    );
    score -= 25;
  }

  // Phát hiện chữ ẩn / hidden text (Vùng cấm CAM-024)
  if (/style=["'][^"']*(display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0)/i.test(safeHtml)) {
    issues.push("Phát hiện khối văn bản ẩn (display:none / font-size:0) — vi phạm chính sách Spam của Google (CAM-024)");
    score -= 20;
  }

  // ============================================================
  // 1. KIỂM TRA ĐỘ DÀI
  // ============================================================
  const wordLimits = {
    basic:      [1200, 2200],
    advanced:   [2000, 4200],
    guide:      [1500, 3500],
    list:       [1500, 3000],
    comparison: [1500, 3000],
    review:     [1200, 2500],
    definition: [800,  1600],
    casestudy:  [1500, 3000],
    warning:    [1000, 2200],
    cost:       [1200, 2500],
  };
  const [minWords, maxWords] = wordLimits[contentAngle] || [1200, 3000];

  if (wordCount < minWords) {
    issues.push(`Bài quá ngắn: ${wordCount} chữ (tối thiểu ${minWords})`);
    score -= 20;
  } else if (wordCount > maxWords * 1.35) {
    warnings.push(`Bài hơi dài: ${wordCount} chữ (khuyến nghị khoảng ${maxWords} chữ)`);
    score -= 4;
  }

  // ============================================================
  // 2. KIỂM TRA CẤU TRÚC HEADING & THỨ BẬC (H1 / H2 / H3 / H4)
  // ============================================================
  const h1Count = (safeHtml.match(/<h1[\s>]/gi) || []).length;
  const h2Count = (safeHtml.match(/<h2[\s>]/gi) || []).length;
  const h3Count = (safeHtml.match(/<h3[\s>]/gi) || []).length;

  if (h2Count < 3) {
    issues.push(`Thiếu heading H2: chỉ có ${h2Count} (cần ít nhất 3 mục H2)`);
    score -= 15;
  } else if (h2Count < 4 && wordCount > 2000) {
    warnings.push(`Ít heading H2: ${h2Count} cho bài ${wordCount} chữ (nên có 4–7 mục H2)`);
    score -= 4;
  }

  if (h1Count > 0) {
    warnings.push(`Có ${h1Count} thẻ H1 trong thân bài — H1 chỉ nên dành duy nhất cho tiêu đề bài viết`);
    score -= 5;
  }

  // Kiểm tra nhảy cấp Heading (VD: H2 nhảy thẳng xuống H4 bỏ qua H3)
  const headingMatches = [...safeHtml.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)];
  let headingOrderOk = true;
  let prevLevel = 1;
  let hasMechanicalConclusionH2 = false;

  for (const hm of headingMatches) {
    const level = parseInt(hm[1], 10);
    const headingText = hm[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (level - prevLevel > 1 && prevLevel >= 2) {
      headingOrderOk = false;
    }
    if (level === 2 && /^(kết luận|tóm lại|lời kết|tổng kết)$/i.test(headingText)) {
      hasMechanicalConclusionH2 = true;
    }
    prevLevel = level;
  }

  if (!headingOrderOk) {
    warnings.push("Thứ bậc Heading bị nhảy cấp (ví dụ H2 xuống thẳng H4 bỏ qua H3) — giảm điểm cấu trúc ngữ nghĩa");
    score -= 4;
  }

  if (hasMechanicalConclusionH2) {
    warnings.push("Dùng tiêu đề H2 rập khuôn 'Kết luận / Tóm lại' kiểu AI — nên đổi thành tiêu đề hành động cụ thể theo chủ đề");
    score -= 3;
  }

  // ============================================================
  // 3. KIỂM TRA GEO DIRECT ANSWER (Đoạn trả lời 40–60 từ dưới H2)
  // ============================================================
  const h2Blocks = [...safeHtml.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/gi)];
  let geoDirectAnswerCount = 0;
  for (const blk of h2Blocks) {
    const h2Title = blk[1].replace(/<[^>]+>/g, "").trim();
    if (/câu hỏi thường gặp|faq/i.test(h2Title)) continue;
    const firstParaText = blk[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const paraWords = firstParaText ? firstParaText.split(/\s+/).filter(Boolean).length : 0;
    // Đoạn trả lời trực tiếp chuẩn GEO / Featured Snippet: súc tích 28–75 từ (lý tưởng 40–60 từ)
    if (paraWords >= 28 && paraWords <= 75) {
      geoDirectAnswerCount += 1;
    }
  }
  const nonFaqH2Count = Math.max(1, h2Count);
  const geoCoveragePct = h2Count > 0 ? Math.min(100, Math.round((geoDirectAnswerCount / nonFaqH2Count) * 100)) : 0;

  if (h2Count >= 3 && geoDirectAnswerCount === 0) {
    warnings.push(
      "Chưa có đoạn trả lời trực tiếp ngắn gọn (40–60 từ) ngay dưới H2 — nên mở đầu các mục H2 bằng câu trả lời đi thẳng vào trọng tâm để dễ lên AI Overviews & trích dẫn ChatGPT/Perplexity"
    );
    score -= 5;
  }

  // ============================================================
  // 4. KIỂM TRA KEYWORD ON-PAGE
  // ============================================================
  if (keyword && keyword.length > 2) {
    const kwLower = keyword.toLowerCase();
    if (safeTitle && !safeTitle.toLowerCase().includes(kwLower)) {
      warnings.push(`Từ khóa "${keyword}" chưa xuất hiện nguyên cụm trong tiêu đề bài`);
      score -= 5;
    }
    const first100 = cleanText.split(/\s+/).slice(0, 100).join(" ").toLowerCase();
    if (!first100.includes(kwLower)) {
      warnings.push(`Từ khóa "${keyword}" chưa xuất hiện trong 100 từ đầu tiên`);
      score -= 6;
    }
  }

  // ============================================================
  // 5. KIỂM TRA DẤU VẾT AI (ANTI-AI FOOTPRINT) & TỪ SÁO RỖNG
  // ============================================================
  const bannedSpamWords = [
    "thiên đường", "tuyệt vời không thể tả", "check-in sống ảo",
    "đẹp đến mê hồn", "click ngay", "mua ngay hôm nay",
    "giảm giá sốc", "siêu rẻ", "free 100%", "đảm bảo 100%",
    "cỗ máy kiếm tiền tự động", "bứt phá thần tốc vô đối",
  ];

  const textLower = cleanText.toLowerCase();
  const foundBanned = bannedSpamWords.filter((w) => textLower.includes(w));
  if (foundBanned.length > 0) {
    warnings.push(`Có từ quảng cáo sáo rỗng/spam: ${foundBanned.join(", ")}`);
    score -= Math.min(foundBanned.length * 3, 12);
  }

  const antiAiFootprints = [];
  for (const phrase of ANTI_AI_CLICHES) {
    if (textLower.includes(phrase)) {
      antiAiFootprints.push(phrase);
    }
  }
  const emDashCount = (cleanText.match(/—/g) || []).length;
  if (emDashCount > 3) {
    antiAiFootprints.push(`dấu gạch dài "—" (${emDashCount} lần, nên ≤ 3)`);
  }

  if (antiAiFootprints.length >= 2) {
    warnings.push(`Phát hiện dấu vết văn mẫu AI: ${antiAiFootprints.slice(0, 5).join(", ")}`);
    score -= Math.min(antiAiFootprints.length * 2, 10);
  }

  // ============================================================
  // 6. KIỂM TRA ẢNH
  // ============================================================
  const imgCount = (safeHtml.match(/<img[\s>]/gi) || []).length;
  const imgsWithoutAlt = (safeHtml.match(/<img(?![^>]*alt=["'][^"']+["'])[^>]*>/gi) || []).length;

  if (imgCount < 1 && wordCount > 1000) {
    warnings.push("Chưa có ảnh minh họa nào trong bài — nên có ít nhất 1–2 ảnh thực tế");
    score -= 8;
  }

  if (imgsWithoutAlt > 0) {
    warnings.push(`${imgsWithoutAlt} ảnh thiếu thuộc tính alt mô tả — ảnh hưởng SEO hình ảnh & khả năng tiếp cận`);
    score -= 4;
  }

  // ============================================================
  // 7. KIỂM TRA TIÊU ĐỀ & ĐOẠN MỞ BÀI TRƯỚC H2
  // ============================================================
  if (safeTitle.length > 0 && safeTitle.length < 30) {
    warnings.push(`Tiêu đề hơi ngắn: ${safeTitle.length} ký tự (khuyến nghị 35–62 ký tự, ≤ 580px)`);
    score -= 4;
  } else if (safeTitle.length > 65) {
    warnings.push(`Tiêu đề hơi dài: ${safeTitle.length} ký tự (dễ bị cắt trên SERP, khuyến nghị ≤ 62 ký tự)`);
    score -= 3;
  }

  const h2FirstIdx = safeHtml.search(/<h2[\s>]/i);
  const beforeH2 = h2FirstIdx > 0 ? safeHtml.substring(0, h2FirstIdx) : "";
  const introParas = beforeH2.match(/<p[^>]*>[\s\S]*?<\/p>/gi) || [];
  const introTextLength = introParas
    .map((p) => p.replace(/<[^>]+>/g, "").trim())
    .join(" ").length;

  if (h2FirstIdx > 0 && introParas.length === 0) {
    issues.push("Thiếu phần mở bài trước H2 đầu tiên — cần đoạn dẫn chứa từ khóa và trả lời thẳng nhu cầu tìm kiếm");
    score -= 12;
  } else if (introTextLength < 100 && introParas.length > 0) {
    warnings.push("Phần mở bài hơi ngắn (<100 ký tự) — nên có 150–300 ký tự để giữ chân người đọc");
    score -= 4;
  }

  // ============================================================
  // 8. KIỂM TRA ĐỘ DÀI ĐOẠN VĂN (MOBILE READABILITY)
  // ============================================================
  const paragraphs = safeHtml.match(/<p[^>]*>([\s\S]*?)<\/p>/gi) || [];
  const longParas = [];
  paragraphs.forEach((para, i) => {
    const paraText = para.replace(/<[^>]+>/g, "");
    const paraWords = paraText.split(/\s+/).filter(Boolean).length;
    if (paraWords > 115) {
      longParas.push(i + 1);
    }
  });

  if (longParas.length > 0) {
    warnings.push(
      `Đoạn ${longParas.slice(0, 3).join(", ")} dài trên 115 từ — nên tách đoạn ngắn 3–4 câu cho dễ đọc trên điện thoại`
    );
    score -= 3;
  }

  // ============================================================
  // 9. KIỂM TRA INTERNAL LINKS, EXTERNAL LINKS & REL="SPONSORED"
  // ============================================================
  const anchorTags = [...safeHtml.matchAll(/<a\b([^>]*)>/gi)];
  let internalLinkCount = 0;
  let externalLinkCount = 0;
  let missingSponsoredCount = 0;

  for (const aMatch of anchorTags) {
    const attrs = aMatch[1] || "";
    const hrefMatch = attrs.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const href = hrefMatch[1].trim();
    if (!href || href.startsWith("javascript:") || href.startsWith("mailto:") || href.startsWith("tel:")) {
      continue;
    }

    const isRelative = href.startsWith("/") || href.startsWith("#") || !/^https?:\/\//i.test(href);
    const isSameDomain =
      !isRelative &&
      siteDomain &&
      href.toLowerCase().includes(siteDomain);

    if (isRelative || isSameDomain) {
      if (!href.startsWith("#")) internalLinkCount += 1;
    } else {
      externalLinkCount += 1;
      const isCommercial = COMMERCIAL_LINK_PATTERNS.some((rx) => rx.test(href));
      if (isCommercial) {
        const relMatch = attrs.match(/rel=["']([^"']+)["']/i);
        const relVal = (relMatch?.[1] || "").toLowerCase();
        if (!relVal.includes("sponsored") && !relVal.includes("nofollow")) {
          missingSponsoredCount += 1;
        }
      }
    }
  }

  if (internalLinkCount < 1 && wordCount > 1000) {
    warnings.push("Chưa có liên kết nội bộ (Internal Link) — nên trỏ ít nhất 2–3 link sang bài liên quan cùng cụm chủ đề");
    score -= 5;
  }

  if (missingSponsoredCount > 0) {
    warnings.push(
      `Có ${missingSponsoredCount} link thương mại/affiliate chưa gắn rel="sponsored" hoặc rel="nofollow" (Checklist Viết & Tối ưu bài)`
    );
    score -= 4;
  }

  // ============================================================
  // 10. KIỂM TRA DANH SÁCH & MẬT ĐỘ IN ĐẬM
  // ============================================================
  const listCount = (safeHtml.match(/<(ul|ol)[\s>]/gi) || []).length;
  const strongCount = (safeHtml.match(/<strong[\s>]/gi) || []).length;
  const blockquoteCount = (safeHtml.match(/<blockquote[\s>]/gi) || []).length;

  if (listCount < 1 && wordCount > 1500) {
    warnings.push("Chưa có danh sách <ul>/<ol> — nên bổ sung danh sách các bước hoặc tiêu chí để dễ quét nhanh");
    score -= 3;
  }

  const maxRecommendedStrong = Math.max(14, h2Count * 3);
  if (strongCount > maxRecommendedStrong) {
    warnings.push(
      `In đậm hơi dày (${strongCount} thẻ <strong>) — chỉ nên in đậm ≤ 1 cụm quan trọng mỗi đoạn để tránh dấu vết AI`
    );
    score -= 3;
  }

  // ============================================================
  // KẾT QUẢ
  // ============================================================
  score = Math.max(0, Math.min(100, score));
  const passed = issues.length === 0 && score >= 75;

  return {
    passed,
    score,
    wordCount,
    h2Count,
    h3Count,
    imgCount,
    internalLinks: internalLinkCount,
    externalLinks: externalLinkCount,
    geoDirectAnswerCount,
    geoCoveragePct,
    antiAiFootprints,
    headingOrderOk,
    missingSponsoredCount,
    listCount,
    strongCount,
    blockquoteCount,
    issues,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Kiểm tra sống / chết (HTTP 200 vs 404/5xx) của các link ngoài trong bài viết (Chống SSRF)
 * @param {string} htmlContent
 * @param {object} opts - { siteDomain, maxLinks }
 */
async function verifyExternalLinks(htmlContent = "", opts = {}) {
  const maxLinks = opts.maxLinks || 10;
  const siteDomain = String(opts.siteDomain || "")
    .replace(/^https?:\/\//i, "")
    .replace(/^sc-domain:/i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

  const matches = [...String(htmlContent || "").matchAll(/<a\b[^>]*href=["'](https?:\/\/[^"'\s#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  const uniqueLinks = [];
  const seen = new Set();

  for (const m of matches) {
    const url = m[1].trim();
    if (siteDomain && url.toLowerCase().includes(siteDomain)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    uniqueLinks.push({
      url,
      anchorText: m[2].replace(/<[^>]+>/g, "").trim().slice(0, 80),
    });
    if (uniqueLinks.length >= maxLinks) break;
  }

  const results = await Promise.all(
    uniqueLinks.map(async (item) => {
      try {
        const safeUrl = await assertSafeExternalUrl(item.url);
        const resp = await safeAxios.get(safeUrl, {
          timeout: 7000,
          maxRedirects: 3,
          validateStatus: () => true,
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; SPLSEO-LinkChecker/2.0)",
          },
        });
        const ok = resp.status >= 200 && resp.status < 400;
        return { ...item, status: resp.status, ok };
      } catch (err) {
        return { ...item, status: 0, ok: false, error: err.message };
      }
    })
  );

  return {
    checked: results.length,
    broken: results.filter((r) => !r.ok),
    healthy: results.filter((r) => r.ok),
    all: results,
  };
}

/**
 * Format validation result as text report
 */
function formatReport(result) {
  const lines = [];
  lines.push("══════════════════════════════════════════");
  lines.push("  KIỂM TRA CHẤT LƯỢNG BÀI VIẾT (GEO + ANTI-AI)");
  lines.push("══════════════════════════════════════════");
  lines.push(`  Điểm số          : ${result.score}/100`);
  lines.push(`  Kết quả          : ${result.passed ? "✅ ĐẠT" : "❌ CHƯA ĐẠT"}`);
  lines.push(`  Số chữ           : ${result.wordCount}`);
  lines.push(`  Heading H2       : ${result.h2Count}`);
  lines.push(`  GEO Direct Answer: ${result.geoDirectAnswerCount || 0}/${result.h2Count} mục H2 (${result.geoCoveragePct || 0}%)`);
  lines.push(`  Ảnh              : ${result.imgCount}`);
  lines.push(`  Internal Links   : ${result.internalLinks}`);
  lines.push(`  External Links   : ${result.externalLinks || 0}`);

  if (result.issues.length > 0) {
    lines.push("\n  ❌ LỖI CẦN FIX:");
    result.issues.forEach((issue) => lines.push(`     • ${issue}`));
  }

  if (result.warnings.length > 0) {
    lines.push("\n  ⚠️  CẢNH BÁO:");
    result.warnings.forEach((warning) => lines.push(`     • ${warning}`));
  }

  lines.push("══════════════════════════════════════════");
  return lines.join("\n");
}

module.exports = { validateArticle, verifyExternalLinks, formatReport };

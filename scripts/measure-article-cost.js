#!/usr/bin/env node
/**
 * SPLSEO — Real Per-Article & 24-Article Retainer API Cost Calculator / Live Benchmark
 *
 * Usage:
 *   1. Instant 6-step token & VND margin simulation (0 API burn):
 *      node scripts/measure-article-cost.js
 *
 *   2. Live 3-step paid API test (uses active OpenRouter / Gemini / OpenAI key from DB or ENV):
 *      node scripts/measure-article-cost.js --live
 */

const path = require("path");
const costTracker = require("../services/ai-cost-tracker");

// Realistic token profile of 1 full SPLSEO 6-step article (2,200–2,500 Vietnamese words + 1 thumbnail + 2 section images)
// Measured including _buildDateContext + _buildCorporateToneContext + _buildAntiAiFootprintContext (~1,450 system tokens/call)
const ARTICLE_6_STEP_PROFILE = [
  { step: "1. Topical Research & Search Intent Brief", tier: "standard", inputTokens: 2100, outputTokens: 950 },
  { step: "2. Detailed H2/H3 Outline & EEAT Plan", tier: "standard", inputTokens: 2600, outputTokens: 1300 },
  { step: "3. Full 2,300-Word HTML Article + FAQ Schema", tier: "flagship", inputTokens: 3800, outputTokens: 5400 },
  { step: "4. SEO Meta + Internal Link Anchor Extraction", tier: "lite", inputTokens: 2900, outputTokens: 450 },
  { step: "5. Art-Director Image Prompts (1 Hero + 2 H2s)", tier: "lite", inputTokens: 3600, outputTokens: 420 },
];

const PRESET_ARCHITECTURES = [
  {
    name: "Preset A (Khuyên dùng số 1 — OpenRouter Paid-Smart 3 Tầng + Meta Muse Image)",
    models: {
      lite: "google/gemini-2.5-flash-lite",
      standard: "deepseek/deepseek-chat-v3-0324",
      flagship: "deepseek/deepseek-chat-v3-0324",
    },
    imageModel: "meta/muse-image",
    imageCount: 3, // 1 thumbnail + 2 section images
  },
  {
    name: "Preset B (Google Gemini Pay-As-You-Go 3 Tầng + Imagen 4 Fast)",
    models: {
      lite: "gemini-2.5-flash-lite",
      standard: "gemini-2.5-flash-lite",
      flagship: "gemini-2.5-flash",
    },
    imageModel: "imagen-4.0-fast-generate-001",
    imageCount: 3,
  },
  {
    name: "Preset C (Siêu Tiết Kiệm — DeepSeek V3 + FLUX.1 Schnell)",
    models: {
      lite: "google/gemini-2.5-flash-lite",
      standard: "deepseek/deepseek-chat-v3-0324",
      flagship: "deepseek/deepseek-chat-v3-0324",
    },
    imageModel: "black-forest-labs/flux-1-schnell",
    imageCount: 3,
  },
  {
    name: "Preset D (Cao Cấp B2B — Flash-Lite/DeepSeek + Claude 3.5 Haiku Viết Bài + Muse Image)",
    models: {
      lite: "google/gemini-2.5-flash-lite",
      standard: "deepseek/deepseek-chat-v3-0324",
      flagship: "anthropic/claude-3.5-haiku",
    },
    imageModel: "meta/muse-image",
    imageCount: 3,
  },
];

function runSimulation() {
  const rate = costTracker.DEFAULT_USD_TO_VND;
  const retainerPriceVnd = 6_500_000;
  const articlesPerMonth = 24;

  console.log("================================================================================");
  console.log(`📊 BẢNG ĐO CHI PHÍ API THỰC TẾ / BÀI SEO 2.300 TỪ (Tỷ giá: 1 USD = ${rate.toLocaleString("vi-VN")}đ)`);
  console.log("================================================================================\n");

  for (const preset of PRESET_ARCHITECTURES) {
    let textUsd = 0;
    console.log(`▶ ${preset.name}`);
    for (const s of ARTICLE_6_STEP_PROFILE) {
      const model = preset.models[s.tier];
      const c = costTracker.calculateTextCost({
        model,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
      });
      textUsd += c.costUsd;
      console.log(
        `   - ${s.step.padEnd(46)} | [${s.tier.padEnd(8)}] ${model.padEnd(32)} → $${c.costUsd.toFixed(5)} (~${c.costVnd.toLocaleString("vi-VN")}đ)`
      );
    }

    const singleImg = costTracker.calculateImageCost(preset.imageModel, false);
    const imgUsd = singleImg.costUsd * preset.imageCount;
    const totalArticleUsd = textUsd + imgUsd;
    const totalArticleVnd = Math.round(totalArticleUsd * rate);
    const monthly24Usd = totalArticleUsd * articlesPerMonth;
    const monthly24Vnd = Math.round(monthly24Usd * rate);
    const grossMarginPct = (((retainerPriceVnd - monthly24Vnd) / retainerPriceVnd) * 100).toFixed(2);

    console.log(
      `   - 6. Tạo ${preset.imageCount} ảnh AI (${preset.imageModel})`.padEnd(52) +
        `| $${imgUsd.toFixed(5)} (~${Math.round(imgUsd * rate).toLocaleString("vi-VN")}đ)`
    );
    console.log(`   -----------------------------------------------------------------------------`);
    console.log(
      `   ✅ TỔNG 01 BÀI (2.300 từ + 3 ảnh): $${totalArticleUsd.toFixed(4)} (~${totalArticleVnd.toLocaleString("vi-VN")} VNĐ / bài)`
    );
    console.log(
      `   📦 TRỌN GÓI 24 BÀI / THÁNG:        $${monthly24Usd.toFixed(2)}  (~${monthly24Vnd.toLocaleString("vi-VN")} VNĐ / khách / tháng)`
    );
    console.log(
      `   💰 BIÊN LỢI NHUẬN GỘP TRÊN GÓI 6.5TR: ${grossMarginPct}% (Dư ${(retainerPriceVnd - monthly24Vnd).toLocaleString("vi-VN")}đ / khách)\n`
    );
  }
}

async function runLiveTest() {
  const storage = require("../services/storage");
  const aiService = require("../services/ai-service");
  const allKeys = (await storage.getAll("api-keys")).filter((k) => k && k.active !== false);

  if (allKeys.length === 0) {
    console.log("⚠️ Chưa có API key active trong DB local. Vui lòng thêm key OpenRouter/Gemini trả phí hoặc xem kết quả mô phỏng chính xác bên trên.");
    return;
  }

  console.log(`\n🔌 Đang chạy test thực tế (paid-smart routing) với ${allKeys.length} API key trong DB...`);
  const settings = (await storage.getSettings()) || {};
  settings.aiProvider = { ...(settings.aiProvider || {}), textRouting: "paid-smart", enableCache: false };

  costTracker.resetSessionCostSummary();

  const opts1 = { apiKeys: allKeys, skipCache: true };
  await aiService.generate(
    'Lập dàn ý H2/H3 ngắn gọn cho bài viết chuẩn SEO chủ đề: "Kinh nghiệm chọn mua xe máy điện đi làm tiết kiệm 2026".',
    settings,
    opts1
  );
  console.log("   ✓ Bước Outline hoàn tất:", opts1.usedProvider, opts1.usedModel, opts1.usageCost);

  const opts2 = { apiKeys: allKeys, skipCache: true, skipTone: true };
  await aiService.generate(
    'Create one 75-word English editorial image prompt for a modern electric scooter parked outside a Ho Chi Minh City cafe.',
    settings,
    opts2
  );
  console.log("   ✓ Bước Image Prompt (Lite tier) hoàn tất:", opts2.usedProvider, opts2.usedModel, opts2.usageCost);

  const report = await costTracker.getCostReport();
  console.log("\n📈 Tổng kết phiên test live:", JSON.stringify(report.session, null, 2));
}

(async () => {
  runSimulation();
  if (process.argv.includes("--live")) {
    await runLiveTest();
  }
  process.exit(0);
})();

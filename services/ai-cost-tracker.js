/**
 * AI Cost Tracker & Tiered Model Router Helper for SPLSEO
 *
 * Designed for SPLWorks Retainer & White-label operations:
 * 1. Classifies pipeline prompts into 3 cost tiers (`lite`, `standard`, `flagship`)
 *    so 80% of helper tokens (outline, clustering, meta, image prompts) run on ultra-cheap models
 *    while long-form E-E-A-T articles run on strong paid workhorses.
 * 2. Computes exact USD & VND costs from provider token `usage` payloads (with UTF-8 fallback estimation for SSE streams).
 * 3. Persists monthly rolling cost telemetry in `storage` (`ai-cost-metrics`) for margin monitoring.
 */

const storage = require("./storage");

const DEFAULT_USD_TO_VND = Number(process.env.USD_TO_VND) || 25500;

/**
 * Per-1M token pricing in USD (Input / Output) — Paid API tiers
 */
const TEXT_MODEL_PRICING_PER_1M = {
  // Google Gemini Paid (AI Studio Pay-as-you-go)
  "gemini-2.5-flash-lite": { in: 0.10, out: 0.40 },
  "gemini-2.0-flash-lite": { in: 0.075, out: 0.30 },
  "gemini-2.5-flash": { in: 0.30, out: 2.50 },
  "gemini-2.5-pro": { in: 1.25, out: 10.00 },

  // OpenRouter Paid Models
  "google/gemini-2.5-flash-lite": { in: 0.10, out: 0.40 },
  "google/gemini-2.5-flash": { in: 0.30, out: 2.50 },
  "deepseek/deepseek-chat-v3-0324": { in: 0.14, out: 0.28 },
  "deepseek/deepseek-chat": { in: 0.14, out: 0.28 },
  "openai/gpt-4o-mini": { in: 0.15, out: 0.60 },
  "openai/gpt-4o": { in: 2.50, out: 10.00 },
  "anthropic/claude-3.5-haiku": { in: 0.80, out: 4.00 },
  "anthropic/claude-sonnet-4": { in: 3.00, out: 15.00 },

  // Direct OpenAI
  "gpt-4o-mini": { in: 0.15, out: 0.60 },
  "gpt-4.1-mini": { in: 0.40, out: 1.60 },
  "gpt-4.1-nano": { in: 0.10, out: 0.40 },
  "gpt-4o": { in: 2.50, out: 10.00 },

  // Free / Self-hosted router tiers
  "google/gemini-2.5-flash-preview:free": { in: 0, out: 0 },
  "spl": { in: 0, out: 0 },
};

/**
 * Per-image generation pricing in USD
 */
const IMAGE_MODEL_PRICING = {
  "gemini-2.5-flash-image": 0.039,
  "gemini-3.1-flash-image-preview": 0.039,
  "imagen-4.0-fast-generate-001": 0.02,
  "meta/muse-image": 0.01,
  "black-forest-labs/flux-1-schnell": 0.003,
  "gpt-image-1-mini": 0.011,
  "gpt-image-1": 0.04,
  "dall-e-3": 0.08,
  "google-search": 0,
};

/**
 * Default tiered model map per provider for `paid-smart` routing
 */
const TIERED_PAID_MODELS = {
  openrouter: {
    lite: "google/gemini-2.5-flash-lite",
    standard: "deepseek/deepseek-chat-v3-0324",
    flagship: "google/gemini-2.5-flash",
  },
  gemini: {
    lite: "gemini-2.5-flash-lite",
    standard: "gemini-2.5-flash-lite",
    flagship: "gemini-2.5-flash",
  },
  openai: {
    lite: "gpt-4o-mini",
    standard: "gpt-4o-mini",
    flagship: "gpt-4o-mini",
  },
  omnirouter: {
    lite: "spl",
    standard: "spl",
    flagship: "spl",
  },
};

/**
 * Auto-classify a prompt/request into `lite`, `standard`, or `flagship` tier
 * without requiring legacy route callers to change their function signatures.
 */
function classifyPromptTier(rawPrompt = "", options = {}) {
  if (options.taskTier && ["lite", "standard", "flagship"].includes(options.taskTier)) {
    return options.taskTier;
  }

  const head = String(rawPrompt || "").substring(0, 900).toLowerCase();

  // 1. Lite tier: Image prompt art director, short meta, keyword grouping JSON, internal link suggestions
  if (
    options.skipTone === true ||
    /editorial art director|image prompt|meta description|rankmath|yoast|internal link|gợi ý liên kết|gom cụm|cluster|json array/i.test(head)
  ) {
    return "lite";
  }

  // 2. Flagship tier: Full long-form SEO article body generation or deep content rewrite (>1500 words)
  if (
    /viết bài|bài viết hoàn chỉnh|1800|2000|2500|3000|html hoàn chỉnh|full article|chuyên sâu/i.test(head) &&
    !/dàn ý|outline|kế hoạch từ khóa/i.test(head)
  ) {
    return "flagship";
  }

  // 3. Standard tier: Research, Outline (H2/H3), Topical Map, Product Description, SEO Audit analysis
  return "standard";
}

/**
 * Resolve the optimal model for a provider given settings and task tier.
 */
function resolveTieredTextModel(provider, settings = {}, taskTier = "standard") {
  const aiCfg = settings?.aiProvider || {};
  const providerCfg = aiCfg[provider] || {};
  const routing = aiCfg.textRouting || "auto-free";

  // Explicit per-tier overrides in settings.aiProvider[provider] (e.g. liteModel, standardModel, flagshipModel)
  if (taskTier === "lite" && providerCfg.liteModel) return providerCfg.liteModel;
  if (taskTier === "standard" && providerCfg.standardModel) return providerCfg.standardModel;
  if (taskTier === "flagship" && providerCfg.flagshipModel) return providerCfg.flagshipModel;

  // When running in `paid-smart` mode (or `tieredRouting: true`), automatically route by taskTier
  const useTiered = routing === "paid-smart" || aiCfg.tieredRouting === true;
  if (useTiered && TIERED_PAID_MODELS[provider]) {
    const tierDefault = TIERED_PAID_MODELS[provider][taskTier];
    // Respect custom flagship textModel if admin explicitly set a paid (non-free) model
    if (
      taskTier === "flagship" &&
      providerCfg.textModel &&
      !String(providerCfg.textModel).endsWith(":free")
    ) {
      return providerCfg.textModel;
    }
    return tierDefault;
  }

  return null;
}

/**
 * Estimate token count for Vietnamese/English text when streaming response omits usage block.
 * Vietnamese UTF-8 + HTML averages ~3.3 characters per token across Gemini/tiktoken.
 */
function estimateTokens(text = "") {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 3.3));
}

/**
 * Look up pricing per 1M tokens for a given model name.
 */
function getTextModelRates(model = "") {
  const key = String(model || "").trim().toLowerCase();
  if (!key || key.endsWith(":free")) return { in: 0, out: 0 };
  if (TEXT_MODEL_PRICING_PER_1M[key]) return TEXT_MODEL_PRICING_PER_1M[key];

  // Fuzzy match for versioned suffixes (e.g. gemini-2.5-flash-001, deepseek-chat-v3...)
  if (key.includes("flash-lite")) return { in: 0.10, out: 0.40 };
  if (key.includes("gemini-2.5-flash")) return { in: 0.30, out: 2.50 };
  if (key.includes("gemini-2.5-pro")) return { in: 1.25, out: 10.00 };
  if (key.includes("deepseek")) return { in: 0.14, out: 0.28 };
  if (key.includes("gpt-4o-mini") || key.includes("gpt-4.1-nano")) return { in: 0.15, out: 0.60 };
  if (key.includes("gpt-4o")) return { in: 2.50, out: 10.00 };
  if (key.includes("haiku")) return { in: 0.80, out: 4.00 };
  if (key.includes("sonnet")) return { in: 3.00, out: 15.00 };

  return { in: 0.20, out: 0.80 }; // conservative paid default
}

/**
 * Calculate USD & VND cost for a single text call.
 */
function calculateTextCost({ model, inputTokens = 0, outputTokens = 0, nativeCostUsd = null }) {
  const rates = getTextModelRates(model);
  const usd =
    typeof nativeCostUsd === "number" && nativeCostUsd >= 0
      ? nativeCostUsd
      : (inputTokens / 1_000_000) * rates.in + (outputTokens / 1_000_000) * rates.out;

  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    costUsd: Number(usd.toFixed(6)),
    costVnd: Math.round(usd * DEFAULT_USD_TO_VND),
    ratesPer1M: rates,
  };
}

/**
 * Calculate USD & VND cost for a single image generation call.
 */
function calculateImageCost(model = "", isFreeKey = false) {
  if (isFreeKey) return { costUsd: 0, costVnd: 0 };
  const key = String(model || "").trim().toLowerCase();
  let usd = IMAGE_MODEL_PRICING[key];
  if (usd === undefined) {
    if (key.includes("muse")) usd = 0.01;
    else if (key.includes("flux")) usd = 0.003;
    else if (key.includes("imagen")) usd = 0.02;
    else if (key.includes("flash-image")) usd = 0.039;
    else if (key.includes("dall-e")) usd = 0.08;
    else if (key.includes("gpt-image")) usd = 0.02;
    else usd = 0;
  }
  return {
    costUsd: Number(usd.toFixed(6)),
    costVnd: Math.round(usd * DEFAULT_USD_TO_VND),
  };
}

// In-memory rolling accumulator + async SQLite persistence
const memorySummary = {
  since: new Date().toISOString(),
  usdToVndRate: DEFAULT_USD_TO_VND,
  totalTextCalls: 0,
  totalImageCalls: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCostUsd: 0,
  totalCostVnd: 0,
  byModel: {},
  byTier: { lite: { calls: 0, costUsd: 0, tokens: 0 }, standard: { calls: 0, costUsd: 0, tokens: 0 }, flagship: { calls: 0, costUsd: 0, tokens: 0 } },
  recentCalls: [],
};

function getMonthRecordId() {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `cost_summary_${ym}`;
}

async function persistCostDelta(entry) {
  try {
    const id = getMonthRecordId();
    let rec = null;
    try {
      rec = await storage.getById("ai-credits", id);
    } catch {}

    if (!rec) {
      rec = {
        id,
        userId: "system_cost_meter",
        month: id.replace("cost_summary_", ""),
        totalUsed: 0,
        breakdown: {
          totalTextCalls: 0,
          totalImageCalls: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalCostUsd: 0,
          totalCostVnd: 0,
          byModel: {},
        },
        lastUpdated: new Date().toISOString(),
      };
      await storage.create("ai-credits", rec);
    }

    const b = rec.breakdown || {};
    if (entry.kind === "text") {
      b.totalTextCalls = (b.totalTextCalls || 0) + 1;
      b.totalInputTokens = (b.totalInputTokens || 0) + (entry.inputTokens || 0);
      b.totalOutputTokens = (b.totalOutputTokens || 0) + (entry.outputTokens || 0);
    } else {
      b.totalImageCalls = (b.totalImageCalls || 0) + 1;
    }
    b.totalCostUsd = Number(((b.totalCostUsd || 0) + entry.costUsd).toFixed(6));
    b.totalCostVnd = Math.round(b.totalCostUsd * DEFAULT_USD_TO_VND);

    if (!b.byModel) b.byModel = {};
    const mKey = `${entry.provider}:${entry.model}`;
    if (!b.byModel[mKey]) {
      b.byModel[mKey] = { calls: 0, tokens: 0, costUsd: 0, costVnd: 0 };
    }
    b.byModel[mKey].calls += 1;
    b.byModel[mKey].tokens += (entry.inputTokens || 0) + (entry.outputTokens || 0);
    b.byModel[mKey].costUsd = Number((b.byModel[mKey].costUsd + entry.costUsd).toFixed(6));
    b.byModel[mKey].costVnd = Math.round(b.byModel[mKey].costUsd * DEFAULT_USD_TO_VND);

    await storage.update("ai-credits", id, {
      totalUsed: b.totalCostVnd,
      breakdown: b,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    // Non-blocking telemetry
  }
}

function recordTextUsage({ provider, model, taskTier = "standard", inputTokens, outputTokens, nativeCostUsd = null, estimated = false }) {
  const calc = calculateTextCost({ model, inputTokens, outputTokens, nativeCostUsd });
  const entry = {
    kind: "text",
    timestamp: new Date().toISOString(),
    provider,
    model,
    taskTier,
    estimated,
    ...calc,
  };

  memorySummary.totalTextCalls += 1;
  memorySummary.totalInputTokens += inputTokens;
  memorySummary.totalOutputTokens += outputTokens;
  memorySummary.totalCostUsd = Number((memorySummary.totalCostUsd + calc.costUsd).toFixed(6));
  memorySummary.totalCostVnd = Math.round(memorySummary.totalCostUsd * DEFAULT_USD_TO_VND);

  const mKey = `${provider}:${model}`;
  if (!memorySummary.byModel[mKey]) {
    memorySummary.byModel[mKey] = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, costVnd: 0 };
  }
  memorySummary.byModel[mKey].calls += 1;
  memorySummary.byModel[mKey].inputTokens += inputTokens;
  memorySummary.byModel[mKey].outputTokens += outputTokens;
  memorySummary.byModel[mKey].costUsd = Number((memorySummary.byModel[mKey].costUsd + calc.costUsd).toFixed(6));
  memorySummary.byModel[mKey].costVnd = Math.round(memorySummary.byModel[mKey].costUsd * DEFAULT_USD_TO_VND);

  if (memorySummary.byTier[taskTier]) {
    memorySummary.byTier[taskTier].calls += 1;
    memorySummary.byTier[taskTier].tokens += calc.totalTokens;
    memorySummary.byTier[taskTier].costUsd = Number((memorySummary.byTier[taskTier].costUsd + calc.costUsd).toFixed(6));
  }

  memorySummary.recentCalls.unshift(entry);
  if (memorySummary.recentCalls.length > 40) memorySummary.recentCalls.pop();

  persistCostDelta(entry).catch(() => {});
  return entry;
}

function recordImageUsage({ provider, model, imageType = "thumbnail", isFreeKey = false }) {
  const calc = calculateImageCost(model, isFreeKey);
  const entry = {
    kind: "image",
    timestamp: new Date().toISOString(),
    provider,
    model,
    imageType,
    ...calc,
  };

  memorySummary.totalImageCalls += 1;
  memorySummary.totalCostUsd = Number((memorySummary.totalCostUsd + calc.costUsd).toFixed(6));
  memorySummary.totalCostVnd = Math.round(memorySummary.totalCostUsd * DEFAULT_USD_TO_VND);

  const mKey = `${provider}:${model}`;
  if (!memorySummary.byModel[mKey]) {
    memorySummary.byModel[mKey] = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, costVnd: 0 };
  }
  memorySummary.byModel[mKey].calls += 1;
  memorySummary.byModel[mKey].costUsd = Number((memorySummary.byModel[mKey].costUsd + calc.costUsd).toFixed(6));
  memorySummary.byModel[mKey].costVnd = Math.round(memorySummary.byModel[mKey].costUsd * DEFAULT_USD_TO_VND);

  memorySummary.recentCalls.unshift(entry);
  if (memorySummary.recentCalls.length > 40) memorySummary.recentCalls.pop();

  persistCostDelta(entry).catch(() => {});
  return entry;
}

async function getCostReport() {
  let monthlyPersisted = null;
  try {
    const rec = await storage.getById("ai-credits", getMonthRecordId());
    if (rec && rec.breakdown) {
      monthlyPersisted = {
        month: rec.month,
        lastUpdated: rec.lastUpdated,
        ...rec.breakdown,
      };
    }
  } catch {}

  return {
    usdToVndRate: DEFAULT_USD_TO_VND,
    session: memorySummary,
    monthlyPersisted,
    recommendedPresets: {
      textRouting: "paid-smart",
      tieredModels: TIERED_PAID_MODELS,
    },
  };
}

function resetSessionCostSummary() {
  memorySummary.since = new Date().toISOString();
  memorySummary.totalTextCalls = 0;
  memorySummary.totalImageCalls = 0;
  memorySummary.totalInputTokens = 0;
  memorySummary.totalOutputTokens = 0;
  memorySummary.totalCostUsd = 0;
  memorySummary.totalCostVnd = 0;
  memorySummary.byModel = {};
  memorySummary.byTier = {
    lite: { calls: 0, costUsd: 0, tokens: 0 },
    standard: { calls: 0, costUsd: 0, tokens: 0 },
    flagship: { calls: 0, costUsd: 0, tokens: 0 },
  };
  memorySummary.recentCalls = [];
}

module.exports = {
  DEFAULT_USD_TO_VND,
  TEXT_MODEL_PRICING_PER_1M,
  IMAGE_MODEL_PRICING,
  TIERED_PAID_MODELS,
  classifyPromptTier,
  resolveTieredTextModel,
  estimateTokens,
  calculateTextCost,
  calculateImageCost,
  recordTextUsage,
  recordImageUsage,
  getCostReport,
  resetSessionCostSummary,
};

const axios = require("axios");
const imageStore = require('./image-store');
const crypto = require('crypto');
const storage = require('./storage');
const costTracker = require('./ai-cost-tracker');

class AiService {
  constructor() {
    this.providers = {};
    this.cooldowns = {};
    this.lastUsedKeyIndexes = {};

    // Tự động dọn dẹp cache hết hạn sau mỗi 10 phút
    setInterval(async () => {
      try {
        const expiredCount = await storage.clearExpiredCache();
        if (expiredCount > 0) {
          console.log(`[AI-Cache] Tự động dọn dẹp ${expiredCount} cache đã hết hạn.`);
        }
      } catch (err) {
        console.error("[AI-Cache] Lỗi tự động dọn dẹp cache:", err.message);
      }
    }, 10 * 60 * 1000);
  }

  /**
   * Build a date/time context block to prepend to all prompts.
   * This ensures AI always uses the current year (2026) in generated content,
   * instead of defaulting to its training cutoff year (2024).
   */
  _buildDateContext() {
    const now = new Date();
    const dateStr = now.toLocaleDateString("vi-VN", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    return `[BỐI CẢNH THỜI GIAN - BẮT BUỘC TUÂN THỦ]
• Hôm nay: ${dateStr}
• Năm hiện tại: ${year} | Tháng hiện tại: ${month}/${year}
• MỌI số liệu, thống kê, xu hướng, công cụ → phải thuộc năm ${year} hoặc gần nhất
• TUYỆT ĐỐI không viết "năm 2024" hay năm cũ hơn trừ khi đề cập sự kiện lịch sử
• Các con số thị trường, tỉ lệ, báo cáo → phải cập nhật đến ${year}
[/BỐI CẢNH]\n\n`;
  }

  /**
   * Build a corporate tone & language standard context block to prepend to prompts.
   * Enforces professional enterprise tone and strictly forbids street slang / colloquialisms.
   */
  _buildCorporateToneContext(prompt = "", options = {}) {
    if (options.skipTone) return "";
    // If prompt is purely an English instruction to generate image prompt, tone rule isn't needed
    if (/image prompt/i.test(prompt.substring(0, 100))) {
      return "";
    }

    return `[QUY CHUẨN VĂN PHONG DOANH NGHIỆP B2B - BẮT BUỘC TUÂN THỦ]
• TƯ THẾ & VĂN PHONG:
  - Cố vấn giải pháp công nghệ & chiến lược số cấp cao (Enterprise Consulting).
  - Ngôn từ chuẩn mực, trang trọng, khách quan, điềm tĩnh, lập luận dựa trên số liệu kỹ thuật, tiêu chuẩn ngành và giải pháp thực tế.
  - TUYỆT ĐỐI KHÔNG dùng văn phong kể chuyện đời thường, khẩu ngữ dân dã, giật tít câu view mạng xã hội hay lối viết cảm tính.

• ❌ DANH SÁCH TỪ NGỮ ĐỜI THƯỜNG / KHẨU NGỮ BỊ CẤM TUYỆT ĐỐI:
  - Cấm tiếng lóng / đường phố: "tốc độ bàn thờ", "cắt cổ", "chém giá", "dỏm", "ngậm đắng nuốt cay", "chậm như rùa", "giữ con tấm", "nói bừa", "bốc phét", "vớ vẩn", "toát mồ hôi hột", "rẻ giật mình"...
  - Cấm văn nói / cảm tính: "ngậm ngùi", "mất trắng", "thợ code", "không ai nghe máy", "chữ nhảy lộn xộn", "vỡ khung", "đỏ rực", "slide ảnh bay lượn", "cài cắm mã độc ngầm", "kê giá phát sinh", "bóc tách chi phí", "móc hầu bao", "tiền mất tật mang", "được ăn cả ngã về không", "ôm hận", "đau đầu"...
  - Cấm từ ngữ quảng cáo sáo rỗng: "cỗ máy kiếm tiền tự động", "thần dược", "bứt phá thần tốc vô đối"...

• ✅ QUY TẮC THAY THẾ CHUẨN MỰC DOANH NGHIỆP:
  - "ngậm ngùi", "mất trắng" → "buộc phải chi trả các khoản phát sinh ngoài kế hoạch", "đối mặt nguy cơ gián đoạn hoạt động và mất mát dữ liệu"
  - "thợ code giá rẻ" → "các đơn vị cung cấp dịch vụ giá rẻ kém chất lượng", "đội ngũ kỹ thuật thiếu kinh nghiệm"
  - "không ai nghe máy" → "thiếu cam kết chất lượng dịch vụ (SLA) và không có quy trình hỗ trợ kỹ thuật sau bàn giao"
  - "rẻ giật mình" → "mức giá thấp bất thường so với tiêu chuẩn ngành"
  - "chữ nhảy lộn xộn", "vỡ khung" → "sai lệch bố cục Responsive trên các thiết bị di động"
  - "đỏ rực" → "chỉ số hiệu năng kiểm thử không đạt tiêu chuẩn kỹ thuật của Google"
  - "slide ảnh bay lượn" → "lạm dụng các hiệu ứng hoạt họa (animation) phức tạp"
  - "cài cắm mã độc ngầm" → "tiềm ẩn nguy cơ tồn tại mã độc và lỗ hổng bảo mật nghiêm trọng"
  - "kê giá phát sinh" → "tính thêm phụ phí dịch vụ ngoài hợp đồng ban đầu"
  - "tốc độ bàn thờ" → "tốc độ vượt trội", "tối ưu hóa thời gian phản hồi"
  - "cắt cổ", "chém giá" → "chi phí quá cao", "chi phí đắt đỏ ngoài dự toán"
  - "dỏm" → "kém chất lượng", "không đạt tiêu chuẩn"
  - "chậm như rùa" → "tốc độ tải trang chậm", "độ trễ cao", "hiệu năng kém"
  - "giữ con tấm" → "giữ mã nguồn", "khóa quyền truy cập hệ thống"

• TIẾNG VIỆT: Luôn dùng tiếng Việt chuẩn mực ngữ pháp, đầy đủ dấu, cấu trúc câu rõ ràng, mạch lạc, dễ scan.
[/QUY CHUẨN VĂN PHONG]\n\n`;
  }

  /**
   * Anti-AI footprint rules, adapted from Wikipedia:Signs of AI writing.
   * Full rulebook: ROADMAP/projects/webtong/ANTI_AI_WRITING_RULES.md
   */
  _buildAntiAiFootprintContext(prompt = "", options = {}) {
    if (options.skipTone || options.skipAntiAi) return "";
    if (/image prompt/i.test(prompt.substring(0, 100))) {
      return "";
    }

    return `[QUY TẮC CHỐNG DẤU VẾT AI - ÁP DỤNG KHI VIẾT VĂN BẢN CHO NGƯỜI ĐỌC]
• CỤ THỂ THAY VÌ KHOA TRƯƠNG: thay tính từ bằng số đo, tên công nghệ, thời gian, chi phí. Nếu bỏ tính từ mà câu không còn thông tin thì xóa câu.
• KHÔNG BỊA: số liệu, nghiên cứu, bằng sáng chế, chuyên gia, giải thưởng. Không có nguồn trong dữ liệu đầu vào thì không viết con số. Không dùng "theo các chuyên gia", "nhiều nghiên cứu cho thấy".
• HẠN CHẾ TỐI ĐA (mỗi cụm ≤ 1 lần/bài): "trong bối cảnh", "thời đại số", "đóng vai trò quan trọng/then chốt", "là minh chứng", "đánh dấu bước ngoặt", "toàn diện", "vượt trội", "đột phá", "mạnh mẽ", "nâng tầm", "hành trình", "chìa khóa", "bí quyết", "khám phá", "sở hữu", "mang đến trải nghiệm", "Ngoài ra,", "Bên cạnh đó,", "Hơn nữa,", "Điều quan trọng cần lưu ý", "Hãy cùng tìm hiểu".
• CẤU TRÚC CẤM LẠM DỤNG: "không chỉ... mà còn...", "không phải X mà là Y" (≤ 1 lần/bài); đuôi câu "qua đó/từ đó/góp phần nâng cao..." (≤ 1 lần/đoạn); bộ ba tính từ "nhanh, hiệu quả và tiết kiệm"; khối "Mặc dù... vẫn đối mặt thách thức... hứa hẹn"; đoạn kết "Tóm lại/Nhìn chung" lặp ý.
• NGÔN NGỮ TỰ NHIÊN: dùng "là", "có", "dùng" thay vì "đóng vai trò là", "sở hữu", "vận dụng". Gọi một đối tượng bằng một tên, không xoay vòng từ đồng nghĩa. Trộn câu ngắn (3-6 từ) với câu dài. Mở bài bằng tình huống hoặc câu trả lời trực tiếp, không mở bằng định nghĩa.
• TRÌNH BÀY: heading viết hoa kiểu câu (chỉ viết hoa chữ đầu và tên riêng, VD "Cách tối ưu tốc độ WordPress"); không emoji trong heading/gạch đầu dòng; in đậm ≤ 1 cụm/đoạn; ≤ 2 khối danh sách dạng "**Tiêu đề:** mô tả", ý viết được thành đoạn văn thì viết đoạn văn; gạch dài "—" ≤ 3/bài; bảng chỉ dùng khi có số liệu so sánh thật; không khung ASCII; không chèn "---" giữa mọi phần.
• KHÔNG XUẤT VĂN BẢN CHATBOT: không "Dưới đây là...", "Hy vọng bài viết hữu ích", "Nếu bạn cần thêm...", không chỗ trống mẫu [Tên công ty], không câu rào đón "thông tin chưa được công bố rộng rãi".
• ƯU TIÊN ĐƯA VÀO: dữ liệu thật từ đầu vào (số liệu nội bộ, case study, cấu hình, lỗi đã gặp), nhận định có điều kiện và có chủ kiến ("Nếu site dưới 20 trang thì...").
• VỀ VĂN PHONG DOANH NGHIỆP: "trang trọng" nghĩa là chính xác và có căn cứ, không phải dùng nhiều tính từ lớn. Khi quy tắc thay thế ở trên gợi ý tính từ (VD "tốc độ vượt trội"), ưu tiên thay bằng số đo cụ thể nếu có.
[/QUY TẮC CHỐNG DẤU VẾT AI]\n\n`;
  }

  _generateCacheKey(provider, model, prompt, options = {}) {
    const data = JSON.stringify({
      provider,
      model,
      prompt,
      stream: !!options.stream,
    });
    return crypto.createHash("sha256").update(data).digest("hex");
  }

  _isCooldown(key, type = "text") {
    const scopedId = `${key.id}_${type}`;
    const cooldownUntil = this.cooldowns[scopedId] || this.cooldowns[key.id];
    if (!cooldownUntil) return false;
    if (Date.now() > cooldownUntil) {
      delete this.cooldowns[scopedId];
      delete this.cooldowns[key.id];
      return false;
    }
    return true;
  }

  _selectKeyRoundRobin(keys, provider, type = 'text') {
    const activeKeys = keys.filter(k => k.active !== false);
    if (activeKeys.length === 0) return null;

    let availableKeys = activeKeys.filter(k => !this._isCooldown(k, type));
    if (availableKeys.length === 0) {
      console.warn(`[AI] Tất cả API keys cho ${provider} (${type}) đều bị cooldown. Tạm thời dùng lại tất cả.`);
      availableKeys = activeKeys;
    }

    const minPriority = Math.min(...availableKeys.map(k => k.priority || 10));
    const bestKeys = availableKeys.filter(k => (k.priority || 10) === minPriority);

    if (bestKeys.length === 0) return null;

    const groupKey = `${provider}_${type}_priority_${minPriority}`;
    if (this.lastUsedKeyIndexes[groupKey] === undefined) {
      this.lastUsedKeyIndexes[groupKey] = 0;
    } else {
      this.lastUsedKeyIndexes[groupKey] = (this.lastUsedKeyIndexes[groupKey] + 1) % bestKeys.length;
    }

    const selectedIndex = this.lastUsedKeyIndexes[groupKey] % bestKeys.length;
    const selectedKey = bestKeys[selectedIndex];

    console.log(`[AI] Xoay tua chọn key cho ${provider} (${type}): ID=${selectedKey.id}, Priority=${minPriority}, Index=${selectedIndex}/${bestKeys.length}`);
    return selectedKey;
  }

  async _handleKeyError(key, error, provider, type = "text") {
    if (!key) return;
    const status = error.response?.status;
    const isRateLimit = status === 429 || status === 503;
    const isAuthOrQuotaError = status === 401 || status === 402 || status === 403;
    const scopedId = `${key.id}_${type}`;

    if (isRateLimit) {
      console.warn(`[AI] ⚠️ Key ID=${key.id} gặp lỗi Rate Limit (${status}) từ ${provider} (${type}). Cooldown 45 giây.`);
      this.cooldowns[scopedId] = Date.now() + 45 * 1000;
    } else if (isAuthOrQuotaError) {
      // NEVER write active: false to DB automatically — free keys often return 403/402 on paid image endpoints while working fine for text!
      console.warn(`[AI] ⚠️ Key ID=${key.id} gặp lỗi Auth/Billing (${status}) từ ${provider} (${type}). Cooldown 5 phút cho luồng ${type}.`);
      this.cooldowns[scopedId] = Date.now() + 5 * 60 * 1000;
    } else {
      console.warn(`[AI] ⚠️ Key ID=${key.id} gặp lỗi (${status || error.message}) từ ${provider} (${type}). Cooldown 10 giây.`);
      this.cooldowns[scopedId] = Date.now() + 10 * 1000;
    }
  }

  /**
   * Call AI with the appropriate provider based on settings.
   * Automatically prepends current date context to every prompt.
   */
  async generate(prompt, settings, options = {}) {
    const apiKeys = options.apiKeys || [];
    const stream = options.stream || false;

    // Lấy cài đặt cache (cho phép bỏ qua cache khi người dùng bấm Tạo lại qua options.skipCache)
    const enableCache = settings.aiProvider?.enableCache !== false && !options.skipCache;
    const cacheTtl = settings.aiProvider?.cacheTtl || 86400; // mặc định 24h

    // Inject current date context, corporate tone standards and anti-AI footprint rules
    const enrichedPrompt =
      this._buildDateContext() +
      this._buildCorporateToneContext(prompt, options) +
      this._buildAntiAiFootprintContext(prompt, options) +
      prompt;

    // Smart Routing: use textRouting chain (A2) + 3-tier task classification (`lite` | `standard` | `flagship`)
    const taskTier = costTracker.classifyPromptTier(prompt, options);
    const providers = this._getTextProviderChain(settings, apiKeys);

    for (const provider of providers) {
      const keys = apiKeys.filter((k) => k.provider === provider && k.active);
      if (keys.length === 0) continue;

      const baseConfig = settings.aiProvider?.[provider] || {};
      const tieredModel = costTracker.resolveTieredTextModel(provider, settings, taskTier);
      const model = tieredModel || baseConfig?.textModel || this._getDefaultTextModel(provider, settings);
      const config = { ...baseConfig, textModel: model, _taskTier: taskTier };

      // 1. Kiểm tra Cache (nếu bật cache và không stream)
      let cacheKey = null;
      if (enableCache && !stream) {
        cacheKey = this._generateCacheKey(provider, model, enrichedPrompt, options);
        try {
          const cachedRecord = await storage.getById("response-cache", cacheKey);
          if (cachedRecord && cachedRecord.expiresAt) {
            const expiresAt = new Date(cachedRecord.expiresAt);
            if (expiresAt > new Date()) {
              console.log(`[AI-Cache] ⚡ Cache HIT cho ${provider} (${model})`);
              this.lastUsedProvider = provider;
              this.lastUsedModel = model;
              if (options && typeof options === "object") {
                options.usedProvider = provider;
                options.usedModel = model;
              }
              return cachedRecord.response;
            }
          }
        } catch (cacheErr) {
          console.error("[AI-Cache] Lỗi đọc cache:", cacheErr.message);
        }
      }

      // Retry up to 3 times on rate limit (429) or other recoverable errors
      const maxRetries = 3;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const key = this._selectKeyRoundRobin(keys, provider, 'text');
        if (!key) {
          console.warn(`[AI] Không tìm thấy API key khả dụng cho ${provider}`);
          break; // Thử provider tiếp theo
        }

        try {
          const result = await this._callProvider(
            provider,
            key.apiKey,
            enrichedPrompt,
            config,
            stream,
            options.res,
          );

          // Track last used provider+model for UI display (A4) + request-scoped options (BUG-13)
          this.lastUsedProvider = provider;
          this.lastUsedModel = model;
          if (options && typeof options === "object") {
            options.usedProvider = provider;
            options.usedModel = model;
            options.taskTier = taskTier;
            if (this.lastCallUsage) {
              options.usageCost = this.lastCallUsage;
            }
          }
          if (key._isSharedPool && (key._forUserId || options?.userId)) {
            const { consumeCredits } = require("../middleware/ai-credit-tracker");
            consumeCredits(key._forUserId || options.userId, "text").catch(() => {});
          }
          const costInfo = this.lastCallUsage
            ? ` | tier=${taskTier} | tokens=${this.lastCallUsage.totalTokens} | ~${this.lastCallUsage.costVnd}đ ($${this.lastCallUsage.costUsd})`
            : ` | tier=${taskTier}`;
          console.log(`[AI] ✅ Text generated via ${provider} (${model})${costInfo}`);

          // 2. Lưu kết quả vào Cache nếu thành công
          if (enableCache && !stream && cacheKey && result) {
            try {
              const expiresAt = new Date(Date.now() + cacheTtl * 1000).toISOString();
              await storage.create("response-cache", {
                id: cacheKey,
                provider,
                model,
                prompt: enrichedPrompt,
                response: result,
                expiresAt,
              });
              console.log(`[AI-Cache] 💾 Đã lưu cache mới cho ${provider} (${model}), hết hạn sau ${cacheTtl} giây.`);
            } catch (cacheSaveErr) {
              console.error("[AI-Cache] Lỗi lưu cache:", cacheSaveErr.message);
            }
          }

          return result;
        } catch (error) {
          const status = error.response?.status;
          const isRateLimit = status === 429 || status === 503;

          // Sử dụng helper xử lý lỗi & cooldown đồng bộ
          await this._handleKeyError(key, error, provider);

          if (isRateLimit && attempt < maxRetries) {
            const delay = attempt * 2; // Giảm xuống 2s, 4s vì chúng ta có cơ chế xoay tua chọn key mới ở loop sau
            console.warn(
              `[AI] ${provider} gặp lỗi (${status}), thử lại lần ${attempt}/${maxRetries} sau ${delay}s...`,
            );
            await new Promise((r) => setTimeout(r, delay * 1000));
            continue;
          }

          console.error(`[AI] ${provider} thất bại trên key ID=${key.id}:`, error.message);
          // Fallback sang provider tiếp theo trong chain
          if (providers.length > 1) {
            console.warn(`[AI] ⚠️ ${provider} thất bại → Chuyển sang provider tiếp theo trong chuỗi...`);
            break; // Thoát ra để thử provider tiếp theo
          }
          throw error;
        }
      }
    }
    throw new Error("Không có AI provider nào khả dụng hoặc tất cả đều lỗi. Vui lòng kiểm tra lại cấu hình và API keys.");
  }

  /**
   * Get default text model for a provider
   */
  _getDefaultTextModel(provider, settings = null) {
    const isPaidSmart = settings?.aiProvider?.textRouting === "paid-smart";
    const defaults = {
      gemini: "gemini-2.5-flash",
      openai: "gpt-4o-mini",
      openrouter: isPaidSmart ? "deepseek/deepseek-chat-v3-0324" : "google/gemini-2.5-flash-preview:free",
      omnirouter: "spl",
      ninerouter: "spl",
    };
    return defaults[provider] || "unknown";
  }

  /**
   * Smart Text Provider Chain (A2)
   * Determines provider order based on textRouting setting.
   * - "paid-smart" → prioritize reliable low-cost paid APIs with 3-tier model routing (OpenRouter -> Gemini -> OpenAI -> OmniRouter)
   * - "auto-free"  → prioritize free tiers (OmniRouter -> Gemini -> OpenRouter -> OpenAI)
   */
  _getTextProviderChain(settings, apiKeys) {
    const routing = settings.aiProvider?.textRouting;

    // "paid-smart": Escape Google free-tier rate limits — prioritize paid multi-model APIs
    if (routing === "paid-smart") {
      const chain = [];
      if (apiKeys.some(k => k.provider === "openrouter" && k.active)) chain.push("openrouter");
      if (apiKeys.some(k => k.provider === "gemini" && k.active)) chain.push("gemini");
      if (apiKeys.some(k => k.provider === "openai" && k.active)) chain.push("openai");
      if (apiKeys.some(k => (k.provider === "omnirouter" || k.provider === "ninerouter") && k.active)) chain.push("omnirouter");
      if (chain.length > 0) return chain;
    }
    
    // "auto-free": prioritize free/high-priority router tiers for text generation
    if (routing === "auto-free" || !routing) {
      const chain = [];
      // 1. OmniRouter / 9Router (Highest quality/priority combo)
      if (apiKeys.some(k => (k.provider === "omnirouter" || k.provider === "ninerouter") && k.active)) chain.push("omnirouter");
      // 2. Gemini free
      if (apiKeys.some(k => k.provider === "gemini" && k.active)) chain.push("gemini");
      // 3. OpenRouter
      if (apiKeys.some(k => k.provider === "openrouter" && k.active)) chain.push("openrouter");
      // 4. OpenAI
      if (apiKeys.some(k => k.provider === "openai" && k.active)) chain.push("openai");
      if (chain.length > 0) return chain;
    }

    // Single provider mode
    if (["gemini", "openai", "openrouter", "omnirouter", "ninerouter"].includes(routing)) {
      return [routing];
    }

    // Legacy "fallback" mode (backward compat — A5)
    return this._getLegacyProviderOrder(
      settings.aiProvider?.mode,
      settings.aiProvider?.fallbackOrder
    );
  }

  /**
   * Smart Image Provider Chain (A2)
   * Determines provider order based on imageRouting setting.
   * Supports: "auto-best", "muse", "auto-free", "google-search", "gemini", "openrouter", "openai", "omnirouter"
   */
  _getImageProviderChain(settings, apiKeys) {
    const routing = settings?.aiProvider?.imageRouting;
    const hasKey = (p) => apiKeys.some(k => (p === "omnirouter" ? (k.provider === "omnirouter" || k.provider === "ninerouter") : k.provider === p) && k.active);

    if (routing === "google-search") {
      return ["google-search"];
    }

    // "muse": Prioritize Meta Muse Image via OpenRouter, fallback to Gemini Free
    if (routing === "muse") {
      const chain = [];
      if (hasKey("openrouter")) chain.push("openrouter");
      if (hasKey("gemini")) chain.push("gemini");
      if (hasKey("omnirouter")) chain.push("omnirouter");
      return chain.length > 0 ? chain : ["openrouter", "gemini"];
    }

    // "auto-free": Prioritize 100% Free AI tiers (Gemini Native/Imagen -> OpenRouter Free Recraft -> 9Router/OmniRouter -> Pollinations FLUX)
    if (routing === "auto-free") {
      const chain = [];
      if (hasKey("gemini")) chain.push("gemini");
      if (hasKey("openrouter")) chain.push("openrouter");
      if (hasKey("omnirouter")) chain.push("omnirouter");
      return chain.length > 0 ? chain : ["gemini", "openrouter", "omnirouter"];
    }

    // "auto-best": Gemini Image (Free & Fast) -> OpenRouter (Meta Muse $0.01) -> OpenAI -> OmniRouter
    if (routing === "auto-best" || !routing) {
      const chain = [];
      if (hasKey("gemini")) chain.push("gemini");
      if (hasKey("openrouter")) chain.push("openrouter");
      if (hasKey("openai")) chain.push("openai");
      if (hasKey("omnirouter")) chain.push("omnirouter");
      if (chain.length > 0) return chain;
    }

    if (["gemini", "openai", "openrouter", "omnirouter", "ninerouter"].includes(routing)) {
      return [routing === "ninerouter" ? "omnirouter" : routing];
    }

    return ["gemini", "openrouter", "openai"];
  }

  /**
   * Pick target H2 sections for section image generation based on settings.aiProvider.sectionImageCount (default: 1)
   * Default 1 image places the illustration at the central H2 so it complements the top Thumbnail cleanly.
   */
  selectTargetSections(items = [], settings = null) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const configured = parseInt(settings?.aiProvider?.sectionImageCount, 10);
    const count = Number.isFinite(configured) && configured >= 1 ? Math.min(configured, 4) : 1;

    if (items.length <= count) return items;
    if (count === 1) {
      const midIdx = Math.floor(items.length / 2);
      return [items[midIdx]];
    }
    if (count === 2) {
      const firstIdx = Math.min(1, items.length - 2);
      const secondIdx = items.length - 1;
      return firstIdx === secondIdx ? items.slice(0, 2) : [items[firstIdx], items[secondIdx]];
    }
    if (count === 3) {
      const midIdx = Math.floor(items.length / 2);
      return [items[0], items[midIdx], items[items.length - 1]];
    }
    return items.slice(0, count);
  }

  /**
   * Clean Vietnamese/English search query for Google/Bing/Openverse Images search
   */
  _cleanImageSearchQuery(rawQuery) {
    if (!rawQuery) return "";
    return String(rawQuery)
      .replace(/<[^>]*>/g, " ")
      .replace(/\(\s*[\d.,]+\s*\)/g, " ")
      .replace(/\[\s*[\d.,]+\s*\]/g, " ")
      .replace(/^[\s\-–—•*:+]+/, "")
      .replace(/^(?:phần|chương|bước|mục|top)\s*\d+[:.\s-]*/i, "")
      .replace(/^(?:[IVXLC]+|\d+(?:\.\d+)*)[:.)\s-]+/i, "")
      .replace(/["'“”‘’`#*~_[\](){}]/g, " ")
      .replace(/\b(?:là gì|như thế nào|tại sao|vì sao|hướng dẫn chi tiết|toàn tập|từ a đến z|từ a-z|mới nhất|chi tiết nhất|phổ biến|thường gặp|thường mắc|cần biết|hiệu quả)\b/gi, " ")
      .replace(/\b(?:professional|photo|illustration|representing|modern|clean|style|bright|studio|lighting|detailed|no text|no watermark|high quality|3d render|blog|section|thumbnail|cinematic|soft|natural|light|warm|golden|hour|dramatic|contrast|close-up|macro|minimalist|view)\b/gi, " ")
      .replace(/^[\s\-–—•*:+]+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .substring(0, 100);
  }

  /**
   * Extract clean plain-text intro & section-specific paragraph excerpts from article HTML
   * so image prompt generation understands the EXACT meaning & real-world context of the article/H2.
   */
  extractArticleContextExcerpts(html = "", sectionHeading = "") {
    if (!html || typeof html !== "string") {
      return { introExcerpt: "", sectionExcerpt: "" };
    }
    const strippedFigures = html
      .replace(/<figure[\s\S]*?<\/figure>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ");

    const toPlain = (s) =>
      String(s || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, " ")
        .trim();

    const firstH2Idx = strippedFigures.search(/<h2[\s>]/i);
    const introHtml = firstH2Idx > 0 ? strippedFigures.substring(0, firstH2Idx) : strippedFigures;
    const introExcerpt = toPlain(introHtml).substring(0, 500);

    let sectionExcerpt = "";
    if (sectionHeading) {
      const cleanHeading = String(sectionHeading)
        .replace(/^H[23]:\s*/i, "")
        .replace(/^(?:phần|chương|bước|mục)\s*\d+[:.\s-]*/i, "")
        .replace(/^(?:[IVXLC]+|\d+(?:\.\d+)*)[:.)\s-]+/i, "")
        .trim();
      if (cleanHeading) {
        const escaped = cleanHeading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const secRegex = new RegExp(`<h2[^>]*>[\\s\\S]*?${escaped}[\\s\\S]*?<\\/h2>([\\s\\S]*?)(?=<h2[\\s>]|$)`, "i");
        const match = strippedFigures.match(secRegex);
        if (match && match[1]) {
          sectionExcerpt = toPlain(match[1]).substring(0, 600);
        }
      }
    }

    return { introExcerpt, sectionExcerpt };
  }

  /**
   * Craft a rich, sharp, context-grounded English art-direction prompt (65-115 words)
   * tailored for agentic & DiT image models (Meta Muse Image, Gemini Flash Image, FLUX.2, GPT Image).
   */
  async buildContextualImagePrompt(ctx = {}, settings = {}, options = {}) {
    const {
      imageType = "thumbnail",
      title = "",
      keyword = "",
      sectionHeading = "",
      sectionHeadings = "",
      keyPoints = "",
      niche = "",
      targetAudience = "",
      searchIntent = "",
      contentAngle = "",
      html = "",
      thumbnailPrompt = "",
    } = ctx;

    const cleanTitle = String(title || keyword || "").trim();
    const cleanSection = String(sectionHeading || "").replace(/^H[23]:\s*/i, "").trim();
    const { introExcerpt, sectionExcerpt } = this.extractArticleContextExcerpts(html, cleanSection);

    const isSection = imageType === "section" && Boolean(cleanSection);
    const roleInstruction = isSection
      ? `Create ONE detailed, photorealistic editorial image prompt (70-110 words, in English) illustrating THIS SPECIFIC BLOG SECTION.`
      : `Create ONE detailed, photorealistic editorial hero thumbnail prompt (70-110 words, in English) capturing the core subject and real-world context of THIS ARTICLE.`;

    const directorPrompt = `You are a Senior Editorial Art Director creating a bespoke image prompt for Meta Muse Image (an advanced reasoning photography/visual model).
${roleInstruction}

=== ARTICLE CONTEXT ===
- ARTICLE TITLE: "${cleanTitle}"
- PRIMARY KEYWORD: "${keyword || cleanTitle}"
${niche ? `- INDUSTRY / NICHE: "${niche}"` : ""}
${searchIntent || contentAngle ? `- INTENT / ANGLE: ${[searchIntent, contentAngle].filter(Boolean).join(" / ")}` : ""}
${targetAudience ? `- TARGET AUDIENCE: ${targetAudience}` : ""}
${sectionHeadings ? `- ARTICLE OUTLINE (H2s): ${sectionHeadings}` : ""}
${keyPoints ? `- KEY POINTS: ${keyPoints}` : ""}
${introExcerpt ? `- ARTICLE OPENING EXCERPT: "${introExcerpt}"` : ""}
${isSection ? `- TARGET SECTION HEADING: "${cleanSection}"` : ""}
${isSection && sectionExcerpt ? `- ACTUAL WRITTEN CONTENT OF THIS SECTION: "${sectionExcerpt}"` : ""}
${isSection && thumbnailPrompt ? `- ALREADY USED THUMBNAIL SCENE (DO NOT REPEAT THIS ANGLE/COMPOSITION): "${thumbnailPrompt.substring(0, 220)}"` : ""}

=== STRICT ART DIRECTION RULES ===
1. HERO SUBJECT MUST BE THE TOPIC OBJECT/PRODUCT/SYSTEM (65-75% OF FRAME):
   - Read the Vietnamese title, section heading, and actual written excerpt carefully.
   - The CENTRAL HERO SUBJECT occupying 65-75% of the frame MUST be the concrete product, vehicle, machine, interface, architectural space, or physical object of the topic (e.g., for "xe điện" -> sleek modern electric scooter/EV and charging station on a contemporary Vietnamese street/showroom; for "thiết kế website / báo giá web / SEO" -> crisp three-quarter close-up of a calibrated 32-inch ultrawide monitor and laptop displaying modern website UI wireframes, responsive mobile mockup, and green performance analytics charts on a studio desk).
   - DO NOT make people talking, standing in crowds, or portrait faces the main subject! Humans, if needed at all, should only appear as subtle secondary context (e.g., hands operating a keyboard, multimeter, or tool).
   - NEVER translate Vietnamese idioms literally (no scissors on money, no wooden clipboards, no magnifying glasses on coins).
2. CONTEXTUAL & CULTURAL FIT (ĐÚNG NGỮ CẢNH THỰC TẾ VIỆT NAM):
   - Ground the environment, streetscape, interior architecture, lighting, and props naturally in a contemporary Vietnamese / modern Southeast Asian setting (never snowy European streets, Western museum galleries, or stock clichés).
3. VISUAL CLARITY & OPTICAL SHARPNESS (SIÊU NÉT):
   - Specify crisp 16:9 widescreen framing, shot on full-frame mirrorless camera, 35mm f/2.8 prime lens, tack-sharp focus across the hero subject, crisp micro-contrast, realistic material textures, balanced editorial lighting, clean uncluttered background.
   - NO watermarks, NO brand logos, NO big poster title text overlays, NO gibberish/garbled letters on screens.

Return ONLY the final English image prompt (1 single paragraph, 70-110 words), no quotes, no labels, no explanation.`;

    try {
      const rawResult = await this.generate(directorPrompt, settings, {
        apiKeys: options.apiKeys || [],
        userId: options.userId,
        skipTone: true,
        skipAntiAi: true,
        skipCache: Boolean(options.skipCache),
      });
      const cleaned = String(rawResult || "")
        .trim()
        .replace(/^```[a-z]*\s*/i, "")
        .replace(/```$/i, "")
        .replace(/^(?:prompt|image prompt)\s*:\s*/i, "")
        .replace(/^["'“”]+|["'“”]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned.length >= 35) {
        return cleaned.substring(0, 950);
      }
    } catch (err) {
      console.warn("[AI-ImagePrompt] Fallback prompt builder used:", err.message);
    }

    // Intelligent contextual fallback if text LLM fails
    const visualCue = this._extractEnglishVisualKeywords("", `${cleanTitle} ${cleanSection} ${niche}`);
    const focusTopic = isSection ? `${cleanSection} (in the context of ${cleanTitle})` : cleanTitle;
    return `High-resolution 16:9 editorial commercial photograph authentically illustrating "${focusTopic}", featuring ${visualCue} in a contemporary Vietnamese professional environment, concrete subject details, balanced widescreen composition, shot on 35mm f/2.8 lens, tack-sharp focus, crisp realistic textures, natural soft studio and daylight lighting, clean uncluttered background, no watermarks, no logos, no text overlays.`;
  }

  /**
   * Extract concise 4-5 word English visual query from AI image prompt or Vietnamese topic for CC0/Royalty-Free stock search
   */
  _extractEnglishVisualKeywords(prompt, extraContext = "") {
    const combined = `${prompt || ""} ${extraContext || ""}`;
    if (!combined.trim()) return "";

    const stopWords = new Set([
      "a", "an", "the", "of", "in", "on", "at", "to", "for", "with", "by", "from", "and", "or",
      "is", "are", "was", "were", "be", "been", "being", "that", "this", "these", "those",
      "professional", "photo", "photograph", "illustration", "image", "picture", "representing",
      "modern", "clean", "style", "bright", "studio", "lighting", "detailed", "text", "watermark",
      "watermarks", "high", "quality", "render", "blog", "section", "thumbnail", "cinematic",
      "soft", "natural", "light", "warm", "golden", "hour", "dramatic", "contrast", "close",
      "up", "macro", "minimalist", "view", "showing", "featuring", "background", "concept",
      "no", "without", "faces", "human", "logos", "logo", "sleek", "fresh", "vibrant", "editorial",
      "commercial", "widescreen", "shot", "lens", "focus", "crisp", "textures", "contemporary"
    ]);

    const asciiWords = String(prompt || "")
      .replace(/[",.;:!?()[\]{}/\\|-]/g, " ")
      .split(/\s+/)
      .map(w => w.trim())
      .filter(w => /^[a-zA-Z]{3,}$/.test(w) && !stopWords.has(w.toLowerCase()));

    // Map Vietnamese topics/headings using strict boundaries so English words like "workspace" never match "spa"
    const lower = ` ${combined.toLowerCase()} `;
    const mappedVisuals = [];
    const topicRules = [
      { re: /thiết kế web|lập trình web|\bwebsite\b|trang web|giao diện|landing page|\bwordpress\b/i, kw: "web design monitor workspace" },
      { re: /\bseo\b|từ khóa|lên top|search console|\bbacklink\b|\btraffic\b|thứ hạng/i, kw: "seo analytics dashboard laptop" },
      { re: /chi phí|báo giá|bảng giá|ngân sách|đầu tư|tiết kiệm|giá rẻ/i, kw: "business analytics planning desk" },
      { re: /tốc độ|hiệu năng|tối ưu|bảo mật|\bhosting\b|\bserver\b|máy chủ|tên miền|\bdomain\b/i, kw: "server technology code monitor" },
      { re: /thương mại điện tử|bán hàng|giỏ hàng|thanh toán|cửa hàng|shop online/i, kw: "ecommerce online shopping laptop" },
      { re: /\bmarketing\b|quảng cáo|thương hiệu|chiến lược|khách hàng|chuyển đổi/i, kw: "digital marketing analytics office" },
      { re: /doanh nghiệp|công ty|đối tác|quy trình|tư vấn|dịch vụ|chuyên nghiệp/i, kw: "modern business office team" },
      { re: /du lịch|khách sạn|\bresort\b|\bhomestay\b|lữ hành|\btour\b/i, kw: "travel resort hotel architecture" },
      { re: /hội an/i, kw: "Hoi An Vietnam lantern architecture" },
      { re: /đà nẵng/i, kw: "Da Nang Vietnam city bridge" },
      { re: /nhà hàng|ẩm thực|quán ăn|\bcafe\b|cà phê|món ăn/i, kw: "modern restaurant food cafe" },
      { re: /bất động sản|nhà đất|căn hộ|chung cư|biệt thự/i, kw: "modern real estate building architecture" },
      { re: /nội thất|kiến trúc|xây dựng|thi công|nhà ở/i, kw: "modern interior design architecture" },
      { re: /nha khoa|y tế|phòng khám|bệnh viện|sức khỏe|bác sĩ/i, kw: "modern medical clinic healthcare" },
      { re: /thẩm mỹ|\bspa\b|làm đẹp|mỹ phẩm|chăm sóc da/i, kw: "beauty spa skincare wellness" },
      { re: /giáo dục|đào tạo|khóa học|học viện|sinh viên/i, kw: "education learning classroom laptop" },
      { re: /phần mềm|\bai\b|trí tuệ nhân tạo|công nghệ|chuyển đổi số|ứng dụng|mobile app/i, kw: "software technology coding workspace" },
    ];

    for (const rule of topicRules) {
      if (rule.re.test(lower)) {
        mappedVisuals.push(rule.kw);
      }
    }

    if (asciiWords.length >= 3) {
      return asciiWords.slice(0, 5).join(" ");
    }
    if (mappedVisuals.length > 0) {
      const words = [...new Set(mappedVisuals.slice(0, 2).join(" ").split(/\s+/))];
      return words.slice(0, 5).join(" ");
    }
    return asciiWords.slice(0, 5).join(" ") || "modern business technology laptop workspace";
  }

  /**
   * Check whether a candidate URL is suitable & copyright-safe
   * Filters out watermarked stock sites, competitor blog uploads with logos, icons/SVGs, and already-used URLs
   */
  _isAcceptableImageCandidate(url, excludeUrls = null, options = {}) {
    if (!url || typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
    if (excludeUrls) {
      if (excludeUrls instanceof Set && excludeUrls.has(url)) return false;
      if (Array.isArray(excludeUrls) && excludeUrls.includes(url)) return false;
    }
    const lower = url.toLowerCase();
    if (/\.(svg|gif|ico)(\?|$)/i.test(lower)) return false;
    if (/(?:logo|icon|avatar|sprite|badge|banner-ad|placeholder|loading|favicon|emoji|watermark|copyright)/i.test(lower)) return false;

    const blockedDomains = [
      "shutterstock.com", "istockphoto.com", "gettyimages.com", "alamy.com",
      "123rf.com", "depositphotos.com", "dreamstime.com", "bigstockphoto.com",
      "vecteezy.com", "pngtree.com", "lovepik.com", "pikbest.com", "freepik.com",
      "canstockphoto.com", "envato.com", "graphicriver.net", "ftcdn.net",
      "lookaside.fbsbx.com", "tiktokcdn.com", "pinterest.com", "pinimg.com",
      "bluerabike", "bluera", "aiebike", "dailynew"
    ];
    if (blockedDomains.some(d => lower.includes(d))) return false;

    // Avoid competitor Vietnamese blog wp-content uploads (often contain competitor brand logos/watermarks)
    if (options.strictCopyright !== false) {
      try {
        const host = new URL(url).hostname.toLowerCase();
        if (host.endsWith(".vn") && lower.includes("/wp-content/uploads/")) {
          return false;
        }
      } catch {}
    }

    return true;
  }

  /**
   * Search copyright-free (CC0 / Public Domain / Creative Commons Commercial / Royalty-Free) topic images
   * Sources: Openverse Commercial CC -> Wikimedia Commons -> Unsplash/Pexels/Pixabay -> Bing CC -> Google CC
   * @param {string} query - Topic / keyword / heading query
   * @param {object} options - { apiKeys, excludeUrls, limit, strictCopyright }
   * @returns {Promise<Array<{url: string, thumbUrl: string, title: string, source: string, license: string, width: number, height: number}>>}
   */
  async searchRealImages(query, options = {}) {
    const cleanQuery = this._cleanImageSearchQuery(query);
    if (!cleanQuery) return [];

    const apiKeys = options.apiKeys || [];
    const excludeUrls = options.excludeUrls || null;
    const limit = options.limit || 20;
    const minResults = options.minResults || Math.min(limit, 10);
    const strictCopyright = options.strictCopyright !== false;
    const results = [];
    const seenUrls = new Set();

    const addCandidate = (item) => {
      if (!item || !item.url) return;
      const normalizedUrl = item.url.trim();
      if (seenUrls.has(normalizedUrl)) return;
      if (!this._isAcceptableImageCandidate(normalizedUrl, excludeUrls, { strictCopyright })) return;
      seenUrls.add(normalizedUrl);
      results.push({
        url: normalizedUrl,
        thumbUrl: item.thumbUrl || normalizedUrl,
        title: item.title || cleanQuery,
        source: item.source || "CC0 / Free License",
        license: item.license || "CC / Free Commercial",
        width: item.width || 800,
        height: item.height || 500,
      });
    };

    const browserHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
    };

    // 1. Openverse API (WordPress.org official Creative Commons / CC0 commercial-safe repository — NO key required)
    try {
      const ovUrl = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(cleanQuery)}&license_type=commercial&page_size=12`;
      const resp = await axios.get(ovUrl, { timeout: 8000, headers: { "User-Agent": "SPLSEO/2.0 (https://seo.splworks.com)" } });
      for (const item of resp.data?.results || []) {
        if (item?.url) {
          addCandidate({
            url: item.url,
            thumbUrl: item.thumbnail || item.url,
            title: item.title || cleanQuery,
            source: `Openverse (${(item.license || "CC0").toUpperCase()})`,
            license: (item.license || "cc0").toUpperCase(),
            width: item.width || 1200,
            height: item.height || 630,
          });
        }
      }
    } catch (e) {
      console.warn("[AI-ImageSearch] Openverse error:", e.message);
    }

    // 2. Stock APIs (Unsplash / Pexels / Pixabay — 100% Royalty-Free Commercial) if keys are available
    const unsplashKey = apiKeys.find(k => k.provider === "unsplash" && k.active);
    if (unsplashKey && results.length < limit) {
      try {
        const resp = await axios.get("https://api.unsplash.com/search/photos", {
          params: { query: cleanQuery, per_page: 8, orientation: "landscape", client_id: unsplashKey.apiKey },
          timeout: 8000,
        });
        for (const item of resp.data?.results || []) {
          if (item?.urls?.regular) {
            addCandidate({
              url: item.urls.regular,
              thumbUrl: item.urls.small || item.urls.regular,
              title: item.description || item.alt_description || cleanQuery,
              source: "Unsplash (Free License)",
              license: "Unsplash Free",
              width: item.width || 1200,
              height: item.height || 630,
            });
          }
        }
      } catch {}
    }

    const pexelsKey = apiKeys.find(k => k.provider === "pexels" && k.active);
    if (pexelsKey && results.length < limit) {
      try {
        const resp = await axios.get("https://api.pexels.com/v1/search", {
          headers: { Authorization: pexelsKey.apiKey },
          params: { query: cleanQuery, per_page: 8, orientation: "landscape" },
          timeout: 8000,
        });
        for (const item of resp.data?.photos || []) {
          if (item?.src?.large) {
            addCandidate({
              url: item.src.large,
              thumbUrl: item.src.medium || item.src.large,
              title: item.alt || cleanQuery,
              source: "Pexels (Free License)",
              license: "Pexels Free",
              width: item.width || 1200,
              height: item.height || 630,
            });
          }
        }
      } catch {}
    }

    const pixabayKey = apiKeys.find(k => k.provider === "pixabay" && k.active);
    if (pixabayKey && results.length < limit) {
      try {
        const resp = await axios.get("https://pixabay.com/api/", {
          params: { key: pixabayKey.apiKey, q: cleanQuery, per_page: 8, image_type: "photo", orientation: "horizontal", safesearch: "true" },
          timeout: 8000,
        });
        for (const item of resp.data?.hits || []) {
          if (item?.largeImageURL) {
            addCandidate({
              url: item.largeImageURL,
              thumbUrl: item.webformatURL || item.largeImageURL,
              title: item.tags || cleanQuery,
              source: "Pixabay (Free License)",
              license: "Pixabay Free",
              width: item.imageWidth || 1200,
              height: item.imageHeight || 630,
            });
          }
        }
      } catch {}
    }

    // 3. Wikimedia Commons API (Public Domain & Creative Commons — NO key required)
    if (results.length < minResults) {
      try {
        const wmUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(`filetype:bitmap ${cleanQuery}`)}&gsrnamespace=6&gsrlimit=10&prop=imageinfo&iiprop=url|dimensions|mime&iiurlwidth=1200&format=json`;
        const resp = await axios.get(wmUrl, { timeout: 8000, headers: { "User-Agent": "SPLSEO/2.0 (https://seo.splworks.com)" } });
        const pages = Object.values(resp.data?.query?.pages || {});
        for (const p of pages) {
          const info = p?.imageinfo?.[0];
          if (!info) continue;
          const imgUrl = info.thumburl || info.url;
          if (!imgUrl || (info.width && info.width < 400)) continue;
          addCandidate({
            url: imgUrl,
            thumbUrl: info.thumburl || imgUrl,
            title: (p.title || "").replace(/^File:/i, "").replace(/\.[^.]+$/, ""),
            source: "Wikimedia Commons (CC)",
            license: "Creative Commons",
            width: info.thumbwidth || info.width || 1200,
            height: info.thumbheight || info.height || 630,
          });
        }
      } catch (e) {
        console.warn("[AI-ImageSearch] Wikimedia error:", e.message);
      }
    }

    // 4. Bing Images Async Search with Creative Commons / Free Commercial License filter (+filterui:license-L2_L3_L4)
    if (results.length < minResults) {
      const bingUrls = [
        `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}&first=0&count=20&adlt=strict&mkt=vi-VN&qft=+filterui:license-L2_L3_L4+filterui:photo-photo`,
        `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}&first=0&count=20&adlt=strict&mkt=vi-VN&qft=+filterui:photo-photo`,
      ];
      for (const bingUrl of bingUrls) {
        if (results.length >= limit) break;
        const isCcFiltered = bingUrl.includes("license-L2_L3_L4");
        try {
          const resp = await axios.get(bingUrl, { headers: browserHeaders, timeout: 9000 });
          const html = String(resp.data || "");
          const mRegex = /\bm="([^"]+)"/g;
          let match;
          while ((match = mRegex.exec(html)) !== null) {
            try {
              const decoded = match[1]
                .replace(/&quot;/g, '"')
                .replace(/&amp;/g, "&")
                .replace(/&#39;/g, "'")
                .replace(/&lt;/g, "<")
                .replace(/&gt;/g, ">");
              const meta = JSON.parse(decoded);
              if (meta?.murl) {
                let domain = "Bing CC";
                try { domain = new URL(meta.murl).hostname.replace(/^www\./, ""); } catch {}
                addCandidate({
                  url: meta.murl,
                  thumbUrl: meta.turl || meta.murl,
                  title: meta.t || cleanQuery,
                  source: isCcFiltered ? `${domain} (CC Free)` : domain,
                  license: isCcFiltered ? "Creative Commons" : "Web Editorial",
                  width: 800,
                  height: 500,
                });
              }
            } catch {}
            if (results.length >= limit) break;
          }
        } catch (e) {
          console.warn("[AI-ImageSearch] Bing Async error:", e.message);
        }
        if (results.length >= minResults) break;
      }
    }

    // 5. Google Images Direct Search with Creative Commons filter (tbs=il:cl)
    if (results.length < minResults) {
      const googleUrls = [
        `https://www.google.com/search?q=${encodeURIComponent(cleanQuery)}&tbm=isch&tbs=il:cl&hl=vi&gl=vn&safe=active`,
        `https://www.google.com/search?q=${encodeURIComponent(cleanQuery)}&tbm=isch&hl=vi&gl=vn&safe=active`,
      ];
      for (const googleUrl of googleUrls) {
        if (results.length >= limit) break;
        const isCcFiltered = googleUrl.includes("tbs=il:cl");
        try {
          const resp = await axios.get(googleUrl, { headers: browserHeaders, timeout: 9000 });
          const html = String(resp.data || "")
            .replace(/\\u003d/g, "=")
            .replace(/\\u0026/g, "&")
            .replace(/\\u003f/g, "?")
            .replace(/\\\//g, "/");

          const regex = /\["(https?:\/\/[^"\s\\]+)",\s*(\d{3,4}),\s*(\d{3,4})\]/g;
          let match;
          while ((match = regex.exec(html)) !== null) {
            const imgUrl = match[1];
            const h = parseInt(match[2], 10);
            const w = parseInt(match[3], 10);
            if (w < 400 || h < 250) continue;
            if (/gstatic\.com|google\.com|ggpht\.com|googleusercontent\.com\/a\//i.test(imgUrl)) continue;
            let domain = "Google CC";
            try { domain = new URL(imgUrl).hostname.replace(/^www\./, ""); } catch {}
            addCandidate({
              url: imgUrl,
              thumbUrl: imgUrl,
              title: cleanQuery,
              source: isCcFiltered ? `${domain} (CC Free)` : domain,
              license: isCcFiltered ? "Creative Commons" : "Web Editorial",
              width: w,
              height: h,
            });
            if (results.length >= limit) break;
          }
        } catch (e) {
          console.warn("[AI-ImageSearch] Google Direct error:", e.message);
        }
        if (results.length >= 6) break;
      }
    }

    return results.slice(0, limit);
  }

  /**
   * Download an external image URL, validate it is a real image (>= 8KB), and store locally via imageStore
   */
  async downloadAndStoreImage(url, prefix = "google", fallbackThumbUrl = null) {
    const tryFetch = async (targetUrl) => {
      let referer = "https://www.google.com/";
      try {
        referer = new URL(targetUrl).origin + "/";
      } catch {}
      const resp = await axios.get(targetUrl, {
        timeout: 15000,
        responseType: "arraybuffer",
        maxContentLength: 8 * 1024 * 1024,
        maxRedirects: 5,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "Referer": referer,
        },
      });
      const contentType = (resp.headers["content-type"] || "image/jpeg").split(";")[0].trim().toLowerCase();
      if (!contentType.startsWith("image/") || contentType.includes("svg")) {
        throw new Error(`Invalid content-type: ${contentType}`);
      }
      const buffer = Buffer.from(resp.data);
      if (buffer.byteLength < 8192) {
        throw new Error(`Image too small (${buffer.byteLength} bytes)`);
      }
      const base64DataUri = `data:${contentType};base64,${buffer.toString("base64")}`;
      return imageStore.normalizeImageUrl(base64DataUri, prefix);
    };

    try {
      return await tryFetch(url);
    } catch (err1) {
      if (fallbackThumbUrl && fallbackThumbUrl !== url) {
        console.log(`[AI-Image] Primary URL failed (${err1.message}), trying fallback thumbUrl...`);
        return await tryFetch(fallbackThumbUrl);
      }
      throw err1;
    }
  }

  /**
   * Legacy provider order (backward compat for mode: "fallback" — A5)
   */
  _getLegacyProviderOrder(mode, fallbackOrder) {
    if (mode === "fallback") {
      switch (fallbackOrder) {
        case "omnirouter":
        case "ninerouter":
          return ["omnirouter", "gemini", "openai", "openrouter"];
        case "gemini":
          return ["omnirouter", "gemini", "openai", "openrouter"];
        case "openai":
          return ["omnirouter", "openai", "gemini", "openrouter"];
        case "openrouter":
          return ["omnirouter", "openrouter", "gemini", "openai"];
        default:
          return ["omnirouter", "gemini", "openai", "openrouter"];
      }
    }
    if (mode && ["gemini", "openai", "openrouter", "omnirouter", "ninerouter"].includes(mode)) {
      return [mode];
    }
    return ["omnirouter", "gemini", "openai", "openrouter"];
  }

  _selectKey(keys) {
    // Priority-based selection (lower number = higher priority)
    const sorted = keys.sort((a, b) => (a.priority || 10) - (b.priority || 10));
    return sorted[0];
  }

  async _callProvider(provider, apiKey, prompt, config, stream, res) {
    switch (provider) {
      case "gemini":
        return this._callGemini(apiKey, prompt, config, stream, res);
      case "openai":
        return this._callOpenAI(apiKey, prompt, config, stream, res);
      case "openrouter":
        return this._callOpenRouter(apiKey, prompt, config, stream, res);
      case "omnirouter":
      case "ninerouter":
        return this._callOmniRouter(apiKey, prompt, config, stream, res);
      default:
        throw new Error(`Unknown provider: ${provider}`);
    }
  }

  async _callGemini(apiKey, prompt, config, stream, res) {
    const model = config.textModel || "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${stream ? "streamGenerateContent" : "generateContent"}?key=${apiKey}`;

    if (stream && res) {
      const response = await axios.post(
        url + "&alt=sse",
        {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 65536 },
        },
        { responseType: "stream", timeout: (config.timeout || 180) * 1000 },
      );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      return new Promise((resolve, reject) => {
        let fullText = "";
        response.data.on("data", (chunk) => {
          const text = chunk.toString();
          const lines = text.split("\n").filter((l) => l.startsWith("data: "));
          for (const line of lines) {
            try {
              const json = JSON.parse(line.slice(6));
              const content =
                json.candidates?.[0]?.content?.parts?.[0]?.text || "";
              if (content) {
                fullText += content;
                res.write(`data: ${JSON.stringify({ content })}\n\n`);
              }
            } catch (e) {
              /* skip parse errors */
            }
          }
        });
        response.data.on("end", () => {
          this.lastCallUsage = costTracker.recordTextUsage({
            provider: "gemini",
            model,
            taskTier: config._taskTier || "standard",
            inputTokens: costTracker.estimateTokens(prompt),
            outputTokens: costTracker.estimateTokens(fullText),
            estimated: true,
          });
          res.write(`data: [DONE]\n\n`);
          res.end();
          resolve(fullText);
        });
        response.data.on("error", reject);
      });
    }

    const response = await axios.post(
      url,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 65536 },
      },
      { timeout: (config.timeout || 180) * 1000 },
    );

    const textOut = response.data.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const meta = response.data.usageMetadata || {};
    this.lastCallUsage = costTracker.recordTextUsage({
      provider: "gemini",
      model,
      taskTier: config._taskTier || "standard",
      inputTokens: meta.promptTokenCount || costTracker.estimateTokens(prompt),
      outputTokens: meta.candidatesTokenCount || costTracker.estimateTokens(textOut),
      estimated: !meta.promptTokenCount,
    });

    return textOut;
  }

  async _callOpenAI(apiKey, prompt, config, stream, res) {
    const model = config.textModel || "gpt-4o-mini";
    const safeMaxTokens = Math.min(Number(config.maxTokens) || 16384, 16384);

    if (stream && res) {
      const response = await axios.post(
        "https://api.openai.com/v1/chat/completions",
        {
          model,
          messages: [{ role: "user", content: prompt }],
          stream: true,
          temperature: 0.7,
          max_tokens: safeMaxTokens,
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          responseType: "stream",
          timeout: (config.timeout || 120) * 1000,
        },
      );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      return new Promise((resolve, reject) => {
        let fullText = "";
        response.data.on("data", (chunk) => {
          const lines = chunk
            .toString()
            .split("\n")
            .filter((l) => l.startsWith("data: "));
          for (const line of lines) {
            if (line === "data: [DONE]") continue;
            try {
              const json = JSON.parse(line.slice(6));
              const content = json.choices?.[0]?.delta?.content || "";
              if (content) {
                fullText += content;
                res.write(`data: ${JSON.stringify({ content })}\n\n`);
              }
            } catch (e) {
              /* skip */
            }
          }
        });
        response.data.on("end", () => {
          this.lastCallUsage = costTracker.recordTextUsage({
            provider: "openai",
            model,
            taskTier: config._taskTier || "standard",
            inputTokens: costTracker.estimateTokens(prompt),
            outputTokens: costTracker.estimateTokens(fullText),
            estimated: true,
          });
          res.write(`data: [DONE]\n\n`);
          res.end();
          resolve(fullText);
        });
        response.data.on("error", reject);
      });
    }

    const response = await axios.post(
      "https://api.openai.com/v1/chat/completions",
      {
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        max_tokens: safeMaxTokens,
      },
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: (config.timeout || 120) * 1000,
      },
    );

    const textOut = response.data.choices?.[0]?.message?.content || "";
    const usage = response.data.usage || {};
    this.lastCallUsage = costTracker.recordTextUsage({
      provider: "openai",
      model,
      taskTier: config._taskTier || "standard",
      inputTokens: usage.prompt_tokens || costTracker.estimateTokens(prompt),
      outputTokens: usage.completion_tokens || costTracker.estimateTokens(textOut),
      estimated: !usage.prompt_tokens,
    });

    return textOut;
  }

  async _callOpenRouter(apiKey, prompt, config, stream, res) {
    const model = config.textModel || "google/gemini-2.5-flash";
    // OpenRouter uses same API format as OpenAI
    const baseConfig = { ...config, textModel: model };

    if (stream && res) {
      const response = await axios.post(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          model,
          messages: [{ role: "user", content: prompt }],
          stream: true,
          temperature: 0.7,
        },
        {
          headers: { Authorization: `Bearer ${apiKey}` },
          responseType: "stream",
          timeout: (config.timeout || 120) * 1000,
        },
      );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      return new Promise((resolve, reject) => {
        let fullText = "";
        response.data.on("data", (chunk) => {
          const lines = chunk
            .toString()
            .split("\n")
            .filter((l) => l.startsWith("data: "));
          for (const line of lines) {
            if (line === "data: [DONE]") continue;
            try {
              const json = JSON.parse(line.slice(6));
              const content = json.choices?.[0]?.delta?.content || "";
              if (content) {
                fullText += content;
                res.write(`data: ${JSON.stringify({ content })}\n\n`);
              }
            } catch (e) {
              /* skip */
            }
          }
        });
        response.data.on("end", () => {
          this.lastCallUsage = costTracker.recordTextUsage({
            provider: "openrouter",
            model,
            taskTier: config._taskTier || "standard",
            inputTokens: costTracker.estimateTokens(prompt),
            outputTokens: costTracker.estimateTokens(fullText),
            estimated: true,
          });
          res.write(`data: [DONE]\n\n`);
          res.end();
          resolve(fullText);
        });
        response.data.on("error", reject);
      });
    }

    const response = await axios.post(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
      },
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: (config.timeout || 120) * 1000,
      },
    );

    const textOut = response.data.choices?.[0]?.message?.content || "";
    const usage = response.data.usage || {};
    this.lastCallUsage = costTracker.recordTextUsage({
      provider: "openrouter",
      model,
      taskTier: config._taskTier || "standard",
      inputTokens: usage.prompt_tokens || costTracker.estimateTokens(prompt),
      outputTokens: usage.completion_tokens || costTracker.estimateTokens(textOut),
      nativeCostUsd: typeof usage.cost === "number" ? usage.cost : null,
      estimated: !usage.prompt_tokens,
    });

    return textOut;
  }

  async _callOmniRouter(apiKey, prompt, config, stream, res) {
    const model = config.textModel || process.env.OMNIROUTER_MODEL || "spl";
    const endpoint =
      config.endpoint ||
      process.env.OMNIROUTER_ENDPOINT ||
      (process.env.OMNIROUTER_BASE_URL
        ? `${process.env.OMNIROUTER_BASE_URL.replace(/\/$/, "")}/v1/chat/completions`
        : "");
    if (!endpoint) {
      throw new Error("Chưa cấu hình OMNIROUTER_ENDPOINT hoặc OMNIROUTER_BASE_URL trong biến môi trường");
    }

    if (stream && res) {
      const response = await axios.post(
        endpoint,
        {
          model,
          messages: [{ role: "user", content: prompt }],
          stream: true,
          temperature: 0.7,
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          responseType: "stream",
          timeout: (config.timeout || 180) * 1000,
        },
      );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      return new Promise((resolve, reject) => {
        let fullText = "";
        response.data.on("data", (chunk) => {
          const lines = chunk
            .toString()
            .split("\n")
            .filter((l) => l.startsWith("data: "));
          for (const line of lines) {
            if (line === "data: [DONE]") continue;
            try {
              const json = JSON.parse(line.slice(6));
              const content = json.choices?.[0]?.delta?.content || "";
              if (content) {
                fullText += content;
                res.write(`data: ${JSON.stringify({ content })}\n\n`);
              }
            } catch (e) {
              /* skip */
            }
          }
        });
        response.data.on("end", () => {
          res.write(`data: [DONE]\n\n`);
          res.end();
          resolve(fullText);
        });
        response.data.on("error", reject);
      });
    }

    const response = await axios.post(
      endpoint,
      {
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.7,
        max_tokens: 65536,
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        timeout: (config.timeout || 180) * 1000,
      },
    );

    return response.data.choices?.[0]?.message?.content || "";
  }

  /**
   * Generate an image using AI
   * Provider chain: Gemini → OpenAI → OpenRouter → Photo Stock APIs
   * Supports: Imagen, Gemini native image (flash-image), GPT Image 1/1.5, DALL-E 3, OpenRouter
   * @param {string} prompt - Image description
   * @param {object} settings - App settings with aiProvider config
   * @param {object} options - { width, height, apiKeys, imageType: 'thumbnail'|'section' }
   */
  async generateImage(prompt, settings, options = {}) {
    const imageType = options.imageType || "thumbnail"; // 'thumbnail' or 'section'
    const width = options.width || (imageType === "section" ? 1440 : 1600);
    const height = options.height || (imageType === "section" ? 810 : 900);
    const apiKeys = options.apiKeys || [];
    const filePrefix = imageType === "section" ? "section" : "thumb";
    const routingMode = settings?.aiProvider?.imageRouting || "auto-best";
    const errors = [];

    // Guard when user explicitly selected Meta Muse Image or OpenRouter so it NEVER silently substitutes unrelated stock photos if key/credit is missing
    if (!options.preferRealImages && (routingMode === "muse" || routingMode === "openrouter")) {
      const hasActiveOrKey = apiKeys.some(k => k.provider === "openrouter" && k.active);
      if (!hasActiveOrKey) {
        throw new Error(
          routingMode === "muse"
            ? "Bạn đang chọn Meta Muse Image nhưng chưa có OpenRouter API Key đang bật. Vui lòng thêm OpenRouter Key tại Cài đặt → API Keys (hoặc đổi sang Auto-Best / Gemini Image Free)."
            : "Chưa có OpenRouter API Key đang bật để tạo ảnh. Vui lòng thêm OpenRouter Key tại Cài đặt → API Keys."
        );
      }
    }

    const ratio = width / height;
    let aspectRatio = "16:9";
    if (ratio < 0.8) aspectRatio = "9:16";
    else if (ratio < 1.1) aspectRatio = "1:1";
    else if (ratio < 1.45) aspectRatio = "4:3";

    // Persist base64 OR temporary signed CDN URLs (OpenRouter Muse / OpenAI / 9Router) to local /api/uploads/images/
    const persistGeneratedImage = async (urlOrDataUri, prefix = filePrefix) => {
      if (!urlOrDataUri || typeof urlOrDataUri !== "string") return null;
      if (urlOrDataUri.startsWith("data:image")) {
        return imageStore.normalizeImageUrl(urlOrDataUri, prefix);
      }
      if (/^https?:\/\//i.test(urlOrDataUri)) {
        try {
          const resp = await axios.get(urlOrDataUri, {
            timeout: 30000,
            responseType: "arraybuffer",
            maxContentLength: 15 * 1024 * 1024,
            maxRedirects: 5,
            headers: {
              "User-Agent": "SPLSEO/2.0 (https://seo.splworks.com)",
              "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
          });
          const contentType = (resp.headers["content-type"] || "image/png").split(";")[0].trim().toLowerCase();
          if (contentType.startsWith("image/") && resp.data?.byteLength > 2048) {
            const b64 = Buffer.from(resp.data).toString("base64");
            return imageStore.normalizeImageUrl(`data:${contentType};base64,${b64}`, prefix);
          }
        } catch (dlErr) {
          console.warn(`[AI-Image] Could not persist remote URL locally (${dlErr.message}), returning direct URL.`);
        }
        return urlOrDataUri;
      }
      // Raw base64 fallback
      if (/^[A-Za-z0-9+/=\s]+$/.test(urlOrDataUri.substring(0, 120)) && urlOrDataUri.length > 500) {
        return imageStore.normalizeImageUrl(`data:image/png;base64,${urlOrDataUri.replace(/\s+/g, "")}`, prefix);
      }
      return urlOrDataUri;
    };

    const markImageSuccess = (key, provider, model) => {
      this.lastUsedImageProvider = provider;
      this.lastUsedImageModel = model;
      const isFreeTierMode = routingMode === "auto-free" || provider === "google-search";
      const imgUsage = costTracker.recordImageUsage({
        provider,
        model,
        imageType,
        isFreeKey: isFreeTierMode,
      });
      this.lastImageUsage = imgUsage;
      if (options && typeof options === "object") {
        options.usedImageProvider = provider;
        options.usedImageModel = model;
        options.imageUsageCost = imgUsage;
      }
      if (key?._isSharedPool && (key._forUserId || options?.userId)) {
        try {
          const { consumeCredits } = require("../middleware/ai-credit-tracker");
          consumeCredits(key._forUserId || options.userId, "image").catch(() => {});
        } catch {}
      }
    };

    // Helper: get the right image model from settings based on imageType, sanitizing legacy text-only models
    const getImageModel = (provider) => {
      const cfg = settings?.aiProvider?.[provider] || {};
      let raw =
        (imageType === "section" && cfg.sectionImageModel) ||
        (imageType === "thumbnail" && cfg.thumbnailImageModel) ||
        cfg.imageModel ||
        "";
      raw = String(raw).trim();

      if (provider === "gemini") {
        // Ignore text-only Gemini models accidentally saved in imageModel (e.g., "gemini-2.5-flash")
        if (!raw || (/^gemini-/i.test(raw) && !/image|imagen/i.test(raw))) {
          return "gemini-2.5-flash-image";
        }
        return raw;
      }

      if (provider === "openrouter") {
        if (routingMode === "muse") {
          return raw.toLowerCase().includes("muse") ? raw : "meta/muse-image";
        }
        const invalidOrDeprecated = new Set([
          "",
          "google/gemini-2.0-flash-exp:free",
          "google/gemini-2.5-flash",
          "google/gemini-2.5-flash-preview",
          "google/gemini-2.5-flash-preview-image",
          "google/gemini-3-flash-preview",
        ]);
        if (invalidOrDeprecated.has(raw)) {
          return "meta/muse-image";
        }
        return raw;
      }

      if (provider === "omnirouter" || provider === "ninerouter") {
        return raw || process.env.OMNIROUTER_IMAGE_MODEL || "openrouter/google/gemini-3.1-flash-image-preview";
      }

      return raw || null;
    };

    // Smart Image Routing: determine which AI providers to try (A2)
    const imageChain = options.preferRealImages ? ["google-search"] : this._getImageProviderChain(settings, apiKeys);
    console.log(`[AI-Image] Image routing (${routingMode}): [${imageChain.join(" → ")}] | type: ${imageType} (${aspectRatio})`);

    for (const provider of imageChain) {
      if (provider === "google-search") break;

      // ===== 1. GEMINI Image Generation (Free Tier Nano Banana + Imagen 4.0) =====
      if (provider === "gemini") {
        const geminiKeys = apiKeys.filter(k => k.provider === "gemini" && k.active);
        const geminiKey = this._selectKeyRoundRobin(geminiKeys, "gemini", "image");
        if (!geminiKey) continue;

        const imageModel = getImageModel("gemini");
        const isGeminiNativeImage = (m) =>
          m.includes("image-generation") || m.includes("flash-image") || m.includes("image-preview");

        let triedNative = false;
        // 1a. Gemini Native Image (gemini-2.5-flash-image / gemini-3.1-flash-image-preview)
        if (isGeminiNativeImage(imageModel)) {
          triedNative = true;
          try {
            console.log(`[AI-Image] Trying Gemini Native Image (${imageModel})...`);
            const resp = await axios.post(
              `https://generativelanguage.googleapis.com/v1beta/models/${imageModel}:generateContent?key=${geminiKey.apiKey}`,
              {
                contents: [
                  {
                    parts: [
                      {
                        text: `Generate a single crisp, photorealistic editorial image (${aspectRatio} landscape composition, no text, no watermark): ${prompt}`,
                      },
                    ],
                  },
                ],
                generationConfig: {
                  responseModalities: ["IMAGE", "TEXT"],
                },
              },
              { timeout: 90000 },
            );

            const parts = resp.data?.candidates?.[0]?.content?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                const mimeType = part.inlineData.mimeType || "image/png";
                const savedUrl = await persistGeneratedImage(`data:${mimeType};base64,${part.inlineData.data}`);
                markImageSuccess(geminiKey, "gemini", imageModel);
                console.log(`[AI-Image] ✅ Gemini Native Image success (${imageModel}) → ${savedUrl}`);
                return savedUrl;
              }
            }
            errors.push(`Gemini Native (${imageModel}): No inline image returned`);
            console.warn(`[AI-Image] Gemini Native Image returned no image data, falling back to Imagen...`);
          } catch (e) {
            await this._handleKeyError(geminiKey, e, "gemini");
            const errMsg = e.response?.data?.error?.message || e.message;
            errors.push(`Gemini Native (${imageModel}): ${errMsg}`);
            console.error(`[AI-Image] Gemini Native Image failed:`, errMsg);
          }
        }

        // 1b. Gemini Imagen (imagen-4.0-fast-generate-001)
        if (imageModel.startsWith("imagen") || triedNative) {
          const imagenModel = imageModel.startsWith("imagen") ? imageModel : "imagen-4.0-fast-generate-001";
          try {
            console.log(`[AI-Image] Trying Gemini Imagen (${imagenModel})...`);
            const resp = await axios.post(
              `https://generativelanguage.googleapis.com/v1beta/models/${imagenModel}:generateImages?key=${geminiKey.apiKey}`,
              {
                prompt: prompt.substring(0, 1000),
                config: {
                  numberOfImages: 1,
                  aspectRatio,
                  outputOptions: { mimeType: "image/png" },
                },
              },
              { timeout: 90000 },
            );

            const generated = resp.data?.generatedImages?.[0];
            if (generated?.image?.imageBytes) {
              const savedUrl = await persistGeneratedImage(`data:image/png;base64,${generated.image.imageBytes}`);
              markImageSuccess(geminiKey, "gemini", imagenModel);
              console.log(`[AI-Image] ✅ Gemini Imagen success (${imagenModel}) → ${savedUrl}`);
              return savedUrl;
            }
            if (resp.data?.predictions?.[0]?.bytesBase64Encoded) {
              const mimeType = resp.data.predictions[0].mimeType || "image/png";
              const savedUrl = await persistGeneratedImage(`data:${mimeType};base64,${resp.data.predictions[0].bytesBase64Encoded}`);
              markImageSuccess(geminiKey, "gemini", imagenModel);
              console.log(`[AI-Image] ✅ Gemini Imagen success via predict (${imagenModel}) → ${savedUrl}`);
              return savedUrl;
            }
          } catch (e) {
            await this._handleKeyError(geminiKey, e, "gemini");
            const errMsg = e.response?.data?.error?.message || e.message;
            errors.push(`Gemini Imagen (${imagenModel}): ${errMsg}`);
            console.error(`[AI-Image] Gemini Imagen failed:`, errMsg);

            if (!errMsg.includes("not found")) {
              try {
                const resp2 = await axios.post(
                  `https://generativelanguage.googleapis.com/v1beta/models/${imagenModel}:predict?key=${geminiKey.apiKey}`,
                  {
                    instances: [{ prompt: prompt.substring(0, 1000) }],
                    parameters: { sampleCount: 1, aspectRatio },
                  },
                  { timeout: 90000 },
                );
                if (resp2.data?.predictions?.[0]?.bytesBase64Encoded) {
                  const mimeType = resp2.data.predictions[0].mimeType || "image/png";
                  const savedUrl = await persistGeneratedImage(`data:${mimeType};base64,${resp2.data.predictions[0].bytesBase64Encoded}`);
                  markImageSuccess(geminiKey, "gemini", imagenModel);
                  console.log(`[AI-Image] ✅ Gemini Imagen predict success (${imagenModel}) → ${savedUrl}`);
                  return savedUrl;
                }
              } catch (e2) {
                await this._handleKeyError(geminiKey, e2, "gemini");
                const errMsg2 = e2.response?.data?.error?.message || e2.message;
                errors.push(`Gemini Imagen predict (${imagenModel}): ${errMsg2}`);
              }
            }
          }
        }
      }

      // ===== 2. OPENAI Image Generation =====
      if (provider === "openai") {
        const openaiKeys = apiKeys.filter(k => k.provider === "openai" && k.active);
        const openaiKey = this._selectKeyRoundRobin(openaiKeys, "openai", "image");
        if (!openaiKey) continue;

        const imageModel = getImageModel("openai") || "gpt-image-1";
        let triedGptImage = false;

        if (imageModel.startsWith("gpt-image")) {
          triedGptImage = true;
          try {
            console.log(`[AI-Image] Trying OpenAI GPT Image (${imageModel})...`);
            const size = width > height ? "1536x1024" : width < height ? "1024x1536" : "1024x1024";
            const resp = await axios.post(
              "https://api.openai.com/v1/images/generations",
              {
                model: imageModel,
                prompt: prompt.substring(0, 4000),
                n: 1,
                size,
                quality: imageModel.includes("mini") ? "low" : "high",
              },
              {
                headers: { Authorization: `Bearer ${openaiKey.apiKey}` },
                timeout: 120000,
              },
            );

            const imgData = resp.data?.data?.[0];
            if (imgData?.b64_json) {
              const savedUrl = await persistGeneratedImage(`data:image/png;base64,${imgData.b64_json}`);
              markImageSuccess(openaiKey, "openai", imageModel);
              console.log(`[AI-Image] ✅ OpenAI GPT Image success (${imageModel}) → ${savedUrl}`);
              return savedUrl;
            }
            if (imgData?.url) {
              const savedUrl = await persistGeneratedImage(imgData.url);
              markImageSuccess(openaiKey, "openai", imageModel);
              console.log(`[AI-Image] ✅ OpenAI GPT Image success (${imageModel}) → ${savedUrl}`);
              return savedUrl;
            }
          } catch (e) {
            await this._handleKeyError(openaiKey, e, "openai");
            const errMsg = e.response?.data?.error?.message || e.message;
            errors.push(`OpenAI GPT Image (${imageModel}): ${errMsg}`);
            console.error(`[AI-Image] OpenAI GPT Image failed:`, errMsg);
          }
        }

        if (imageModel.startsWith("dall-e") || triedGptImage) {
          const dalleModel = imageModel.startsWith("dall-e") ? imageModel : "dall-e-3";
          try {
            console.log(`[AI-Image] Trying OpenAI ${dalleModel}...`);
            const size = dalleModel === "dall-e-3"
              ? (width > height ? "1792x1024" : width < height ? "1024x1792" : "1024x1024")
              : "1024x1024";
            const resp = await axios.post(
              "https://api.openai.com/v1/images/generations",
              {
                model: dalleModel,
                prompt: prompt.substring(0, 4000),
                n: 1,
                size,
                quality: "hd",
              },
              {
                headers: { Authorization: `Bearer ${openaiKey.apiKey}` },
                timeout: 120000,
              },
            );

            const rawUrl = resp.data?.data?.[0]?.url;
            if (rawUrl) {
              const savedUrl = await persistGeneratedImage(rawUrl);
              markImageSuccess(openaiKey, "openai", dalleModel);
              console.log(`[AI-Image] ✅ OpenAI ${dalleModel} success → ${savedUrl}`);
              return savedUrl;
            }
          } catch (e) {
            await this._handleKeyError(openaiKey, e, "openai");
            const errMsg = e.response?.data?.error?.message || e.message;
            errors.push(`OpenAI ${dalleModel}: ${errMsg}`);
            console.error(`[AI-Image] OpenAI ${dalleModel} failed:`, errMsg);
          }
        }
      }

      // ===== 3. OPENROUTER Image Generation (Meta Muse Image / FLUX.2 / Gemini Image) =====
      if (provider === "openrouter") {
        const openrouterKeys = apiKeys.filter(k => k.provider === "openrouter" && k.active);
        const orKey = this._selectKeyRoundRobin(openrouterKeys, "openrouter", "image");
        if (!orKey) continue;

        const imageModel = getImageModel("openrouter");
        const orHeaders = {
          Authorization: `Bearer ${orKey.apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://seo.splworks.com",
          "X-Title": "SPLSEO",
        };

        // Dedicated image models (meta/muse-image, flux, sdxl, dall-e, gpt-image, ideogram, recraft, seedream...)
        // use OpenRouter's unified POST /api/v1/images endpoint; multimodal chat models (gemini-*-image*) use /api/v1/chat/completions
        const isDedicatedImagesEndpointModel = (m) =>
          /(?:muse|flux|sdxl|stable-diffusion|dall-e|gpt-image|gpt-5-image|ideogram|recraft|seedream|imagen|playground|auraflow|luma|hidream)/i.test(m);

        let shouldTryChatMultimodal = !isDedicatedImagesEndpointModel(imageModel);

        // 3a. OpenRouter Dedicated Image Generation API (POST https://openrouter.ai/api/v1/images)
        if (isDedicatedImagesEndpointModel(imageModel)) {
          try {
            console.log(`[AI-Image] Trying OpenRouter Images API (${imageModel}, ${aspectRatio})...`);
            const resp = await axios.post(
              "https://openrouter.ai/api/v1/images",
              {
                model: imageModel,
                prompt: prompt.substring(0, 3500),
                aspect_ratio: aspectRatio,
              },
              { headers: orHeaders, timeout: 120000 },
            );

            const item = resp.data?.data?.[0] || resp.data?.images?.[0];
            const b64 = item?.b64_json || item?.b64Json || (typeof item === "string" && item.startsWith("data:image") ? item : null);
            const remoteUrl = item?.url || item?.image_url?.url || (typeof item === "string" && /^https?:\/\//i.test(item) ? item : null);

            if (b64) {
              const dataUri = b64.startsWith("data:image") ? b64 : `data:image/png;base64,${b64}`;
              const savedUrl = await persistGeneratedImage(dataUri);
              markImageSuccess(orKey, "openrouter", imageModel);
              console.log(`[AI-Image] ✅ OpenRouter Images API success (${imageModel}, base64) → ${savedUrl}`);
              return savedUrl;
            }
            if (remoteUrl) {
              const savedUrl = await persistGeneratedImage(remoteUrl);
              markImageSuccess(orKey, "openrouter", imageModel);
              console.log(`[AI-Image] ✅ OpenRouter Images API success (${imageModel}, persisted local) → ${savedUrl}`);
              return savedUrl;
            }
            console.warn(`[AI-Image] OpenRouter /v1/images returned unexpected body:`, JSON.stringify(resp.data).substring(0, 400));
            shouldTryChatMultimodal = true;
          } catch (e) {
            const status = e.response?.status;
            const errMsg = e.response?.data?.error?.message || e.message;
            // If OpenRouter returns auth or insufficient credits when user explicitly chose Muse/OpenRouter, fail fast with clear message!
            if ((routingMode === "muse" || routingMode === "openrouter") && (status === 401 || status === 402 || status === 403)) {
              await this._handleKeyError(orKey, e, "openrouter");
              throw new Error(`OpenRouter (${imageModel}) từ chối tạo ảnh (${status}: ${errMsg}). Vui lòng kiểm tra API Key hoặc số dư OpenRouter.`);
            }
            // If model prefers chat completions with modalities: ["image"], fallback to 3b; otherwise record key error
            if (status === 404 || status === 400 || status === 405 || /chat|modalit/i.test(errMsg)) {
              console.warn(`[AI-Image] OpenRouter /v1/images rejected (${status}: ${errMsg}), retrying via multimodal /v1/chat/completions...`);
              shouldTryChatMultimodal = true;
            } else {
              await this._handleKeyError(orKey, e, "openrouter");
              errors.push(`OpenRouter Images (${imageModel}): ${errMsg}`);
              console.error(`[AI-Image] OpenRouter Images API failed:`, errMsg);
              if (routingMode === "muse") {
                throw new Error(`Meta Muse Image không thể tạo ảnh lúc này (${errMsg}). Vui lòng thử lại hoặc chuyển sang Auto-Best.`);
              }
            }
          }
        }

        // 3b. OpenRouter Multimodal Chat Completions (for google/gemini-2.5-flash-image, gemini-3.1-flash-image-preview, etc.)
        if (shouldTryChatMultimodal) {
          try {
            console.log(`[AI-Image] Trying OpenRouter Multimodal Chat (${imageModel}, ${aspectRatio})...`);
            const resp = await axios.post(
              "https://openrouter.ai/api/v1/chat/completions",
              {
                model: imageModel,
                messages: [
                  {
                    role: "user",
                    content: `Generate 1 crisp, high-resolution image (${aspectRatio} aspect ratio, no text, no watermark): ${prompt}`,
                  },
                ],
                modalities: ["image", "text"],
                image_config: { aspect_ratio: aspectRatio },
              },
              { headers: orHeaders, timeout: 120000 },
            );

            const msg = resp.data?.choices?.[0]?.message;
            if (msg) {
              // Standard OpenRouter 2025-2026 message.images array
              if (Array.isArray(msg.images) && msg.images.length > 0) {
                const imgEntry = msg.images[0];
                const rawImg = imgEntry?.image_url?.url || imgEntry?.url || (typeof imgEntry === "string" ? imgEntry : null);
                if (rawImg) {
                  const savedUrl = await persistGeneratedImage(rawImg);
                  markImageSuccess(orKey, "openrouter", imageModel);
                  console.log(`[AI-Image] ✅ OpenRouter Multimodal success (${imageModel}, message.images) → ${savedUrl}`);
                  return savedUrl;
                }
              }

              // Direct string content (data URI, raw base64, or image URL)
              if (typeof msg.content === "string" && msg.content.trim()) {
                if (msg.content.startsWith("data:image")) {
                  const savedUrl = await persistGeneratedImage(msg.content);
                  markImageSuccess(orKey, "openrouter", imageModel);
                  console.log(`[AI-Image] ✅ OpenRouter success (${imageModel}, data URI) → ${savedUrl}`);
                  return savedUrl;
                }
                if (/^[A-Za-z0-9+/=]+$/.test(msg.content.substring(0, 100)) && msg.content.length > 500) {
                  const savedUrl = await persistGeneratedImage(`data:image/png;base64,${msg.content}`);
                  markImageSuccess(orKey, "openrouter", imageModel);
                  console.log(`[AI-Image] ✅ OpenRouter success (${imageModel}, raw base64) → ${savedUrl}`);
                  return savedUrl;
                }
                const urlMatch = msg.content.match(/https?:\/\/[^\s"')\]]+\.(?:png|jpg|jpeg|webp)/i);
                if (urlMatch) {
                  const savedUrl = await persistGeneratedImage(urlMatch[0]);
                  markImageSuccess(orKey, "openrouter", imageModel);
                  console.log(`[AI-Image] ✅ OpenRouter success (${imageModel}, URL in text) → ${savedUrl}`);
                  return savedUrl;
                }
              }

              // Multipart array content
              if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                  if (part.type === "image_url" && part.image_url?.url) {
                    const savedUrl = await persistGeneratedImage(part.image_url.url);
                    markImageSuccess(orKey, "openrouter", imageModel);
                    console.log(`[AI-Image] ✅ OpenRouter success (${imageModel}, content.image_url) → ${savedUrl}`);
                    return savedUrl;
                  }
                  if (part.type === "image" && part.source?.data) {
                    const mimeType = part.source?.media_type || "image/png";
                    const savedUrl = await persistGeneratedImage(`data:${mimeType};base64,${part.source.data}`);
                    markImageSuccess(orKey, "openrouter", imageModel);
                    console.log(`[AI-Image] ✅ OpenRouter success (${imageModel}, content.image) → ${savedUrl}`);
                    return savedUrl;
                  }
                }
              }
            }
            errors.push(`OpenRouter (${imageModel}): Response contained no image`);
            console.warn("[AI-Image] OpenRouter returned response but no image found:", JSON.stringify(resp.data).substring(0, 400));
          } catch (e) {
            await this._handleKeyError(orKey, e, "openrouter");
            const errMsg = e.response?.data?.error?.message || e.message;
            errors.push(`OpenRouter (${imageModel}): ${errMsg}`);
            console.error("[AI-Image] OpenRouter failed:", errMsg);
          }
        }
      }

      // ===== 3.5. OMNIROUTER / 9ROUTER Image Generation (/v1/images/generations) =====
      if (provider === "omnirouter" || provider === "ninerouter") {
        const omniKeys = apiKeys.filter(k => (k.provider === "omnirouter" || k.provider === "ninerouter") && k.active);
        const omniKey = this._selectKeyRoundRobin(omniKeys, "omnirouter", "image");
        const rawBase =
          settings?.aiProvider?.omnirouter?.endpoint ||
          process.env.OMNIROUTER_BASE_URL ||
          (process.env.OMNIROUTER_ENDPOINT ? process.env.OMNIROUTER_ENDPOINT.replace(/\/v1\/chat\/completions\/?$/i, "") : "");
        if (!omniKey || !rawBase) continue;

        const baseUrl = rawBase.replace(/\/v1\/chat\/completions\/?$/i, "").replace(/\/$/, "");
        const imageModel = getImageModel("omnirouter");
        const size = width > height ? "1280x720" : width < height ? "720x1280" : "1024x1024";

        try {
          console.log(`[AI-Image] Trying OmniRouter/9Router Images (${imageModel})...`);
          const resp = await axios.post(
            `${baseUrl}/v1/images/generations`,
            {
              model: imageModel,
              prompt: prompt.substring(0, 2000),
              n: 1,
              size,
            },
            {
              headers: {
                Authorization: `Bearer ${omniKey.apiKey}`,
                "Content-Type": "application/json",
              },
              timeout: 40000,
            },
          );

          const item = resp.data?.data?.[0];
          if (item?.b64_json) {
            const savedUrl = await persistGeneratedImage(`data:image/png;base64,${item.b64_json}`);
            markImageSuccess(omniKey, "omnirouter", imageModel);
            console.log(`[AI-Image] ✅ OmniRouter Image success (${imageModel}) → ${savedUrl}`);
            return savedUrl;
          }
          if (item?.url) {
            const savedUrl = await persistGeneratedImage(item.url);
            markImageSuccess(omniKey, "omnirouter", imageModel);
            console.log(`[AI-Image] ✅ OmniRouter Image success (${imageModel}) → ${savedUrl}`);
            return savedUrl;
          }
        } catch (e) {
          const errMsg = e.response?.data?.error?.message || e.message;
          errors.push(`OmniRouter (${imageModel}): ${errMsg}`);
          console.warn(`[AI-Image] OmniRouter Image skipped:`, errMsg);
        }
      }
    }

    // ===== 4. Copyright-Free Topic Images — Openverse CC0 / Wikimedia / Bing CC / Google CC =====
    const recordUsedUrl = (u) => {
      if (!u || !options.excludeUrls) return;
      if (options.excludeUrls instanceof Set) options.excludeUrls.add(u);
      else if (Array.isArray(options.excludeUrls) && !options.excludeUrls.includes(u)) options.excludeUrls.push(u);
    };

    const englishVisualQuery = this._extractEnglishVisualKeywords(
      prompt,
      `${options.searchQuery || ""} ${options.fallbackQuery || ""}`
    );
    const rawQueries = [
      englishVisualQuery,
      options.searchQuery,
      options.fallbackQuery,
      this._cleanImageSearchQuery(prompt),
    ].filter(Boolean);

    const uniqueQueries = [...new Set(rawQueries.map(q => this._cleanImageSearchQuery(q)).filter(Boolean))];

    for (const q of uniqueQueries) {
      try {
        console.log(`[AI-Image] 🔍 Auto-searching Copyright-Free Images for: "${q}"...`);
        const candidates = await this.searchRealImages(q, {
          apiKeys,
          excludeUrls: options.excludeUrls,
          strictCopyright: true,
          limit: 10,
          minResults: 4,
        });

        for (const cand of candidates.slice(0, 6)) {
          try {
            const savedLocalUrl = await this.downloadAndStoreImage(cand.url, filePrefix, cand.thumbUrl);
            recordUsedUrl(cand.url);
            if (cand.thumbUrl) recordUsedUrl(cand.thumbUrl);
            markImageSuccess(null, "cc0-stock", cand.source || "CC0 Free");
            console.log(`[AI-Image] ✅ Auto-attached Copyright-Free Image (${cand.source}) → ${savedLocalUrl}`);
            return savedLocalUrl;
          } catch (dlErr) {
            continue;
          }
        }
      } catch (searchErr) {
        errors.push(`FreeImageSearch("${q}"): ${searchErr.message}`);
        console.warn(`[AI-Image] Search failed for "${q}":`, searchErr.message);
      }
    }

    // ===== 5. Photo Stock APIs — Unsplash → Pexels → Pixabay =====
    const cleanPrompt = (options.searchQuery || options.fallbackQuery || prompt).replace(/[^\p{L}\p{N}\s,.-]/gu, "").substring(0, 200).trim();
    const searchKeywords = cleanPrompt.split(/[,.\s]+/).filter(w => w.length > 2).slice(0, 5).join(" ");

    // 5a. Unsplash
    const unsplashKey = apiKeys.find(k => k.provider === "unsplash" && k.active);
    if (unsplashKey) {
      try {
        console.log(`[AI-Image] Trying Unsplash, query: "${searchKeywords}"...`);
        const resp = await axios.get("https://api.unsplash.com/search/photos", {
          params: { query: searchKeywords, per_page: 1, orientation: "landscape", client_id: unsplashKey.apiKey },
          timeout: 10000,
        });
        if (resp.data?.results?.[0]?.urls?.regular) {
          const savedUrl = await persistGeneratedImage(resp.data.results[0].urls.regular);
          markImageSuccess(unsplashKey, "unsplash", "Unsplash");
          console.log("[AI-Image] Unsplash success");
          return savedUrl;
        }
      } catch (e) {
        errors.push(`Unsplash: ${e.message}`);
        console.error("[AI-Image] Unsplash failed:", e.message);
      }
    }

    // 5b. Pexels
    const pexelsKey = apiKeys.find(k => k.provider === "pexels" && k.active);
    if (pexelsKey) {
      try {
        console.log(`[AI-Image] Trying Pexels, query: "${searchKeywords}"...`);
        const resp = await axios.get("https://api.pexels.com/v1/search", {
          headers: { Authorization: pexelsKey.apiKey },
          params: { query: searchKeywords, per_page: 1, orientation: "landscape" },
          timeout: 10000,
        });
        if (resp.data?.photos?.[0]?.src?.large) {
          const savedUrl = await persistGeneratedImage(resp.data.photos[0].src.large);
          markImageSuccess(pexelsKey, "pexels", "Pexels");
          console.log("[AI-Image] Pexels success");
          return savedUrl;
        }
      } catch (e) {
        errors.push(`Pexels: ${e.message}`);
        console.error("[AI-Image] Pexels failed:", e.message);
      }
    }

    // 5c. Pixabay
    const pixabayKey = apiKeys.find(k => k.provider === "pixabay" && k.active);
    if (pixabayKey) {
      try {
        console.log(`[AI-Image] Trying Pixabay, query: "${searchKeywords}"...`);
        const resp = await axios.get("https://pixabay.com/api/", {
          params: { key: pixabayKey.apiKey, q: searchKeywords, per_page: 3, image_type: "photo", orientation: "horizontal", safesearch: "true" },
          timeout: 10000,
        });
        if (resp.data?.hits?.[0]?.largeImageURL) {
          const savedUrl = await persistGeneratedImage(resp.data.hits[0].largeImageURL);
          markImageSuccess(pixabayKey, "pixabay", "Pixabay");
          console.log("[AI-Image] Pixabay success");
          return savedUrl;
        }
      } catch (e) {
        errors.push(`Pixabay: ${e.message}`);
        console.error("[AI-Image] Pixabay failed:", e.message);
      }
    }

    // ===== 6. FREE AI FALLBACK — Pollinations FLUX (NO random Picsum placeholder!) =====
    const downloadAsBase64 = async (url, timeoutMs = 60000) => {
      const resp = await axios.get(url, {
        timeout: timeoutMs,
        responseType: "arraybuffer",
        maxContentLength: 10 * 1024 * 1024,
        maxRedirects: 5,
      });
      const contentType = resp.headers["content-type"] || "image/jpeg";
      const base64 = Buffer.from(resp.data).toString("base64");
      return `data:${contentType};base64,${base64}`;
    };

    try {
      const encodedPrompt = encodeURIComponent(prompt.substring(0, 650));
      const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${width}&height=${height}&model=flux&nologo=true&seed=${Date.now()}`;
      console.log(`[AI-Image] Trying Pollinations FLUX fallback...`);

      const base64DataUri = await downloadAsBase64(pollinationsUrl, 90000);
      const pollinUrl = imageStore.normalizeImageUrl(base64DataUri, filePrefix);
      markImageSuccess(null, "pollinations", "flux");
      console.log(`[AI-Image] Pollinations FLUX success → ${pollinUrl}`);
      return pollinUrl;
    } catch (e) {
      errors.push(`Pollinations.ai: ${e.message}`);
      console.error(`[AI-Image] Pollinations.ai failed:`, e.message);
    }

    const allErrors = errors.join("; ");
    console.error("[AI-Image] All providers failed:", allErrors);
    throw new Error(`Tất cả provider tạo ảnh đều thất bại. ${allErrors}`);
  }
}

module.exports = new AiService();

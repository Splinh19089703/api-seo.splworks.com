const express = require("express");
const router = express.Router();
const axios = require("axios");
const storage = require("../services/storage");
const wpService = require("../services/wp-service");
const aiService = require("../services/ai-service");
const costTracker = require("../services/ai-cost-tracker");
const { getLicenseData } = require("../middleware/license-middleware");

const API_KEY_LIMITS_BY_PLAN = {
  trial: 0,
  basic: 2,
  pro: 5,
  agency: 20,
  unlimited: 999999,
};

function requireAdmin(req, res) {
  if (req.isAdmin) return true;
  res.status(403).json({ error: "Chỉ admin được phép thay đổi cấu hình hệ thống" });
  return false;
}

function getApiKeyLimit(license) {
  if (typeof license?.limits?.maxUserApiKeys === "number") {
    return license.limits.maxUserApiKeys;
  }
  return API_KEY_LIMITS_BY_PLAN[license?.plan] ?? 0;
}

// GET AI Token & USD/VND Cost Report (Admin margin & retainer cost tracking)
router.get("/cost-report", async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;
    const report = await costTracker.getCostReport();
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST Reset in-memory session cost counter
router.post("/cost-report/reset", async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;
    costTracker.resetSessionCostSummary();
    res.json({ success: true, report: await costTracker.getCostReport() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET settings
router.get("/", async (req, res) => {
  try {
    const settings = await storage.getSettings();
    if (!req.isAdmin && settings && typeof settings === "object") {
      // Mask any secret-like keys in global settings for non-admin users
      const sanitized = {};
      for (const [k, v] of Object.entries(settings)) {
        if (/key|secret|token|password/i.test(k) && typeof v === "string" && v) {
          sanitized[k] = "••••••••";
        } else {
          sanitized[k] = v;
        }
      }
      return res.json(sanitized);
    }
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT update settings
router.put("/", async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;
    const current = await storage.getSettings();
    const updated = { ...current, ...req.body };
    await storage.saveSettings(updated);
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// === API Keys ===
router.get("/api-keys", async (req, res) => {
  try {
    const keys = await storage.getAllForUser("api-keys", req.userId);
    const keysWithCooldown = keys.map((k) => {
      const cooldownUntil = aiService.cooldowns?.[k.id];
      let cooldownSecondsLeft = 0;
      if (cooldownUntil && cooldownUntil > Date.now()) {
        cooldownSecondsLeft = Math.ceil((cooldownUntil - Date.now()) / 1000);
      }
      const rawKey = String(k.apiKey || "");
      const maskedKey = rawKey.length > 4 ? `...${rawKey.slice(-4)}` : "••••";
      return {
        ...k,
        apiKey: maskedKey,
        cooldownSecondsLeft,
      };
    });
    res.json(keysWithCooldown);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/api-keys", async (req, res) => {
  try {
    const existingKeys = await storage.getAllForUser("api-keys", req.userId);
    const licenseData = await getLicenseData(req);
    const maxKeys = req.isAdmin ? 999999 : getApiKeyLimit(licenseData?.license);

    if (maxKeys < 999999 && existingKeys.length >= maxKeys) {
      return res.status(403).json({
        error: "LIMIT_EXCEEDED",
        message: maxKeys <= 0
          ? "Gói hiện tại dùng AI credit chung và chưa hỗ trợ thêm API key riêng. Vui lòng nâng cấp lên Basic trở lên để thêm key."
          : `Gói hiện tại chỉ cho phép tối đa ${maxKeys} API key riêng. Vui lòng nâng cấp nếu cần thêm key.`,
        limit: maxKeys,
        current: existingKeys.length,
      });
    }

    const key = await storage.createForUser("api-keys", {
      name: req.body.name,
      provider: req.body.provider,
      apiKey: req.body.apiKey,
      dailyLimit: req.body.dailyLimit || 1500,
      priority: req.body.priority || 1,
      active: req.body.active !== false,
      usageToday: 0,
    }, req.userId);
    const rawKey = String(key.apiKey || "");
    res.status(201).json({
      ...key,
      apiKey: rawKey.length > 4 ? `...${rawKey.slice(-4)}` : "••••",
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete("/api-keys/:id", async (req, res) => {
  try {
    const existing = await storage.getByIdForUser("api-keys", req.params.id, req.userId);
    if (!existing) return res.status(404).json({ error: "Key not found" });
    await storage.delete("api-keys", req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put("/api-keys/:id", async (req, res) => {
  try {
    const existing = await storage.getByIdForUser("api-keys", req.params.id, req.userId);
    if (!existing) return res.status(404).json({ error: "Key not found" });
    const updates = {
      name: req.body.name,
      provider: req.body.provider,
      dailyLimit: req.body.dailyLimit,
      priority: req.body.priority,
      active: req.body.active,
    };
    if (
      req.body.apiKey &&
      typeof req.body.apiKey === "string" &&
      !req.body.apiKey.startsWith("...") &&
      req.body.apiKey !== "••••"
    ) {
      updates.apiKey = req.body.apiKey.trim();
    }
    const updated = await storage.update("api-keys", req.params.id, updates);
    if (!updated) return res.status(404).json({ error: "Key not found" });
    res.json({
      ...updated,
      apiKey: updated.apiKey ? `...${String(updated.apiKey).slice(-4)}` : "••••",
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Test an API key without saving it
router.post("/api-keys/test", async (req, res) => {
  const { provider, apiKey } = req.body;
  if (!provider || !apiKey)
    return res
      .status(400)
      .json({ success: false, message: "Provider và API key là bắt buộc" });

  try {
    if (provider === "gemini") {
      const resp = await axios.get(
        "https://generativelanguage.googleapis.com/v1beta/models",
        {
          headers: { "x-goog-api-key": apiKey },
          timeout: 10000,
        },
      );
      if (resp.data?.models)
        return res.json({
          success: true,
          message: `✅ Gemini API key hoạt động! (${resp.data.models.length} models khả dụng)`,
        });
      return res.json({ success: false, message: "❌ Key không hợp lệ" });
    }

    if (provider === "openai") {
      const resp = await axios.get("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      });
      if (resp.data?.data)
        return res.json({
          success: true,
          message: "✅ OpenAI API key hoạt động!",
        });
      return res.json({ success: false, message: "❌ Key không hợp lệ" });
    }

    if (provider === "openrouter") {
      const resp = await axios.get("https://openrouter.ai/api/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      });
      if (resp.data?.data)
        return res.json({
          success: true,
          message: "✅ OpenRouter API key hoạt động!",
        });
      return res.json({ success: false, message: "❌ Key không hợp lệ" });
    }

    res.json({ success: false, message: "Provider không được hỗ trợ" });
  } catch (error) {
    const msg = error.response?.data?.error?.message || error.message;
    res.json({ success: false, message: `❌ Lỗi: ${msg}` });
  }
});

// === WordPress Sites ===
router.get("/wp-sites", async (req, res) => {
  try {
    const sites = await storage.getAllForUser("wp-sites", req.userId);
    const maskedSites = sites.map((s) => ({
      ...s,
      appPassword: s.appPassword ? "••••••••" : "",
      pluginApiKey: s.pluginApiKey ? "••••••••" : null,
      webhookSecret: s.webhookSecret ? "••••••••" : null,
    }));
    res.json(maskedSites);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/wp-sites", async (req, res) => {
  try {
    let site = await storage.createForUser("wp-sites", {
      name: req.body.name,
      siteUrl: req.body.siteUrl,
      username: req.body.username || "",
      appPassword: req.body.appPassword || "",
      // SPLSEO Plugin connection (optional, preferred over App Password)
      pluginApiKey: req.body.pluginApiKey || null,
      webhookSecret: req.body.webhookSecret || null,
      connectionMode: req.body.pluginApiKey ? "plugin" : "rest-api",
      pluginCapabilities: null,
      categories: [],
      lastTestOk: null,
      lastTestAt: null,
      lastTestMessage: null,
    }, req.userId);

    // Auto-test connection right after creating site & sync webhookSecret from plugin
    try {
      const testRes = await wpService.testConnection(site);
      site = await storage.update("wp-sites", site.id, {
        connectionMode: testRes.connectionMode || site.connectionMode,
        pluginCapabilities: testRes.capabilities || site.pluginCapabilities,
        ...(!site.webhookSecret && testRes.webhook_secret
          ? { webhookSecret: testRes.webhook_secret }
          : {}),
        lastTestOk: testRes.success,
        lastTestAt: new Date().toISOString(),
        lastTestMessage: testRes.message,
      });
    } catch {}

    res.status(201).json({
      ...site,
      appPassword: site.appPassword ? "••••••••" : "",
      pluginApiKey: site.pluginApiKey ? "••••••••" : null,
      webhookSecret: site.webhookSecret ? "••••••••" : null,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /wp-sites/:id/test-plugin — Test SPLSEO Plugin connection
router.post("/wp-sites/:id/test-plugin", async (req, res) => {
  try {
    const site = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (!site.pluginApiKey) return res.status(400).json({ error: "Plugin API Key chưa được cấu hình" });

    const { webhook_secret: syncedWebhookSecret, ...publicResult } = await wpService.connectViaPlugin(site);

    await storage.update("wp-sites", req.params.id, {
      connectionMode: publicResult.success ? 'plugin' : site.connectionMode,
      pluginCapabilities: publicResult.success ? publicResult.capabilities : null,
      ...(publicResult.plugin_version ? { pluginVersion: publicResult.plugin_version } : {}),
      ...(!site.webhookSecret && syncedWebhookSecret
        ? { webhookSecret: syncedWebhookSecret }
        : {}),
      lastTestOk: publicResult.success,
      lastTestAt: new Date().toISOString(),
      lastTestMessage: publicResult.success ? `✅ Plugin v${publicResult.plugin_version} — ${publicResult.capabilities?.seo_plugin || 'no SEO plugin'}${publicResult.capabilities?.woocommerce ? ' + WooCommerce' : ''}` : publicResult.message,
    });

    res.json(publicResult);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// PUT /wp-sites/:id — Edit site credentials inline (Task 4)
router.put("/wp-sites/:id", async (req, res) => {
  try {
    const existing = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!existing) return res.status(404).json({ error: "Site not found" });

    const updates = {
      name: req.body.name ?? existing.name,
      siteUrl: req.body.siteUrl ?? existing.siteUrl,
      username: req.body.username ?? existing.username,
      // Only update secrets if a new non-masked value is provided
      ...(req.body.appPassword && req.body.appPassword !== "••••••••"
        ? { appPassword: req.body.appPassword }
        : {}),
      ...(req.body.pluginApiKey && req.body.pluginApiKey !== "••••••••"
        ? { pluginApiKey: req.body.pluginApiKey, connectionMode: "plugin" }
        : {}),
      ...(req.body.webhookSecret && req.body.webhookSecret !== "••••••••"
        ? { webhookSecret: req.body.webhookSecret }
        : {}),
      // Reset test status when credentials change
      lastTestOk: null,
      lastTestAt: null,
      lastTestMessage: "Thông tin đã thay đổi — cần kiểm tra lại",
    };

    const updated = await storage.update("wp-sites", req.params.id, updates);
    res.json({
      ...updated,
      appPassword: updated.appPassword ? "••••••••" : "",
      pluginApiKey: updated.pluginApiKey ? "••••••••" : null,
      webhookSecret: updated.webhookSecret ? "••••••••" : null,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/wp-sites/:id/test", async (req, res) => {
  try {
    const site = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!site) return res.status(404).json({ error: "Site not found" });

    const { webhook_secret: syncedWebhookSecret, ...publicResult } = await wpService.testConnection(site);

    // Persist test result so UI can show status badge without re-testing
    await storage.update("wp-sites", req.params.id, {
      ...(publicResult.connectionMode ? { connectionMode: publicResult.connectionMode } : {}),
      ...(publicResult.capabilities ? { pluginCapabilities: publicResult.capabilities } : {}),
      ...(publicResult.plugin_version ? { pluginVersion: publicResult.plugin_version } : {}),
      ...(!site.webhookSecret && syncedWebhookSecret
        ? { webhookSecret: syncedWebhookSecret }
        : {}),
      lastTestOk: publicResult.success,
      lastTestAt: new Date().toISOString(),
      lastTestMessage: publicResult.message,
    });

    res.json(publicResult);
  } catch (error) {
    const msg = error.message;
    const ownedSite = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!ownedSite) {
      return res.status(404).json({ success: false, message: "Site not found" });
    }
    // Persist failure too
    try {
      await storage.update("wp-sites", req.params.id, {
        lastTestOk: false,
        lastTestAt: new Date().toISOString(),
        lastTestMessage: `❌ ${msg}`,
      });
    } catch {}
    res.status(500).json({ success: false, message: `❌ ${msg}` });
  }
});

router.post("/wp-sites/:id/sync-categories", async (req, res) => {
  try {
    const site = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!site) return res.status(404).json({ error: "Site not found" });
    const categories = await wpService.syncCategories(site);
    await storage.update("wp-sites", req.params.id, { categories });
    res.json(categories);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete("/wp-sites/:id", async (req, res) => {
  try {
    const site = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
    if (!site) return res.status(404).json({ error: "Site not found" });
    await storage.delete("wp-sites", req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// === SPLSEO Connector v2.0 Remote Control (Switches, Redirects 301, 404 Monitor, /llms.txt) ===
async function getOwnedPluginSiteOrError(req, res) {
  const site = await storage.getByIdForUser("wp-sites", req.params.id, req.userId);
  if (!site) {
    res.status(404).json({ error: "Không tìm thấy kết nối WordPress" });
    return null;
  }
  if (!site.pluginApiKey) {
    res.status(400).json({ error: "Site này chưa cấu hình SPLSEO Plugin API Key. Hãy cài SPLSEO Connector v2.0 và nhập API Key." });
    return null;
  }
  return site;
}

function formatRemotePluginError(err) {
  const status = err.response?.status;
  if (status === 404) {
    return "Website đang chạy bản SPLSEO Connector v1.0 cũ. Hãy tải bản v2.0 (.zip) cập nhật lên WordPress để mở khóa bộ Công tắc 0-Bloat, Redirect 301 & /llms.txt!";
  }
  return err.response?.data?.message || err.message || "Lỗi giao tiếp với SPLSEO Connector Plugin";
}

router.get("/wp-sites/:id/plugin-switches", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.getPluginSwitches(site);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.post("/wp-sites/:id/plugin-switches", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.updatePluginSwitches(site, req.body?.switches || req.body || {});
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.get("/wp-sites/:id/plugin-redirects", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.getPluginRedirects(site, Number(req.query.limit) || 200);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.post("/wp-sites/:id/plugin-redirects", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.savePluginRedirect(site, req.body || {});
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.delete("/wp-sites/:id/plugin-redirects/:ruleId", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.deletePluginRedirect(site, req.params.ruleId);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.get("/wp-sites/:id/plugin-404-logs", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.getPlugin404Logs(site, Number(req.query.limit) || 100);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.delete("/wp-sites/:id/plugin-404-logs", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.clearPlugin404Logs(site);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

router.get("/wp-sites/:id/plugin-llms-preview", async (req, res) => {
  try {
    const site = await getOwnedPluginSiteOrError(req, res);
    if (!site) return;
    const data = await wpService.getPluginLlmsPreview(site);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: formatRemotePluginError(err) });
  }
});

// === Prompt Templates ===
router.get("/prompts", async (req, res) => {
  try {
    let prompts = await storage.getAllForUser("prompts", req.userId);
    if (prompts.length === 0) {
      // Seed default prompts
      const defaults = [
        {
          name: "Phân tích chuẩn",
          type: "research",
          isDefault: true,
          content:
            "Xác định search intent chính xác - Phân tích đối tượng mục tiêu - Tìm các từ khóa liên quan (LSI keywords) - Liệt kê các câu hỏi người đọc có thể có - Xác định các điểm chính cần bao quát",
        },
        {
          name: "Phong cách chuẩn",
          type: "write-article",
          isDefault: true,
          content:
            "PHONG CÁCH VIẾT: Giọng văn chuyên nghiệp, trang nhã, chỉn chu và đáng tin cậy chuẩn doanh nghiệp B2B - Mở đầu bằng 1 câu hook thực tế - Xen kẽ ví dụ thực tế, con số minh họa và số liệu cụ thể - Liên kết giữa các phần mượt mà, có transition tự nhiên - TUYỆT ĐỐI KHÔNG dùng tiếng lóng, khẩu ngữ suồng sã hay từ ngữ thiếu trang nhã - KHÔNG viết theo kiểu template/công thức sáo rỗng",
        },
        {
          name: "Thumbnail chuẩn",
          type: "thumbnail",
          isDefault: true,
          content:
            "PHONG CÁCH: Thiết kế chuyên nghiệp, hiện đại, bắt mắt - Bảng màu sống động nhưng hài hòa - Điểm nhấn thị giác liên quan chủ đề - Phong cách minh họa hoặc ảnh chuyên nghiệp",
        },
        {
          name: "Section Image chuẩn",
          type: "section-image",
          isDefault: true,
          content:
            "PHONG CÁCH: Minh họa cụ thể, trực quan liên quan đến nội dung section - Phong cách hiện đại, chuyên nghiệp - Phù hợp với các ảnh section khác trong bài",
        },
      ];
      for (const d of defaults) {
        await storage.createForUser("prompts", d, req.userId);
      }
      prompts = await storage.getAllForUser("prompts", req.userId);
    }
    res.json(prompts);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post("/prompts", async (req, res) => {
  try {
    const { name, type, content, isDefault } = req.body;
    if (!name || !name.trim() || !content || !content.trim() || !type) {
      return res.status(400).json({ error: "Vui lòng điền đầy đủ tên, loại và nội dung prompt" });
    }

    // If marked as default, unset isDefault for other prompts of same type
    if (isDefault) {
      const allPrompts = await storage.getAllForUser("prompts", req.userId);
      for (const p of allPrompts) {
        if (p.type === type && p.isDefault) {
          await storage.update("prompts", p.id, { isDefault: false });
        }
      }
    }

    const prompt = await storage.createForUser("prompts", {
      name: name.trim(),
      type,
      content: content.trim(),
      isDefault: Boolean(isDefault),
    }, req.userId);
    res.status(201).json(prompt);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put("/prompts/:id", async (req, res) => {
  try {
    let existing = await storage.getByIdForUser("prompts", req.params.id, req.userId);
    if (!existing) {
      const raw = await storage.getById("prompts", req.params.id);
      if (raw && (!raw.userId || req.isAdmin)) {
        existing = raw;
      }
    }
    if (!existing) return res.status(404).json({ error: "Prompt không tồn tại" });

    const { userId: _userId, ...updates } = req.body;
    const targetType = updates.type || existing.type;

    // If updating to default, unset isDefault for other prompts of same type
    if (updates.isDefault) {
      const allPrompts = await storage.getAllForUser("prompts", req.userId);
      for (const p of allPrompts) {
        if (p.type === targetType && p.id !== req.params.id && p.isDefault) {
          await storage.update("prompts", p.id, { isDefault: false });
        }
      }
    }

    const cleanUpdates = {};
    if (updates.name !== undefined) cleanUpdates.name = updates.name.trim();
    if (updates.type !== undefined) cleanUpdates.type = updates.type;
    if (updates.content !== undefined) cleanUpdates.content = updates.content.trim();
    if (updates.isDefault !== undefined) cleanUpdates.isDefault = Boolean(updates.isDefault);
    cleanUpdates.userId = req.userId || existing.userId;

    const prompt = await storage.update("prompts", req.params.id, cleanUpdates);
    if (!prompt) return res.status(404).json({ error: "Prompt không tồn tại" });
    res.json(prompt);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete("/prompts/:id", async (req, res) => {
  try {
    let prompt = await storage.getByIdForUser("prompts", req.params.id, req.userId);
    if (!prompt) {
      const raw = await storage.getById("prompts", req.params.id);
      if (raw && (!raw.userId || req.isAdmin)) {
        prompt = raw;
      }
    }
    if (!prompt) return res.status(404).json({ error: "Prompt không tồn tại" });
    await storage.delete("prompts", req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// === Admin: Migrate Legacy Data ===
// Assigns all orphaned records (no userId) to the current logged-in user
router.post("/migrate-legacy-data", async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;
    const targetUserId = req.userId;
    if (!targetUserId || targetUserId === "unknown") {
      return res.status(400).json({ error: "Không xác định được userId. Hãy đăng nhập trước." });
    }
    const result = storage.migrateOrphanedRecords(targetUserId);
    res.json({ 
      success: true, 
      message: `Đã chuyển ${result.migrated} records cho userId: ${targetUserId}`,
      ...result,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// === Clear Cache ===
router.post("/clear-cache", async (req, res) => {
  try {
    if (!requireAdmin(req, res)) return;
    const deletedCount = await storage.clearAllCache();
    res.json({ success: true, message: `Đã xóa thành công ${deletedCount} phản hồi lưu trong bộ nhớ đệm.` });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;

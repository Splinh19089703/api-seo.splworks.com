const rawAxios = require("axios");
const fs = require('fs');
const path = require('path');
const imageStore = require('./image-store');
const {
  assertSafeExternalUrl,
  safeHttpAgent,
  safeHttpsAgent,
} = require('../utils/ssrf-guard');

// Hardened axios instance blocking SSRF & DNS-rebinding redirects to internal IPs
const axios = rawAxios.create({
  httpAgent: safeHttpAgent,
  httpsAgent: safeHttpsAgent,
});

class WpService {
  /**
   * Helper cho axios headers với User-Agent chuẩn
   */
  _headers(customHeaders = {}) {
    return {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 SPLSEO/1.0",
      ...customHeaders,
    };
  }

  /**
   * Build axios auth + headers config supporting both SPLSEO Plugin API Key & WP Application Password
   */
  _authConfig(config, customHeaders = {}) {
    const cleanPass = (config.appPassword || "").replace(/\s+/g, "");
    const hasBasicAuth = Boolean(config.username && cleanPass && cleanPass !== "••••••••");
    const hasPluginKey = Boolean(config.pluginApiKey && config.pluginApiKey !== "••••••••");

    return {
      ...(hasBasicAuth ? { auth: { username: config.username, password: cleanPass } } : {}),
      headers: this._headers({
        ...(hasPluginKey ? { "X-SPLSEO-Key": config.pluginApiKey } : {}),
        ...customHeaders,
      }),
    };
  }

  /**
   * Test WordPress connection (supports SPLSEO Connector Plugin or Application Password)
   */
  async testConnection(config) {
    const cleanPass = (config.appPassword || "").replace(/\s+/g, "");
    const hasBasicAuth = Boolean(config.username && cleanPass && cleanPass !== "••••••••");
    const hasPluginKey = Boolean(config.pluginApiKey && config.pluginApiKey !== "••••••••");

    // 1. Prefer SPLSEO Connector Plugin when pluginApiKey is configured
    if (hasPluginKey && (config.connectionMode === "plugin" || !hasBasicAuth)) {
      const pluginRes = await this.connectViaPlugin(config);
      if (pluginRes.success) {
        return {
          success: true,
          connectionMode: "plugin",
          capabilities: pluginRes.capabilities || null,
          plugin_version: pluginRes.plugin_version || "1.0.0",
          webhook_secret: pluginRes.webhook_secret || null,
          message: `✅ Plugin v${pluginRes.plugin_version || "1.0"} — ${pluginRes.capabilities?.seo_plugin || "no SEO plugin"}${pluginRes.capabilities?.woocommerce ? " + WooCommerce" : ""}`,
        };
      }
      if (!hasBasicAuth) {
        return pluginRes;
      }
    }

    // 2. Test via WP REST API (Application Password or X-SPLSEO-Key)
    try {
      const url = await this._resolveWpUrl(config.siteUrl, "/wp/v2/categories?per_page=1");
      await axios.get(url, {
        ...this._authConfig(config),
        timeout: 10000,
      });
      // If plugin key is also present, enrich with plugin capabilities if available
      if (hasPluginKey) {
        const pluginRes = await this.connectViaPlugin(config);
        if (pluginRes.success) {
          return {
            success: true,
            connectionMode: "plugin",
            capabilities: pluginRes.capabilities || null,
            plugin_version: pluginRes.plugin_version || "1.0.0",
            webhook_secret: pluginRes.webhook_secret || null,
            message: `✅ Kết nối thành công (Plugin v${pluginRes.plugin_version || "1.0"} · ${pluginRes.capabilities?.seo_plugin || "WP REST"})`,
          };
        }
      }
      return { success: true, message: "Kết nối thành công!" };
    } catch (error) {
      // Fallback to plugin connection test if Basic Auth failed
      if (hasPluginKey) {
        const pluginRes = await this.connectViaPlugin(config);
        if (pluginRes.success) {
          return {
            success: true,
            connectionMode: "plugin",
            capabilities: pluginRes.capabilities || null,
            plugin_version: pluginRes.plugin_version || "1.0.0",
            webhook_secret: pluginRes.webhook_secret || null,
            message: `✅ Plugin v${pluginRes.plugin_version || "1.0"} — ${pluginRes.capabilities?.seo_plugin || "no SEO plugin"}${pluginRes.capabilities?.woocommerce ? " + WooCommerce" : ""}`,
          };
        }
      }
      return { success: false, message: `Lỗi kết nối: ${error.response?.data?.message || error.message}` };
    }
  }

  /**
   * Sync categories from WordPress
   */
  async syncCategories(config) {
    const url = await this._resolveWpUrl(config.siteUrl, "/wp/v2/categories?per_page=100");
    const response = await axios.get(url, {
      ...this._authConfig(config),
      timeout: 10000,
    });
    return response.data.map((cat) => ({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      count: cat.count,
    }));
  }

  /**
   * Publish article to WordPress
   */
  async publish(config, article) {
    // Automatically upload any local /api/uploads/images/... inside article HTML to WordPress Media Library
    let processedContent = article.content || "";
    const localImgRegex = /src=["']((?:https?:\/\/[^"']+)?\/api\/uploads\/images\/[^"']+)["']/gi;
    const localUrls = new Set();
    let match;
    while ((match = localImgRegex.exec(processedContent)) !== null) {
      localUrls.add(match[1]);
    }

    for (const rawSrc of localUrls) {
      try {
        const relativePath = rawSrc.replace(/^https?:\/\/[^/]+/i, "");
        const uploaded = await this.uploadImage(config, relativePath, article.title || "");
        if (uploaded?.url) {
          processedContent = processedContent.split(rawSrc).join(uploaded.url);
        }
      } catch (e) {
        console.warn(`[WP-Publish] Failed to upload section image ${rawSrc} to WP media:`, e.message);
      }
    }

    const postData = {
      title: article.title,
      content: processedContent,
      status: article.status || "draft",
      categories: article.categories || [],
      tags: article.tags || [],
      meta: {},
      seo: {
        title: article.metaTitle || "",
        description: article.metaDescription || "",
        focus_keyword: article.focusKeyword || "",
      },
    };

    // Featured image (thumbnail)
    if (article.featuredMediaId) {
      postData.featured_media = article.featuredMediaId;
    }

    // Yoast SEO meta
    if (article.metaTitle) postData.meta.yoast_wpseo_title = article.metaTitle;
    if (article.metaDescription)
      postData.meta.yoast_wpseo_metadesc = article.metaDescription;
    if (article.focusKeyword)
      postData.meta.yoast_wpseo_focuskw = article.focusKeyword;

    // RankMath SEO meta (auto-fill if RankMath is active)
    if (article.metaTitle) {
      postData.meta.rank_math_title = article.metaTitle;
      postData.meta.rank_math_og_title = article.metaTitle;
    }
    if (article.metaDescription) {
      postData.meta.rank_math_description = article.metaDescription;
      postData.meta.rank_math_og_description = article.metaDescription;
    }
    if (article.focusKeyword) {
      postData.meta.rank_math_focus_keyword = article.focusKeyword;
    }

    // Slug from focus keyword (SEO-friendly URL)
    if (article.slug) {
      postData.slug = article.slug;
    }

    const cleanPass = (config.appPassword || "").replace(/\s+/g, "");
    const hasBasicAuth = Boolean(config.username && cleanPass && cleanPass !== "••••••••");
    const hasPluginKey = Boolean(config.pluginApiKey && config.pluginApiKey !== "••••••••");

    // Try plugin POST /splseo/v1/posts first if only pluginApiKey is configured
    if (hasPluginKey && !hasBasicAuth) {
      try {
        const pluginUrl = await this._pluginUrl(config, "/posts");
        const pluginResp = await axios.post(pluginUrl, postData, {
          headers: this._pluginHeaders(config),
          timeout: 30000,
        });
        if (pluginResp.data?.id) {
          const pData = pluginResp.data;
          return {
            id: pData.id,
            link: pData.link || pData.url,
            previewLink: pData.status === "draft"
              ? `${config.siteUrl}/wp-admin/post.php?post=${pData.id}&action=preview`
              : (pData.link || pData.url),
            status: pData.status,
            title: pData.title?.rendered || pData.title || article.title,
          };
        }
      } catch (e) {
        console.warn("[WP-Publish] Plugin /splseo/v1/posts fallback to /wp/v2/posts:", e.message);
      }
    }

    const url = await this._resolveWpUrl(config.siteUrl, "/wp/v2/posts");
    const response = await axios.post(url, postData, {
      ...this._authConfig(config, { "Content-Type": "application/json" }),
      timeout: 30000,
    });

    // Sync SEO meta via SPLSEO Connector plugin if pluginApiKey is configured
    if (hasPluginKey && response.data?.id && (article.metaTitle || article.metaDescription || article.focusKeyword)) {
      try {
        await this.updatePluginPost(config, response.data.id, {
          seo: {
            title: article.metaTitle || "",
            description: article.metaDescription || "",
            focus_keyword: article.focusKeyword || "",
          },
          splseo_status: "optimized",
        });
      } catch {}
    }

    return {
      id: response.data.id,
      link: response.data.link,
      // Draft posts cần login admin mới xem được — dùng preview link
      previewLink: response.data.status === "draft"
        ? `${config.siteUrl}/wp-admin/post.php?post=${response.data.id}&action=preview`
        : response.data.link,
      status: response.data.status,
      title: response.data.title?.rendered || response.data.title || article.title,
    };
  }

  /**
   * Upload image to WordPress
   */
  async uploadImage(config, imageUrl, altText = "") {
    let buffer;
    let mimeType = 'image/jpeg';
    let filename;

    // Ưu tiên đọc file local nếu URL là /api/uploads/images/
    const localPath = imageStore.getFilePath(imageUrl);
    if (localPath) {
      buffer = fs.readFileSync(localPath);
      const ext = path.extname(localPath).toLowerCase().replace('.', '');
      mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      filename = `ai-image-${Date.now()}.${ext}`;
    } else {
      // Fallback: download từ URL (URL ngoài, Unsplash, Pexels...) — chặn SSRF
      const safeImageUrl = await assertSafeExternalUrl(imageUrl);
      const imageResponse = await axios.get(safeImageUrl, {
        responseType: "arraybuffer",
        timeout: 30000,
        headers: this._headers(),
      });
      buffer = Buffer.from(imageResponse.data);
      const ctHeader = imageResponse.headers['content-type'] || 'image/jpeg';
      mimeType = ctHeader.split(';')[0].trim();
      const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
      filename = `ai-image-${Date.now()}.${ext}`;
    }

    const url = await this._resolveWpUrl(config.siteUrl, "/wp/v2/media");
    const response = await axios.post(url, buffer, {
      ...this._authConfig(config, {
        "Content-Type": mimeType,
        "Content-Disposition": `attachment; filename="${filename}"`,
      }),
      timeout: 60000,
    });

    return {
      id: response.data.id,
      url: response.data.source_url,
      alt: altText,
    };
  }

  // ===========================
  // URL Resolution Helpers
  // ===========================

  /**
   * Auto-discover correct WP REST API URL
   * Tries: /wp-json/ → /wp/wp-json/ → ?rest_route= (query fallback)
   */
  async _resolveWpUrl(siteUrl, path) {
    const safeSiteUrl = await assertSafeExternalUrl(siteUrl);
    const base = safeSiteUrl.replace(/\/$/, "");
    // If path has query params, handle differently
    const [pathPart, queryPart] = path.split("?");
    const qs = queryPart ? `&${queryPart}` : "";
    
    const candidates = [
      `${base}/?rest_route=${pathPart}${qs}`,
      `${base}/wp-json${pathPart}${queryPart ? '?' + queryPart : ''}`,
      `${base}/wp/wp-json${pathPart}${queryPart ? '?' + queryPart : ''}`,
    ];
    for (const url of candidates) {
      try {
        const probe = await axios.get(url, {
          headers: this._headers(),
          timeout: 5000,
          validateStatus: () => true, // don't throw on any status
          maxRedirects: 2,
        });
        // Accept: 200, 201, 401 (route exists and accessible)
        if (probe.status === 200 || probe.status === 201 || probe.status === 401) return url;
      } catch {}
    }
    // Fallback: query param mode (always works)
    return `${base}/?rest_route=${pathPart}${qs}`;
  }

  /**
   * Auto-discover correct SPLSEO plugin REST URL
   */
  async _pluginUrl(config, path) {
    return this._resolveWpUrl(config.siteUrl, `/splseo/v1${path}`);
  }

  // ===========================
  // SPLSEO Plugin Endpoints
  // ===========================

  /**
   * Build headers for plugin API requests
   */
  _pluginHeaders(config) {
    return {
      "X-SPLSEO-Key": config.pluginApiKey,
      "Content-Type": "application/json",
    };
  }

  /**
   * Test connection via SPLSEO Plugin
   */
  async connectViaPlugin(config) {
    try {
      const url = await this._pluginUrl(config, "/connect");
      const resp = await axios.get(url, {
        headers: this._pluginHeaders(config),
        timeout: 10000,
      });
      return { success: true, ...resp.data };
    } catch (error) {
      const msg = error.response?.data?.message || error.message;
      return { success: false, message: `Lỗi: ${msg}` };
    }
  }

  /**
   * Get posts via plugin API (includes SEO meta)
   */
  async getPluginPosts(config, params = {}) {
    const url = await this._pluginUrl(config, "/posts");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      params: {
        page: params.page || 1,
        per_page: params.perPage || 20,
        search: params.search || "",
        status: params.status || "any",
        splseo_status: params.splseoStatus || "",
      },
      timeout: 15000,
    });
    return resp.data;
  }

  /**
   * Get single post via plugin API
   */
  async getPluginPost(config, postId) {
    const url = await this._pluginUrl(config, `/post/${postId}`);
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 15000,
    });
    return resp.data;
  }

  /**
   * Update post content + SEO meta via plugin
   */
  async updatePluginPost(config, postId, data) {
    const url = await this._pluginUrl(config, `/post/${postId}/update`);
    const resp = await axios.post(url, data, {
      headers: this._pluginHeaders(config),
      timeout: 30000,
    });
    return resp.data;
  }

  /**
   * Find a WordPress post or page by public URL / permalink
   * Supports SPLSEO Connector Plugin API first, then falls back to /wp/v2/posts & /wp/v2/pages
   */
  async findPostByUrl(config, targetUrl) {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return null;
    }
    const cleanTarget = targetUrl.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
    const segments = parsed.pathname.split("/").filter(Boolean);
    const rawSlug = segments.length > 0 ? decodeURIComponent(segments[segments.length - 1]) : "";
    const slug = rawSlug.replace(/\.(html|php|htm)$/i, "");

    const cleanPass = (config.appPassword || "").replace(/\s+/g, "");
    const hasBasicAuth = Boolean(config.username && cleanPass && cleanPass !== "••••••••");
    const hasPluginKey = Boolean(config.pluginApiKey && config.pluginApiKey !== "••••••••");

    // 1. Try SPLSEO Connector Plugin API (works even when FastPanel/Nginx strips Basic Auth)
    if (hasPluginKey && slug) {
      for (const searchTerm of [slug.replace(/-/g, " "), slug]) {
        try {
          const listResp = await this.getPluginPosts(config, {
            search: searchTerm,
            perPage: 25,
            status: "any",
          });
          const candidates = listResp?.posts || [];
          const matched = candidates.find((p) => {
            const pUrl = String(p.url || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
            return p.slug === slug || pUrl === cleanTarget;
          });
          if (matched?.id) {
            const full = await this.getPluginPost(config, matched.id);
            return {
              id: full.id,
              postType: "post",
              via: "plugin",
              title: full.title || "",
              slug: full.slug || slug,
              url: full.url || targetUrl,
              content: full.content || "",
              excerpt: full.excerpt || "",
              seo: {
                title: full.seo?.title || "",
                description: full.seo?.description || "",
                focus_keyword: full.seo?.focus_keyword || "",
              },
            };
          }
        } catch {}
      }
    }

    // 2. Fallback to standard WP REST API (/wp/v2/posts and /wp/v2/pages)
    if (slug && (hasBasicAuth || hasPluginKey)) {
      for (const postType of ["posts", "pages"]) {
        for (const ctx of ["edit", "view"]) {
          try {
            const wpUrl = await this._resolveWpUrl(
              config.siteUrl,
              `/wp/v2/${postType}?slug=${encodeURIComponent(slug)}${ctx === "edit" ? "&context=edit" : ""}`
            );
            const resp = await axios.get(wpUrl, {
              ...this._authConfig(config),
              timeout: 12000,
            });
            const item = Array.isArray(resp.data) ? resp.data[0] : null;
            if (item?.id) {
              const meta = item.meta || {};
              return {
                id: item.id,
                postType: postType === "pages" ? "page" : "post",
                via: "wp-rest",
                title: item.title?.raw || item.title?.rendered || "",
                slug: item.slug || slug,
                url: item.link || targetUrl,
                content: item.content?.raw ?? item.content?.rendered ?? "",
                excerpt: item.excerpt?.raw ?? item.excerpt?.rendered ?? "",
                seo: {
                  title: meta.rank_math_title || meta.yoast_wpseo_title || "",
                  description: meta.rank_math_description || meta.yoast_wpseo_metadesc || "",
                  focus_keyword: meta.rank_math_focus_keyword || meta.yoast_wpseo_focuskw || "",
                },
              };
            }
          } catch {}
        }
      }
    }

    return null;
  }

  /**
   * Update an existing post/page universally (Plugin API preferred for posts, WP REST fallback)
   */
  async updatePostUniversal(config, postId, payload = {}, postType = "post") {
    const cleanPass = (config.appPassword || "").replace(/\s+/g, "");
    const hasBasicAuth = Boolean(config.username && cleanPass && cleanPass !== "••••••••");
    const hasPluginKey = Boolean(config.pluginApiKey && config.pluginApiKey !== "••••••••");

    if (hasPluginKey && (postType === "post" || postType === "page")) {
      try {
        const pluginBody = {
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.content !== undefined ? { content: payload.content } : {}),
          ...(payload.excerpt !== undefined ? { excerpt: payload.excerpt } : {}),
          ...(payload.seo ? { seo: payload.seo } : {}),
          splseo_status: "optimized",
          optimized_by: payload.optimizedBy || "gsc_optimizer",
        };
        const updated = await this.updatePluginPost(config, postId, pluginBody);
        if (updated?.success || updated?.post) {
          return {
            success: true,
            via: "plugin",
            id: postId,
            url: updated.post?.url || null,
            post: updated.post || null,
          };
        }
      } catch (err) {
        if (!hasBasicAuth) throw err;
      }
    }

    const endpoint = postType === "page" ? `/wp/v2/pages/${postId}` : `/wp/v2/posts/${postId}`;
    const wpUrl = await this._resolveWpUrl(config.siteUrl, endpoint);
    const wpBody = {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.content !== undefined ? { content: payload.content } : {}),
      ...(payload.excerpt !== undefined ? { excerpt: payload.excerpt } : {}),
    };
    if (payload.seo) {
      wpBody.meta = {};
      if (payload.seo.title !== undefined) {
        wpBody.meta.rank_math_title = payload.seo.title;
        wpBody.meta.rank_math_og_title = payload.seo.title;
        wpBody.meta.yoast_wpseo_title = payload.seo.title;
      }
      if (payload.seo.description !== undefined) {
        wpBody.meta.rank_math_description = payload.seo.description;
        wpBody.meta.rank_math_og_description = payload.seo.description;
        wpBody.meta.yoast_wpseo_metadesc = payload.seo.description;
      }
      if (payload.seo.focus_keyword !== undefined) {
        wpBody.meta.rank_math_focus_keyword = payload.seo.focus_keyword;
        wpBody.meta.yoast_wpseo_focuskw = payload.seo.focus_keyword;
      }
    }

    const resp = await axios.post(wpUrl, wpBody, {
      ...this._authConfig(config, { "Content-Type": "application/json" }),
      timeout: 30000,
    });
    return {
      success: true,
      via: "wp-rest",
      id: resp.data?.id || postId,
      url: resp.data?.link || null,
    };
  }

  /**
   * Update SPLSEO status via plugin
   */
  async updatePluginStatus(config, postId, status) {
    const url = await this._pluginUrl(config, `/post/${postId}/status`);
    const resp = await axios.post(url, { status }, {
      headers: this._pluginHeaders(config),
      timeout: 10000,
    });
    return resp.data;
  }

  /**
   * Get site stats via plugin
   */
  async getPluginStats(config) {
    const url = await this._pluginUrl(config, "/stats");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 10000,
    });
    return resp.data;
  }

  // ===========================
  // WooCommerce via Plugin
  // ===========================

  /**
   * Get WooCommerce products
   */
  async getProducts(config, params = {}) {
    const url = await this._pluginUrl(config, "/products");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      params: {
        page: params.page || 1,
        per_page: params.perPage || 20,
        search: params.search || "",
        category: params.category || "",
      },
      timeout: 15000,
    });
    return resp.data;
  }

  /**
   * Get single product detail
   */
  async getProduct(config, productId) {
    const url = await this._pluginUrl(config, `/product/${productId}`);
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 15000,
    });
    return resp.data;
  }

  /**
   * Update product description + SEO
   */
  async updateProduct(config, productId, data) {
    const url = await this._pluginUrl(config, `/product/${productId}/update`);
    const resp = await axios.post(url, data, {
      headers: this._pluginHeaders(config),
      timeout: 30000,
    });
    return resp.data;
  }

  /**
   * Get product stats
   */
  async getProductStats(config) {
    const url = await this._pluginUrl(config, "/product-stats");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 10000,
    });
    return resp.data;
  }

  // ===========================
  // SPLSEO Connector v2.0 Remote Optimization Controls
  // ===========================

  async getPluginSwitches(config) {
    const url = await this._pluginUrl(config, "/switches");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 12000,
    });
    return resp.data;
  }

  async updatePluginSwitches(config, switches = {}) {
    const url = await this._pluginUrl(config, "/switches");
    const resp = await axios.post(url, { switches }, {
      headers: this._pluginHeaders(config),
      timeout: 15000,
    });
    return resp.data;
  }

  async getPluginRedirects(config, limit = 200) {
    const url = await this._pluginUrl(config, "/redirects");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      params: { limit },
      timeout: 12000,
    });
    return resp.data;
  }

  async savePluginRedirect(config, payload = {}) {
    const url = await this._pluginUrl(config, "/redirects");
    const resp = await axios.post(url, payload, {
      headers: this._pluginHeaders(config),
      timeout: 15000,
    });
    return resp.data;
  }

  async deletePluginRedirect(config, redirectId) {
    const url = await this._pluginUrl(config, `/redirects/${encodeURIComponent(redirectId)}`);
    const resp = await axios.delete(url, {
      headers: this._pluginHeaders(config),
      timeout: 12000,
    });
    return resp.data;
  }

  async getPlugin404Logs(config, limit = 100) {
    const url = await this._pluginUrl(config, "/404-logs");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      params: { limit },
      timeout: 12000,
    });
    return resp.data;
  }

  async clearPlugin404Logs(config) {
    const url = await this._pluginUrl(config, "/404-logs");
    const resp = await axios.delete(url, {
      headers: this._pluginHeaders(config),
      timeout: 12000,
    });
    return resp.data;
  }

  async getPluginLlmsPreview(config) {
    const url = await this._pluginUrl(config, "/llms-preview");
    const resp = await axios.get(url, {
      headers: this._pluginHeaders(config),
      timeout: 15000,
    });
    return resp.data;
  }
}

module.exports = new WpService();

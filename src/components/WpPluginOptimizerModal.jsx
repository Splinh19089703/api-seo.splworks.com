import { useState, useEffect, useCallback } from "react";
import { api } from "../api";

export default function WpPluginOptimizerModal({ site, onClose }) {
  const [tab, setTab] = useState("switches"); // switches | redirects | llms
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState(null);

  // Switches state
  const [switches, setSwitches] = useState({});
  const [schema, setSchema] = useState([]);
  const [pluginMeta, setPluginMeta] = useState({ version: "2.0.0", gdWebp: true, llmsUrl: "" });
  const [savingSwitches, setSavingSwitches] = useState(false);

  // Redirects & 404 state
  const [redirects, setRedirects] = useState([]);
  const [logs404, setLogs404] = useState([]);
  const [redLoading, setRedLoading] = useState(false);
  const [newRule, setNewRule] = useState({
    source_path: "",
    target_url: "",
    status_code: 301,
    note: "",
  });
  const [addingRule, setAddingRule] = useState(false);

  // llms.txt preview state
  const [llmsData, setLlmsData] = useState(null);
  const [llmsLoading, setLlmsLoading] = useState(false);

  const loadSwitches = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.getWpPluginSwitches(site.id);
      setSwitches(res.switches || {});
      setSchema(res.schema || []);
      setPluginMeta({
        version: res.plugin_version || "2.0.0",
        gdWebp: Boolean(res.gd_webp_supported),
        llmsUrl: res.llms_txt_url || `${site.siteUrl}/llms.txt`,
      });
    } catch (e) {
      setError(e.message || "Không thể tải cấu hình SPLSEO Connector v2.0");
    } finally {
      setLoading(false);
    }
  }, [site.id, site.siteUrl]);

  const loadRedirectsAnd404 = useCallback(async () => {
    setRedLoading(true);
    try {
      const [rRes, lRes] = await Promise.all([
        api.getWpPluginRedirects(site.id),
        api.getWpPlugin404Logs(site.id),
      ]);
      setRedirects(rRes.redirects || []);
      setLogs404(lRes.logs || []);
    } catch (e) {
      setBanner({ type: "error", text: e.message });
    } finally {
      setRedLoading(false);
    }
  }, [site.id]);

  const loadLlmsPreview = useCallback(async () => {
    setLlmsLoading(true);
    try {
      const res = await api.getWpPluginLlmsPreview(site.id);
      setLlmsData(res);
    } catch (e) {
      setBanner({ type: "error", text: e.message });
    } finally {
      setLlmsLoading(false);
    }
  }, [site.id]);

  useEffect(() => {
    loadSwitches();
  }, [loadSwitches]);

  useEffect(() => {
    if (!error && tab === "redirects") {
      loadRedirectsAnd404();
    } else if (!error && tab === "llms") {
      loadLlmsPreview();
    }
  }, [tab, error, loadRedirectsAnd404, loadLlmsPreview]);

  const handleSaveSwitches = async () => {
    setSavingSwitches(true);
    setBanner(null);
    try {
      const res = await api.updateWpPluginSwitches(site.id, switches);
      setSwitches(res.switches || switches);
      setBanner({
        type: "success",
        text: "✅ Đã đồng bộ cấu hình Công tắc 0-Bloat trực tiếp lên WordPress!",
      });
    } catch (e) {
      setBanner({ type: "error", text: e.message });
    } finally {
      setSavingSwitches(false);
    }
  };

  const handleAddRedirect = async (e) => {
    e?.preventDefault();
    if (!newRule.source_path.trim()) return;
    setAddingRule(true);
    setBanner(null);
    try {
      const res = await api.saveWpPluginRedirect(site.id, newRule);
      const flatNote = res.redirect?.chain_flattened
        ? " (Đã tự động gộp chuỗi chuyển hướng nhiều bước thành 1 bước chuẩn SEO!)"
        : "";
      setBanner({
        type: "success",
        text: `✅ Đã lưu quy tắc chuyển hướng ${res.redirect?.source_path || newRule.source_path}!${flatNote}`,
      });
      setNewRule({ source_path: "", target_url: "", status_code: 301, note: "" });
      await loadRedirectsAnd404();
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    } finally {
      setAddingRule(false);
    }
  };

  const handleDeleteRedirect = async (id) => {
    if (!confirm("Xóa quy tắc chuyển hướng này trên WordPress?")) return;
    try {
      await api.deleteWpPluginRedirect(site.id, id);
      await loadRedirectsAnd404();
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    }
  };

  const handleClear404 = async () => {
    if (!confirm("Dọn sạch toàn bộ nhật ký lỗi 404 trên WordPress?")) return;
    try {
      await api.clearWpPlugin404Logs(site.id);
      setLogs404([]);
    } catch (err) {
      setBanner({ type: "error", text: err.message });
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.68)",
        zIndex: 1300,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          width: "100%",
          maxWidth: 880,
          maxHeight: "90vh",
          overflowY: "auto",
          padding: 22,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            marginBottom: 14,
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h2 style={{ margin: 0, fontSize: 17 }}>
                ⚙️ Điều khiển Tối ưu WordPress từ xa — {site.name}
              </h2>
              <span
                style={{
                  fontSize: 11,
                  padding: "2px 9px",
                  borderRadius: 999,
                  background: "rgba(16,185,129,0.15)",
                  color: "#10b981",
                  fontWeight: 700,
                }}
              >
                Plugin v{pluginMeta.version} · 0-Bloat
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
              {site.siteUrl} · Công tắc nào tắt sẽ không nạp hook trên WordPress (siêu nhẹ, không đụng RankMath/Yoast).
            </div>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>

        {loading ? (
          <div style={{ padding: "44px 16px", textAlign: "center", color: "var(--text-muted)" }}>
            ⏳ Đang kết nối tới SPLSEO Connector v2.0 trên {site.siteUrl}...
          </div>
        ) : error ? (
          <div
            style={{
              padding: 18,
              borderRadius: 10,
              background: "rgba(245,158,11,0.1)",
              border: "1px solid rgba(245,158,11,0.35)",
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 14, color: "#f59e0b", marginBottom: 8 }}>
              ⚠️ {error}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 14, lineHeight: 1.6 }}>
              Cách cập nhật trong 20 giây: Bấm tải file <strong>splseo-connector.zip (v2.0)</strong> dưới đây → vào{" "}
              <strong>WordPress Admin → Plugins → Thêm mới → Tải plugin lên</strong> → chọn <strong>Thay thế bản hiện tại bằng bản tải lên</strong> (API Key cũ được giữ nguyên 100%).
            </div>
            <a
              href="/splseo-connector.zip"
              download="splseo-connector.zip"
              className="btn btn-primary btn-sm"
              style={{ textDecoration: "none", display: "inline-block" }}
            >
              📥 Tải SPLSEO Connector v2.0 (.zip)
            </a>
          </div>
        ) : (
          <>
            {/* Navigation Tabs */}
            <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
              {[
                { id: "switches", label: "⚡ Công tắc Tối ưu (0-Bloat)" },
                { id: "redirects", label: "🔀 Redirect 301 & Lỗi 404" },
                { id: "llms", label: "🤖 Bản đồ AI /llms.txt" },
              ].map((t) => (
                <button
                  key={t.id}
                  className={`btn btn-sm ${tab === t.id ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    setBanner(null);
                    setTab(t.id);
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {banner && (
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: 8,
                  marginBottom: 14,
                  fontSize: 12.5,
                  fontWeight: 600,
                  background: banner.type === "success" ? "rgba(16,185,129,0.1)" : "rgba(239,68,68,0.1)",
                  border: `1px solid ${banner.type === "success" ? "rgba(16,185,129,0.35)" : "rgba(239,68,68,0.35)"}`,
                  color: banner.type === "success" ? "#10b981" : "#ef4444",
                }}
              >
                {banner.text}
              </div>
            )}

            {/* TAB 1: MODULAR SWITCHES */}
            {tab === "switches" && (
              <div>
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  {schema.map((group) => (
                    <div
                      key={group.group}
                      style={{
                        border: "1px solid var(--border-light)",
                        borderRadius: 10,
                        padding: 14,
                      }}
                    >
                      <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>{group.title}</h4>
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {(group.items || []).map((item) => {
                          const val = switches[item.key];
                          if (item.type === "boolean") {
                            const on = Boolean(val);
                            return (
                              <div
                                key={item.key}
                                style={{
                                  display: "flex",
                                  alignItems: "flex-start",
                                  gap: 12,
                                  padding: "8px 10px",
                                  borderRadius: 8,
                                  background: "var(--bg-secondary)",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSwitches((prev) => ({ ...prev, [item.key]: !on }))
                                  }
                                  style={{
                                    width: 42,
                                    height: 22,
                                    borderRadius: 12,
                                    border: "none",
                                    cursor: "pointer",
                                    background: on ? "#10b981" : "rgba(148,163,184,0.35)",
                                    position: "relative",
                                    flexShrink: 0,
                                    marginTop: 2,
                                  }}
                                >
                                  <span
                                    style={{
                                      position: "absolute",
                                      top: 2,
                                      left: on ? 22 : 2,
                                      width: 18,
                                      height: 18,
                                      borderRadius: "50%",
                                      background: "#fff",
                                      transition: "left 0.15s",
                                    }}
                                  />
                                </button>
                                <div>
                                  <div style={{ fontSize: 13, fontWeight: 600 }}>{item.label}</div>
                                  {item.desc && (
                                    <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                                      {item.desc}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div key={item.key} style={{ paddingLeft: 54 }}>
                              <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                                {item.label}
                              </label>
                              {item.type === "textarea" ? (
                                <textarea
                                  rows={3}
                                  value={val ?? ""}
                                  placeholder={item.placeholder || ""}
                                  onChange={(e) =>
                                    setSwitches((prev) => ({ ...prev, [item.key]: e.target.value }))
                                  }
                                  style={{ width: "100%", fontSize: 12.5 }}
                                />
                              ) : item.type === "select" ? (
                                <select
                                  value={val ?? ""}
                                  onChange={(e) =>
                                    setSwitches((prev) => ({ ...prev, [item.key]: e.target.value }))
                                  }
                                  style={{ fontSize: 12.5 }}
                                >
                                  {Object.entries(item.options || {}).map(([k, lbl]) => (
                                    <option key={k} value={k}>
                                      {lbl}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  type={item.type === "number" ? "number" : "text"}
                                  min={item.min}
                                  max={item.max}
                                  value={val ?? ""}
                                  placeholder={item.placeholder || ""}
                                  onChange={(e) =>
                                    setSwitches((prev) => ({ ...prev, [item.key]: e.target.value }))
                                  }
                                  style={{
                                    width: item.type === "number" ? 120 : "100%",
                                    fontSize: 12.5,
                                  }}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16 }}>
                  <button className="btn btn-secondary" onClick={onClose}>
                    Đóng
                  </button>
                  <button
                    className="btn btn-primary"
                    style={{ background: "#10b981", borderColor: "#10b981" }}
                    disabled={savingSwitches}
                    onClick={handleSaveSwitches}
                  >
                    {savingSwitches ? "⏳ Đang đồng bộ lên WP..." : "💾 Lưu Công tắc lên WordPress"}
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: REDIRECTS 301 & 404 MONITOR */}
            {tab === "redirects" && (
              <div>
                <form
                  onSubmit={handleAddRedirect}
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    border: "1px solid var(--border-light)",
                    marginBottom: 16,
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>
                    ➕ Tạo Redirect mới (Tự chống vòng lặp & gộp chuỗi chuyển hướng 1 bước)
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                      gap: 10,
                    }}
                  >
                    <div>
                      <label style={{ display: "block", fontSize: 11.5, marginBottom: 4 }}>
                        Đường dẫn cũ (Source Path) *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="/bai-cu-doi-url"
                        value={newRule.source_path}
                        onChange={(e) => setNewRule({ ...newRule, source_path: e.target.value })}
                        style={{ width: "100%", fontSize: 12.5 }}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11.5, marginBottom: 4 }}>
                        URL đích mới {Number(newRule.status_code) === 410 ? "(410 không cần)" : "*"}
                      </label>
                      <input
                        type="text"
                        placeholder="/bai-moi-chuan-seo"
                        disabled={Number(newRule.status_code) === 410}
                        value={newRule.target_url}
                        onChange={(e) => setNewRule({ ...newRule, target_url: e.target.value })}
                        style={{ width: "100%", fontSize: 12.5 }}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11.5, marginBottom: 4 }}>Mã HTTP</label>
                      <select
                        value={newRule.status_code}
                        onChange={(e) =>
                          setNewRule({ ...newRule, status_code: Number(e.target.value) })
                        }
                        style={{ width: "100%", fontSize: 12.5 }}
                      >
                        <option value={301}>301 — Vĩnh viễn (Chuẩn SEO)</option>
                        <option value={302}>302 — Tạm thời</option>
                        <option value={307}>307 — Tạm thời (Giữ Method)</option>
                        <option value={410}>410 — Đã gỡ vĩnh viễn (Gone)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11.5, marginBottom: 4 }}>Ghi chú</label>
                      <input
                        type="text"
                        placeholder="Gộp bài trùng / cứu 404"
                        value={newRule.note}
                        onChange={(e) => setNewRule({ ...newRule, note: e.target.value })}
                        style={{ width: "100%", fontSize: 12.5 }}
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={addingRule}
                    style={{ marginTop: 10 }}
                  >
                    {addingRule ? "⏳ Đang lưu..." : "➕ Lưu Quy tắc lên WordPress"}
                  </button>
                </form>

                {redLoading ? (
                  <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
                    ⏳ Đang tải danh sách Redirect & Nhật ký 404...
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    {/* Active Redirects */}
                    <div style={{ border: "1px solid var(--border-light)", borderRadius: 10, padding: 14 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                        🔀 Quy tắc Redirect đang chạy ({redirects.length})
                      </div>
                      {redirects.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                          Chưa có quy tắc Redirect nào.
                        </div>
                      ) : (
                        <div style={{ maxHeight: 220, overflowY: "auto" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                            <thead>
                              <tr style={{ borderBottom: "1px solid var(--border-light)", textAlign: "left" }}>
                                <th style={{ padding: "6px 8px" }}>Nguồn</th>
                                <th style={{ padding: "6px 8px" }}>Đích</th>
                                <th style={{ padding: "6px 8px", width: 60 }}>Mã</th>
                                <th style={{ padding: "6px 8px", width: 65 }}>Hits</th>
                                <th style={{ padding: "6px 8px", width: 70, textAlign: "right" }}>Xóa</th>
                              </tr>
                            </thead>
                            <tbody>
                              {redirects.map((r) => (
                                <tr key={r.id} style={{ borderBottom: "1px solid var(--border-light)" }}>
                                  <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>{r.source_path}</td>
                                  <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>
                                    {Number(r.status_code) === 410 ? "(410 Gone)" : r.target_url}
                                  </td>
                                  <td style={{ padding: "6px 8px", fontWeight: 700, color: "#10b981" }}>
                                    {r.status_code}
                                  </td>
                                  <td style={{ padding: "6px 8px" }}>{r.hits}</td>
                                  <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: "1px 7px", fontSize: 11 }}
                                      onClick={() => handleDeleteRedirect(r.id)}
                                    >
                                      🗑️
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* 404 Monitor */}
                    <div style={{ border: "1px solid var(--border-light)", borderRadius: 10, padding: 14 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                          🚨 Nhật ký URL lỗi 404 ({logs404.length})
                        </span>
                        {logs404.length > 0 && (
                          <button className="btn btn-secondary btn-sm" onClick={handleClear404}>
                            🧹 Xóa log 404
                          </button>
                        )}
                      </div>
                      {logs404.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: "#10b981" }}>
                          🎉 Website chưa ghi nhận lỗi 404 nào!
                        </div>
                      ) : (
                        <div style={{ maxHeight: 220, overflowY: "auto" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                            <thead>
                              <tr style={{ borderBottom: "1px solid var(--border-light)", textAlign: "left" }}>
                                <th style={{ padding: "6px 8px" }}>Đường dẫn lỗi 404</th>
                                <th style={{ padding: "6px 8px", width: 70 }}>Lượt gặp</th>
                                <th style={{ padding: "6px 8px", width: 130, textAlign: "right" }}>Hành động</th>
                              </tr>
                            </thead>
                            <tbody>
                              {logs404.map((log) => (
                                <tr key={log.id} style={{ borderBottom: "1px solid var(--border-light)" }}>
                                  <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>
                                    {log.request_path}
                                  </td>
                                  <td style={{ padding: "6px 8px", fontWeight: 700, color: "#ef4444" }}>
                                    {log.hits}
                                  </td>
                                  <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      style={{ padding: "2px 8px", fontSize: 11 }}
                                      onClick={() =>
                                        setNewRule((prev) => ({
                                          ...prev,
                                          source_path: log.request_path,
                                          status_code: 301,
                                          note: "Cứu link gãy 404",
                                        }))
                                      }
                                    >
                                      🔀 Điền 301 lên trên
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: /llms.txt LIVE PREVIEW */}
            {tab === "llms" && (
              <div>
                {llmsLoading ? (
                  <div style={{ padding: 30, textAlign: "center", color: "var(--text-muted)" }}>
                    ⏳ Đang kết xuất bản đồ /llms.txt trực tiếp từ WordPress...
                  </div>
                ) : llmsData ? (
                  <div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 10,
                        marginBottom: 10,
                      }}
                    >
                      <div style={{ fontSize: 12.5 }}>
                        Trạng thái:{" "}
                        <strong style={{ color: llmsData.enabled ? "#10b981" : "#f59e0b" }}>
                          {llmsData.enabled ? "🟢 Đang xuất công khai" : "🟡 Đang tắt (bật ở tab Công tắc)"}
                        </strong>{" "}
                        · URL:{" "}
                        <a href={llmsData.url} target="_blank" rel="noopener noreferrer">
                          {llmsData.url} ↗
                        </a>
                      </div>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          navigator.clipboard.writeText(llmsData.content || "");
                          setBanner({ type: "success", text: "📋 Đã sao chép nội dung /llms.txt!" });
                        }}
                      >
                        📋 Copy Markdown
                      </button>
                    </div>
                    <textarea
                      rows={16}
                      readOnly
                      value={llmsData.content || ""}
                      style={{
                        width: "100%",
                        fontFamily: "monospace",
                        fontSize: 12,
                        background: "#0f172a",
                        color: "#e2e8f0",
                        padding: 12,
                        borderRadius: 8,
                      }}
                    />
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

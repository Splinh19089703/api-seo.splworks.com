import { useState, useEffect } from "react";
import { api } from "../api";

function shortPath(url = "") {
  return String(url || "").replace(/^https?:\/\/[^/]+/i, "") || "/";
}

function posBadgeColor(pos) {
  if (pos <= 3) return "#10b981";
  if (pos <= 10) return "#6366f1";
  if (pos <= 20) return "#f59e0b";
  return "#ef4444";
}

export default function GscActionRadarPanel({ siteUrl, days = 28 }) {
  const [radar, setRadar] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [bucket, setBucket] = useState("striking"); // striking | decay | cannibal | ctr | history

  // Revisions history tab
  const [revisions, setRevisions] = useState([]);
  const [revLoading, setRevLoading] = useState(false);
  const [undoingId, setUndoingId] = useState("");

  // Post Optimizer Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState("striking_h2"); // striking_h2 | ctr_meta | decay_refresh
  const [targetPage, setTargetPage] = useState("");
  const [targetQueries, setTargetQueries] = useState([]);
  const [inspecting, setInspecting] = useState(false);
  const [pageInfo, setPageInfo] = useState(null);

  const [generating, setGenerating] = useState(false);
  const [aiResult, setAiResult] = useState(null);
  const [editedHtml, setEditedHtml] = useState("");
  const [editedMetaTitle, setEditedMetaTitle] = useState("");
  const [editedMetaDesc, setEditedMetaDesc] = useState("");
  const [editedFocusKw, setEditedFocusKw] = useState("");

  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'success'|'error', text, revisionId }

  useEffect(() => {
    if (siteUrl) {
      loadRadar(false);
    }
  }, [siteUrl, days]);

  const loadRadar = async (force = false) => {
    if (!siteUrl) return;
    setLoading(true);
    setError("");
    try {
      const data = await api.gscActionRadar({ siteUrl, days, refresh: force });
      setRadar(data);
    } catch (e) {
      setError(e?.message || "Không thể tải GSC Action Radar");
    } finally {
      setLoading(false);
    }
  };

  const loadAllRevisions = async () => {
    setRevLoading(true);
    try {
      const res = await api.gscRevisions("");
      setRevisions(res?.revisions || []);
    } catch {
      setRevisions([]);
    } finally {
      setRevLoading(false);
    }
  };

  const handleSelectBucket = (next) => {
    setBucket(next);
    if (next === "history") {
      loadAllRevisions();
    }
  };

  const openOptimizer = async ({ pageUrl, queries = [], mode = "striking_h2" }) => {
    setModalOpen(true);
    setModalMode(mode);
    setTargetPage(pageUrl);
    setTargetQueries(queries);
    setPageInfo(null);
    setAiResult(null);
    setEditedHtml("");
    setEditedMetaTitle("");
    setEditedMetaDesc("");
    setEditedFocusKw("");
    setFeedback(null);
    setInspecting(true);

    try {
      const info = await api.gscInspectPage({ siteUrl, pageUrl });
      setPageInfo(info);
      setEditedMetaTitle(info.metaTitle || info.title || "");
      setEditedMetaDesc(info.metaDescription || "");
      setEditedFocusKw(info.focusKeyword || queries?.[0]?.query || "");
    } catch (e) {
      setFeedback({ type: "error", text: `Không đọc được trang: ${e.message}` });
    } finally {
      setInspecting(false);
    }
  };

  const handleGenerateAi = async () => {
    if (!targetPage) return;
    setGenerating(true);
    setFeedback(null);
    try {
      const res = await api.gscOptimizePost({
        siteUrl,
        pageUrl: targetPage,
        mode: modalMode,
        targetQueries,
        pageContext: pageInfo || {},
      });
      setAiResult(res);
      if (res.newSectionHtml) {
        setEditedHtml(res.newSectionHtml);
      }
      if (res.suggestedMeta?.metaTitle) {
        setEditedMetaTitle(res.suggestedMeta.metaTitle);
      }
      if (res.suggestedMeta?.metaDescription) {
        setEditedMetaDesc(res.suggestedMeta.metaDescription);
      }
      if (res.variants?.length > 0) {
        setEditedMetaTitle(res.variants[0].metaTitle || "");
        setEditedMetaDesc(res.variants[0].metaDescription || "");
      }
      if (res.focusKeyword) {
        setEditedFocusKw(res.focusKeyword);
      }
    } catch (e) {
      setFeedback({ type: "error", text: e.message || "Lỗi gọi AI tối ưu bài viết" });
    } finally {
      setGenerating(false);
    }
  };

  const handleApplyToWp = async () => {
    if (!targetPage) return;
    setApplying(true);
    setFeedback(null);
    try {
      const res = await api.gscApplyOptimization({
        siteUrl,
        pageUrl: targetPage,
        actionType: modalMode,
        newSectionHtml: modalMode === "ctr_meta" ? "" : editedHtml,
        metaTitle: editedMetaTitle,
        metaDescription: editedMetaDesc,
        focusKeyword: editedFocusKw,
      });
      setFeedback({
        type: "success",
        text: `✅ Đã cập nhật lên WordPress (${res.summary})! Bản gốc đã được lưu Snapshot để Hoàn tác 1-Click bất cứ lúc nào.`,
        revisionId: res.revisionId,
      });
      // Refresh page info revisions
      try {
        const refreshed = await api.gscInspectPage({ siteUrl, pageUrl: targetPage });
        setPageInfo(refreshed);
      } catch {}
    } catch (e) {
      setFeedback({ type: "error", text: e.message });
    } finally {
      setApplying(false);
    }
  };

  const handleUndo = async (revisionId) => {
    if (!revisionId || undoingId) return;
    if (!window.confirm("Khôi phục bài viết trên WordPress về đúng bản gốc trước khi tối ưu?")) return;
    setUndoingId(revisionId);
    try {
      await api.gscUndoRevision(revisionId);
      setFeedback({
        type: "success",
        text: "↩️ Đã hoàn tác (Undo) bài viết trên WordPress về nguyên trạng ban đầu!",
      });
      if (bucket === "history") {
        await loadAllRevisions();
      }
      if (modalOpen && targetPage) {
        const refreshed = await api.gscInspectPage({ siteUrl, pageUrl: targetPage });
        setPageInfo(refreshed);
      }
    } catch (e) {
      alert(`Hoàn tác thất bại: ${e.message}`);
    } finally {
      setUndoingId("");
    }
  };

  const copyText = (txt, label = "nội dung") => {
    navigator.clipboard?.writeText(txt || "");
    setFeedback({ type: "success", text: `📋 Đã sao chép ${label} vào bộ nhớ tạm!` });
  };

  const summary = radar?.summary || {};
  const wpConnected = radar?.wpConnection?.matched;

  return (
    <div className="card" style={{ marginBottom: 20, padding: 0, overflow: "hidden", border: "1px solid rgba(99,102,241,0.28)" }}>
      {/* Radar Header */}
      <div
        style={{
          padding: "14px 18px",
          background: "linear-gradient(90deg, rgba(99,102,241,0.12), rgba(16,185,129,0.06))",
          borderBottom: "1px solid var(--border-color)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 15 }}>🚀 GSC Action Radar & Post Optimizer</strong>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: "2px 8px",
                borderRadius: 999,
                background: wpConnected ? "rgba(16,185,129,0.15)" : "rgba(245,158,11,0.15)",
                color: wpConnected ? "#10b981" : "#f59e0b",
              }}
            >
              {wpConnected
                ? `⚡ Đã nối WordPress (${radar.wpConnection.name}) · Hỗ trợ 1-Click Sửa & Undo`
                : "💡 Chế độ Xem & Copy HTML (Thêm web ở Cài đặt → WordPress để bật 1-Click Push)"}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 3 }}>
            Tự động phát hiện từ khóa mấp mé Top 4–20, bài tụt traffic, ăn thịt từ khóa và trang CTR thấp để AI viết bổ sung mục H2 chuẩn GEO.
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {summary.potentialMonthlyClicksGain > 0 && (
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                padding: "4px 10px",
                borderRadius: 8,
                background: "rgba(99,102,241,0.14)",
                color: "#6366f1",
              }}
            >
              📈 Tiềm năng +{summary.potentialMonthlyClicksGain.toLocaleString("vi-VN")} clicks
            </span>
          )}
          <button
            className="btn btn-sm"
            onClick={() => loadRadar(true)}
            disabled={loading}
            title="Quét lại Action Radar mới nhất"
          >
            {loading ? "⏳ Đang quét..." : "🔄 Quét lại Radar"}
          </button>
        </div>
      </div>

      {/* Bucket Selector Tabs */}
      <div className="gsc-table-tabs" style={{ flexWrap: "wrap", gap: 4 }}>
        <button
          className={`gsc-table-tab${bucket === "striking" ? " active" : ""}`}
          onClick={() => handleSelectBucket("striking")}
        >
          🎯 Mấp mé Top 4–20{" "}
          <span className="gsc-tab-count">{summary.strikingPagesCount ?? 0}</span>
        </button>
        <button
          className={`gsc-table-tab${bucket === "decay" ? " active" : ""}`}
          onClick={() => handleSelectBucket("decay")}
        >
          📉 Cứu bài tụt hạng{" "}
          <span className="gsc-tab-count">{summary.contentDecayCount ?? 0}</span>
        </button>
        <button
          className={`gsc-table-tab${bucket === "cannibal" ? " active" : ""}`}
          onClick={() => handleSelectBucket("cannibal")}
        >
          ⚔️ Ăn thịt từ khóa{" "}
          <span className="gsc-tab-count">{summary.cannibalizationCount ?? 0}</span>
        </button>
        <button
          className={`gsc-table-tab${bucket === "ctr" ? " active" : ""}`}
          onClick={() => handleSelectBucket("ctr")}
        >
          🧲 Hiển thị cao – CTR thấp{" "}
          <span className="gsc-tab-count">{summary.lowCtrCount ?? 0}</span>
        </button>
        <button
          className={`gsc-table-tab${bucket === "history" ? " active" : ""}`}
          onClick={() => handleSelectBucket("history")}
        >
          ↩️ Lịch sử Undo Snapshot
        </button>
      </div>

      {error && (
        <div style={{ padding: 16, color: "#dc2626", fontSize: 13 }}>❌ {error}</div>
      )}

      {loading ? (
        <div style={{ padding: 36, textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
          <span className="loader" style={{ width: 22, height: 22 }} />
          <div style={{ marginTop: 10 }}>Đang phân tích chéo truy vấn, thứ hạng & chu kỳ trước từ Search Console...</div>
        </div>
      ) : (
        <>
          {/* ─── 1. STRIKING DISTANCE (POS 4–20) ─── */}
          {bucket === "striking" && (
            <table className="data-table gsc-table">
              <thead>
                <tr>
                  <th>Bài viết & Truy vấn Mấp mé Top (Vị trí 4–20)</th>
                  <th style={{ width: 105, textAlign: "right" }}>Hiển thị</th>
                  <th style={{ width: 95, textAlign: "right" }}>Vị trí tốt nhất</th>
                  <th style={{ width: 120, textAlign: "right" }}>Tiềm năng tăng</th>
                  <th style={{ width: 165, textAlign: "right" }}>Hành động</th>
                </tr>
              </thead>
              <tbody>
                {(radar?.strikingDistance || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      Chưa có trang nào nằm trong vùng vị trí 4–20 ở khoảng thời gian này.
                    </td>
                  </tr>
                ) : (
                  radar.strikingDistance.slice(0, 20).map((item) => (
                    <tr key={item.page}>
                      <td>
                        <a
                          href={item.page}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontWeight: 600, fontSize: 13, color: "#6366f1", textDecoration: "none", wordBreak: "break-all" }}
                        >
                          {shortPath(item.page)}
                        </a>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                          {item.topQueries.slice(0, 5).map((q) => (
                            <span
                              key={q.query}
                              style={{
                                fontSize: 11.5,
                                padding: "2px 7px",
                                borderRadius: 6,
                                background: "var(--bg-surface)",
                                border: "1px solid var(--border-light)",
                              }}
                              title={`Hiển thị: ${q.impressions} · Clicks: ${q.clicks} · CTR: ${q.ctr}%`}
                            >
                              {q.query}{" "}
                              <strong style={{ color: posBadgeColor(q.position) }}>#{q.position}</strong>
                            </span>
                          ))}
                          {item.strikingCount > 5 && (
                            <span style={{ fontSize: 11, color: "var(--text-muted)", alignSelf: "center" }}>
                              +{item.strikingCount - 5} từ khóa khác
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 600 }}>
                        {item.totalImpressions.toLocaleString("vi-VN")}
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: posBadgeColor(item.bestPosition) }}>
                        #{item.bestPosition}
                      </td>
                      <td style={{ textAlign: "right", color: "#10b981", fontWeight: 700 }}>
                        +{item.potentialExtraClicks.toLocaleString("vi-VN")} clicks
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ fontSize: 12 }}
                          onClick={() =>
                            openOptimizer({
                              pageUrl: item.page,
                              queries: item.topQueries,
                              mode: "striking_h2",
                            })
                          }
                        >
                          ✨ Bổ sung H2 đẩy Top
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {/* ─── 2. CONTENT DECAY ─── */}
          {bucket === "decay" && (
            <table className="data-table gsc-table">
              <thead>
                <tr>
                  <th>URL bị sụt giảm so với {days} ngày trước</th>
                  <th style={{ width: 130, textAlign: "right" }}>Clicks (Trước → Nay)</th>
                  <th style={{ width: 95, textAlign: "right" }}>Mức giảm</th>
                  <th style={{ width: 130, textAlign: "right" }}>Vị trí (Trước → Nay)</th>
                  <th style={{ width: 160, textAlign: "right" }}>Hành động</th>
                </tr>
              </thead>
              <tbody>
                {(radar?.contentDecay || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      🎉 Tuyệt vời! Không phát hiện bài viết nào bị sụt giảm mạnh (&ge;25% clicks) so với kỳ trước.
                    </td>
                  </tr>
                ) : (
                  radar.contentDecay.slice(0, 20).map((item) => (
                    <tr key={item.page}>
                      <td>
                        <a
                          href={item.page}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontWeight: 600, fontSize: 13, color: "#6366f1", textDecoration: "none", wordBreak: "break-all" }}
                        >
                          {shortPath(item.page)}
                        </a>
                        {item.topQueries?.length > 0 && (
                          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 4 }}>
                            Từ khóa chính: {item.topQueries.slice(0, 3).map((q) => `"${q.query}"`).join(", ")}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: "right", fontSize: 13 }}>
                        {item.prevClicks} → <strong>{item.currClicks}</strong>
                      </td>
                      <td style={{ textAlign: "right", color: "#ef4444", fontWeight: 700 }}>
                        -{item.dropPct}%
                      </td>
                      <td style={{ textAlign: "right", fontSize: 13 }}>
                        #{item.prevPosition} →{" "}
                        <strong style={{ color: "#ef4444" }}>
                          {item.currPosition ? `#${item.currPosition}` : "Rớt top"}
                        </strong>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ fontSize: 12 }}
                          onClick={() =>
                            openOptimizer({
                              pageUrl: item.page,
                              queries: item.topQueries,
                              mode: "decay_refresh",
                            })
                          }
                        >
                          ♻️ AI Làm mới bài
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {/* ─── 3. KEYWORD CANNIBALIZATION ─── */}
          {bucket === "cannibal" && (
            <table className="data-table gsc-table">
              <thead>
                <tr>
                  <th style={{ width: 220 }}>Từ khóa bị chia sẻ thứ hạng</th>
                  <th>Các URL đang tự cạnh tranh nhau</th>
                  <th style={{ width: 105, textAlign: "right" }}>Tỷ lệ phân mảnh</th>
                  <th style={{ width: 280 }}>Khuyến nghị xử lý</th>
                </tr>
              </thead>
              <tbody>
                {(radar?.cannibalization || []).length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      ✅ Cấu trúc từ khóa sạch — không phát hiện xung đột ăn thịt từ khóa đáng kể.
                    </td>
                  </tr>
                ) : (
                  radar.cannibalization.slice(0, 20).map((c) => (
                    <tr key={c.query}>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{c.query}</div>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                          Tổng: {c.totalImpressions.toLocaleString("vi-VN")} hiển thị · {c.totalClicks} clicks
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ fontSize: 12.5 }}>
                            <span style={{ color: "#10b981", fontWeight: 700 }}>★ Bài chính:</span>{" "}
                            <a href={c.primaryPage.page} target="_blank" rel="noopener noreferrer" style={{ color: "#6366f1" }}>
                              {shortPath(c.primaryPage.page)}
                            </a>{" "}
                            <span style={{ color: "var(--text-muted)" }}>
                              (#{c.primaryPage.position} · {c.primaryPage.impressions} impr · {c.primaryPage.clicks} click)
                            </span>
                          </div>
                          {c.competingPages.map((cp) => (
                            <div key={cp.page} style={{ fontSize: 12 }}>
                              <span style={{ color: "#f59e0b", fontWeight: 600 }}>↳ Cạnh tranh:</span>{" "}
                              <a href={cp.page} target="_blank" rel="noopener noreferrer" style={{ color: "var(--text-secondary)" }}>
                                {shortPath(cp.page)}
                              </a>{" "}
                              <span style={{ color: "var(--text-muted)" }}>
                                (#{cp.position} · {cp.impressions} impr · {cp.clicks} click)
                              </span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: c.splitPct >= 35 ? "#ef4444" : "#f59e0b" }}>
                        {c.splitPct}% bị chia
                      </td>
                      <td style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.45 }}>
                        {c.recommendation}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {/* ─── 4. LOW CTR ─── */}
          {bucket === "ctr" && (
            <table className="data-table gsc-table">
              <thead>
                <tr>
                  <th>Trang có Hiển thị cao nhưng CTR thấp</th>
                  <th style={{ width: 95, textAlign: "right" }}>Vị trí</th>
                  <th style={{ width: 110, textAlign: "right" }}>Impressions</th>
                  <th style={{ width: 135, textAlign: "right" }}>CTR (Thực / Kỳ vọng)</th>
                  <th style={{ width: 165, textAlign: "right" }}>Hành động</th>
                </tr>
              </thead>
              <tbody>
                {(radar?.lowCtr || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      ✅ Tỷ lệ nhấp (CTR) của các trang Top đầu đang đạt chuẩn tốt.
                    </td>
                  </tr>
                ) : (
                  radar.lowCtr.slice(0, 20).map((item) => (
                    <tr key={item.page}>
                      <td>
                        <a
                          href={item.page}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontWeight: 600, fontSize: 13, color: "#6366f1", textDecoration: "none", wordBreak: "break-all" }}
                        >
                          {shortPath(item.page)}
                        </a>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 3 }}>
                          Bỏ lỡ ước tính ~{item.missedClicks} lượt nhấp
                        </div>
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: posBadgeColor(item.position) }}>
                        #{item.position}
                      </td>
                      <td style={{ textAlign: "right" }}>{item.impressions.toLocaleString("vi-VN")}</td>
                      <td style={{ textAlign: "right", fontSize: 12.5 }}>
                        <strong style={{ color: "#ef4444" }}>{item.ctr}%</strong>{" "}
                        <span style={{ color: "var(--text-muted)" }}>/ {item.expectedCtr}%</span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ fontSize: 12 }}
                          onClick={() =>
                            openOptimizer({
                              pageUrl: item.page,
                              queries: item.topQueries,
                              mode: "ctr_meta",
                            })
                          }
                        >
                          🧲 Viết lại Title/Meta
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {/* ─── 5. UNDO REVISION HISTORY ─── */}
          {bucket === "history" && (
            <table className="data-table gsc-table">
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Bài viết đã tối ưu</th>
                  <th>Nội dung thay đổi</th>
                  <th style={{ width: 150, textAlign: "right" }}>Hoàn tác (Undo)</th>
                </tr>
              </thead>
              <tbody>
                {revLoading ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: "center", padding: 28 }}>⏳ Đang tải lịch sử Snapshot...</td>
                  </tr>
                ) : revisions.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      Chưa có lịch sử chỉnh sửa nào. Mọi cập nhật từ Post Optimizer lên WordPress đều tự lưu Snapshot gốc tại đây.
                    </td>
                  </tr>
                ) : (
                  revisions.map((r) => (
                    <tr key={r.id}>
                      <td style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {new Date(r.createdAt).toLocaleString("vi-VN")}
                      </td>
                      <td>
                        <a href={r.pageUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#6366f1", fontSize: 13, fontWeight: 600 }}>
                          {shortPath(r.pageUrl)}
                        </a>
                      </td>
                      <td style={{ fontSize: 12.5 }}>
                        <strong>{r.summary}</strong>
                        {r.restoredAt && (
                          <span style={{ marginLeft: 8, color: "#10b981", fontSize: 11.5 }}>
                            (Đã hoàn tác lúc {new Date(r.restoredAt).toLocaleTimeString("vi-VN")})
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          className="btn btn-sm"
                          disabled={undoingId === r.id}
                          onClick={() => handleUndo(r.id)}
                          style={{ fontSize: 12 }}
                        >
                          {undoingId === r.id ? "⏳ Đang khôi phục..." : "↩️ Undo về bản gốc"}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </>
      )}

      {/* ===================================================================== */}
      {/* POST OPTIMIZER & 1-CLICK UNDO MODAL                                   */}
      {/* ===================================================================== */}
      {modalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.72)",
            zIndex: 1100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
          onClick={() => setModalOpen(false)}
        >
          <div
            className="card"
            style={{
              width: "100%",
              maxWidth: 880,
              maxHeight: "90vh",
              overflowY: "auto",
              padding: 22,
              background: "var(--bg-card, #1e293b)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17 }}>
                  {modalMode === "ctr_meta"
                    ? "🧲 Tối ưu Title & Meta Description kéo CTR"
                    : modalMode === "decay_refresh"
                    ? "♻️ AI Làm mới bài viết cứu thứ hạng (Content Decay)"
                    : "✨ GSC Post Optimizer — Chèn mục H2 mới đẩy từ khóa Top 4–20"}
                </h3>
                <a
                  href={targetPage}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 12.5, color: "#6366f1", wordBreak: "break-all" }}
                >
                  {targetPage} ↗
                </a>
              </div>
              <button className="btn btn-sm" onClick={() => setModalOpen(false)}>
                Đóng ✕
              </button>
            </div>

            {feedback && (
              <div
                style={{
                  marginTop: 12,
                  padding: "10px 14px",
                  borderRadius: 8,
                  fontSize: 13,
                  background: feedback.type === "error" ? "rgba(239,68,68,0.12)" : "rgba(16,185,129,0.12)",
                  color: feedback.type === "error" ? "#ef4444" : "#10b981",
                  border: `1px solid ${feedback.type === "error" ? "rgba(239,68,68,0.3)" : "rgba(16,185,129,0.3)"}`,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <span>{feedback.text}</span>
                {feedback.revisionId && (
                  <button
                    className="btn btn-sm"
                    onClick={() => handleUndo(feedback.revisionId)}
                    disabled={undoingId === feedback.revisionId}
                  >
                    ↩️ Hoàn tác ngay (Undo)
                  </button>
                )}
              </div>
            )}

            {inspecting ? (
              <div style={{ padding: 36, textAlign: "center", color: "var(--text-muted)" }}>
                <span className="loader" />
                <div style={{ marginTop: 10 }}>Đang đọc cấu trúc bài viết & chấm điểm chuẩn GEO / Anti-AI...</div>
              </div>
            ) : (
              pageInfo && (
                <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                  {/* Current Page Summary + GEO Score */}
                  <div
                    style={{
                      padding: "12px 14px",
                      borderRadius: 10,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-light)",
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <div style={{ flex: "1 1 420px" }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{pageInfo.title || "(Không rõ tiêu đề)"}</div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                        Số chữ: <strong>{pageInfo.wordCount}</strong> · Heading H2:{" "}
                        <strong>{pageInfo.quality?.h2Count || 0}</strong> · Đoạn trả lời GEO (40–60 từ):{" "}
                        <strong>
                          {pageInfo.quality?.geoDirectAnswerCount || 0}/{pageInfo.quality?.h2Count || 0}
                        </strong>{" "}
                        · Kết nối:{" "}
                        <strong style={{ color: pageInfo.wpEditable ? "#10b981" : "#f59e0b" }}>
                          {pageInfo.wpEditable ? `WordPress Post #${pageInfo.postId}` : "Đọc công khai (Copy thủ công)"}
                        </strong>
                      </div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div
                        style={{
                          fontSize: 18,
                          fontWeight: 800,
                          color: (pageInfo.quality?.score || 0) >= 75 ? "#10b981" : "#f59e0b",
                        }}
                      >
                        QC: {pageInfo.quality?.score ?? 0}/100
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Điểm GEO + Anti-AI</div>
                    </div>
                  </div>

                  {/* Target GSC Queries */}
                  {targetQueries?.length > 0 && (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--text-secondary)" }}>
                        🎯 Truy vấn thực tế từ Search Console dùng để tối ưu (tốn 1 AI Credit):
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {targetQueries.slice(0, 8).map((q) => (
                          <span
                            key={q.query}
                            style={{
                              fontSize: 11.5,
                              padding: "3px 8px",
                              borderRadius: 6,
                              background: "rgba(99,102,241,0.1)",
                              border: "1px solid rgba(99,102,241,0.25)",
                            }}
                          >
                            {q.query} · <strong>#{q.position}</strong> ({q.impressions} impr)
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Generate Button */}
                  <div>
                    <button
                      className="btn btn-primary"
                      onClick={handleGenerateAi}
                      disabled={generating}
                    >
                      {generating
                        ? "⏳ AI đang phân tích truy vấn GSC & biên soạn..."
                        : aiResult
                        ? "🔄 Tạo lại phương án AI khác (1 Credit)"
                        : "⚡ Phân tích khoảng trống & Viết nội dung tối ưu (1 Credit)"}
                    </button>
                  </div>

                  {/* AI Output Preview & Editor */}
                  {aiResult && (
                    <div
                      style={{
                        padding: 16,
                        borderRadius: 10,
                        border: "1px solid rgba(99,102,241,0.35)",
                        background: "rgba(99,102,241,0.04)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                      }}
                    >
                      {(aiResult.gapSummary || aiResult.analysis) && (
                        <div style={{ fontSize: 13, lineHeight: 1.5 }}>
                          <strong>💡 Chẩn đoán từ dữ liệu GSC:</strong> {aiResult.gapSummary || aiResult.analysis}
                        </div>
                      )}

                      {/* Variant Picker for CTR Mode */}
                      {aiResult.variants?.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700 }}>Chọn 1 trong 3 phương án dưới đây để áp dụng:</div>
                          {aiResult.variants.map((v, idx) => (
                            <div
                              key={idx}
                              onClick={() => {
                                setEditedMetaTitle(v.metaTitle || "");
                                setEditedMetaDesc(v.metaDescription || "");
                              }}
                              style={{
                                padding: "10px 12px",
                                borderRadius: 8,
                                cursor: "pointer",
                                background: "var(--bg-card)",
                                border:
                                  editedMetaTitle === v.metaTitle
                                    ? "2px solid #6366f1"
                                    : "1px solid var(--border-light)",
                              }}
                            >
                              <div style={{ fontSize: 12, fontWeight: 700, color: "#6366f1" }}>{v.label}</div>
                              <div style={{ fontSize: 13.5, fontWeight: 700, marginTop: 3 }}>{v.metaTitle}</div>
                              <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 2 }}>
                                {v.metaDescription}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Editable New H2 Section HTML */}
                      {modalMode !== "ctr_meta" && (
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                            <label style={{ fontSize: 12.5, fontWeight: 700 }}>
                              📝 Mục H2 mới chuẩn GEO (tự động chèn trước phần FAQ hoặc cuối bài):
                            </label>
                            <button className="btn btn-sm" style={{ fontSize: 11.5 }} onClick={() => copyText(editedHtml, "mã HTML mục H2")}>
                              📋 Copy HTML
                            </button>
                          </div>
                          <textarea
                            className="input-field"
                            rows={8}
                            value={editedHtml}
                            onChange={(e) => setEditedHtml(e.target.value)}
                            style={{ width: "100%", fontFamily: "monospace", fontSize: 12.5 }}
                          />
                        </div>
                      )}

                      {/* Editable Meta Title & Meta Description */}
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                        <div>
                          <label style={{ fontSize: 12, fontWeight: 600 }}>
                            Meta Title ({editedMetaTitle.length}/60 ký tự)
                          </label>
                          <input
                            type="text"
                            className="input-field"
                            value={editedMetaTitle}
                            onChange={(e) => setEditedMetaTitle(e.target.value)}
                            style={{ width: "100%", marginTop: 4 }}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: 12, fontWeight: 600 }}>Focus Keyword</label>
                          <input
                            type="text"
                            className="input-field"
                            value={editedFocusKw}
                            onChange={(e) => setEditedFocusKw(e.target.value)}
                            style={{ width: "100%", marginTop: 4 }}
                          />
                        </div>
                      </div>
                      <div>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>
                          Meta Description ({editedMetaDesc.length}/155 ký tự)
                        </label>
                        <textarea
                          className="input-field"
                          rows={2}
                          value={editedMetaDesc}
                          onChange={(e) => setEditedMetaDesc(e.target.value)}
                          style={{ width: "100%", marginTop: 4 }}
                        />
                      </div>

                      {/* Apply / Copy Action Buttons */}
                      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap", marginTop: 4 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() =>
                            copyText(
                              `Meta Title: ${editedMetaTitle}\nMeta Description: ${editedMetaDesc}\n\n${editedHtml}`,
                              "trọn bộ Meta & HTML"
                            )
                          }
                        >
                          📋 Sao chép trọn bộ
                        </button>
                        {pageInfo?.wpEditable && (
                          <button
                            className="btn btn-primary"
                            onClick={handleApplyToWp}
                            disabled={applying}
                          >
                            {applying
                              ? "⏳ Đang lưu Snapshot & Cập nhật WordPress..."
                              : "🚀 Cập nhật 1-Click lên WordPress (Có Undo)"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Existing Undo Snapshots for this page */}
                  {pageInfo.revisions?.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-muted)", marginBottom: 6 }}>
                        ↩️ Bản lưu gốc (Undo Snapshot) của trang này:
                      </div>
                      {pageInfo.revisions.slice(0, 3).map((rev) => (
                        <div
                          key={rev.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            padding: "6px 10px",
                            borderRadius: 6,
                            background: "var(--bg-surface)",
                            fontSize: 12,
                            marginBottom: 4,
                          }}
                        >
                          <span>
                            {new Date(rev.createdAt).toLocaleString("vi-VN")} — <strong>{rev.summary}</strong>
                            {rev.restoredAt ? " (Đã hoàn tác)" : ""}
                          </span>
                          <button
                            className="btn btn-sm"
                            style={{ fontSize: 11.5 }}
                            disabled={undoingId === rev.id}
                            onClick={() => handleUndo(rev.id)}
                          >
                            ↩️ Undo bản này
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}

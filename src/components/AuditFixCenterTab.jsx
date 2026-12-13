import { useState, useEffect, useCallback } from "react";
import DOMPurify from "dompurify";
import { api } from "../api";

function shortPath(url = "") {
  if (!url) return "/";
  return String(url).replace(/^https?:\/\/[^/]+/i, "") || "/";
}

function sanitizeHtml(html = "") {
  return DOMPurify.sanitize(String(html || ""), {
    ALLOWED_TAGS: [
      "h2", "h3", "h4", "p", "ul", "ol", "li", "strong", "b", "em", "i",
      "a", "span", "br", "code", "blockquote", "table", "thead", "tbody", "tr", "th", "td",
    ],
    ALLOWED_ATTR: ["href", "title", "target", "rel", "class", "style"],
  });
}

function lenColor(len, min, max) {
  if (len >= min && len <= max) return "#10b981";
  if (len === 0) return "#ef4444";
  return "#f59e0b";
}

export default function AuditFixCenterTab({ auditId, domain, onAuditUpdated }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [section, setSection] = useState("free"); // free | ai | orphan | history

  // Batch free fix state
  const [batchLoadingType, setBatchLoadingType] = useState("");
  const [bannerMsg, setBannerMsg] = useState(null);

  // Single-page Preview & Apply Modal state
  const [modal, setModal] = useState(null); // { pageUrl, title, fixType, groupTitle, isAi }
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const [ applyingFix, setApplyingFix] = useState(false);

  // Editable fields inside Preview Modal
  const [editSeoTitle, setEditSeoTitle] = useState("");
  const [editSeoDesc, setEditSeoDesc] = useState("");
  const [editFocusKw, setEditFocusKw] = useState("");
  const [editAddedHtml, setEditAddedHtml] = useState("");
  const [showRawHtmlEditor, setShowRawHtmlEditor] = useState(false);

  // Orphan Rescue Modal state
  const [orphanModal, setOrphanModal] = useState(null); // { url, title }
  const [orphanUseAi, setOrphanUseAi] = useState(false);
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanSuggest, setOrphanSuggest] = useState(null);
  const [orphanSelected, setOrphanSelected] = useState(new Set());
  const [orphanApplying, setOrphanApplying] = useState(false);

  // Undo state
  const [undoingId, setUndoingId] = useState("");

  const loadOverview = useCallback(async () => {
    if (!auditId) return;
    setLoading(true);
    setError("");
    try {
      const res = await api.getAuditFixCenter(auditId);
      setData(res);
    } catch (e) {
      setError(e.message || "Không thể tải dữ liệu Fix Center");
    } finally {
      setLoading(false);
    }
  }, [auditId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const wpMatched = Boolean(data?.wpConnection?.matched);

  // Mở Modal Xem trước Trước / Sau cho 1 trang
  const handleOpenPreview = async (item, group) => {
    setModal({
      pageUrl: item.url,
      title: item.title,
      fixType: group.fixType,
      groupTitle: group.title,
      creditCost: group.creditCost,
    });
    setPreviewLoading(true);
    setPreviewData(null);
    setPreviewError("");
    setShowRawHtmlEditor(false);

    try {
      const res = await api.previewAuditFix(auditId, {
        pageUrl: item.url,
        fixType: group.fixType,
      });
      setPreviewData(res);
      if (res.afterMeta) {
        setEditSeoTitle(res.afterMeta.seoTitle || "");
        setEditSeoDesc(res.afterMeta.seoDescription || "");
        setEditFocusKw(res.afterMeta.focusKeyword || "");
      }
      if (res.addedSectionHtml) {
        setEditAddedHtml(res.addedSectionHtml);
      }
    } catch (e) {
      setPreviewError(e.message || "Không thể tạo bản xem trước cho trang này.");
    } finally {
      setPreviewLoading(false);
    }
  };

  // Áp dụng bản sửa của 1 trang lên WordPress
  const handleApplySingleFix = async () => {
    if (!modal || !previewData) return;
    setApplyingFix(true);
    setPreviewError("");
    try {
      let patchPayload = previewData.patchPayload || {};
      if (modal.fixType === "ai_meta_rewrite") {
        patchPayload = {
          seoTitle: editSeoTitle.trim(),
          seoDescription: editSeoDesc.trim(),
          focusKeyword: editFocusKw.trim(),
        };
      } else if (modal.fixType === "ai_thin_expand") {
        patchPayload = {
          appendSectionHtml: editAddedHtml.trim(),
        };
      }

      const res = await api.applyAuditFix(auditId, {
        pageUrl: modal.pageUrl,
        fixType: modal.fixType,
        patchPayload,
      });

      setBannerMsg({
        type: "success",
        text: `Đã cập nhật "${shortPath(modal.pageUrl)}" lên WordPress (WP #${res.postId}) và lưu bản gốc Undo Snapshot!`,
        revisionId: res.revisionId,
      });
      setModal(null);
      await loadOverview();
      if (onAuditUpdated) onAuditUpdated();
    } catch (e) {
      setPreviewError(e.message || "Lỗi khi đẩy bản sửa lên WordPress.");
    } finally {
      setApplyingFix(false);
    }
  };

  // Sửa hàng loạt 1-Click cho nhóm 0 Credit
  const handleBatchFreeFix = async (group) => {
    const pendingUrls = (group.items || [])
      .filter((i) => !i.alreadyFixed)
      .map((i) => i.url)
      .slice(0, 15);

    if (pendingUrls.length === 0) return;
    if (
      !confirm(
        `Chạy Sửa hàng loạt 1-Click (${group.title}) cho ${pendingUrls.length} trang trên WordPress?\n\n• Tốn 0 AI Credit\n• Tự lưu Undo Snapshot riêng cho từng trang trước khi sửa.`
      )
    ) {
      return;
    }

    setBatchLoadingType(group.fixType);
    setBannerMsg(null);
    try {
      const res = await api.applyAuditBatchFreeFix(auditId, {
        fixType: group.fixType,
        urls: pendingUrls,
      });
      setBannerMsg({
        type: res.fixedCount > 0 ? "success" : "warning",
        text: `Sửa hàng loạt hoàn tất: Đã sửa ${res.fixedCount} trang · Bỏ qua ${res.skippedCount} trang (đã chuẩn hoặc không phải bài WP)${
          res.errorCount > 0 ? ` · Lỗi ${res.errorCount} trang` : ""
        }.`,
      });
      await loadOverview();
      if (onAuditUpdated) onAuditUpdated();
    } catch (e) {
      setBannerMsg({
        type: "error",
        text: e.message || "Lỗi khi chạy sửa hàng loạt.",
      });
    } finally {
      setBatchLoadingType("");
    }
  };

  // Mở Modal Cứu trang mồ côi bằng Reverse Internal Links
  const openOrphanRescue = async (item, aiMode = orphanUseAi) => {
    setOrphanModal({ url: item.url, title: item.title });
    setOrphanLoading(true);
    setOrphanSuggest(null);
    try {
      const res = await api.suggestAuditOrphanLinks(auditId, {
        targetUrl: item.url,
        targetTitle: item.title,
        maxSuggestions: 5,
        useAiBridge: aiMode,
      });
      setOrphanSuggest(res);
      setOrphanSelected(new Set((res.suggestions || []).map((s) => s.id)));
    } catch (e) {
      setOrphanSuggest({ error: e.message || "Không thể quét bài viết cũ để đi link ngược." });
    } finally {
      setOrphanLoading(false);
    }
  };

  const handleApplyOrphanRescue = async () => {
    if (!orphanModal || !orphanSuggest?.suggestions?.length) return;
    const chosen = orphanSuggest.suggestions.filter((s) => orphanSelected.has(s.id));
    if (chosen.length === 0) return;

    setOrphanApplying(true);
    try {
      const res = await api.applyAuditOrphanLinks(auditId, {
        targetUrl: orphanModal.url,
        targetTitle: orphanModal.title,
        selections: chosen,
      });
      setBannerMsg({
        type: res.appliedCount > 0 ? "success" : "error",
        text:
          res.appliedCount > 0
            ? `Đã cấy ${res.appliedCount} liên kết nội bộ từ bài cũ trỏ về cứu trang mồ côi "${shortPath(orphanModal.url)}"!`
            : res.errors?.[0]?.error || "Không thể cập nhật bài viết cũ (kiểm tra kết nối WordPress).",
      });
      if (res.appliedCount > 0) {
        setOrphanModal(null);
        await loadOverview();
        if (onAuditUpdated) onAuditUpdated();
      }
    } catch (e) {
      alert(`Lỗi cấy link: ${e.message}`);
    } finally {
      setOrphanApplying(false);
    }
  };

  const handleUndo = async (revisionId) => {
    if (!confirm("Hoàn tác bài viết WordPress này về nguyên trạng trước khi sửa?")) return;
    setUndoingId(revisionId);
    try {
      await api.undoAuditFix(auditId, revisionId);
      setBannerMsg({
        type: "success",
        text: "Đã khôi phục bài viết trên WordPress về nguyên bản trước khi sửa!",
      });
      await loadOverview();
      if (onAuditUpdated) onAuditUpdated();
    } catch (e) {
      alert(`Lỗi hoàn tác: ${e.message}`);
    } finally {
      setUndoingId("");
    }
  };

  const copyText = (txt, label = "nội dung") => {
    navigator.clipboard.writeText(txt || "");
    setBannerMsg({ type: "success", text: `📋 Đã sao chép ${label} vào bộ nhớ tạm!` });
  };

  if (loading) {
    return (
      <div className="card" style={{ padding: "40px 20px", textAlign: "center", color: "var(--text-muted)" }}>
        ⏳ Đang tổng hợp các hạng mục có thể sửa tự động trong Fix Center...
      </div>
    );
  }

  if (error) {
    return (
      <div className="card" style={{ padding: 20, color: "#ef4444" }}>
        ⚠️ {error}
      </div>
    );
  }

  return (
    <div>
      {/* Top Status Banner */}
      <div
        className="card"
        style={{
          marginBottom: 16,
          padding: "14px 18px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
          background: "linear-gradient(135deg, rgba(99,102,241,0.08), rgba(16,185,129,0.06))",
          border: "1px solid rgba(99,102,241,0.22)",
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 8 }}>
            <span>🛠️ SEO Audit Fix Center 1-Click</span>
            <span
              style={{
                fontSize: 11,
                padding: "2px 9px",
                borderRadius: 999,
                background: wpMatched ? "rgba(16,185,129,0.16)" : "rgba(245,158,11,0.16)",
                color: wpMatched ? "#10b981" : "#f59e0b",
                border: `1px solid ${wpMatched ? "rgba(16,185,129,0.35)" : "rgba(245,158,11,0.35)"}`,
              }}
            >
              {wpMatched
                ? `🟢 Đã nối WordPress (${data.wpConnection.name || domain}) — 1-Click Push & Undo Snapshot`
                : "🟡 Chế độ Xem trước & Copy (Thêm web ở Cài đặt → WordPress để đẩy sửa 1-Click)"}
            </span>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
            Phân tách minh bạch giữa <strong>Sửa kỹ thuật miễn phí (0 Credit)</strong> và{" "}
            <strong>Sửa nội dung/Meta bằng AI (1 Credit/trang)</strong>. Mọi thao tác ghi lên WordPress đều lưu bản gốc để Hoàn tác 1-Click.
          </div>
        </div>

        <button className="btn btn-secondary btn-sm" onClick={loadOverview}>
          🔄 Làm mới Fix Center
        </button>
      </div>

      {/* Feedback Notification */}
      {bannerMsg && (
        <div
          className="card"
          style={{
            marginBottom: 16,
            padding: "12px 16px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            border:
              bannerMsg.type === "success"
                ? "1px solid rgba(16,185,129,0.4)"
                : bannerMsg.type === "warning"
                  ? "1px solid rgba(245,158,11,0.4)"
                  : "1px solid rgba(239,68,68,0.4)",
            background:
              bannerMsg.type === "success"
                ? "rgba(16,185,129,0.08)"
                : bannerMsg.type === "warning"
                  ? "rgba(245,158,11,0.08)"
                  : "rgba(239,68,68,0.08)",
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600 }}>
            {bannerMsg.type === "success" ? "✅ " : "⚠️ "}
            {bannerMsg.text}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {bannerMsg.revisionId && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => handleUndo(bannerMsg.revisionId)}
              >
                ↩️ Hoàn tác ngay
              </button>
            )}
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setBannerMsg(null)}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* 4 Sub-Section Cards / Selectors */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
          gap: 12,
          marginBottom: 18,
        }}
      >
        {[
          {
            id: "free",
            title: "🟢 Sửa Miễn Phí 1-Click",
            value: data?.summary?.freePendingCount ?? 0,
            sub: "0 tốn AI Credit · Có sửa hàng loạt",
            color: "#10b981",
          },
          {
            id: "ai",
            title: "🟣 Sửa Thông Minh Bằng AI",
            value: data?.summary?.aiPendingCount ?? 0,
            sub: "1 Credit/trang · RankMath & Yoast",
            color: "#8b5cf6",
          },
          {
            id: "orphan",
            title: "🔗 Cứu Trang Mồ Côi",
            value: data?.summary?.orphanPendingCount ?? 0,
            sub: "Đi link ngược từ bài cũ cùng chủ đề",
            color: "#3b82f6",
          },
          {
            id: "history",
            title: "↩️ Đã Sửa & Undo Snapshot",
            value: data?.revisions?.length ?? 0,
            sub: "Khôi phục nguyên trạng 1-Click",
            color: "#f59e0b",
          },
        ].map((card) => {
          const active = section === card.id;
          return (
            <div
              key={card.id}
              onClick={() => setSection(card.id)}
              className="card"
              style={{
                padding: "14px 16px",
                cursor: "pointer",
                borderLeft: `4px solid ${card.color}`,
                outline: active ? `2px solid ${card.color}` : "none",
                background: active ? `${card.color}10` : undefined,
                transition: "all 0.15s ease",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{card.title}</span>
                <span style={{ fontSize: 22, fontWeight: 800, color: card.color }}>{card.value}</span>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>{card.sub}</div>
            </div>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* NHÓM 1: SỬA MIỄN PHÍ 0 CREDIT                                         */}
      {/* ===================================================================== */}
      {section === "free" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {(data?.freeFixes || []).map((group) => (
            <div key={group.fixType} className="card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 12,
                  flexWrap: "wrap",
                  marginBottom: 12,
                }}
              >
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <h3 style={{ margin: 0, fontSize: 15 }}>{group.title}</h3>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "rgba(16,185,129,0.14)",
                        color: "#10b981",
                        fontWeight: 700,
                      }}
                    >
                      ⚡ 0 AI Credit
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "var(--bg-secondary)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {group.pendingCount} trang chờ xử lý
                    </span>
                  </div>
                  <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
                    {group.description}
                  </p>
                </div>

                {wpMatched && group.pendingCount > 0 && (
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ background: "#10b981", borderColor: "#10b981" }}
                    disabled={batchLoadingType === group.fixType}
                    onClick={() => handleBatchFreeFix(group)}
                  >
                    {batchLoadingType === group.fixType
                      ? "⏳ Đang sửa hàng loạt..."
                      : `⚡ Sửa hàng loạt 1-Click (${Math.min(15, group.pendingCount)} trang)`}
                  </button>
                )}
              </div>

              {group.items?.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#10b981", padding: "8px 0" }}>
                  ✅ Không phát hiện trang nào vi phạm nhóm lỗi này.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {group.items.slice(0, 25).map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        padding: "9px 12px",
                        borderRadius: 8,
                        background: "var(--bg-secondary)",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          {shortPath(item.url)}
                          {item.alreadyFixed && (
                            <span
                              style={{
                                marginLeft: 8,
                                fontSize: 11,
                                color: "#10b981",
                                fontWeight: 700,
                              }}
                            >
                              ✅ Đã sửa
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                          {item.issues?.map((iss) => iss.message).join(" · ")}
                        </div>
                      </div>

                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleOpenPreview(item, group)}
                      >
                        👁️ Xem trước & Sửa
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ===================================================================== */}
      {/* NHÓM 2: SỬA THÔNG MINH BẰNG AI (1 CREDIT / TRANG)                     */}
      {/* ===================================================================== */}
      {section === "ai" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {(data?.aiFixes || []).map((group) => (
            <div key={group.fixType} className="card">
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <h3 style={{ margin: 0, fontSize: 15 }}>{group.title}</h3>
                  <span
                    style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "rgba(139,92,246,0.16)",
                      color: "#a78bfa",
                      fontWeight: 700,
                    }}
                  >
                    ✨ {group.creditCost} AI Credit / trang
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "var(--bg-secondary)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {group.pendingCount} trang cần tối ưu
                  </span>
                </div>
                <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
                  {group.description}
                </p>
              </div>

              {group.items?.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#10b981", padding: "8px 0" }}>
                  ✅ Tất cả các trang đã đạt chuẩn ở hạng mục này.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {group.items.slice(0, 30).map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-secondary)",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          {shortPath(item.url)}
                          {item.alreadyFixed && (
                            <span style={{ marginLeft: 8, fontSize: 11, color: "#10b981", fontWeight: 700 }}>
                              ✅ Đã cập nhật
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                          {item.issues?.map((iss) => `[${iss.type}] ${iss.message}`).join(" · ")}
                        </div>
                      </div>

                      <button
                        className="btn btn-primary btn-sm"
                        style={{ background: "#8b5cf6", borderColor: "#8b5cf6" }}
                        onClick={() => handleOpenPreview(item, group)}
                      >
                        ✨ Tạo bản sửa AI & Xem trước
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ===================================================================== */}
      {/* NHÓM 3: CỨU TRANG MỒ CÔI BẰNG REVERSE INTERNAL LINKS                  */}
      {/* ===================================================================== */}
      {section === "orphan" && (
        <div className="card">
          <div style={{ marginBottom: 14 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {data?.orphanFixes?.title || "🔗 Cứu Trang Mồ Côi bằng Reverse Internal Links"}
            </h3>
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {data?.orphanFixes?.description}
            </p>
          </div>

          {!data?.orphanFixes?.items?.length ? (
            <div style={{ fontSize: 13, color: "#10b981", padding: "16px 0" }}>
              🎉 Báo cáo Audit không phát hiện trang mồ côi nào!
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {data.orphanFixes.items.map((item, idx) => (
                <div
                  key={idx}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--bg-secondary)",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 240 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {item.title}
                      {item.alreadyFixed && (
                        <span style={{ marginLeft: 8, fontSize: 11, color: "#10b981", fontWeight: 700 }}>
                          ✅ Đã cấy link ngược
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                      {shortPath(item.url)} · {item.issues?.map((i) => i.message).join(" · ")}
                    </div>
                  </div>

                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => openOrphanRescue(item, orphanUseAi)}
                  >
                    🔗 Quét bài cũ & Cấy link cứu trang này
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* NHÓM 4: LỊCH SỬ UNDO SNAPSHOT                                         */}
      {/* ===================================================================== */}
      {section === "history" && (
        <div className="card">
          <h3 style={{ margin: "0 0 6px", fontSize: 15 }}>↩️ Lịch sử Sửa lỗi WordPress & Undo Snapshot</h3>
          <p style={{ margin: "0 0 14px", fontSize: 12, color: "var(--text-muted)" }}>
            Toàn bộ lịch sử chỉnh sửa trên domain <strong>{domain}</strong> (bao gồm Fix Center, Đi link ngược và GSC Optimizer).
          </p>

          {!data?.revisions?.length ? (
            <div style={{ textAlign: "center", padding: "30px 16px", color: "var(--text-muted)", fontSize: 13 }}>
              Chưa có bản ghi sửa lỗi nào được đẩy lên WordPress cho domain này.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {data.revisions.map((r) => (
                <div
                  key={r.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                    padding: "10px 12px",
                    borderRadius: 8,
                    border: "1px solid var(--border-light)",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{r.summary}</div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                      {shortPath(r.pageUrl)} (WP #{r.postId}) ·{" "}
                      {r.createdAt ? new Date(r.createdAt).toLocaleString("vi-VN") : ""}
                    </div>
                  </div>

                  {r.restoredAt ? (
                    <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      ✅ Đã hoàn tác ({new Date(r.restoredAt).toLocaleTimeString("vi-VN")})
                    </span>
                  ) : (
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={undoingId === r.id}
                      onClick={() => handleUndo(r.id)}
                    >
                      {undoingId === r.id ? "⏳ Đang hoàn tác..." : "↩️ Hoàn tác về bản gốc"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: XEM TRƯỚC TRƯỚC / SAU & ÁP DỤNG 1-CLICK                      */}
      {/* ===================================================================== */}
      {modal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.65)",
            zIndex: 1200,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
          onClick={() => !applyingFix && setModal(null)}
        >
          <div
            className="card"
            style={{
              width: "100%",
              maxWidth: 760,
              maxHeight: "88vh",
              overflowY: "auto",
              padding: 20,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>{modal.groupTitle}</h3>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
                  URL: <strong>{modal.pageUrl}</strong>
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setModal(null)}>
                ✕
              </button>
            </div>

            {previewLoading ? (
              <div style={{ padding: "40px 16px", textAlign: "center", color: "var(--text-muted)" }}>
                ⏳ Đang phân tích trang & chuẩn bị bản xem trước Trước / Sau...
              </div>
            ) : previewError ? (
              <div style={{ padding: 14, borderRadius: 8, background: "rgba(239,68,68,0.1)", color: "#ef4444", fontSize: 13 }}>
                ⚠️ {previewError}
              </div>
            ) : previewData ? (
              <div>
                {/* A. Xem trước nhóm Sửa Miễn Phí 0 Credit */}
                {!previewData.isAiFix && (
                  <div>
                    {previewData.changes?.length === 0 ? (
                      <div style={{ padding: 14, borderRadius: 8, background: "rgba(16,185,129,0.1)", color: "#10b981", fontSize: 13 }}>
                        ✅ Phần nội dung thân bài (post_content) của trang này đã sạch chuẩn, không cần can thiệp thêm! (Nếu lỗi nằm ở header/footer của Theme WordPress, bạn chỉnh một lần trong Theme).
                      </div>
                    ) : (
                      <div style={{ marginBottom: 14 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>
                          📋 Danh sách {previewData.changes.length} thay đổi tự động sẽ được áp dụng:
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
                          {previewData.changes.map((c, idx) => (
                            <div
                              key={idx}
                              style={{
                                padding: "8px 10px",
                                borderRadius: 6,
                                background: "rgba(16,185,129,0.08)",
                                border: "1px solid rgba(16,185,129,0.25)",
                                fontSize: 12.5,
                              }}
                            >
                              ✅ {c.detail}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* B. Xem trước AI Viết lại SEO Title & Meta Description */}
                {modal.fixType === "ai_meta_rewrite" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {previewData.afterMeta?.reason && (
                      <div style={{ fontSize: 12, padding: "8px 12px", borderRadius: 8, background: "rgba(139,92,246,0.1)", color: "#c4b5fd" }}>
                        💡 <strong>Điểm cải thiện:</strong> {previewData.afterMeta.reason}
                      </div>
                    )}

                    <div style={{ padding: 12, borderRadius: 8, background: "rgba(239,68,68,0.05)", border: "1px solid rgba(239,68,68,0.18)", fontSize: 12 }}>
                      <div style={{ fontWeight: 700, color: "#ef4444", marginBottom: 4 }}>TRƯỚC KHI SỬA (HIỆN TẠI)</div>
                      <div><strong>Title ({previewData.beforeMeta?.seoTitle?.length || 0} ký tự):</strong> {previewData.beforeMeta?.seoTitle || "(Trống)"}</div>
                      <div style={{ marginTop: 4 }}><strong>Meta ({previewData.beforeMeta?.seoDescription?.length || 0} ký tự):</strong> {previewData.beforeMeta?.seoDescription || "(Trống)"}</div>
                    </div>

                    <div style={{ padding: 12, borderRadius: 8, background: "rgba(16,185,129,0.06)", border: "1px solid rgba(16,185,129,0.25)" }}>
                      <div style={{ fontWeight: 700, color: "#10b981", fontSize: 12, marginBottom: 8 }}>
                        SAU KHI TỐI ƯU (CÓ THỂ CHỈNH SỬA TRƯỚC KHI ĐẨY LÊN RANKMATH / YOAST)
                      </div>

                      <div style={{ marginBottom: 10 }}>
                        <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                          Focus Keyword:
                        </label>
                        <input
                          type="text"
                          value={editFocusKw}
                          onChange={(e) => setEditFocusKw(e.target.value)}
                          style={{ width: "100%", fontSize: 13 }}
                        />
                      </div>

                      <div style={{ marginBottom: 10 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                          <span>SEO Title mới (chuẩn 42–58 ký tự):</span>
                          <span style={{ color: lenColor(editSeoTitle.length, 40, 60) }}>
                            {editSeoTitle.length} ký tự
                          </span>
                        </div>
                        <input
                          type="text"
                          value={editSeoTitle}
                          onChange={(e) => setEditSeoTitle(e.target.value)}
                          style={{ width: "100%", fontSize: 13 }}
                        />
                      </div>

                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                          <span>Meta Description mới (chuẩn 125–155 ký tự):</span>
                          <span style={{ color: lenColor(editSeoDesc.length, 120, 160) }}>
                            {editSeoDesc.length} ký tự
                          </span>
                        </div>
                        <textarea
                          rows={3}
                          value={editSeoDesc}
                          onChange={(e) => setEditSeoDesc(e.target.value)}
                          style={{ width: "100%", fontSize: 13 }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* C. Xem trước AI Bồi đắp Thin Content chuẩn GEO */}
                {modal.fixType === "ai_thin_expand" && (
                  <div>
                    <div style={{ fontSize: 12, padding: "8px 12px", borderRadius: 8, background: "rgba(139,92,246,0.1)", color: "#c4b5fd", marginBottom: 10 }}>
                      💡 <strong>Nội dung bồi đắp chuẩn GEO:</strong> {previewData.summary}
                    </div>

                    <div
                      style={{
                        padding: 14,
                        borderRadius: 8,
                        border: "1px solid rgba(16,185,129,0.3)",
                        background: "rgba(16,185,129,0.04)",
                        fontSize: 13,
                        lineHeight: 1.65,
                        maxHeight: 300,
                        overflowY: "auto",
                      }}
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(editAddedHtml) }}
                    />

                    <div style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setShowRawHtmlEditor(!showRawHtmlEditor)}
                      >
                        {showRawHtmlEditor ? "Ẩn khung sửa HTML" : "✏️ Sửa mã HTML trước khi chèn"}
                      </button>
                    </div>

                    {showRawHtmlEditor && (
                      <textarea
                        rows={6}
                        value={editAddedHtml}
                        onChange={(e) => setEditAddedHtml(e.target.value)}
                        style={{ width: "100%", marginTop: 8, fontSize: 12, fontFamily: "monospace" }}
                      />
                    )}
                  </div>
                )}

                {/* Nút hành động dưới Modal */}
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 10,
                    marginTop: 18,
                    paddingTop: 14,
                    borderTop: "1px solid var(--border-light)",
                  }}
                >
                  <div style={{ display: "flex", gap: 8 }}>
                    {modal.fixType === "ai_meta_rewrite" ? (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          copyText(
                            `Title: ${editSeoTitle}\nMeta Description: ${editSeoDesc}`,
                            "SEO Title & Meta"
                          )
                        }
                      >
                        📋 Copy Title & Meta
                      </button>
                    ) : (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          copyText(
                            modal.fixType === "ai_thin_expand"
                              ? editAddedHtml
                              : previewData.patchPayload?.contentHtml || "",
                            "mã HTML đã tối ưu"
                          )
                        }
                      >
                        📋 Copy HTML
                      </button>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => setModal(null)}>
                      Đóng
                    </button>
                    {wpMatched && previewData.matchedPost && previewData.changed && (
                      <button
                        className="btn btn-primary btn-sm"
                        style={{ background: "#10b981", borderColor: "#10b981" }}
                        disabled={applyingFix}
                        onClick={handleApplySingleFix}
                      >
                        {applyingFix
                          ? "⏳ Đang cập nhật lên WordPress..."
                          : `🚀 Áp dụng 1-Click lên WordPress (WP #${previewData.postId})`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: CỨU TRANG MỒ CÔI BẰNG REVERSE INTERNAL LINKS                 */}
      {/* ===================================================================== */}
      {orphanModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.65)",
            zIndex: 1200,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
          onClick={() => !orphanApplying && setOrphanModal(null)}
        >
          <div
            className="card"
            style={{ width: "100%", maxWidth: 820, maxHeight: "88vh", overflowY: "auto", padding: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>🔗 Cứu Trang Mồ Côi bằng Reverse Internal Links</h3>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
                  Trang cần cứu: <strong>{orphanModal.title}</strong> ({shortPath(orphanModal.url)})
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setOrphanModal(null)}>
                ✕
              </button>
            </div>

            <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
              <button
                className={`btn btn-sm ${!orphanUseAi ? "btn-primary" : "btn-secondary"}`}
                onClick={() => {
                  setOrphanUseAi(false);
                  openOrphanRescue(orphanModal, false);
                }}
              >
                ⚡ Khớp nhanh (0 Credit)
              </button>
              <button
                className={`btn btn-sm ${orphanUseAi ? "btn-primary" : "btn-secondary"}`}
                style={orphanUseAi ? { background: "#8b5cf6", borderColor: "#8b5cf6" } : {}}
                onClick={() => {
                  setOrphanUseAi(true);
                  openOrphanRescue(orphanModal, true);
                }}
              >
                ✨ AI Viết câu đệm tự nhiên (1 Credit)
              </button>
            </div>

            {orphanLoading ? (
              <div style={{ padding: "36px 16px", textAlign: "center", color: "var(--text-muted)" }}>
                ⏳ Đang quét toàn bộ bài viết trên WordPress để tìm đoạn văn liên quan nhất...
              </div>
            ) : orphanSuggest?.error ? (
              <div style={{ padding: 14, borderRadius: 8, background: "rgba(239,68,68,0.1)", color: "#ef4444", fontSize: 13 }}>
                ⚠️ {orphanSuggest.error}
              </div>
            ) : !orphanSuggest?.suggestions?.length ? (
              <div style={{ padding: "24px 12px", textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
                {orphanSuggest?.message ||
                  "Chưa tìm thấy kho bài viết WordPress để quét. Hãy kết nối website WordPress trong Cài đặt → WordPress trước."}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {orphanSuggest.suggestions.map((s) => {
                  const checked = orphanSelected.has(s.id);
                  return (
                    <div
                      key={s.id}
                      style={{
                        padding: 12,
                        borderRadius: 8,
                        border: checked ? "1px solid rgba(99,102,241,0.45)" : "1px solid var(--border-light)",
                      }}
                    >
                      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 8 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setOrphanSelected((prev) => {
                              const next = new Set(prev);
                              if (next.has(s.id)) next.delete(s.id);
                              else next.add(s.id);
                              return next;
                            })
                          }
                        />
                        <span style={{ fontWeight: 700, fontSize: 13 }}>{s.sourceTitle}</span>
                        <span style={{ fontSize: 11, color: "#10b981", marginLeft: "auto" }}>
                          Độ khớp {s.relevanceScore}%
                        </span>
                      </label>

                      <div
                        style={{
                          padding: "8px 10px",
                          borderRadius: 6,
                          background: "rgba(16,185,129,0.06)",
                          border: "1px solid rgba(16,185,129,0.22)",
                          fontSize: 12.5,
                          lineHeight: 1.6,
                        }}
                        dangerouslySetInnerHTML={{ __html: sanitizeHtml(s.afterParagraphHtml) }}
                      />
                    </div>
                  );
                })}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setOrphanModal(null)}>
                    Đóng
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ background: "#10b981", borderColor: "#10b981" }}
                    disabled={orphanApplying || orphanSelected.size === 0}
                    onClick={handleApplyOrphanRescue}
                  >
                    {orphanApplying
                      ? "⏳ Đang cấy link lên WordPress..."
                      : `🚀 Cấy ${orphanSelected.size} link ngược cứu trang mồ côi`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

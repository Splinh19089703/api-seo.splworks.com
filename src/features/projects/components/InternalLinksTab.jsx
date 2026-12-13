import { useState, useEffect, useCallback } from "react";
import DOMPurify from "dompurify";
import { api } from "../../../api";

function shortPath(url = "") {
  if (!url) return "";
  return String(url).replace(/^https?:\/\/[^/]+/i, "") || "/";
}

function sanitizePreviewHtml(html = "") {
  return DOMPurify.sanitize(String(html || ""), {
    ALLOWED_TAGS: ["p", "a", "strong", "b", "em", "i", "u", "span", "br", "code"],
    ALLOWED_ATTR: ["href", "title", "target", "rel", "style", "class"],
  });
}

export default function InternalLinksTab({ projectId }) {
  // Active sub-mode: reverse | orphan | ring | history
  const [mode, setMode] = useState("reverse");

  // Shared Orphan Radar & Inventory
  const [radar, setRadar] = useState(null);
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarError, setRadarError] = useState("");
  const [orphanFilter, setOrphanFilter] = useState("orphans"); // orphans | weak | all

  // Mode 1: Reverse Internal Links state
  const [selectedPostKey, setSelectedPostKey] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [targetArticleId, setTargetArticleId] = useState("");
  const [targetTitle, setTargetTitle] = useState("");
  const [targetKeywords, setTargetKeywords] = useState("");
  const [maxSuggestions, setMaxSuggestions] = useState(6);
  const [useAiBridge, setUseAiBridge] = useState(false);

  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestData, setSuggestData] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [editedParagraphs, setEditedParagraphs] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [applyingReverse, setApplyingReverse] = useState(false);
  const [reverseFeedback, setReverseFeedback] = useState(null);

  // Mode 3: Existing Ring Link state
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [result, setResult] = useState(null);
  const [applyResult, setApplyResult] = useState(null);
  const [pushResult, setPushResult] = useState(null);
  const [maxLinks, setMaxLinks] = useState(3);

  // Mode 4: Undo Revisions state
  const [revisions, setRevisions] = useState([]);
  const [revLoading, setRevLoading] = useState(false);
  const [undoingId, setUndoingId] = useState("");

  const loadRadar = useCallback(async () => {
    if (!projectId) return;
    setRadarLoading(true);
    setRadarError("");
    try {
      const res = await api.getOrphanLinkRadar(projectId);
      setRadar(res);
    } catch (e) {
      setRadarError(e.message || "Không thể quét sơ đồ liên kết nội bộ");
    } finally {
      setRadarLoading(false);
    }
  }, [projectId]);

  const loadRevisions = useCallback(async () => {
    if (!projectId) return;
    setRevLoading(true);
    try {
      const res = await api.getReverseLinkRevisions(projectId);
      setRevisions(res.revisions || []);
    } catch {
      setRevisions([]);
    } finally {
      setRevLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    loadRadar();
  }, [loadRadar]);

  useEffect(() => {
    if (mode === "history") {
      loadRevisions();
    }
  }, [mode, loadRevisions]);

  // Chọn nhanh 1 bài từ kho bài đã quét làm Bài Đích
  const handleSelectTargetFromInventory = (key) => {
    setSelectedPostKey(key);
    setSuggestData(null);
    setReverseFeedback(null);
    if (!key || !radar?.posts) return;
    const found = radar.posts.find(
      (p) => (p.articleId ? `art:${p.articleId}` : `url:${p.url}`) === key
    );
    if (found) {
      setTargetUrl(found.url || "");
      setTargetArticleId(found.articleId || "");
      setTargetTitle(found.title || "");
      setTargetKeywords(found.keyword || "");
    }
  };

  const runReverseSuggestions = async (overrideParams = null) => {
    const payload = overrideParams || {
      targetUrl: targetUrl.trim(),
      targetArticleId,
      targetTitle: targetTitle.trim(),
      targetKeywords: targetKeywords
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      maxSuggestions,
      useAiBridge,
    };

    if (!payload.targetUrl && !payload.targetArticleId) {
      setReverseFeedback({
        type: "error",
        text: "Vui lòng chọn 1 bài viết đích từ danh sách hoặc dán URL trang đích (Money Page / Bài mới đăng).",
      });
      return;
    }

    setSuggestLoading(true);
    setReverseFeedback(null);
    setSuggestData(null);
    try {
      const res = await api.suggestReverseLinks(projectId, payload);
      setSuggestData(res);
      const allIds = new Set((res.suggestions || []).map((s) => s.id));
      setSelectedIds(allIds);
      const initialEdits = {};
      (res.suggestions || []).forEach((s) => {
        initialEdits[s.id] = s.afterParagraphHtml;
      });
      setEditedParagraphs(initialEdits);
      setEditingId(null);
    } catch (e) {
      setReverseFeedback({
        type: "error",
        text: e.message || "Không thể tạo gợi ý đi link ngược.",
      });
    } finally {
      setSuggestLoading(false);
    }
  };

  // Bấm "Cứu bài mồ côi" từ tab Radar -> chuyển sang tab Reverse & tự động quét luôn
  const handleRescueOrphan = (post) => {
    const key = post.articleId ? `art:${post.articleId}` : `url:${post.url}`;
    setSelectedPostKey(key);
    setTargetUrl(post.url || "");
    setTargetArticleId(post.articleId || "");
    setTargetTitle(post.title || "");
    setTargetKeywords(post.keyword || "");
    setMode("reverse");
    runReverseSuggestions({
      targetUrl: post.url || "",
      targetArticleId: post.articleId || "",
      targetTitle: post.title || "",
      targetKeywords: post.keyword ? [post.keyword] : [],
      maxSuggestions,
      useAiBridge,
    });
  };

  const toggleSelection = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplyReverse = async () => {
    if (!suggestData?.suggestions?.length) return;
    const chosen = suggestData.suggestions
      .filter((s) => selectedIds.has(s.id))
      .map((s) => ({
        ...s,
        afterParagraphHtml: editedParagraphs[s.id] || s.afterParagraphHtml,
      }));

    if (chosen.length === 0) {
      setReverseFeedback({
        type: "error",
        text: "Vui lòng tick chọn ít nhất 1 bài viết cũ để chèn liên kết ngược.",
      });
      return;
    }

    setApplyingReverse(true);
    setReverseFeedback(null);
    try {
      const res = await api.applyReverseLinks(projectId, {
        targetUrl: suggestData.target?.url || targetUrl,
        targetTitle: suggestData.target?.title || targetTitle,
        selections: chosen,
      });

      setReverseFeedback({
        type: res.appliedCount > 0 ? "success" : "error",
        text:
          res.appliedCount > 0
            ? `Đã cấy thành công ${res.appliedCount} liên kết nội bộ trỏ về "${suggestData.target?.title || targetUrl}"${
                res.wpConnection?.matched
                  ? " (đã cập nhật trực tiếp lên WordPress & lưu bản gốc Undo Snapshot)."
                  : " (đã lưu vào bài viết trong Dự án)."
              }`
            : res.errors?.[0]?.error ||
              res.skipped?.[0]?.reason ||
              "Không có bài viết nào được thay đổi.",
        details: res,
      });

      if (res.appliedCount > 0) {
        loadRadar();
      }
    } catch (e) {
      setReverseFeedback({
        type: "error",
        text: e.message || "Lỗi khi cập nhật liên kết ngược.",
      });
    } finally {
      setApplyingReverse(false);
    }
  };

  const handleUndoRevision = async (revisionId) => {
    if (!confirm("Hoàn tác bài viết WordPress này về nguyên trạng trước khi chèn link?")) return;
    setUndoingId(revisionId);
    try {
      await api.undoReverseLinkRevision(projectId, revisionId);
      await loadRevisions();
      await loadRadar();
    } catch (e) {
      alert(`Lỗi hoàn tác: ${e.message}`);
    } finally {
      setUndoingId("");
    }
  };

  // Ring Link handlers (preserved)
  const handleScan = async () => {
    setScanning(true);
    setApplyResult(null);
    setPushResult(null);
    try {
      const res = await api.scanInternalLinks(projectId);
      setResult(res);
    } catch (e) {
      setResult({ success: false, error: e.message });
    } finally {
      setScanning(false);
    }
  };

  const handleApply = async () => {
    setApplying(true);
    setPushResult(null);
    try {
      const res = await api.applyInternalLinks(projectId, { maxLinks });
      setApplyResult(res);
      if (res.success) {
        const scanRes = await api.scanInternalLinks(projectId);
        setResult(scanRes);
        loadRadar();
      }
    } catch (e) {
      setApplyResult({ success: false, error: e.message });
    } finally {
      setApplying(false);
    }
  };

  const handlePushWp = async () => {
    if (!confirm("Đẩy nội dung đã gắn internal links lên WordPress?\nCác bài có wpPostId sẽ được UPDATE (không tạo mới).")) return;
    setPushing(true);
    try {
      const res = await api.pushInternalLinksToWp(projectId);
      setPushResult(res);
    } catch (e) {
      setPushResult({ success: false, error: e.message });
    } finally {
      setPushing(false);
    }
  };

  const wpMatched = radar?.wpConnection?.matched;
  const orphanTableItems =
    orphanFilter === "orphans"
      ? radar?.orphans || []
      : orphanFilter === "weak"
        ? radar?.weakPosts || []
        : radar?.posts || [];

  return (
    <div style={{ marginTop: 20 }}>
      {/* Top Sub-Navigation & WP Connection Badge */}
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
        }}
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[
            {
              id: "reverse",
              label: "🎯 Đi Link Ngược Ngữ Cảnh",
            },
            {
              id: "orphan",
              label: "🆘 Radar Bài Mồ Côi",
              badge: radar ? radar.orphanCount : null,
              badgeColor: radar?.orphanCount > 0 ? "#ef4444" : "#10b981",
            },
            {
              id: "ring",
              label: "🔄 Đi Link Vòng Tròn (Ring)",
            },
            {
              id: "history",
              label: "↩️ Lịch sử Undo Snapshot",
            },
          ].map((tab) => {
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setMode(tab.id)}
                className={`btn btn-sm ${active ? "btn-primary" : "btn-secondary"}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontWeight: active ? 700 : 500,
                }}
              >
                <span>{tab.label}</span>
                {tab.badge !== null && tab.badge !== undefined && (
                  <span
                    style={{
                      background: active ? "rgba(255,255,255,0.22)" : `${tab.badgeColor}20`,
                      color: active ? "#fff" : tab.badgeColor,
                      padding: "1px 7px",
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 700,
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              fontSize: 11,
              padding: "4px 10px",
              borderRadius: 999,
              fontWeight: 600,
              background: wpMatched ? "rgba(16,185,129,0.12)" : "rgba(245,158,11,0.14)",
              color: wpMatched ? "#10b981" : "#f59e0b",
              border: `1px solid ${wpMatched ? "rgba(16,185,129,0.3)" : "rgba(245,158,11,0.3)"}`,
            }}
          >
            {wpMatched
              ? `🟢 Đã nối WordPress (${radar?.wpConnection?.name || shortPath(radar?.wpConnection?.siteUrl)}) — 1-Click Push & Undo`
              : "🟡 Chế độ Bài Dự Án (Nối WordPress ở Cấu hình để cấy thẳng lên web)"}
          </span>
          <button
            className="btn btn-secondary btn-sm"
            onClick={loadRadar}
            disabled={radarLoading}
            title="Quét lại kho bài viết WordPress & Dự án"
          >
            {radarLoading ? "⏳..." : "🔄 Quét lại kho bài"}
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* MODE 1: ĐI LINK NGƯỢC NGỮ CẢNH (REVERSE INTERNAL LINKS)               */}
      {/* ===================================================================== */}
      {mode === "reverse" && (
        <div>
          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                🎯 Đi Link Ngược Ngữ Cảnh (Reverse Internal Links)
              </h3>
              <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "6px 0 0", lineHeight: 1.6 }}>
                Khi bạn vừa đăng <strong>1 bài viết mới</strong> hoặc cần đẩy Top cho <strong>1 trang đích (Money Page / Dịch vụ / Sản phẩm)</strong>:
                hệ thống tự động rà soát toàn bộ các bài viết cũ cùng chủ đề nhưng <em>chưa trỏ link tới trang này</em>,
                tìm đoạn văn <code>&lt;p&gt;</code> khớp nhất để bọc Anchor Text tự nhiên và cập nhật 1-Click lên WordPress.
              </p>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                gap: 12,
                marginBottom: 14,
              }}
            >
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
                  1. Chọn nhanh Bài đích từ Website / Dự án
                </label>
                <select
                  value={selectedPostKey}
                  onChange={(e) => handleSelectTargetFromInventory(e.target.value)}
                  style={{ width: "100%", fontSize: 13 }}
                >
                  <option value="">-- Chọn bài viết hoặc nhập URL bất kỳ bên phải --</option>
                  {(radar?.posts || []).map((p) => {
                    const k = p.articleId ? `art:${p.articleId}` : `url:${p.url}`;
                    const tag = p.source === "wordpress" ? "[WP]" : "[Dự án]";
                    const orphanTag = p.inboundCount === 0 ? " 🔴 (0 link trỏ tới)" : ` (${p.inboundCount} link)`;
                    return (
                      <option key={k} value={k}>
                        {tag} {p.title}{orphanTag}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
                  Hoặc URL Trang đích (Bài mới / Trang danh mục / Dịch vụ) *
                </label>
                <input
                  type="text"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://tenmien.com/bai-viet-moi-dang/"
                  style={{ width: "100%", fontSize: 13 }}
                />
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
                marginBottom: 14,
              }}
            >
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
                  Tiêu đề trang đích (giúp chấm điểm ngữ cảnh chuẩn hơn)
                </label>
                <input
                  type="text"
                  value={targetTitle}
                  onChange={(e) => setTargetTitle(e.target.value)}
                  placeholder="VD: Bảng giá lắp đặt điện mặt trời áp mái 2026"
                  style={{ width: "100%", fontSize: 13 }}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
                  Từ khóa ưu tiên làm Anchor Text (phân cách bằng dấu phẩy)
                </label>
                <input
                  type="text"
                  value={targetKeywords}
                  onChange={(e) => setTargetKeywords(e.target.value)}
                  placeholder="VD: điện mặt trời áp mái, chi phí lắp điện mặt trời"
                  style={{ width: "100%", fontSize: 13 }}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
                  Số bài cũ gợi ý tối đa
                </label>
                <select
                  value={maxSuggestions}
                  onChange={(e) => setMaxSuggestions(Number(e.target.value))}
                  style={{ width: "100%", fontSize: 13 }}
                >
                  {[3, 5, 6, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      Tối đa {n} bài liên quan nhất
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Chế độ Khớp nhanh 0 Credit vs AI Câu đệm 1 Credit */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 12,
                paddingTop: 10,
                borderTop: "1px solid var(--border-light)",
              }}
            >
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 600 }}>
                  Phương thức chèn link:
                </span>
                <button
                  type="button"
                  onClick={() => setUseAiBridge(false)}
                  className={`btn btn-sm ${!useAiBridge ? "btn-primary" : "btn-secondary"}`}
                  style={!useAiBridge ? { background: "#10b981", borderColor: "#10b981" } : {}}
                >
                  ⚡ Khớp từ khóa & Ngữ cảnh nhanh (0 Credit)
                </button>
                <button
                  type="button"
                  onClick={() => setUseAiBridge(true)}
                  className={`btn btn-sm ${useAiBridge ? "btn-primary" : "btn-secondary"}`}
                  style={useAiBridge ? { background: "#8b5cf6", borderColor: "#8b5cf6" } : {}}
                >
                  ✨ AI Viết Câu Đệm Tự Nhiên (1 Credit / cả lô)
                </button>
              </div>

              <button
                className="btn btn-primary"
                onClick={() => runReverseSuggestions()}
                disabled={suggestLoading}
              >
                {suggestLoading
                  ? "🔍 Đang rà soát ngữ cảnh kho bài cũ..."
                  : "🔍 Quét bài cũ & Xem trước đoạn chèn link"}
              </button>
            </div>
          </div>

          {reverseFeedback && (
            <div
              className="card"
              style={{
                marginBottom: 16,
                padding: "12px 16px",
                border:
                  reverseFeedback.type === "success"
                    ? "1px solid rgba(16,185,129,0.4)"
                    : "1px solid rgba(239,68,68,0.4)",
                background:
                  reverseFeedback.type === "success"
                    ? "rgba(16,185,129,0.08)"
                    : "rgba(239,68,68,0.08)",
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {reverseFeedback.type === "success" ? "✅ " : "⚠️ "}
                {reverseFeedback.text}
              </div>
              {reverseFeedback.details?.applied?.length > 0 && (
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                  {reverseFeedback.details.applied.map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span>
                        🔗 Đã chèn từ bài: <strong>{item.sourceTitle}</strong> ({item.mode === "wordpress" ? `WP #${item.wpPostId}` : "Dự án"})
                      </span>
                      {item.revisionId && (
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ padding: "1px 8px", fontSize: 11 }}
                          onClick={() => handleUndoRevision(item.revisionId)}
                        >
                          ↩️ Hoàn tác ngay
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Danh sách gợi ý Trước / Sau */}
          {suggestData && (
            <div className="card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                  marginBottom: 16,
                  paddingBottom: 12,
                  borderBottom: "1px solid var(--border-light)",
                }}
              >
                <div>
                  <h4 style={{ margin: 0, fontSize: 15 }}>
                    📋 Gợi ý {suggestData.suggestions?.length || 0} bài viết cũ phù hợp để trỏ link về:{" "}
                    <span style={{ color: "var(--accent-blue)" }}>
                      {suggestData.target?.title || targetUrl}
                    </span>
                  </h4>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                    Anchor ưu tiên: <strong>"{suggestData.target?.primaryAnchor}"</strong> · Bỏ qua tự động mọi bài đã từng trỏ link tới trang đích
                    {suggestData.usedAiCredits > 0 ? " · ✨ Đã dùng 1 AI Credit viết câu đệm tự nhiên" : " · ⚡ 0 tốn AI Credit"}
                  </div>
                </div>

                {suggestData.suggestions?.length > 0 && (
                  <button
                    className="btn btn-primary"
                    style={{ background: "#10b981", borderColor: "#10b981" }}
                    onClick={handleApplyReverse}
                    disabled={applyingReverse || selectedIds.size === 0}
                  >
                    {applyingReverse
                      ? "⏳ Đang cấy link & lưu Snapshot..."
                      : `🚀 Chèn ${selectedIds.size} link ngược đã chọn (${wpMatched ? "1-Click WordPress" : "Lưu Dự án"})`}
                  </button>
                )}
              </div>

              {suggestData.suggestions?.length === 0 ? (
                <div style={{ textAlign: "center", padding: "32px 16px", color: "var(--text-muted)", fontSize: 13 }}>
                  {suggestData.message ||
                    "Không còn bài viết cũ nào cùng chủ đề chưa trỏ link tới trang đích này (hoặc kho bài chưa có đoạn văn phù hợp)."}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  {suggestData.suggestions.map((s) => {
                    const checked = selectedIds.has(s.id);
                    const isEditing = editingId === s.id;
                    const currentAfterHtml = editedParagraphs[s.id] ?? s.afterParagraphHtml;

                    return (
                      <div
                        key={s.id}
                        style={{
                          border: checked
                            ? "1px solid rgba(99,102,241,0.45)"
                            : "1px solid var(--border-light)",
                          borderRadius: 10,
                          padding: 14,
                          background: checked ? "rgba(99,102,241,0.03)" : "transparent",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "flex-start",
                            gap: 10,
                            marginBottom: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <label
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              gap: 10,
                              cursor: "pointer",
                              flex: 1,
                              minWidth: 240,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelection(s.id)}
                              style={{ marginTop: 3, width: 16, height: 16 }}
                            />
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 14 }}>{s.sourceTitle}</div>
                              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                                {s.sourceUrl ? shortPath(s.sourceUrl) : `Bài dự án #${s.sourceArticleId}`}
                              </div>
                            </div>
                          </label>

                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span
                              style={{
                                fontSize: 11,
                                padding: "2px 8px",
                                borderRadius: 999,
                                fontWeight: 600,
                                background: "rgba(16,185,129,0.14)",
                                color: "#10b981",
                              }}
                            >
                              Độ khớp {s.relevanceScore}%
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                padding: "2px 8px",
                                borderRadius: 999,
                                fontWeight: 600,
                                background:
                                  s.matchType === "exact_keyword"
                                    ? "rgba(59,130,246,0.14)"
                                    : s.matchType === "ai_bridge"
                                      ? "rgba(139,92,246,0.16)"
                                      : "rgba(245,158,11,0.14)",
                                color:
                                  s.matchType === "exact_keyword"
                                    ? "#3b82f6"
                                    : s.matchType === "ai_bridge"
                                      ? "#a78bfa"
                                      : "#f59e0b",
                              }}
                            >
                              {s.matchType === "exact_keyword"
                                ? "🎯 Bọc từ khóa có sẵn trong bài"
                                : s.matchType === "ai_bridge"
                                  ? "✨ AI viết câu đệm tự nhiên"
                                  : "🔗 Chèn câu dẫn ngữ cảnh"}
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                padding: "2px 8px",
                                borderRadius: 6,
                                background: "var(--bg-secondary)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              Anchor: <strong>{s.anchorText}</strong>
                            </span>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              style={{ fontSize: 11, padding: "2px 8px" }}
                              onClick={() => setEditingId(isEditing ? null : s.id)}
                            >
                              {isEditing ? "Đóng sửa HTML" : "✏️ Tinh chỉnh"}
                            </button>
                          </div>
                        </div>

                        {/* So sánh Trước / Sau trực quan */}
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                            gap: 10,
                          }}
                        >
                          <div
                            style={{
                              padding: "10px 12px",
                              borderRadius: 8,
                              background: "rgba(239,68,68,0.05)",
                              border: "1px solid rgba(239,68,68,0.18)",
                              fontSize: 12.5,
                              lineHeight: 1.6,
                            }}
                          >
                            <div
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                color: "#ef4444",
                                marginBottom: 4,
                                textTransform: "uppercase",
                              }}
                            >
                              Đoạn văn gốc hiện tại
                            </div>
                            <div style={{ color: "var(--text-secondary)" }}>{s.beforeParagraphText}</div>
                          </div>

                          <div
                            style={{
                              padding: "10px 12px",
                              borderRadius: 8,
                              background: "rgba(16,185,129,0.06)",
                              border: "1px solid rgba(16,185,129,0.25)",
                              fontSize: 12.5,
                              lineHeight: 1.6,
                            }}
                          >
                            <div
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                color: "#10b981",
                                marginBottom: 4,
                                textTransform: "uppercase",
                              }}
                            >
                              Đoạn văn sau khi cấy link ngược
                            </div>
                            <div
                              className="reverse-link-preview"
                              style={{ color: "var(--text-primary)" }}
                              dangerouslySetInnerHTML={{
                                __html: sanitizePreviewHtml(currentAfterHtml),
                              }}
                            />
                          </div>
                        </div>

                        {isEditing && (
                          <div style={{ marginTop: 10 }}>
                            <label style={{ display: "block", fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                              Chỉnh sửa trực tiếp HTML đoạn văn sau khi chèn link (giữ nguyên thẻ &lt;p&gt;...&lt;/p&gt;):
                            </label>
                            <textarea
                              rows={3}
                              value={currentAfterHtml}
                              onChange={(e) =>
                                setEditedParagraphs((prev) => ({
                                  ...prev,
                                  [s.id]: e.target.value,
                                }))
                              }
                              style={{ width: "100%", fontSize: 12, fontFamily: "monospace" }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODE 2: RADAR PHÁT HIỆN & CỨU BÀI MỒ CÔI (ORPHAN PAGES)               */}
      {/* ===================================================================== */}
      {mode === "orphan" && (
        <div>
          {/* 4 KPI Stat Cards */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 12,
              marginBottom: 16,
            }}
          >
            {[
              {
                label: "Tổng bài viết đã quét",
                value: radar?.totalPosts ?? "—",
                sub: wpMatched ? "Từ WordPress + Dự án" : "Trong Dự án hiện tại",
                color: "#6366f1",
              },
              {
                label: "🔴 Bài Mồ Côi (0 link trỏ tới)",
                value: radar?.orphanCount ?? "—",
                sub: "Google rất khó thu thập & đẩy Top",
                color: "#ef4444",
              },
              {
                label: "🟡 Liên kết yếu (1 link trỏ tới)",
                value: radar?.weakCount ?? "—",
                sub: "Nên bồi thêm 2–3 internal links",
                color: "#f59e0b",
              },
              {
                label: "🟢 Liên kết khỏe (≥ 2 link)",
                value: radar?.healthyCount ?? "—",
                sub: "Dòng chảy sức mạnh nội bộ tốt",
                color: "#10b981",
              },
            ].map((kpi, i) => (
              <div
                key={i}
                className="card"
                style={{ padding: "14px 16px", borderLeft: `4px solid ${kpi.color}` }}
              >
                <div style={{ fontSize: 24, fontWeight: 800, color: kpi.color }}>{kpi.value}</div>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 2 }}>{kpi.label}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>{kpi.sub}</div>
              </div>
            ))}
          </div>

          {radarError && (
            <div className="card" style={{ marginBottom: 16, color: "#ef4444", fontSize: 13 }}>
              ⚠️ {radarError}
            </div>
          )}

          <div className="card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 10,
                marginBottom: 14,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>
                  🆘 Danh sách Bài Mồ Côi & Thiếu Internal Link Trỏ Tới
                </h3>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--text-muted)" }}>
                  Bấm <strong>"🔗 Tìm bài cũ cấy link trỏ về"</strong> để hệ thống tự tìm 3–6 bài viết liên quan và gắn link cứu bài mồ côi chỉ trong 1 cú nhấp.
                </p>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                {[
                  { id: "orphans", label: `🔴 Mồ côi (${radar?.orphanCount || 0})` },
                  { id: "weak", label: `🟡 Yếu - 1 link (${radar?.weakCount || 0})` },
                  { id: "all", label: `📋 Tất cả (${radar?.totalPosts || 0})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    className={`btn btn-sm ${orphanFilter === f.id ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setOrphanFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {radarLoading ? (
              <div style={{ textAlign: "center", padding: "36px 16px", color: "var(--text-muted)" }}>
                ⏳ Đang phân tích sơ đồ liên kết nội bộ toàn bộ bài viết...
              </div>
            ) : orphanTableItems.length === 0 ? (
              <div style={{ textAlign: "center", padding: "36px 16px", color: "var(--text-muted)", fontSize: 13 }}>
                🎉 Tuyệt vời! Không có bài viết nào nằm trong nhóm này.
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--border-light)", textAlign: "left" }}>
                      <th style={{ padding: "8px 10px" }}>Bài viết / Đường dẫn</th>
                      <th style={{ padding: "8px 10px", width: 90 }}>Nguồn</th>
                      <th style={{ padding: "8px 10px", width: 85 }}>Số từ</th>
                      <th style={{ padding: "8px 10px", width: 120 }}>Link trỏ tới</th>
                      <th style={{ padding: "8px 10px", width: 100 }}>Link đi ra</th>
                      <th style={{ padding: "8px 10px", width: 205, textAlign: "right" }}>Hành động</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orphanTableItems.map((p, idx) => (
                      <tr
                        key={p.key || idx}
                        style={{ borderBottom: "1px solid var(--border-light)" }}
                      >
                        <td style={{ padding: "10px" }}>
                          <div style={{ fontWeight: 600 }}>{p.title}</div>
                          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {p.url ? shortPath(p.url) : p.keyword || "Chưa có URL public"}
                          </div>
                        </td>
                        <td style={{ padding: "10px" }}>
                          <span
                            style={{
                              fontSize: 11,
                              padding: "2px 7px",
                              borderRadius: 6,
                              background:
                                p.source === "wordpress"
                                  ? "rgba(16,185,129,0.12)"
                                  : "rgba(99,102,241,0.12)",
                              color: p.source === "wordpress" ? "#10b981" : "#6366f1",
                              fontWeight: 600,
                            }}
                          >
                            {p.source === "wordpress" ? "WordPress" : "Dự án"}
                          </span>
                        </td>
                        <td style={{ padding: "10px", color: "var(--text-secondary)" }}>
                          {p.wordCount || 0}
                        </td>
                        <td style={{ padding: "10px" }}>
                          <span
                            style={{
                              fontWeight: 700,
                              padding: "2px 8px",
                              borderRadius: 999,
                              fontSize: 11,
                              background:
                                p.inboundCount === 0
                                  ? "rgba(239,68,68,0.14)"
                                  : p.inboundCount === 1
                                    ? "rgba(245,158,11,0.14)"
                                    : "rgba(16,185,129,0.14)",
                              color:
                                p.inboundCount === 0
                                  ? "#ef4444"
                                  : p.inboundCount === 1
                                    ? "#f59e0b"
                                    : "#10b981",
                            }}
                          >
                            {p.inboundCount === 0
                              ? "🔴 0 link (Mồ côi)"
                              : p.inboundCount === 1
                                ? "🟡 1 link"
                                : `🟢 ${p.inboundCount} link`}
                          </span>
                        </td>
                        <td style={{ padding: "10px", color: "var(--text-secondary)" }}>
                          {p.outboundCount || 0} link
                        </td>
                        <td style={{ padding: "10px", textAlign: "right" }}>
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => handleRescueOrphan(p)}
                          >
                            🔗 Tìm bài cũ cấy link trỏ về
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

      {/* ===================================================================== */}
      {/* MODE 3: ĐI LINK VÒNG TRÒN (RING LINKING - GIỮ NGUYÊN TÍNH NĂNG CŨ)    */}
      {/* ===================================================================== */}
      {mode === "ring" && (
        <div>
          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>🔄 Auto Internal Links — Ring Linking</h3>
                <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "6px 0 0", lineHeight: 1.6 }}>
                  Tự động gắn internal link dạng <strong>vòng tròn</strong> cho các bài viết mới sinh trong Dự án: Bài 1→2, 2→3, ..., N→1.
                  <br />
                  Đảm bảo mỗi bài trong lô đều có ít nhất 1 link đi ra + 1 link trỏ vào, kèm cross-links cùng cluster.
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <div style={{ fontSize: 11, color: "var(--text-muted)", textAlign: "right" }}>
                  Max links/bài
                </div>
                <select value={maxLinks} onChange={(e) => setMaxLinks(+e.target.value)} style={{ width: 55, fontSize: 13 }}>
                  {[1, 2, 3, 5, 8].map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn btn-secondary btn-sm" onClick={handleScan} disabled={scanning || applying || pushing}>
                {scanning ? "🔄 Đang quét..." : "🔍 Quét gợi ý"}
              </button>
              <button className="btn btn-primary btn-sm" onClick={handleApply} disabled={applying || scanning || pushing} style={{ background: "var(--accent-green)" }}>
                {applying ? "⏳ Đang gắn vòng..." : "🔗 Auto Ring Link"}
              </button>
              {applyResult?.success && (
                <button className="btn btn-primary btn-sm" onClick={handlePushWp} disabled={pushing || applying || scanning} style={{ background: "var(--accent-blue)" }}>
                  {pushing ? "⏳ Đang push..." : "🚀 Push lên WP"}
                </button>
              )}
            </div>
          </div>

          {pushResult && (
            <div className="card" style={{ marginBottom: 16, border: pushResult.success ? "1px solid rgba(59,130,246,0.3)" : "1px solid rgba(255,59,48,0.3)" }}>
              {pushResult.success ? (
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                    <span style={{ fontSize: 28 }}>🚀</span>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>
                        Đã push {pushResult.pushed} bài lên WordPress
                      </div>
                      {pushResult.errors > 0 && (
                        <div style={{ fontSize: 12, color: "var(--accent-red)" }}>
                          ⚠️ {pushResult.errors} bài gặp lỗi
                        </div>
                      )}
                    </div>
                  </div>
                  {pushResult.details?.map((d, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", fontSize: 12, borderBottom: i < pushResult.details.length - 1 ? "1px solid var(--border-light)" : "none" }}>
                      <span style={{ fontWeight: 500 }}>{d.title}</span>
                      <span className="badge badge-success" style={{ fontSize: 10 }}>✅ +{d.linksAdded} links → WP #{d.wpPostId}</span>
                    </div>
                  ))}
                  {pushResult.errorDetails?.map((d, i) => (
                    <div key={`err-${i}`} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", fontSize: 12, color: "var(--accent-red)" }}>
                      <span>{d.title}</span>
                      <span>❌ {d.error?.substring(0, 80)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 20 }}>⚠️</span>
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>{pushResult.error}</span>
                </div>
              )}
            </div>
          )}

          {applyResult && (
            <div className="card" style={{ marginBottom: 16, border: applyResult.success ? "1px solid rgba(52,199,89,0.3)" : "1px solid rgba(255,59,48,0.3)" }}>
              {applyResult.success ? (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
                    <span style={{ fontSize: 28 }}>🔗</span>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>
                        Ring Link hoàn tất — {applyResult.totalLinksAdded} links
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        Vòng {applyResult.ringSize} bài · {applyResult.articlesModified} bài được cập nhật
                      </div>
                    </div>
                  </div>

                  {applyResult.chain?.length > 0 && (
                    <div style={{ marginBottom: 16 }}>
                      <h4 style={{ margin: "0 0 10px", fontSize: 13, color: "var(--text-secondary)" }}>Chuỗi liên kết:</h4>
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        {applyResult.chain.map((link, i) => (
                          <div key={i} style={{
                            display: "flex", alignItems: "center", gap: 8, padding: "6px 12px",
                            background: link.type === "ring" ? "rgba(0,122,255,0.06)" : "rgba(52,199,89,0.06)",
                            borderRadius: 6, fontSize: 12,
                            borderLeft: `3px solid ${link.type === "ring" ? "var(--accent-blue)" : "var(--accent-green)"}`,
                          }}>
                            <span>{link.type === "ring" ? "🔗" : "🔀"}</span>
                            <span style={{ fontWeight: 500, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {link.from}
                            </span>
                            <span style={{ color: "var(--accent-green)", fontWeight: 700 }}>→</span>
                            <span style={{ color: "var(--accent-blue)", fontWeight: 500, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {link.to}
                            </span>
                            <span style={{ marginLeft: "auto", color: "var(--text-muted)", fontStyle: "italic" }}>
                              "{link.anchor}"
                            </span>
                            {link.fallback && (
                              <span className="badge badge-secondary" style={{ fontSize: 9, padding: "1px 4px" }}>fallback</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {applyResult.details?.length > 0 && (
                    <div style={{ borderTop: "1px solid var(--border-light)", paddingTop: 12 }}>
                      <h4 style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-secondary)" }}>Chi tiết mỗi bài:</h4>
                      {applyResult.details.map((d, i) => (
                        <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", fontSize: 12, borderBottom: i < applyResult.details.length - 1 ? "1px solid var(--border-light)" : "none" }}>
                          <span style={{ fontWeight: 500 }}>{d.title}</span>
                          <span className="badge badge-success" style={{ fontSize: 10 }}>+{d.linksAdded} links</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 20 }}>⚠️</span>
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>{applyResult.error}</span>
                </div>
              )}
            </div>
          )}

          {result ? (
            result.success ? (
              <div className="card">
                <div style={{ marginBottom: 12 }}>
                  <h4 style={{ margin: 0, fontSize: 14 }}>Gợi ý liên kết ({result.count} cặp)</h4>
                  <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "4px 0 0" }}>
                    Các bài viết có thể liên kết với nhau. Bấm "Auto Ring Link" để gắn tự động.
                  </p>
                </div>
                {result.suggestions?.map((s, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--border-light)", fontSize: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.from.title}</div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{s.from.keyword}</div>
                    </div>
                    <span style={{ color: "var(--accent-green)", fontSize: 14, flexShrink: 0 }}>→</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: "var(--accent-blue)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.to.title}</div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>Anchor: "{s.anchor}"</div>
                    </div>
                    <span className={`badge ${s.status === "published" ? "badge-success" : "badge-info"}`} style={{ fontSize: 9, flexShrink: 0 }}>
                      {s.status === "published" ? "Live" : "Draft"}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card" style={{ textAlign: "center", padding: "40px 20px" }}>
                <div style={{ fontSize: 48, marginBottom: 12, opacity: 0.5 }}>🔗</div>
                <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 8 }}>{result.error}</p>
              </div>
            )
          ) : (
            <div className="card" style={{ textAlign: "center", padding: "40px 20px" }}>
              <div style={{ fontSize: 42, marginBottom: 10, opacity: 0.5 }}>🔄</div>
              <h4 style={{ margin: "0 0 6px", fontWeight: 600 }}>Ring Internal Links</h4>
              <p style={{ fontSize: 12.5, color: "var(--text-muted)", maxWidth: 420, margin: "0 auto" }}>
                Bấm <strong>"🔍 Quét gợi ý"</strong> hoặc <strong>"🔗 Auto Ring Link"</strong> để nối chuỗi liên kết vòng tròn giữa các bài viết trong dự án.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODE 4: LỊCH SỬ UNDO SNAPSHOT (POST-REVISIONS)                        */}
      {/* ===================================================================== */}
      {mode === "history" && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>↩️ Lịch sử Chèn Link WordPress & Undo Snapshot</h3>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--text-muted)" }}>
                Mỗi lần chèn Reverse Internal Link lên WordPress, hệ thống đều lưu nguyên trạng bản gốc để bạn hoàn tác 1-Click bất cứ lúc nào.
              </p>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={loadRevisions} disabled={revLoading}>
              {revLoading ? "⏳..." : "🔄 Làm mới"}
            </button>
          </div>

          {revLoading ? (
            <div style={{ textAlign: "center", padding: "30px", color: "var(--text-muted)" }}>
              ⏳ Đang tải lịch sử Snapshot...
            </div>
          ) : revisions.length === 0 ? (
            <div style={{ textAlign: "center", padding: "32px 16px", color: "var(--text-muted)", fontSize: 13 }}>
              Chưa có bản ghi Undo Snapshot nào cho dự án này.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {revisions.map((r) => (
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
                      Bài nguồn: {shortPath(r.pageUrl)} (WP #{r.postId}) ·{" "}
                      {r.createdAt ? new Date(r.createdAt).toLocaleString("vi-VN") : ""}
                    </div>
                  </div>
                  <div>
                    {r.restoredAt ? (
                      <span
                        style={{
                          fontSize: 11,
                          padding: "3px 10px",
                          borderRadius: 999,
                          background: "var(--bg-secondary)",
                          color: "var(--text-muted)",
                        }}
                      >
                        ✅ Đã hoàn tác ({new Date(r.restoredAt).toLocaleTimeString("vi-VN")})
                      </span>
                    ) : (
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={undoingId === r.id}
                        onClick={() => handleUndoRevision(r.id)}
                      >
                        {undoingId === r.id ? "⏳ Đang khôi phục..." : "↩️ Hoàn tác về bản gốc"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

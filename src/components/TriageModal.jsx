import { useEffect, useState } from "react";

/**
 * Keyboard-driven Touchstone Triage Queue with inline rename, bit removal,
 * core-bit anchor toggle, and expandable full bit text.
 * Press A = Confirm, R = Reject, S / RightArrow = Skip, Esc = Close.
 */
export function TriageModal({
  open,
  onClose,
  possibleTouchstones = [],
  topics = [],
  onConfirm,
  onReject,
  onRename,
  onRemoveBit,
  onToggleCoreBit,
  onRetrainCalibrator,
}) {
  const [skipIds, setSkipIds] = useState(() => new Set());
  const [decisionsCount, setDecisionsCount] = useState(0);
  const [editName, setEditName] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [expandedBits, setExpandedBits] = useState(() => new Set());

  useEffect(() => {
    if (open) {
      setSkipIds(new Set());
      setDecisionsCount(0);
      setEditingName(false);
      setExpandedBits(new Set());
    }
  }, [open]);

  const queue = possibleTouchstones.filter((ts) => !skipIds.has(ts.id));
  const current = queue[0] || null;

  useEffect(() => {
    setEditName(current?.name || "");
    setEditingName(false);
    setExpandedBits(new Set());
  }, [current?.id]);

  const handleClose = () => {
    if (decisionsCount > 0 && onRetrainCalibrator) {
      onRetrainCalibrator();
    }
    onClose();
  };

  const commitRename = () => {
    const trimmed = editName.trim();
    if (current && trimmed && trimmed !== current.name) {
      onRename?.(current.id, trimmed);
    }
    setEditingName(false);
  };

  const handleApprove = () => {
    if (!current) return;
    if (editingName) commitRename();
    onConfirm?.(current.id);
    setDecisionsCount((c) => c + 1);
  };

  const handleReject = () => {
    if (!current) return;
    onReject?.(current.id);
    setDecisionsCount((c) => c + 1);
  };

  const handleSkip = () => {
    if (!current) return;
    setSkipIds((prev) => new Set([...prev, current.id]));
  };

  const toggleExpand = (bitId) => {
    setExpandedBits((prev) => {
      const next = new Set(prev);
      if (next.has(bitId)) next.delete(bitId);
      else next.add(bitId);
      return next;
    });
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleApprove();
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        handleReject();
      } else if (e.key.toLowerCase() === "s" || e.key === "ArrowRight") {
        e.preventDefault();
        handleSkip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!open) return null;

  const bitMap = new Map(topics.map((t) => [t.id, t]));
  const coreSet = new Set(current?.coreBitIds || []);
  const memberBits = current ? (current.bitIds || []).map((id) => bitMap.get(id)).filter(Boolean) : [];

  return (
    <div
      onClick={handleClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.68)",
        backdropFilter: "blur(6px)",
        zIndex: 9998,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(960px, 96vw)",
          maxHeight: "88vh",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
          borderRadius: "var(--radius-lg)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 24px 64px rgba(0,0,0,0.5)",
        }}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", borderBottom: "1px solid var(--border-subtle)" }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "var(--text-primary)" }}>
              Touchstone Triage Queue
            </div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
              {queue.length} pending · {decisionsCount} reviewed this session · Rename, remove bad bits, or star core anchors before confirming
            </div>
          </div>
          <button onClick={handleClose} className="btn-sm" title="Close triage queue and retrain the match calibrator on your decisions">
            Done {decisionsCount > 0 ? "& Retrain Calibrator" : "(Esc)"}
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: "auto", padding: "18px 20px" }}>
          {!current ? (
            <div style={{ textAlign: "center", padding: "48px 20px", color: "var(--text-muted)" }}>
              <div style={{ fontSize: 28, marginBottom: 8 }}>✓</div>
              <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>
                Queue clear!
              </div>
              <div style={{ fontSize: 12, marginTop: 4 }}>
                All possible touchstones have been triaged.
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 260 }}>
                  {editingName ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename();
                          if (e.key === "Escape") { setEditName(current.name); setEditingName(false); }
                        }}
                        autoFocus
                        className="dark-input"
                        style={{ flex: 1, fontSize: 16, fontWeight: 700, padding: "5px 10px" }}
                      />
                      <button onClick={commitRename} className="btn-sm btn-green">Save</button>
                      <button onClick={() => { setEditName(current.name); setEditingName(false); }} className="btn-sm">Cancel</button>
                    </div>
                  ) : (
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <h3 style={{ margin: 0, fontSize: 18, color: "var(--text-primary)" }}>{current.name}</h3>
                      {onRename && (
                        <button
                          onClick={() => setEditingName(true)}
                          className="btn-sm"
                          style={{ padding: "2px 8px", fontSize: 10 }}
                          title="Rename this touchstone before confirming"
                        >
                          Rename
                        </button>
                      )}
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                    {memberBits.length} bit{memberBits.length !== 1 ? "s" : ""} · {current.sourceCount || "?"} sets · {coreSet.size} core anchor{coreSet.size !== 1 ? "s" : ""}
                    {current.matchInfo?.avgMatchPercentage ? ` · avg ${current.matchInfo.avgMatchPercentage}% match` : ""}
                  </div>
                </div>
                {current.tags?.length > 0 && (
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {current.tags.slice(0, 6).map((tag) => (
                      <span key={tag} className="pill" style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)" }}>
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 12 }}>
                {memberBits.map((b) => {
                  const isCore = coreSet.has(b.id);
                  const isExp = expandedBits.has(b.id);
                  const text = b.fullText || "";
                  return (
                    <div
                      key={b.id}
                      style={{
                        background: "var(--bg-input)",
                        border: `1px solid ${isCore ? "var(--warning)" : "var(--border-subtle)"}`,
                        borderRadius: "var(--radius-md)",
                        padding: "12px 14px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)" }}>
                            {b.title}
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--info)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                            {b.sourceFile}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                          {onToggleCoreBit && (
                            <button
                              onClick={() => onToggleCoreBit(current.id, b.id)}
                              className="btn-sm"
                              style={{
                                padding: "2px 7px",
                                fontSize: 10,
                                color: isCore ? "var(--warning)" : "var(--text-muted)",
                                borderColor: isCore ? "var(--warning)" : "var(--border-subtle)",
                              }}
                              title={isCore ? "Unmark as core anchor bit" : "Mark as core anchor bit (defines this touchstone's true premise)"}
                            >
                              {isCore ? "★ Core" : "☆ Core"}
                            </button>
                          )}
                          {onRemoveBit && (
                            <button
                              onClick={() => {
                                onRemoveBit(current.id, b.id);
                                setDecisionsCount((c) => c + 1);
                              }}
                              className="btn-sm btn-red"
                              style={{ padding: "2px 7px", fontSize: 10 }}
                              title="Remove this bit from the touchstone (teaches the match calibrator it doesn't belong)"
                            >
                              ✕ Remove
                            </button>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55, maxHeight: isExp ? 360 : 140, overflowY: "auto", whiteSpace: "pre-wrap" }}>
                        {isExp ? text : `${text.slice(0, 380)}${text.length > 380 ? "…" : ""}`}
                      </div>
                      {text.length > 380 && (
                        <button
                          onClick={() => toggleExpand(b.id)}
                          style={{ alignSelf: "flex-start", background: "none", border: "none", color: "var(--teal)", fontSize: 11, cursor: "pointer", padding: 0, fontWeight: 600 }}
                        >
                          {isExp ? "Show less" : "Show full bit"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Action footer */}
        {current && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "14px 20px", borderTop: "1px solid var(--border-subtle)", background: "var(--bg-elevated)" }}>
            <button
              onClick={handleReject}
              className="btn-sm btn-red"
              style={{ padding: "8px 20px", fontSize: 13, fontWeight: 700 }}
              title="Reject this candidate touchstone (keyboard: R)"
            >
              ✕ Reject (R)
            </button>
            <button
              onClick={handleSkip}
              className="btn-sm"
              style={{ padding: "8px 18px", fontSize: 13 }}
              title="Skip for now and review later (keyboard: S or Right Arrow)"
            >
              → Skip (S)
            </button>
            <button
              onClick={handleApprove}
              className="btn-sm btn-green"
              style={{ padding: "8px 22px", fontSize: 13, fontWeight: 700 }}
              title="Confirm as a real recurring touchstone (keyboard: A)"
            >
              ✓ Confirm Touchstone (A)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

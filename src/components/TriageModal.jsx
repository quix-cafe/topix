import { useEffect, useState } from "react";

/**
 * Keyboard-driven Touchstone Triage Queue.
 * Press A = Confirm, R = Reject, S / RightArrow = Skip, Esc = Close.
 * Automatically retrains the active-learning match calibrator when decisions are made.
 */
export function TriageModal({
  open,
  onClose,
  possibleTouchstones = [],
  topics = [],
  onConfirm,
  onReject,
  onRetrainCalibrator,
}) {
  const [skipIds, setSkipIds] = useState(() => new Set());
  const [decisionsCount, setDecisionsCount] = useState(0);

  useEffect(() => {
    if (open) {
      setSkipIds(new Set());
      setDecisionsCount(0);
    }
  }, [open]);

  const queue = possibleTouchstones.filter((ts) => !skipIds.has(ts.id));
  const current = queue[0] || null;

  const handleClose = () => {
    if (decisionsCount > 0 && onRetrainCalibrator) {
      onRetrainCalibrator();
    }
    onClose();
  };

  const handleApprove = () => {
    if (!current) return;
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
  const sampleBits = current ? (current.bitIds || []).map((id) => bitMap.get(id)).filter(Boolean).slice(0, 4) : [];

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
          width: "min(860px, 95vw)",
          maxHeight: "86vh",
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
              {queue.length} pending · {decisionsCount} reviewed this session
            </div>
          </div>
          <button onClick={handleClose} className="btn-sm">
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
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 18, color: "var(--text-primary)" }}>{current.name}</h3>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
                    {current.frequency || sampleBits.length} instances · {current.sourceCount || "?"} sets
                    {current.matchInfo?.avgMatchPercentage ? ` · avg ${current.matchInfo.avgMatchPercentage}% match` : ""}
                  </div>
                </div>
                {current.tags?.length > 0 && (
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {current.tags.slice(0, 5).map((tag) => (
                      <span key={tag} className="pill" style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)" }}>
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
                {sampleBits.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: "var(--radius-md)",
                      padding: "12px 14px",
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-primary)", marginBottom: 4 }}>
                      {b.title}
                    </div>
                    <div style={{ fontSize: 10, color: "var(--info)", marginBottom: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {b.sourceFile}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55, maxHeight: 150, overflowY: "auto", whiteSpace: "pre-wrap" }}>
                      {(b.fullText || "").slice(0, 420)}{(b.fullText || "").length > 420 ? "…" : ""}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Action footer */}
        {current && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "14px 20px", borderTop: "1px solid var(--border-subtle)", background: "var(--bg-elevated)" }}>
            <button onClick={handleReject} className="btn-sm btn-red" style={{ padding: "8px 20px", fontSize: 13, fontWeight: 700 }}>
              ✕ Reject (R)
            </button>
            <button onClick={handleSkip} className="btn-sm" style={{ padding: "8px 18px", fontSize: 13 }}>
              → Skip (S)
            </button>
            <button onClick={handleApprove} className="btn-sm btn-green" style={{ padding: "8px 22px", fontSize: 13, fontWeight: 700 }}>
              ✓ Confirm Touchstone (A)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

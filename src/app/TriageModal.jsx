import { useTriageModal } from "./useTriageModal";
import "./TriageModal.css";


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
  const {
    commitRename,
    current,
    decisionsCount,
    editName,
    editingName,
    expandedBits,
    handleApprove,
    handleClose,
    handleReject,
    handleSkip,
    queue,
    setDecisionsCount,
    setEditName,
    setEditingName,
    toggleExpand,
  } = useTriageModal({ open, onClose, onConfirm, onReject, onRename, onRemoveBit, onToggleCoreBit, onRetrainCalibrator, possibleTouchstones, topics });

  if (!open) return null;

  const bitMap = new Map(topics.map((t) => [t.id, t]));
  const coreSet = new Set(current?.coreBitIds || []);
  const memberBits = current ? (current.bitIds || []).map((id) => bitMap.get(id)).filter(Boolean) : [];

  return (
    <div className="triage-modal-56516a"
      onClick={handleClose}
    >
      <div className="triage-modal-4a91a6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="triage-modal-f565db">
          <div>
            <div className="triage-modal-294022">
              Touchstone Triage Queue
            </div>
            <div className="triage-modal-db5bb2">
              {queue.length} pending · {decisionsCount} reviewed this session · Rename, remove bad bits, or star core anchors before confirming
            </div>
          </div>
          <button onClick={handleClose} className="btn-sm" title="Close triage queue and retrain the match calibrator on your decisions">
            Done {decisionsCount > 0 ? "& Retrain Calibrator" : "(Esc)"}
          </button>
        </div>

        {/* Body */}
        <div className="triage-modal-d24187">
          {!current ? (
            <div className="triage-modal-f95d60">
              <div className="triage-modal-2b405e">✓</div>
              <div className="triage-modal-89b4fe">
                Queue clear!
              </div>
              <div className="triage-modal-281aa6">
                All possible touchstones have been triaged.
              </div>
            </div>
          ) : (
            <>
              <div className="triage-modal-c47a14">
                <div className="triage-modal-4a7c91">
                  {editingName ? (
                    <div className="triage-modal-c779fa">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename();
                          if (e.key === "Escape") { setEditName(current.name); setEditingName(false); }
                        }}
                        autoFocus
                        className="dark-input triage-modal-1898b2"
                      />
                      <button onClick={commitRename} className="btn-sm btn-green">Save</button>
                      <button onClick={() => { setEditName(current.name); setEditingName(false); }} className="btn-sm">Cancel</button>
                    </div>
                  ) : (
                    <div className="triage-modal-3088da">
                      <h3 className="triage-modal-97dcae">{current.name}</h3>
                      {onRename && (
                        <button
                          onClick={() => setEditingName(true)}
                          className="btn-sm triage-modal-e776c1"
                          title="Rename this touchstone before confirming"
                        >
                          Rename
                        </button>
                      )}
                    </div>
                  )}
                  <div className="triage-modal-a45ce3">
                    {memberBits.length} bit{memberBits.length !== 1 ? "s" : ""} · {current.sourceCount || "?"} sets · {coreSet.size} core anchor{coreSet.size !== 1 ? "s" : ""}
                    {current.matchInfo?.avgMatchPercentage ? ` · avg ${current.matchInfo.avgMatchPercentage}% match` : ""}
                  </div>
                </div>
                {current.tags?.length > 0 && (
                  <div className="triage-modal-f7aba4">
                    {current.tags.slice(0, 6).map((tag) => (
                      <span key={tag} className="pill triage-modal-144101">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="triage-modal-73b1ce">
                {memberBits.map((b) => {
                  const isCore = coreSet.has(b.id);
                  const isExp = expandedBits.has(b.id);
                  const text = b.fullText || "";
                  return (
                    <div className="triage-modal-e2d243"
                      key={b.id}
                      style={{ border: `1px solid ${isCore ? "var(--warning)" : "var(--border-subtle)"}`, borderRadius: "var(--radius-md)" }}
                    >
                      <div className="triage-modal-1ba814">
                        <div className="triage-modal-62b2fc">
                          <div className="triage-modal-3d4350">
                            {b.title}
                          </div>
                          <div className="triage-modal-d344ec">
                            {b.sourceFile}
                          </div>
                        </div>
                        <div className="triage-modal-bbab1f">
                          {onToggleCoreBit && (
                            <button
                              onClick={() => onToggleCoreBit(current.id, b.id)}
                              className="btn-sm triage-modal-ca04d2"
                              style={{ color: isCore ? "var(--warning)" : "var(--text-muted)", borderColor: isCore ? "var(--warning)" : "var(--border-subtle)" }}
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
                              className="btn-sm btn-red triage-modal-ca04d2"
                              title="Remove this bit from the touchstone (teaches the match calibrator it doesn't belong)"
                            >
                              ✕ Remove
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="triage-modal-e58c5d" style={{ maxHeight: isExp ? 360 : 140 }}>
                        {isExp ? text : `${text.slice(0, 380)}${text.length > 380 ? "…" : ""}`}
                      </div>
                      {text.length > 380 && (
                        <button className="triage-modal-5d7b41"
                          onClick={() => toggleExpand(b.id)}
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
          <div className="triage-modal-005e6b">
            <button
              onClick={handleReject}
              className="btn-sm btn-red triage-modal-b1f70c"
              title="Reject this candidate touchstone (keyboard: R)"
            >
              ✕ Reject (R)
            </button>
            <button
              onClick={handleSkip}
              className="btn-sm triage-modal-dfcd5e"
              title="Skip for now and review later (keyboard: S or Right Arrow)"
            >
              → Skip (S)
            </button>
            <button
              onClick={handleApprove}
              className="btn-sm btn-green triage-modal-c6f1bc"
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

import { useEffect } from "react";
import { BoundaryAdjuster } from "./BoundaryAdjuster";
import { BitEditor } from "./BitEditor";
import { BitJoiner } from "./BitJoiner";
import { getBitTouchstones } from "../../engine/touchstoneDetector";
import { searchTouchstones } from "../../shared/touchstoneSearch";
import { maybeTouchstones } from "../../shared/maybeTouchstones";
import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { useDetailPanel } from "./useDetailPanel";
import { BitTimedPlayer } from "./BitTimedPlayer";
import "./DetailPanel.css";



export function DetailPanel({
  selectedTopic,
  selectedTranscript,
  transcripts,
  adjustingBit,
  editingMode,
  touchstones,
  topics,
  setSelectedTopic,
  setAdjustingBit,
  setEditingMode,
  setActiveTab,
  onGoToMix,
  onGoToTouchstone,
  handleBoundaryChange,
  handleSplitBit,
  handleJoinBits,
  getMatchesForTopic,
  onAddToTouchstone,
  onRemoveFromTouchstone,
  onBaptize,
  onRename,
  onReparseTags,
  onCommuneBit,
  onDeleteBit,
  onApproveGap,
  onCreateTouchstone,
  onRecalcBitConnections,
}) {
  const {
    addToTouchstoneOpen,
    addedFeedback,
    baptizing,
    communing,
    renameValue,
    renaming,
    setAddToTouchstoneOpen,
    setAddedFeedback,
    setBaptizing,
    setCommuning,
    setRenameValue,
    setRenaming,
    setTouchstoneSearch,
    touchstoneSearch,
  } = useDetailPanel({ selectedTopic, selectedTranscript, transcripts, adjustingBit, editingMode, touchstones, topics, setSelectedTopic, setAdjustingBit, setEditingMode, setActiveTab, onGoToMix, onGoToTouchstone, handleBoundaryChange, handleSplitBit, handleJoinBits, getMatchesForTopic, onAddToTouchstone, onRemoveFromTouchstone, onBaptize, onRename, onReparseTags, onCommuneBit, onDeleteBit, onApproveGap, onCreateTouchstone, onRecalcBitConnections });

  // Esc closes the panel (unless you're typing, or a sub-editor is open)
  useEffect(() => {
    if (!selectedTopic) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (adjustingBit || editingMode) return;
      setSelectedTopic(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTopic, adjustingBit, editingMode, setSelectedTopic]);

  if (!selectedTopic) return null;

  // Resolve transcript from the bit's source, falling back to the tab-level selectedTranscript
  const resolvedTranscript =
    selectedTranscript ||
    (transcripts || []).find(
      (tr) => tr.id === selectedTopic.transcriptId || tr.name === selectedTopic.sourceFile
    ) ||
    null;

  const allTouchstones = Array.isArray(touchstones)
    ? touchstones
    : [...(touchstones?.confirmed || []), ...(touchstones?.possible || []), ...(touchstones?.rejected || [])];
  const topicTouchstones = getBitTouchstones(selectedTopic.id, allTouchstones);
  const maybes = maybeTouchstones(selectedTopic.id, getMatchesForTopic(selectedTopic.id),
    Array.isArray(touchstones) ? { confirmed: touchstones.filter((t) => t.category === "confirmed"), possible: touchstones.filter((t) => t.category === "possible") } : touchstones);

  return (
    <>
    <div className="detail-panel detail-panel-9c58f7" role="dialog" aria-label={selectedTopic.title}>
      <button className="detail-edge-close" onClick={() => setSelectedTopic(null)} title="Close (Esc)" aria-label="Close the bit panel">
        <span aria-hidden="true">›</span>
      </button>
      <div className="detail-panel-9fb1a4">
        <div className="detail-panel-ee3d55">
          {renaming ? (
            <input className="detail-panel-64ddf0"
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && renameValue.trim()) {
                  onRename?.(selectedTopic.id, renameValue.trim());
                  setRenaming(false);
                } else if (e.key === "Escape") {
                  setRenaming(false);
                }
              }}
              onBlur={() => {
                if (renameValue.trim() && renameValue.trim() !== selectedTopic.title) {
                  onRename?.(selectedTopic.id, renameValue.trim());
                }
                setRenaming(false);
              }}
              autoFocus
            />
          ) : (
            <h2 className="detail-panel-a76adf"
              onClick={() => { if (onRename) { setRenameValue(selectedTopic.title || ""); setRenaming(true); } }}
              style={{ cursor: onRename ? "text" : undefined }}
              title={onRename ? "Click to rename" : undefined}
            >
              {selectedTopic.title}
            </h2>
          )}
        </div>
        <button className="detail-panel-9e7332 detail-close-x"
          onClick={() => setSelectedTopic(null)} title="Close (Esc)" aria-label="Close"
        >
          ×
        </button>
      </div>
      <div className="detail-panel-91ecbd">

      {/* Edit buttons - only show when not in editing mode and transcript is available */}
      {!adjustingBit && editingMode !== "split" && editingMode !== "join" && selectedTopic.textPosition && resolvedTranscript && (
        <div className="detail-panel-cce4a1">
          <button className="detail-panel-245896"
            onClick={() => setAdjustingBit(selectedTopic)}
          >Adjust</button>
          <button className="detail-panel-8c0846"
            onClick={() => setEditingMode("split")}
          >Split</button>
          {onGoToMix && (
            <button className="detail-panel-f259e0"
              onClick={() => {
                const tr = (transcripts || []).find(
                  (t) => t.id === selectedTopic.transcriptId || t.name === selectedTopic.sourceFile
                );
                if (tr) onGoToMix(tr, selectedTopic.id);
              }}
              title="Open this bit highlighted inside the full transcript Mix view"
            >Open in Mix</button>
          )}
          {onBaptize && selectedTopic.fullText?.trim() && (
            <button className="detail-panel-4cf8d2"
              onClick={async () => {
                setBaptizing(true);
                try { await onBaptize(selectedTopic.id); } finally { setBaptizing(false); }
              }}
              disabled={baptizing}
              title="Ask the LLM to match this bit against existing confirmed touchstones"
              style={{ background: baptizing ? "#33333380" : "#da77f218", color: baptizing ? "#888" : "#da77f2", border: `1px solid ${baptizing ? "#33333380" : "#da77f244"}`, borderRadius: 6, cursor: baptizing ? "not-allowed" : "pointer" }}
            >{baptizing ? "Matching..." : "Match Touchstones"}</button>
          )}
          {onCommuneBit && selectedTopic.fullText?.trim() && getMatchesForTopic(selectedTopic.id).length > 0 && (
            <button className="detail-panel-4cf8d2"
              onClick={async () => {
                setCommuning(true);
                try { await onCommuneBit(selectedTopic.id); } finally { setCommuning(false); }
              }}
              disabled={communing}
              title="Re-verify all pairwise matches for this bit with the LLM to confirm or remove weak links"
              style={{ background: communing ? "#33333380" : "#339af018", color: communing ? "#888" : "#339af0", border: `1px solid ${communing ? "#33333380" : "#339af044"}`, borderRadius: 6, cursor: communing ? "not-allowed" : "pointer" }}
            >{communing ? "Verifying..." : `Verify Matches (${getMatchesForTopic(selectedTopic.id).length})`}</button>
          )}
          {onDeleteBit && (
            <button className="detail-panel-d42dc4"
              onClick={() => {
                if (!window.confirm(`Delete "${selectedTopic.title}"? This cannot be undone.`)) return;
                // Approve the gap left behind
                if (onApproveGap && selectedTopic.textPosition && selectedTopic.sourceFile) {
                  const gapKey = `${selectedTopic.sourceFile}:${selectedTopic.textPosition.startChar}-${selectedTopic.textPosition.endChar}`;
                  onApproveGap(gapKey);
                }
                onDeleteBit(selectedTopic.id);
                setSelectedTopic(null);
              }}
            >Delete</button>
          )}
        </div>
      )}

      {/* View in Mix — standalone for bits without textPosition */}
      {!adjustingBit && editingMode !== "split" && editingMode !== "join" && !selectedTopic.textPosition && onGoToMix && resolvedTranscript && (
        <div className="detail-panel-045aac">
          <button className="detail-panel-417f5f"
            onClick={() => {
              const tr = (transcripts || []).find(
                (t) => t.id === selectedTopic.transcriptId || t.name === selectedTopic.sourceFile
              );
              if (tr) onGoToMix(tr, selectedTopic.id);
            }}
          >
            View in Mix
          </button>
        </div>
      )}

      {/* No transcript warning — skip for note-promoted bits */}
      {!adjustingBit && editingMode !== "split" && editingMode !== "join" && selectedTopic.textPosition && !resolvedTranscript && !(selectedTopic.sourceFile || "").startsWith("note:") && (
        <div className="detail-panel-eb76a9">
          Transcript not loaded — adjust/split/join unavailable.
        </div>
      )}

      {/* Show editors in sidebar when active */}
      {adjustingBit && resolvedTranscript && (
        <BoundaryAdjuster
          transcript={resolvedTranscript}
          bit={adjustingBit}
          onSave={handleBoundaryChange.bind(null, adjustingBit.id)}
          onCancel={() => setAdjustingBit(null)}
        />
      )}

      {editingMode === "split" && resolvedTranscript && (
        <BitEditor
          transcript={resolvedTranscript}
          bit={selectedTopic}
          onSplitComplete={(newBits) => {
            handleSplitBit(selectedTopic.id, newBits);
            setEditingMode(null);
          }}
          onCancel={() => setEditingMode(null)}
        />
      )}

      {editingMode === "join" && resolvedTranscript && (
        <BitJoiner
          transcript={resolvedTranscript}
          bits={topics}
          onJoinComplete={(selectedBits, joinedBit) => {
            handleJoinBits(selectedBits, joinedBit);
            setEditingMode(null);
          }}
          onCancel={() => setEditingMode(null)}
        />
      )}

      {/* Source filename */}
      <div className="detail-panel-f17429">
        {(() => {
          const sf = selectedTopic.sourceFile || "";
          if (sf.startsWith("note:")) {
            const noteSource = sf.replace("note:", "");
            return (
              <span className="detail-panel-27d274">
                <span className="detail-panel-e4e47b">NOTE</span>
                <span className="detail-panel-723503">{noteSource}</span>
              </span>
            );
          }
          const parsed = parseFilenameClient(sf);
          const rc = ratingColor(parsed.rating);
          return (
            <span className="detail-panel-27d274"
              style={{ cursor: onGoToMix ? "pointer" : undefined }}
              onClick={() => {
                if (!onGoToMix) return;
                const tr = (transcripts || []).find((t) => t.id === selectedTopic.transcriptId || t.name === selectedTopic.sourceFile);
                if (tr) onGoToMix(tr, selectedTopic.id);
              }}
              title={onGoToMix ? "Open in Mix view" : undefined}
            >
              {parsed.rating && <span style={{ background: rc.bg, color: rc.fg, padding: "1px 4px", borderRadius: 3, fontWeight: 700, fontSize: 10, ...RATING_FONT }}>{parsed.rating}</span>}
              <span className="detail-panel-677f62" style={{ marginLeft: parsed.rating ? 4 : 0 }}>{parsed.title}</span>
              {parsed.duration && <span className="detail-panel-6cae28">{parsed.duration}</span>}
            </span>
          );
        })()}
      </div>
      {/* Position + duration */}
      <div className="detail-panel-d33af1">
        {selectedTopic.textPosition && !(selectedTopic.sourceFile || "").startsWith("note:") && (
          <span>
            chars {selectedTopic.textPosition.startChar}-{selectedTopic.textPosition.endChar}
            ({selectedTopic.textPosition.endChar - selectedTopic.textPosition.startChar}ch)
          </span>
        )}
        {(() => {
          const words = (selectedTopic.fullText || "").split(/\s+/).filter(Boolean).length;
          if (words < 5) return null;
          const secs = Math.round((words / 200) * 60);
          const mm = String(Math.floor(secs / 60)).padStart(2, "0");
          const ss = String(secs % 60).padStart(2, "0");
          return <span className="detail-panel-8e43e7">~{mm}:{ss}</span>;
        })()}
      </div>

      {/* Note metadata for promoted bits */}
      {(selectedTopic.sourceFile || "").startsWith("note:") && (
        <div className="detail-panel-e194cd">
          <span className="detail-panel-af28d5">Promoted from note</span>
          {selectedTopic.noteDate && <span className="detail-panel-4cd15e">{selectedTopic.noteDate}</span>}
          {selectedTopic.noteGeneration && (
            <span className="detail-panel-774622" style={{ color: selectedTopic.noteGeneration === "g2" ? "#60a5fa" : "#94a3b8" }}>
              {selectedTopic.noteGeneration}
            </span>
          )}
          {selectedTopic.noteCategory && (
            <span className="detail-panel-0034b7">
              {selectedTopic.noteCategory}
            </span>
          )}
        </div>
      )}

      {/* Touchstone info — existing touchstones this bit belongs to */}
      {topicTouchstones.length > 0 && (
        <div className="detail-panel-045aac">
          <div className="detail-panel-100dd9">
            Touchstones
          </div>
          {topicTouchstones.map((ts) => (
            <div
              key={ts.id}
              className="card detail-panel-e850a7"
            >
              <div className="detail-panel-c2bcea">
                <div className="detail-panel-a30a3a"
                  onClick={() => onGoToTouchstone ? onGoToTouchstone(ts.id) : setActiveTab("touchstones")}
                >
                  <div className="detail-panel-4e88ab">
                    {(ts.keyword) && (
                      <span className="detail-panel-36f913">
                        {ts.keyword}
                      </span>
                    )}
                    {ts.name}
                  </div>
                  <div className="detail-panel-326905">
                    Instance #{selectedTopic.instanceNumber || "?"} of {ts.frequency}
                  </div>
                </div>
                {onRemoveFromTouchstone && (
                  <button className="detail-panel-9f9ed7"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFromTouchstone(selectedTopic.id, ts.id);
                    }}
                    title="Remove from this touchstone"
                    onMouseEnter={(e) => { e.currentTarget.style.color = "#ff6b6b"; e.currentTarget.style.borderColor = "#ff6b6b66"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = "#ff6b6b88"; e.currentTarget.style.borderColor = "#ff6b6b33"; }}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Maybe: touchstones holding bits this one matches */}
      {maybes.length > 0 && (
        <div className="bit-maybes">
          <div className="bit-maybes-label">Maybe belongs in</div>
          {maybes.slice(0, 6).map((ts) => (
            <div key={ts.id} className={`bit-maybe-row ${ts.category}`}>
              <button className="bit-maybe-name" onClick={() => onGoToTouchstone ? onGoToTouchstone(ts.id) : setActiveTab("touchstones")} title="Open touchstone">
                {ts.keyword ? <span className="bit-maybe-kw">{ts.keyword}</span> : null}{ts.name}
              </button>
              <span className="bit-maybe-pct">{Math.round(ts.matchPct)}%</span>
              {onAddToTouchstone && (
                <button className="bit-maybe-add" title={`Add to ${ts.name}`}
                  onClick={() => { onAddToTouchstone(selectedTopic.id, ts.id); setAddedFeedback(ts.name); setTimeout(() => setAddedFeedback(null), 3000); }}>
                  + Add
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Add to Touchstone / Create Touchstone buttons */}
      {(() => {
        const currentTsIds = new Set(topicTouchstones.map((ts) => ts.id));
        const possibleTs = allTouchstones.filter((ts) => {
          if (currentTsIds.has(ts.id)) return false;
          if (ts.bitIds.includes(selectedTopic.id)) return false;
          if (ts.category === "rejected") return false;
          return true;
        });

        return (
          <div className="detail-panel-045aac">
            <div className="detail-panel-693434" style={{ marginBottom: addToTouchstoneOpen ? 8 : 0 }}>
              {possibleTs.length > 0 && onAddToTouchstone && (
                <button className="detail-panel-21d844"
                  onClick={() => { setAddToTouchstoneOpen(!addToTouchstoneOpen); setTouchstoneSearch(""); }}
                  style={{ background: addToTouchstoneOpen ? "#4ecdc418" : "#4ecdc410" }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "#4ecdc420"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = addToTouchstoneOpen ? "#4ecdc418" : "#4ecdc410"; }}
                >
                  {addToTouchstoneOpen ? "Cancel" : `Add to Touchstone (${possibleTs.length})`}
                </button>
              )}
              {onCreateTouchstone && (
                <button className="detail-panel-723a2d"
                  onClick={() => {
                    const name = selectedTopic.title || "Untitled";
                    onCreateTouchstone(name, selectedTopic.id);
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "#51cf6620"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = "#51cf6610"; }}
                >
                  Create Touchstone
                </button>
              )}
            </div>
            {addToTouchstoneOpen && (
              <div className="detail-panel-8fb763">
                <input className="detail-panel-b3fd3b"
                  type="text"
                  value={touchstoneSearch}
                  onChange={(e) => setTouchstoneSearch(e.target.value)}
                  placeholder="Search touchstones..."
                  autoFocus
                />
                <div className="detail-panel-120eaf">
                  {(() => {
                    const rank = new Map(maybes.map((m, i) => [m.id, i]));
                    return searchTouchstones(possibleTs, touchstoneSearch)
                      .sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : 1e9) - (rank.has(b.id) ? rank.get(b.id) : 1e9));
                  })()
                    .map((ts) => (
                      <div className="detail-panel-008f6d"
                        key={ts.id}
                        onClick={() => {
                          onAddToTouchstone(selectedTopic.id, ts.id);
                          setAddedFeedback(ts.name);
                          setAddToTouchstoneOpen(false);
                          setTimeout(() => setAddedFeedback(null), 3000);
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = "#1a1a2a"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                      >
                        <div className="detail-panel-15fa32">
                          <div className="detail-panel-3dbe69">
                            {(ts.keyword) && (
                              <span className="detail-panel-bab2b4">
                                {ts.keyword}
                              </span>
                            )}
                            <span className="detail-panel-15db37">{ts.name}</span>
                          </div>
                          <div className="detail-panel-cdc34a" style={{ color: ts.category === "confirmed" ? "#51cf66" : "#ffa94d" }}>
                            {ts.category} · {ts.frequency} instances
                          </div>
                        </div>
                        <span className="detail-panel-28bf39">
                          Add
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {addedFeedback && (
        <div className="detail-panel-a083d4">
          Added to "{addedFeedback}"
        </div>
      )}

      <div className="detail-panel-045aac">
        <div className="detail-panel-100dd9">
          Summary
        </div>
        <p className="detail-panel-64cedc">{selectedTopic.summary}</p>
      </div>

      <div className="detail-panel-045aac">
        <div className="detail-panel-100dd9">
          Full Text
        </div>
        <BitTimedPlayer key={selectedTopic.id} bit={selectedTopic} transcript={resolvedTranscript}
          fallback={<div className="detail-panel-40e06d">{selectedTopic.fullText}</div>} />
      </div>

      <div className="detail-panel-045aac">
        <div className="detail-panel-2898cf">
          <div className="detail-panel-19f36a">
            Tags {(selectedTopic.tags || []).length > 0 && `(${selectedTopic.tags.length})`}
          </div>
          {onReparseTags && (
            <button className="detail-panel-ac5651"
              onClick={() => onReparseTags(selectedTopic.id)}
              title="Re-generate tags via LLM (useful if too many tags accumulated)"
            >
              Reparse
            </button>
          )}
        </div>
        <div className="detail-panel-a43176">
          {(selectedTopic.tags || []).map((tag, i) => (
            <span key={`${tag}-${i}`} className="tag-pill detail-panel-be1100">
              #{tag}
            </span>
          ))}
        </div>
      </div>

      <div className="detail-panel-045aac">
        <div className="detail-panel-100dd9">
          Keywords
        </div>
        <div className="detail-panel-a43176">
          {(selectedTopic.keywords || []).map((kw, i) => (
            <span key={`${kw}-${i}`} className="tag-pill detail-panel-04ffad">
              {kw}
            </span>
          ))}
        </div>
      </div>

      {getMatchesForTopic(selectedTopic.id).length > 0 && (
        <div>
          <div className="detail-panel-8d7976">
            <div className="detail-panel-19f36a">
              Connections
            </div>
            {onRecalcBitConnections && (
              <button className="detail-panel-9b5d38"
                onClick={() => onRecalcBitConnections(selectedTopic.id)}
                title="Recalculate match scores using text similarity"
              >
                Recalc
              </button>
            )}
          </div>
          {getMatchesForTopic(selectedTopic.id).map((m) => (
            <div
              key={m.id}
              className="card detail-panel-e850a7"
              onClick={() => setSelectedTopic(m.other)}
            >
              <div className="detail-panel-c2bcea">
                <span className="detail-panel-55a1dc">{m.other.title}</span>
                <span className="match-badge" style={{
                  background:
                    m.relationship === "same_bit" ? "#ff6b6b18" :
                    m.relationship === "evolved" ? "#ffa94d18" :
                    m.relationship === "callback" ? "#74c0fc18" : "#55555518",
                  color:
                    m.relationship === "same_bit" ? "#ff6b6b" :
                    m.relationship === "evolved" ? "#ffa94d" :
                    m.relationship === "callback" ? "#74c0fc" : "#888",
                }}>
                  {m.relationship} · {Math.round(m.confidence * 100)}%
                </span>
              </div>
              <div className="detail-panel-d699f0">
                from {m.other.sourceFile}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="detail-panel-468563">&nbsp;</div>
      </div>
    </div>
    </>
  );
}

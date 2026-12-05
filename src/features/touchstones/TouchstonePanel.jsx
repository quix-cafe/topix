import { useState, useMemo, useEffect } from "react";
import { searchTouchstones } from "../../shared/touchstoneSearch";
import { onQueueChange, getQueueSnapshot, cancelPendingGenerations } from "../../llm/ollama";
import { KeywordBadge, StyledFilename, COMMUNION_STATUS_CONFIG, pctColor } from "./touchstoneShared";
import { TouchstoneDetail } from "./TouchstoneDetail";
import { useTouchstonePanel } from "./useTouchstonePanel";
import "./TouchstonePanel.css";



function LLMQueueStatus() {
  const [queue, setQueue] = useState(getQueueSnapshot);
  useEffect(() => onQueueChange(setQueue), []);
  if (queue.total === 0) return null;
  return (
    <div className="touchstone-panel-f7f3e4">
      <span className="touchstone-panel-e2e290">
        {queue.active ? queue.active.label : "waiting"}
      </span>
      {queue.pending.length > 0 && (
        <span className="touchstone-panel-e5e678">+ {queue.pending.length} queued</span>
      )}
      {queue.pending.length > 0 && (
        <button className="touchstone-panel-d459e2" onClick={cancelPendingGenerations}>
          cancel
        </button>
      )}
    </div>
  );
}

/**
 * TouchstonePanel - Display and explore touchstones (recurring jokes across transcripts)
 */

export function TouchstonePanel({
  touchstones, bits, matches, notes, onSelectBit, onHunt, onRectifyOverlaps, huntProgress, processing,
  onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onCreateTouchstone,
  onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, onUpdateTouchstoneEdits,
  onCommuneTouchstone, onSynthesizeTouchstone, onMassTouchstoneCommunion, onPruneTouchstone, onMassPrune, onRecalcScores, onCullWeakMatches, onSaintInstance, onToggleCoreBit,
  onRelateTouchstone, onUnrelateTouchstone, onAutoRelateAll, onRejectCoreless, onRedetect, onAbsorbUnmatched,
  onGenerateTags, onGenerateAllTags, onModernizeTitles,
  initialTouchstoneId, onConsumeInitialTouchstone, onGoToNote,
  universalCorrections,
  selectedModel,
}) {
  const {
    allTouchstones,
    autoOpenMerge,
    autoOpenRelate,
    confirmed,
    creatingFrom,
    newTouchstoneName,
    possible,
    rejected,
    selectedTag,
    selectedTouchstone,
    selectedTouchstoneId,
    setAutoOpenMerge,
    setAutoOpenRelate,
    setCreatingFrom,
    setNewTouchstoneName,
    setSelectedTag,
    setSelectedTouchstoneId,
    setTouchstoneFilter,
    tagCloud,
    touchstoneFilter,
  } = useTouchstonePanel({ touchstones, bits, matches, notes, onSelectBit, onHunt, onRectifyOverlaps, huntProgress, processing, onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onCreateTouchstone, onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, onUpdateTouchstoneEdits, onCommuneTouchstone, onSynthesizeTouchstone, onMassTouchstoneCommunion, onPruneTouchstone, onMassPrune, onRecalcScores, onCullWeakMatches, onSaintInstance, onToggleCoreBit, onRelateTouchstone, onUnrelateTouchstone, onAutoRelateAll, onRejectCoreless, onRedetect, onAbsorbUnmatched, onGenerateTags, onGenerateAllTags, onModernizeTitles, initialTouchstoneId, onConsumeInitialTouchstone, onGoToNote, universalCorrections, selectedModel });

  if (!selectedTouchstone && !creatingFrom && confirmed.length === 0 && possible.length === 0 && rejected.length === 0) {
    const matchCount = (matches || []).length;
    const sameBitCount = (matches || []).filter((m) => m.relationship === "same_bit").length;
    const transcriptCount = new Set((bits || []).map((b) => b.sourceFile)).size;

    return (
      <div className="touchstone-panel-681c5e">
        <div className="touchstone-panel-c57416">{"🔄"}</div>
        <div className="touchstone-panel-303c51">No recurring touchstones detected yet.</div>

        {transcriptCount >= 2 && onHunt && (
          <HuntButton onHunt={onHunt} huntProgress={huntProgress} processing={processing} />
        )}
        {(bits || []).length > 0 && <CreateTouchstoneFromBit bits={bits} onCreateTouchstone={onCreateTouchstone} allTouchstones={allTouchstones} />}
      </div>
    );
  }

  // Create new touchstone flow
  if (creatingFrom) {
    return (
      <div>
        <button className="touchstone-panel-5f3eb6" onClick={() => { setCreatingFrom(null); setNewTouchstoneName(""); }}>
          &larr; Cancel
        </button>
        <h3 className="touchstone-panel-138a94">Create Touchstone from "{creatingFrom.title}"</h3>
        <p className="touchstone-panel-cc00b5">
          This creates a new touchstone seeded with this bit. Future matching will find other instances across transcripts.
        </p>
        <div className="touchstone-panel-06dbe6">
          <input className="touchstone-panel-eb6a21"
            type="text"
            value={newTouchstoneName}
            onChange={(e) => setNewTouchstoneName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newTouchstoneName.trim()) {
                onCreateTouchstone(newTouchstoneName.trim(), creatingFrom.id);
                setCreatingFrom(null);
                setNewTouchstoneName("");
              }
            }}
            placeholder="Touchstone name (e.g. the punchline or topic)"
            autoFocus
          />
          <button className="touchstone-panel-43fbb6"
            onClick={() => {
              if (newTouchstoneName.trim()) {
                onCreateTouchstone(newTouchstoneName.trim(), creatingFrom.id);
                setCreatingFrom(null);
                setNewTouchstoneName("");
              }
            }}
            disabled={!newTouchstoneName.trim()}
            style={{ background: newTouchstoneName.trim() ? "#51cf66" : "#333", color: newTouchstoneName.trim() ? "#000" : "#666", cursor: newTouchstoneName.trim() ? "pointer" : "default" }}
          >
            Create
          </button>
        </div>
        {creatingFrom.fullText && (
          <div className="touchstone-panel-95cc18">
            {creatingFrom.fullText}
          </div>
        )}
      </div>
    );
  }

  if (selectedTouchstone) {
    return (
      <TouchstoneDetail
        key={selectedTouchstone.id}
        touchstone={selectedTouchstone}
        bits={bits}
        allTouchstones={allTouchstones}
        onSelectBit={onSelectBit}
        onBack={() => setSelectedTouchstoneId(null)}
        onGenerateTitle={onGenerateTitle}
        onRenameTouchstone={onRenameTouchstone}
        onRemoveInstance={onRemoveInstance}
        onRemoveTouchstone={onRemoveTouchstone ? (id) => { onRemoveTouchstone(id); setSelectedTouchstoneId(null); } : null}
        onConfirmTouchstone={onConfirmTouchstone && selectedTouchstone?.category === "possible" ? (id) => { onConfirmTouchstone(id); } : null}
        onRestoreTouchstone={onRestoreTouchstone && selectedTouchstone?.category === "rejected" ? (id) => { onRestoreTouchstone(id); setSelectedTouchstoneId(null); } : null}
        onUpdateInstanceRelationship={onUpdateInstanceRelationship}
        onGoToMix={onGoToMix}
        onMergeTouchstone={onMergeTouchstone}
        onRefreshReasons={onRefreshReasons}
        mergeTargets={allTouchstones.filter((t) => t.id !== selectedTouchstoneId && t.category !== "rejected")}
        processing={processing}
        autoOpenMerge={autoOpenMerge}
        onConsumeAutoOpenMerge={() => setAutoOpenMerge(false)}
        autoOpenRelate={autoOpenRelate}
        onConsumeAutoOpenRelate={() => setAutoOpenRelate(false)}
        onUpdateTouchstoneEdits={onUpdateTouchstoneEdits}
        onCommuneTouchstone={onCommuneTouchstone}
        onPruneTouchstone={onPruneTouchstone}
        onToggleCoreBit={onToggleCoreBit}
        onSynthesizeTouchstone={onSynthesizeTouchstone}
        onSaintInstance={onSaintInstance}
        onRelateTouchstone={onRelateTouchstone}
        onUnrelateTouchstone={onUnrelateTouchstone}
        onNavigateToTouchstone={(id) => { setSelectedTouchstoneId(id); }}
        notes={notes}
        onGoToNote={onGoToNote}
        universalCorrections={universalCorrections}
        selectedModel={selectedModel}
        onGenerateTags={onGenerateTags}
      />
    );
  }

  return (
    <div>
      {/* Hunt / Rectify / Commune — single row */}
      <div className="touchstone-panel-1b698f">
        {onHunt && (
          <button className="touchstone-panel-a64083" onClick={onHunt} disabled={processing} title="Scan all bits across transcripts using hybrid retrieval + LLM to find matching jokes and group touchstones" style={{ background: processing ? "#33333a" : "#4ecdc4", color: processing ? "#888" : "#000", cursor: processing ? "default" : "pointer" }}>
            {processing && huntProgress && huntProgress.current < huntProgress.total
              ? `Finding Matches... ${huntProgress.current}/${huntProgress.total}`
              : "Find Matches"}
          </button>
        )}
        {onRectifyOverlaps && possible.length > 0 && (
          <button className="touchstone-panel-eb07ea" onClick={onRectifyOverlaps} disabled={processing} title="Resolve overlapping candidate touchstones — merge groups that share bits, keeping the strongest matches" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#ffa94d", cursor: processing ? "default" : "pointer" }}>
            Merge Overlaps
          </button>
        )}
        {onRecalcScores && (
          <button className="touchstone-panel-c715d3" onClick={onRecalcScores} disabled={processing} style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#ffd43b", cursor: processing ? "default" : "pointer" }}
            title="Cap inflated LLM match scores using actual text similarity — instant, no LLM calls">
            Recalc Scores
          </button>
        )}
        {onCullWeakMatches && (
          <button className="touchstone-panel-e8c5ef"
            onClick={() => {
              if (!confirm("Remove weak false-positive bridge matches (calibrator score < 45%) and re-run Leiden clustering?")) return;
              onCullWeakMatches();
            }}
            disabled={processing}
            style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#ff8787", cursor: processing ? "default" : "pointer" }}
            title="Use your trained active-learning calibrator to strip noisy v1 bridge matches (<45%) that cause bloated clusters — instant, no LLM calls"
          >
            Cull Weak Matches
          </button>
        )}
        {onMassPrune && (confirmed.length + possible.length + rejected.length) > 0 && (
          <button className="touchstone-panel-10ca02" onClick={onMassPrune} disabled={processing} title="LLM-verify every bit in every touchstone and remove bits that don't actually match the joke" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#ff6b6b", cursor: processing ? "default" : "pointer" }}>
            Prune Bad Fits
          </button>
        )}
        {onMassTouchstoneCommunion && (confirmed.length + possible.length + rejected.length) > 0 && (
          <button className="touchstone-panel-4016dc" onClick={onMassTouchstoneCommunion} disabled={processing} title="LLM-score every bit against its touchstone's premise — grade each as Sainted, Blessed, Purgatory, or Damned" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#c4b5fd", cursor: processing ? "default" : "pointer" }}>
            {processing ? "Scoring Fits..." : `Score All Fits (${confirmed.length + possible.length + rejected.length})`}
          </button>
        )}
        {onAutoRelateAll && (confirmed.length + possible.length) >= 2 && (
          <button className="touchstone-panel-0589a4" onClick={() => {
            const changed = onAutoRelateAll();
            if (!changed) alert("No new flow relations found (need 3+ adjacent appearances across setlists).");
          }} disabled={processing} title="Automatically link touchstones that frequently appear back-to-back in your setlists" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#e599f7", cursor: processing ? "default" : "pointer" }}>
            Link Set Neighbors
          </button>
        )}
        {onRejectCoreless && (confirmed.length + possible.length) > 0 && (
          <button className="touchstone-panel-10ca02" onClick={() => {
            const count = onRejectCoreless();
            if (!count) alert("All touchstones have core or sainted bits.");
          }} disabled={processing} title="Reject touchstones that have no starred core or sainted anchor bits (unverified groups that may drift)" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#ff6b6b", cursor: processing ? "default" : "pointer" }}>
            Reject Unanchored
          </button>
        )}
        {onAbsorbUnmatched && (
          <button className="touchstone-panel-6d156c" onClick={async () => {
            const count = await onAbsorbUnmatched();
            if (!count) alert("No unmatched bits to assign — all strong matches are already in touchstones.");
          }} disabled={processing} title="Automatically assign unassigned bits into touchstones they strongly match (85%+ single match, or 90%+ to 2+ members)" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#63e6be", cursor: processing ? "default" : "pointer" }}>
            Auto-Assign Matches
          </button>
        )}
        {onGenerateAllTags && (confirmed.length + possible.length) > 0 && (
          <button className="touchstone-panel-117192" onClick={async () => {
            const count = await onGenerateAllTags();
            if (!count) alert("All touchstones already have tags.");
          }} disabled={processing} title="Auto-generate thematic tags for all untagged touchstones using local Ollama (qwen3.5:9b)" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#4ecdc4", cursor: processing ? "default" : "pointer" }}>
            Auto Tag
          </button>
        )}
        {onRedetect && (
          <button className="touchstone-panel-d7e26a" onClick={onRedetect} disabled={processing} title="Re-run touchstone detection from scratch using current matches — rebuilds all possible groupings" style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#74c0fc", cursor: processing ? "default" : "pointer" }}>
            Re-detect
          </button>
        )}
        {onModernizeTitles && (() => {
          const autoCount = [...confirmed, ...possible, ...rejected].filter(t => t.name && !t.manualName).length;
          if (autoCount === 0) return null;
          return (
            <button className="touchstone-panel-4016dc"
              onClick={async () => {
                if (!confirm(`Modernize ${autoCount} auto-generated title${autoCount !== 1 ? "s" : ""} via local Ollama? This will not affect manually-edited titles.`)) return;
                await onModernizeTitles();
              }}
              disabled={processing}
              title="One-time: rename every auto-generated title (skips manually-edited ones) via local Ollama, using ideal text + why-matched reasons. New titles will not show as 'edited'."
              style={{ background: processing ? "#33333a" : "#1e1e30", color: processing ? "#666" : "#c4b5fd", cursor: processing ? "default" : "pointer" }}>
              Modernize Titles ({autoCount})
            </button>
          );
        })()}
      </div>

      {/* LLM Queue Status */}
      <LLMQueueStatus />

      {/* Hunt progress bar */}
      {huntProgress && huntProgress.total > 0 && (
        <div className="touchstone-panel-72d6c3">
          <div className="touchstone-panel-4b7ac8">
            <div className="touchstone-panel-e6f518" style={{ width: `${(huntProgress.current / huntProgress.total) * 100}%`, background: huntProgress.current === huntProgress.total ? "#51cf66" : "#4ecdc4" }} />
          </div>
          <div className="touchstone-panel-be4915">
            <span className="touchstone-panel-f59598">{huntProgress.status}</span>
            {huntProgress.found > 0 && <span className="touchstone-panel-b1d018">{huntProgress.found} found</span>}
          </div>
        </div>
      )}

      {/* Search filter */}
      <div className="touchstone-panel-561eb1">
        <input
          type="text"
          value={touchstoneFilter}
          onChange={(e) => setTouchstoneFilter(e.target.value)}
          placeholder="Filter touchstones by name, keyword, theme, or content..."
          className="play-search-input"
        />
        {touchstoneFilter && (
          <button
            onClick={() => setTouchstoneFilter("")}
            className="play-search-clear"
            aria-label="Clear touchstone filter"
          >
            ✕
          </button>
        )}
      </div>

      {(() => {
        const q = touchstoneFilter.trim();
        const tagFilter = (list) => selectedTag ? list.filter(ts => (ts.themeTags || []).includes(selectedTag)) : list;
        const filterList = (list) => {
          const tagged = tagFilter(list);
          return q ? searchTouchstones(tagged, q) : tagged;
        };
        const fConfirmed = filterList(confirmed);
        const fPossible = filterList(possible);
        const fRejected = q || selectedTag ? [] : rejected;

        // Compute total duration of displayed touchstones
        const displayedTs = [...fConfirmed, ...fPossible];
        const totalDurationSecs = displayedTs.reduce((sum, ts) => {
          if (ts.idealText) {
            return sum + (ts.idealText.trim().split(/\s+/).length / WORDS_PER_MINUTE) * 60;
          }
          const instanceBits = (ts.instances || []).map(i => (bits || []).find(b => b.id === i.bitId)).filter(Boolean);
          const durations = instanceBits.map(b => b.fullText ? (b.fullText.split(/\s+/).length / WORDS_PER_MINUTE) * 60 : 0).filter(d => d > 0);
          if (durations.length === 0) return sum;
          return sum + durations.reduce((a, b) => a + b, 0) / durations.length;
        }, 0);
        const isFiltered = q || !!selectedTag;

        return (
          <>
            {/* Stats bar with duration */}
            <div className="ts-stats-bar">
              <span><strong className="touchstone-panel-29dc4c">{confirmed.length + possible.length}</strong> touchstones</span>
              <span className="touchstone-panel-2b84b5">{confirmed.length} confirmed</span>
              <span className="touchstone-panel-da1c1b">{possible.length} possible</span>
              {rejected.length > 0 && <span className="touchstone-panel-527cd5">{rejected.length} rejected</span>}
              <span>{(bits || []).length} total bits</span>
              {totalDurationSecs > 0 && (
                <span className="touchstone-panel-7a1b61">
                  {formatDuration(totalDurationSecs)}{isFiltered ? ` (${displayedTs.length} shown)` : ''}
                </span>
              )}
            </div>

            {/* Theme Tag cloud */}
            {tagCloud.length > 0 && (
              <div className="ts-tag-bar">
                {tagCloud.map(({ tag, count }) => {
                  const active = selectedTag === tag;
                  return (
                    <button
                      key={tag}
                      onClick={() => setSelectedTag(active ? "" : tag)}
                      className={`bits-tag-chip ${active ? "active" : ""}`}
                    >
                      {tag} <span className="mono touchstone-panel-70e5ef">{count}</span>
                    </button>
                  );
                })}
                {selectedTag && (
                  <button
                    onClick={() => setSelectedTag("")}
                    className="btn-sm btn-red touchstone-panel-2ad7a3"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {fConfirmed.length > 0 && (
              <div className="touchstone-panel-8d7033">
                <div className="touchstone-panel-c0068f">
                  <h3 className="ts-section-heading touchstone-panel-2ab631">
                    Confirmed Touchstones ({fConfirmed.length})
                  </h3>
                  {fPossible.length > 0 && (
                    <button
                      onClick={() => document.getElementById("touchstone-possible-section")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                      className="btn-sm touchstone-panel-ec64a9"
                    >
                      {fPossible.length} possible ↓
                    </button>
                  )}
                </div>
                <div className="ts-grid">
                  {fConfirmed.map((touchstone) => (
                    <TouchstoneCard key={touchstone.id} touchstone={touchstone} bits={bits} notes={notes} onClick={() => setSelectedTouchstoneId(touchstone.id)} onRemove={onRemoveTouchstone} onMerge={onMergeTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenMerge(true); } : null} onRelate={onRelateTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenRelate(true); } : null} processing={processing} allTouchstones={allTouchstones} />
                  ))}
                </div>
              </div>
            )}

            {fPossible.length > 0 && (
              <div className="touchstone-panel-8d7033" id="touchstone-possible-section">
                <h3 className="ts-section-heading touchstone-panel-e6a631">
                  Possible Matches ({fPossible.length})
                </h3>
                <div className="ts-grid">
                  {fPossible.map((touchstone) => (
                    <TouchstoneCard key={touchstone.id} touchstone={touchstone} bits={bits} notes={notes} onClick={() => setSelectedTouchstoneId(touchstone.id)} onRemove={onRemoveTouchstone} onConfirm={onConfirmTouchstone} onMerge={onMergeTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenMerge(true); } : null} onRelate={onRelateTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenRelate(true); } : null} processing={processing} allTouchstones={allTouchstones} />
                  ))}
                </div>
              </div>
            )}

            {fRejected.length > 0 && (
              <div>
                <h3 className="ts-section-heading touchstone-panel-a312e8">
                  Rejected ({fRejected.length})
                </h3>
                <div className="ts-grid">
                  {fRejected.map((touchstone) => (
                    <TouchstoneCard key={touchstone.id} touchstone={touchstone} bits={bits} notes={notes} onClick={() => setSelectedTouchstoneId(touchstone.id)} onRestore={onRestoreTouchstone} onMerge={onMergeTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenMerge(true); } : null} onRelate={onRelateTouchstone ? (id) => { setSelectedTouchstoneId(id); setAutoOpenRelate(true); } : null} processing={processing} allTouchstones={allTouchstones} />
                  ))}
                </div>
              </div>
            )}
          </>
        );
      })()}
    </div>
  );
}

/** Mini picker to select a bit for new touchstone creation */
function CreateTouchstoneFromBit({ bits, onSelect, onCreateTouchstone, allTouchstones }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const handleSelect = (bit) => {
    if (onSelect) {
      onSelect(bit);
    } else if (onCreateTouchstone) {
      // Direct create with bit title
      onCreateTouchstone(bit.title, bit.id);
    }
    setOpen(false);
    setSearch("");
  };

  const filtered = search.trim()
    ? bits.filter((b) => (b.title + " " + (b.tags || []).join(" ") + " " + (b.keywords || []).join(" ")).toLowerCase().includes(search.toLowerCase()))
    : bits.slice(0, 20);

  return (
    <div className="touchstone-panel-045aac">
      <button className="touchstone-panel-f9a7e9"
        onClick={() => setOpen(!open)}
      >
        {open ? "Cancel" : "+ New Touchstone from Bit"}
      </button>
      {open && (
        <div className="touchstone-panel-e991ee">
          <input className="touchstone-panel-664c94"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bits..."
            autoFocus
          />
          <div className="touchstone-panel-c271af">
            {filtered.map((bit) => (
              <div className="touchstone-panel-5b1423"
                key={bit.id}
                onClick={() => handleSelect(bit)}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#1a1a2a"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
              >
                <div className="touchstone-panel-f6cfca">
                  <span className="touchstone-panel-695e97">{bit.title}</span>
                  <StyledFilename sourceFile={bit.sourceFile} />
                  {(allTouchstones || []).filter(t => t.bitIds?.includes(bit.id)).map(t => (
                    <span className="touchstone-panel-7e9260" key={t.id} style={{ background: t.category === "confirmed" ? "#51cf6618" : t.category === "rejected" ? "#44444418" : "#ffa94d18", color: t.category === "confirmed" ? "#51cf66" : t.category === "rejected" ? "#666" : "#ffa94d" }}>
                      {t.keyword ? `${t.keyword} · ` : ""}{t.name}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CommunionStatusBadge({ instance }) {
  const status = instance.communionStatus || (typeof instance.communionScore === 'number' ? (instance.communionScore >= 70 ? 'blessed' : 'damned') : 'purgatory');
  const cfg = COMMUNION_STATUS_CONFIG[status] || COMMUNION_STATUS_CONFIG.purgatory;
  return (
    <span className="touchstone-panel-0dbf0a" style={{ borderRadius: 3, background: cfg.bg, color: cfg.color, border: `1px solid ${cfg.border}` }}>
      {cfg.icon} {cfg.label}{typeof instance.communionScore === 'number' ? ` ${instance.communionScore}%` : ''}
    </span>
  );
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return mins > 0 ? `~${mins}:${String(secs).padStart(2, '0')}` : `~${secs}s`;
}

const WORDS_PER_MINUTE = 150;

function TouchstoneCard({ touchstone, onClick, onRemove, onConfirm, onRestore, onMerge, onRelate, processing, bits, notes, allTouchstones }) {
  const instances = touchstone.instances || [];
  const sourceCount = new Set(instances.map((i) => { const b = bits.find(b => b.id === i.bitId); return b?.sourceFile || i.sourceFile; })).size;
  const instanceCount = instances.length;
  const sameBitCount = instances.filter((i) => i.relationship === "same_bit").length;
  const evolvedCount = instances.filter((i) => i.relationship === "evolved").length;
  const noteCount = (notes || []).filter(n => n.matchedTouchstoneId === touchstone.id).length;

  const avgDuration = useMemo(() => {
    // Prefer idealText (the synthesized "best version") for duration
    if (touchstone.idealText) {
      const words = touchstone.idealText.trim().split(/\s+/).length;
      return (words / WORDS_PER_MINUTE) * 60;
    }
    // Fall back to average across instance fullTexts
    if (!bits || instances.length === 0) return null;
    const durations = instances.map((inst) => {
      const bit = bits.find((b) => b.id === inst.bitId);
      if (!bit?.fullText) return 0;
      return (bit.fullText.split(/\s+/).length / WORDS_PER_MINUTE) * 60;
    }).filter((d) => d > 0);
    if (durations.length === 0) return null;
    return durations.reduce((a, b) => a + b, 0) / durations.length;
  }, [touchstone.idealText, instances, bits]);

  const isConfirmed = touchstone.category === "confirmed";
  const isRejected = touchstone.category === "rejected";
  const avgPct = instances.length >= 2
    ? Math.round(instances.reduce((sum, i) => sum + (i.confidence || 0), 0) / instances.length * 100)
    : touchstone.matchInfo?.avgMatchPercentage || 0;

  const hasCore = (touchstone.coreBitIds || []).length > 0;
  const hasSainted = instances.some((i) => i.communionStatus === 'sainted');
  const saintedCount = instances.filter((i) => i.communionStatus === 'sainted').length;
  const blessedCount = instances.filter((i) => i.communionStatus === 'blessed').length;
  const damnedCount = instances.filter((i) => i.communionStatus === 'damned').length;
  const purgatoryCount = instances.filter((i) => {
    const status = i.communionStatus || (typeof i.communionScore === 'number' ? (i.communionScore >= 70 ? 'blessed' : 'damned') : 'purgatory');
    return status === 'purgatory';
  }).length;
  const hasCommunionData = instances.length > 0;

  const cardStateClass = isConfirmed ? "confirmed" : isRejected ? "rejected" : "possible";
  const matchColor = pctColor(avgPct);
  const cardBtn = (bg, border, color, extra) => ({
    background: bg, border: `1px solid ${border}`, color, borderRadius: 5,
    padding: "3px 8px", fontSize: 10.5, cursor: extra?.disabled ? "default" : "pointer",
    fontWeight: 600, opacity: extra?.disabled ? 0.4 : 1, ...extra,
  });

  return (
    <div className={`card ts-card ${cardStateClass}`} onClick={onClick}>
      <div className="touchstone-panel-839c9e">
        {/* Left column: content */}
        <div className="touchstone-panel-15fa32">
          {/* Title */}
          <div className="ts-card-title">
            <KeywordBadge keyword={touchstone.keyword} />
            <span>{touchstone.name}</span>
            {touchstone.manualName && <span className="touchstone-panel-6ceb54">edited</span>}
            {!isRejected && !hasCore && !hasSainted && <span className="touchstone-panel-73430a" title="No core bit — may drift">no core</span>}
          </div>
          {/* Tags */}
          {(touchstone.themeTags || []).length > 0 && (
            <div className="touchstone-panel-f7d863">
              {touchstone.themeTags.map(tag => (
                <span key={tag} className="ts-theme-pill">{tag}</span>
              ))}
            </div>
          )}

          {/* Ideal text preview */}
          {touchstone.idealText ? (
            <div className="ts-ideal-preview">
              <span className="touchstone-panel-d871e4" style={{ color: touchstone.manualIdealText ? "var(--accent)" : "var(--info)" }}>
                {touchstone.manualIdealText ? "Edited" : "Synth"}{" \u2014 "}
              </span>
              {touchstone.idealText.slice(0, 400)}{touchstone.idealText.length > 400 ? "..." : ""}
              <div className="ts-ideal-fade" />
            </div>
          ) : touchstone.matchInfo?.reasons?.[0] ? (
            <div className="ts-reason-preview">
              {touchstone.matchInfo.reasons[0]}
            </div>
          ) : null}

          {/* Communion badges */}
          {hasCommunionData && (
            <div className="touchstone-panel-e9cc02">
              {saintedCount > 0 && <Badge bg={COMMUNION_STATUS_CONFIG.sainted.bg} color={COMMUNION_STATUS_CONFIG.sainted.color}>{COMMUNION_STATUS_CONFIG.sainted.icon} {saintedCount} sainted</Badge>}
              {blessedCount > 0 && <Badge bg={COMMUNION_STATUS_CONFIG.blessed.bg} color={COMMUNION_STATUS_CONFIG.blessed.color}>{COMMUNION_STATUS_CONFIG.blessed.icon} {blessedCount} blessed</Badge>}
              {purgatoryCount > 0 && <Badge bg={COMMUNION_STATUS_CONFIG.purgatory.bg} color={COMMUNION_STATUS_CONFIG.purgatory.color}>{COMMUNION_STATUS_CONFIG.purgatory.icon} {purgatoryCount} purgatory</Badge>}
              {damnedCount > 0 && <Badge bg={COMMUNION_STATUS_CONFIG.damned.bg} color={COMMUNION_STATUS_CONFIG.damned.color}>{COMMUNION_STATUS_CONFIG.damned.icon} {damnedCount} damned</Badge>}
            </div>
          )}
        </div>

        {/* Right column: stats + actions */}
        <div className="touchstone-panel-a6736a">
          {/* Rating — top right */}
          <div className="mono touchstone-panel-7fa272" style={{ background: matchColor }}>
            {avgPct}%
          </div>
          {/* Time estimate */}
          {avgDuration && <span className="mono touchstone-panel-a37d7e">{formatDuration(avgDuration)}</span>}
          {/* Bit counts */}
          <div className="mono touchstone-panel-0c1f38">
            {sameBitCount > 0 && <span className="touchstone-panel-2ab631">{sameBitCount} same</span>}
            {sameBitCount > 0 && evolvedCount > 0 && " · "}
            {evolvedCount > 0 && <span className="touchstone-panel-7e65b6">{evolvedCount} evol</span>}
          </div>
          {(noteCount > 0 || (touchstone.relatedTouchstoneIds || []).length > 0) && (
            <div className="mono touchstone-panel-0c1f38">
              {noteCount > 0 && <span className="touchstone-panel-62e782">{noteCount} note{noteCount !== 1 ? "s" : ""}</span>}
              {noteCount > 0 && (touchstone.relatedTouchstoneIds || []).length > 0 && " · "}
              {(touchstone.relatedTouchstoneIds || []).length > 0 && <span className="touchstone-panel-91b434">{(touchstone.relatedTouchstoneIds || []).length} flow</span>}
            </div>
          )}

          {/* Action buttons — single column */}
          <div className="touchstone-panel-2ccff5">
            {onConfirm && (
              <button onClick={(e) => { e.stopPropagation(); onConfirm(touchstone.id); }}
                style={cardBtn("var(--success-soft)", "var(--success-border)", "var(--success)")}>Confirm</button>
            )}
            {onRestore && (
              <button onClick={(e) => { e.stopPropagation(); onRestore(touchstone.id); }}
                style={cardBtn("var(--info-soft)", "var(--info-border)", "var(--info)")}>Restore</button>
            )}
            {onMerge && (
              <button onClick={(e) => { e.stopPropagation(); onMerge(touchstone.id); }}
                style={cardBtn("var(--warning-soft)", "var(--warning-border)", "var(--warning)")}>Merge</button>
            )}
            {onRelate && (
              <button onClick={(e) => { e.stopPropagation(); onRelate(touchstone.id); }}
                style={cardBtn("var(--accent-soft)", "var(--accent-border)", "var(--accent)")}>Relate</button>
            )}
            {onRemove && (
              <button onClick={(e) => { e.stopPropagation(); onRemove(touchstone.id); }}
                style={cardBtn("var(--danger-soft)", "var(--danger-border)", "var(--danger)")}>Reject</button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Badge({ bg, color, children }) {
  return <span className="touchstone-panel-be065e" style={{ background: bg, color }}>{children}</span>;
}


function HuntButton({ onHunt, huntProgress, processing }) {
  const isHunting = processing && huntProgress && huntProgress.current < huntProgress.total;
  const isDone = huntProgress && huntProgress.current === huntProgress.total && huntProgress.total > 0;

  return (
    <div className="touchstone-panel-045aac">
      <button className="touchstone-panel-9dd3a1" onClick={onHunt} disabled={processing} style={{ background: processing ? "#33333a" : "#4ecdc4", color: processing ? "#888" : "#000", cursor: processing ? "default" : "pointer" }}>
        {isHunting ? `Hunting... ${huntProgress.current}/${huntProgress.total}` : "Hunt for Touchstones"}
      </button>
      {huntProgress && (
        <div className="touchstone-panel-36ca0a">
          {huntProgress.total > 0 && (
            <div className="touchstone-panel-3f5617">
              <div className="touchstone-panel-e6f518" style={{ width: `${(huntProgress.current / huntProgress.total) * 100}%`, background: isDone ? "#51cf66" : "#4ecdc4" }} />
            </div>
          )}
          <div className="touchstone-panel-be4915">
            <span className="touchstone-panel-f59598" style={{ color: isDone ? "#51cf66" : "#888" }}>{huntProgress.status}</span>
            {huntProgress.found > 0 && <span className="touchstone-panel-b1d018">{huntProgress.found} found</span>}
          </div>

          {/* Current query — what's being compared right now */}
          {isHunting && huntProgress.lastPrompt && (
            <div className="touchstone-panel-f02fdc">
              <div className="touchstone-panel-23d0f6">
                Currently Comparing (Batch {huntProgress.current}/{huntProgress.total})
              </div>
              {(() => {
                // Extract source title and candidate titles from the prompt
                const sourceMatch = huntProgress.lastPrompt.match(/^SOURCE BIT:\nTitle: (.+)/m);
                const candidateMatches = [...huntProgress.lastPrompt.matchAll(/^CANDIDATE \d+:\nTitle: (.+)/gm)];
                const sourceTitle = sourceMatch ? sourceMatch[1] : "?";
                const candTitles = candidateMatches.map(m => m[1]);
                return (
                  <>
                    <div className="touchstone-panel-c373d7">"{sourceTitle}"</div>
                    <div className="touchstone-panel-204225">
                      vs {candTitles.length} candidate{candTitles.length !== 1 ? "s" : ""}: {candTitles.map((t, i) => (
                        <span key={i}>{i > 0 ? ", " : ""}"{t}"</span>
                      ))}
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* LLM response for current batch */}
          {huntProgress.lastResponse && (
            <div className="touchstone-panel-29619f">
              <div className="touchstone-panel-23d0f6">
                LLM Response
              </div>
              <pre className="touchstone-panel-0902c3">
                {huntProgress.lastResponse}
              </pre>
            </div>
          )}

          {/* Matches found so far */}
          {huntProgress.recentMatches && huntProgress.recentMatches.length > 0 && (
            <div className="touchstone-panel-968de2">
              <div className="touchstone-panel-23d0f6">
                Matches Found ({huntProgress.recentMatches.length})
              </div>
              {huntProgress.recentMatches.map((m, idx) => (
                <div className="touchstone-panel-44b44b" key={idx}>
                  <div className="touchstone-panel-c2bcea">
                    <span className="touchstone-panel-c373d7">
                      "{m.sourceTitle}" ↔ "{m.candidateTitle}"
                    </span>
                    <span className="touchstone-panel-6e4777" style={{ color: m.relationship === "same_bit" ? "#ff6b6b" : "#ffa94d" }}>
                      {m.percentage}% {m.relationship}
                    </span>
                  </div>
                  {m.reason && (
                    <div className="touchstone-panel-7d7c84">
                      {m.reason}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatBox({ label, value, color }) {
  return (
    <div className="card touchstone-panel-3044b1">
      <div className="touchstone-panel-21ee2a" style={{ color }}>{value}</div>
      <div className="touchstone-panel-a02ee9">{label}</div>
    </div>
  );
}

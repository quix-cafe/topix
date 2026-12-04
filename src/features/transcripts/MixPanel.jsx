import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { useMixPanel } from "./useMixPanel";
import "./MixPanel.css";



/**
 * MixPanel - Intuitive join/split interface for bits within transcripts.
 * Bits are sorted by their position in the transcript so adjacent bits
 * are visually next to each other, making join/split decisions obvious.
 *
 * - Click a bit to select/deselect it
 * - Selected bits show their full text inline
 * - Multiple selected bits highlight overlapping regions
 * - "View" toggles expanded full text without leaving the page
 */
export function MixPanel({ topics, transcripts, touchstones, onJoinBits, onSplitBit, onTakeOverlap, onDeleteBit, onScrollBoundary, onGenerateTitle, onConfirmRename, onAddPhantomBit, onReParseGap, onViewBitDetail, initialTranscript, initialBitId, initialGap, onConsumeInitialTranscript, approvedGaps, onApproveGap, onBack, onGoToPlay, hideHeader, scrollToBitId, onConsumeScrollToBit }) {
  const {
    addingGaps,
    bitAnalysis,
    bitTouchstoneMap,
    canJoin,
    expandedGaps,
    expandedIds,
    handleJoin,
    handleTake,
    joinBarRect,
    joinTitle,
    mixRootRef,
    overlapData,
    overlapRanges,
    renamePending,
    reparsingGaps,
    selectRange,
    selectedBits,
    selectedIds,
    selectedTranscript,
    setAddingGaps,
    setExpandedGaps,
    setExpandedIds,
    setJoinTitle,
    setRenamePending,
    setReparsingGaps,
    setSelectedIds,
    setSelectedTranscript,
    sortedBits,
    toggleSelect,
    transcriptsWithBits,
  } = useMixPanel({ topics, transcripts, touchstones, onJoinBits, onSplitBit, onTakeOverlap, onDeleteBit, onScrollBoundary, onGenerateTitle, onConfirmRename, onAddPhantomBit, onReParseGap, onViewBitDetail, initialTranscript, initialBitId, initialGap, onConsumeInitialTranscript, approvedGaps, onApproveGap, onBack, onGoToPlay, hideHeader, scrollToBitId, onConsumeScrollToBit });

  const renderFullText = (bit) => {
    const text = bit.fullText || "";
    if (!text) return null;

    const bitStart = bit.textPosition?.startChar || 0;

    // Find overlaps that intersect this bit's range
    const relevant = overlapRanges.filter(
      (o) => o.start < (bit.textPosition?.endChar || 0) && o.end > bitStart
    );

    if (relevant.length === 0) {
      return <span>{text}</span>;
    }

    // Convert overlap ranges from original-text coords to bit-local coords
    const localOverlaps = relevant
      .map((o) => ({
        start: Math.max(0, o.start - bitStart),
        end: Math.min(text.length, o.end - bitStart),
      }))
      .filter((o) => o.end > o.start)
      .sort((a, b) => a.start - b.start);

    // Build segments: normal text and highlighted overlaps
    const parts = [];
    let cursor = 0;
    for (const overlap of localOverlaps) {
      if (overlap.start > cursor) {
        parts.push({ text: text.substring(cursor, overlap.start), highlight: false });
      }
      parts.push({ text: text.substring(overlap.start, overlap.end), highlight: true });
      cursor = overlap.end;
    }
    if (cursor < text.length) {
      parts.push({ text: text.substring(cursor), highlight: false });
    }

    return (
      <span>
        {parts.map((p, i) =>
          p.highlight ? (
            <mark className="mix-panel-037112"
              key={i}
            >
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          )
        )}
      </span>
    );
  };

  // Transcript selector
  if (!selectedTranscript) {
    return (
      <div>
        <div className="mix-panel-212cc8">
          Select a transcript to mix
        </div>
        {transcriptsWithBits.length === 0 ? (
          <div className="mix-panel-681c5e">
            <div className="mix-panel-9b143b">No parsed transcripts yet.</div>
            <div className="mix-panel-e2caf9">Upload and parse transcripts to get started.</div>
          </div>
        ) : (
          transcriptsWithBits.map((tr) => {
            const bitCount = topics.filter((t) => t.sourceFile === tr.name).length;
            return (
              <div
                key={tr.id}
                className="card mix-panel-8410c9"
                onClick={() => { setSelectedTranscript(tr); setSelectedIds(new Set()); setExpandedIds(new Set()); }}
              >
                <div className="mix-panel-c2bcea">
                  <div>
                    <div className="mix-panel-98dfc0">{tr.name}</div>
                    <div className="mix-panel-d699f0">
                      {bitCount} bit{bitCount !== 1 ? "s" : ""} &middot; {Math.round(tr.text.length / 1000)}K chars
                    </div>
                  </div>
                  <span className="mix-panel-bd8758">Mix &rarr;</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    );
  }

  // Should a bit show its full text? Yes if it's selected OR manually expanded
  const shouldShowText = (id) => selectedIds.has(id) || expandedIds.has(id);

  return (
    <div ref={mixRootRef}>
      {/* Header — hidden when parent provides its own */}
      {!hideHeader ? (
        <div className="mix-panel-294406">
          <div>
            <button className="mix-panel-bcef5a"
              onClick={() => { if (onBack) { onBack(); } else { setSelectedTranscript(null); setSelectedIds(new Set()); setExpandedIds(new Set()); } }}
            >
              &larr; Back
            </button>
            <div className="mix-panel-ee919c">
              {(() => {
                const p = parseFilenameClient(selectedTranscript.name);
                const rc = ratingColor(p.rating);
                return (
                  <h3 className="mix-panel-b0c6ac">
                    {p.rating && <span style={{ ...RATING_FONT, fontSize: 11, padding: "2px 5px", borderRadius: 3, background: rc.bg, color: rc.fg }}>{p.rating}</span>}
                    <span>{p.title}</span>
                    {p.duration && <span className="mix-panel-1982bc">{p.duration}</span>}
                  </h3>
                );
              })()}
              {onGoToPlay && (
                <button className="mix-panel-1e07a1"
                  onClick={onGoToPlay}
                >
                  Play
                </button>
              )}
            </div>
            <div className="mix-panel-f4f08a">
              <span className="mix-panel-cbde7b">
                <span className="mix-panel-3f0d5b">{sortedBits.length} bits</span>
                {(() => {
                  const textLen = selectedTranscript.text?.length || 0;
                  if (!textLen || sortedBits.length === 0) return null;
                  let coveredChars = 0, lastEnd = 0;
                  const positioned = sortedBits.filter(b => b.textPosition?.startChar != null && b.textPosition?.endChar != null);
                  for (const bit of positioned) {
                    const s = Math.max(bit.textPosition.startChar, lastEnd);
                    const e = bit.textPosition.endChar;
                    if (e > s) { coveredChars += e - s; lastEnd = e; }
                  }
                  const cov = Math.round((coveredChars / textLen) * 100);
                  return <span className="mix-panel-696503" style={{ color: cov >= 80 ? "#51cf66" : cov >= 50 ? "#ffa94d" : "#ff6b6b" }}>{cov}% cov</span>;
                })()}
                {(() => {
                  const inTs = sortedBits.filter(b => (bitTouchstoneMap.get(b.id) || []).length > 0).length;
                  if (inTs === 0) return null;
                  const pct = Math.round((inTs / sortedBits.length) * 100);
                  return <span className="mix-panel-9fdac2">{pct}% TS</span>;
                })()}
              </span>
            </div>
          </div>
          {selectedBits.length > 0 && (
            <div className="mix-panel-13cbe0">
              <div className="mix-panel-2e7178">
                {selectedBits.length} selected
                {overlapRanges.length > 0 && (
                  <span className="mix-panel-b7a196">
                    {overlapRanges.length} overlap{overlapRanges.length !== 1 ? "s" : ""}
                  </span>
                )}
              </div>
              <button className="mix-panel-e2335d"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>
          )}
        </div>
      ) : selectedBits.length > 0 ? (
        <div className="mix-panel-cb2e3d">
          <div className="mix-panel-3088da">
            <span className="mix-panel-f064cc">
              {selectedBits.length} selected
              {overlapRanges.length > 0 && (
                <span className="mix-panel-b7a196">
                  {overlapRanges.length} overlap{overlapRanges.length !== 1 ? "s" : ""}
                </span>
              )}
            </span>
            <button className="mix-panel-e2335d"
              onClick={() => setSelectedIds(new Set())}
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {/* Join bar — fixed to viewport top */}
      {selectedBits.length >= 2 && (
        <>
        <div className="mix-panel-9e5294" /> {/* spacer for fixed bar */}
        <div className="mix-panel-ba4a68" style={{ background: canJoin ? "#1a2a1a" : "#2a1f1f", border: `1px solid ${canJoin ? "#2a3a2a" : "#3a2020"}`, borderRadius: "0 0 8px 8px", left: joinBarRect ? joinBarRect.left : 0, width: joinBarRect ? joinBarRect.width : "100%" }}>
          {canJoin ? (
            <>
              <input className="mix-panel-275f06"
                type="text"
                value={joinTitle}
                onChange={(e) => setJoinTitle(e.target.value)}
                placeholder={`Join ${selectedBits.length} bits — optional title`}
              />
              <button className="mix-panel-d0660c"
                onClick={handleJoin}
              >
                Join {selectedBits.length} bits
              </button>
              <button className="mix-panel-05cf0a"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear selection
              </button>
            </>
          ) : (
            <>
              <div className="mix-panel-d32464">
                Selected bits are too far apart to join. Select adjacent or nearby bits.
              </div>
              <button className="mix-panel-05cf0a"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear selection
              </button>
            </>
          )}
        </div>
        </>
      )}

      {/* Leading gap — text before first bit */}
      {selectedTranscript && sortedBits.length > 0 && (() => {
        const firstStart = sortedBits[0].textPosition?.startChar || 0;
        if (firstStart <= 10) return null;
        const gapKey = "leading";
        const isGapExpanded = expandedGaps.has(gapKey);
        const isAdding = addingGaps.has(gapKey);
        const gapText = isGapExpanded ? selectedTranscript.text.substring(0, firstStart).trim() : "";
        const leadApproveKey = `${selectedTranscript.name}:0-${firstStart}`;
        const isLeadApproved = (approvedGaps || []).includes(leadApproveKey);
        return (
          <div id={`mix-gap-${gapKey}`}>
            <div className="mix-panel-ca5664"
              onClick={() => setExpandedGaps((prev) => { const next = new Set(prev); if (next.has(gapKey)) next.delete(gapKey); else next.add(gapKey); return next; })}
            >
              <div className="mix-panel-b435b3" />
              <span className="mix-panel-8cbd29">{firstStart} char gap (start) {isGapExpanded ? "▾" : "▸"}{isLeadApproved && <span className="mix-panel-7d32f3">✓</span>}</span>
              <div className="mix-panel-b435b3" />
            </div>
            {isGapExpanded && gapText && (
              <div className="mix-panel-ffb882">
                <div className="mix-panel-ca4cf6">{gapText}</div>
                <div className="mix-panel-a60257">
                  <button className="mix-panel-fb6ccd"
                    disabled={isAdding}
                    onClick={() => {
                      if (!onAddPhantomBit || isAdding) return;
                      setAddingGaps((prev) => new Set(prev).add(gapKey));
                      onAddPhantomBit(gapText, 0, firstStart, selectedTranscript.name, selectedTranscript.id)
                        .then(() => { setAddingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); setExpandedGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); })
                        .catch(() => { setAddingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); });
                    }}
                    style={{ background: isAdding ? "#333" : "#c4b5fd22", color: isAdding ? "#888" : "#c4b5fd", border: `1px solid ${isAdding ? "#333" : "#c4b5fd44"}`, borderRadius: 6, cursor: isAdding ? "default" : "pointer" }}
                  >{isAdding ? "Adding..." : "Add as bit"}</button>
                  {onReParseGap && (() => { const isReparsing = reparsingGaps.has(gapKey); return (
                    <button className="mix-panel-fb6ccd"
                      disabled={isReparsing}
                      onClick={() => {
                        if (isReparsing) return;
                        setReparsingGaps((prev) => new Set(prev).add(gapKey));
                        onReParseGap(gapText, 0, firstStart, selectedTranscript.name, selectedTranscript.id)
                          .then(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); setExpandedGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); })
                          .catch(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); });
                      }}
                      style={{ background: isReparsing ? "#333" : "#ffa94d18", color: isReparsing ? "#888" : "#ffa94d", border: `1px solid ${isReparsing ? "#333" : "#ffa94d44"}`, borderRadius: 6, cursor: isReparsing ? "default" : "pointer" }}
                    >{isReparsing ? "Re-parsing..." : "Re-parse"}</button>
                  ); })()}
                  {onApproveGap && (() => {
                    const approveKey = `${selectedTranscript.name}:0-${firstStart}`;
                    const isApproved = (approvedGaps || []).includes(approveKey);
                    if (isApproved) return <button className="mix-panel-198913" onClick={() => onApproveGap(approveKey)}>Unapprove</button>;
                    return (
                      <button className="mix-panel-6724fc"
                        onClick={() => onApproveGap(approveKey)}
                      >Approve Gap</button>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Bit list sorted by position */}
      <div>
        {bitAnalysis.map(({ bit, gapInfo, index }) => {
          const isSelected = selectedIds.has(bit.id);
          const isExpanded = shouldShowText(bit.id);
          const charSpan = (bit.textPosition?.endChar || 0) - (bit.textPosition?.startChar || 0);

          return (
            <div key={bit.id} id={`mix-bit-${bit.id}`}>
              {/* Bit card */}
              <div
                className="card mix-panel-e396bd"
                onClick={(e) => {
                  if (e.shiftKey && selectedIds.size > 0) {
                    const lastIdx = sortedBits.findIndex((b) => selectedIds.has(b.id));
                    if (lastIdx >= 0) selectRange(lastIdx, index);
                  } else {
                    toggleSelect(bit.id);
                  }
                }}
                style={{ borderLeft: isSelected ? "3px solid #51cf66" : "3px solid transparent", background: isSelected ? "#0d1a0d" : undefined }}
              >
                <div className="mix-panel-3353b9">
                  {onViewBitDetail && (
                    <button className="mix-panel-3fef4c"
                      onClick={(e) => { e.stopPropagation(); onViewBitDetail(bit); }}
                      title="Open bit detail panel"
                    >
                      &#x25B6;
                    </button>
                  )}
                  <div className="mix-panel-15fa32">
                    <div className="mix-panel-3088da">
                      <span className="mix-panel-575809">
                        {bit.textPosition?.startChar || 0}-{bit.textPosition?.endChar || 0}
                      </span>
                      <span className="mix-panel-55a1dc">
                        {bit.title}
                      </span>
                      {onConfirmRename && !renamePending[bit.id] && (
                        <button className="mix-panel-b41a58"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamePending((prev) => ({ ...prev, [bit.id]: { loading: false, suggested: bit.title || "" } }));
                          }}
                          title="Rename this bit"
                        >
                          Rename
                        </button>
                      )}
                    </div>
                    {!isExpanded && bit.summary && (
                      <div className="mix-panel-ccd04d">
                        {bit.summary}
                      </div>
                    )}
                    <div className="mix-panel-28c48c">
                      <span className="mix-panel-ba958a">{charSpan} chars</span>
                      {(() => {
                        const secs = Math.round(charSpan / 15); // ~15 chars/sec at speaking pace
                        const mm = String(Math.floor(secs / 60)).padStart(2, "0");
                        const ss = String(secs % 60).padStart(2, "0");
                        return <span className="mix-panel-ba958a">~{mm}:{ss}</span>;
                      })()}
                      {(bitTouchstoneMap.get(bit.id) || []).map((ts, i) => (
                        <span className="mix-panel-3e26fa" key={i}>
                          {ts.keyword && (
                            <span className="mix-panel-abb8f6">
                              {ts.keyword}
                            </span>
                          )}
                          <span className="mix-panel-37c5c1" style={{ background: ts.category === "confirmed" ? "#51cf6618" : "#ffa94d18", color: ts.category === "confirmed" ? "#51cf66" : "#ffa94d" }}>
                            {ts.name}
                          </span>
                        </span>
                      ))}
                    </div>
                    {/* Rename confirm/edit/cancel */}
                    {renamePending[bit.id] && !renamePending[bit.id].loading && renamePending[bit.id].suggested != null && (
                      <div className="mix-panel-a2a4cd"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input className="mix-panel-5a9cf0"
                          type="text"
                          value={renamePending[bit.id].suggested}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRenamePending((prev) => ({ ...prev, [bit.id]: { ...prev[bit.id], suggested: val } }));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              const title = renamePending[bit.id].suggested.trim();
                              if (title) onConfirmRename(bit.id, title);
                              setRenamePending((prev) => { const next = { ...prev }; delete next[bit.id]; return next; });
                            } else if (e.key === "Escape") {
                              setRenamePending((prev) => { const next = { ...prev }; delete next[bit.id]; return next; });
                            }
                          }}
                          autoFocus
                        />
                        <button className="mix-panel-5a5a75"
                          onClick={() => {
                            const title = renamePending[bit.id].suggested.trim();
                            if (title) onConfirmRename(bit.id, title);
                            setRenamePending((prev) => { const next = { ...prev }; delete next[bit.id]; return next; });
                          }}
                        >
                          OK
                        </button>
                        <button className="mix-panel-9109af"
                          onClick={() => setRenamePending((prev) => { const next = { ...prev }; delete next[bit.id]; return next; })}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="mix-panel-28e460">
                    {/* Boundary scroll +/- */}
                    {isSelected && onScrollBoundary && (sortedBits[index + 1] || gapInfo?.type === "trailing") && (
                      <div className="mix-panel-784cc6">
                        {[[-10, "−10"], [-1, "−"], [1, "+"], [10, "+10"]].map(([delta, label]) => (
                          <button className="mix-panel-1cd4f0"
                            key={delta}
                            onClick={(e) => { e.stopPropagation(); onScrollBoundary(bit.id, sortedBits[index + 1]?.id || null, delta); }}
                            title={delta < 0 ? `Give ${Math.abs(delta)} word${Math.abs(delta) > 1 ? 's' : ''} to ${sortedBits[index + 1] ? 'next bit' : 'gap'}` : `Take ${delta} word${delta > 1 ? 's' : ''} from ${sortedBits[index + 1] ? 'next bit' : 'gap'}`}
                            style={{ border: `1px solid ${delta < 0 ? '#ffa94d44' : '#51cf6644'}`, color: delta < 0 ? "#ffa94d" : "#51cf66", borderRadius: 4, padding: Math.abs(delta) > 1 ? "6px 6px" : "6px 10px", fontSize: Math.abs(delta) > 1 ? 10 : 13, fontWeight: 700 }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {isSelected && overlapData.byBitId[bit.id] && (
                      <button className="mix-panel-60a5a1"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTake(bit.id);
                        }}
                        title="Claim overlapping text from other selected bits"
                      >
                        Take
                      </button>
                    )}
                    {isSelected && onDeleteBit && (
                      <button className="mix-panel-b98b82"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (bit.fullText?.trim() && !confirm(`Remove "${bit.title}"?`)) return;
                          onDeleteBit(bit.id);
                          setSelectedIds((prev) => { const next = new Set(prev); next.delete(bit.id); return next; });
                          setExpandedIds((prev) => { const next = new Set(prev); next.delete(bit.id); return next; });
                        }}
                        title="Remove this bit"
                      >
                        Remove
                      </button>
                    )}
                    {onViewBitDetail && (
                      <button className="mix-panel-596fe3"
                        onClick={(e) => { e.stopPropagation(); onViewBitDetail(bit); }}
                        title="Open bit detail panel"
                      >
                        Detail
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded full text */}
                {isExpanded && (
                  <div className="mix-panel-5f27dd"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {renderFullText(bit)}
                  </div>
                )}
              </div>

              {/* Gap indicator between bits */}
              {gapInfo && gapInfo.type !== "trailing" && (() => {
                const gapKey = `${index}`;
                const isPhantom = gapInfo.type === "gap" && gapInfo.chars > 10;
                const isGapExpanded = expandedGaps.has(gapKey);
                const isAdding = addingGaps.has(gapKey);
                const gapText = isPhantom && isGapExpanded && selectedTranscript
                  ? selectedTranscript.text.substring(gapInfo.gapStart, gapInfo.gapEnd).trim()
                  : "";
                const gapApproveKey = isPhantom && selectedTranscript ? `${selectedTranscript.name}:${gapInfo.gapStart}-${gapInfo.gapEnd}` : null;
                const isGapApproved = gapApproveKey && (approvedGaps || []).includes(gapApproveKey);

                return (
                  <div id={`mix-gap-${gapKey}`}>
                    <div className="mix-panel-4e0f3c"
                      style={{ color: gapInfo.type === "overlap" ? "#ff6b6b" : gapInfo.type === "adjacent" ? "#51cf66" : "#c4b5fd", cursor: isPhantom ? "pointer" : undefined }}
                      onClick={isPhantom ? () => {
                        setExpandedGaps((prev) => {
                          const next = new Set(prev);
                          if (next.has(gapKey)) next.delete(gapKey); else next.add(gapKey);
                          return next;
                        });
                      } : undefined}
                    >
                      <div className="mix-panel-750d2c" style={{ background: gapInfo.type === "overlap" ? "#ff6b6b33" : gapInfo.type === "adjacent" ? "#51cf6633" : "#c4b5fd33" }} />
                      <span className="mix-panel-8cbd29">
                        {gapInfo.type === "overlap" ? `${gapInfo.chars} char overlap` :
                         gapInfo.type === "adjacent" ? `${gapInfo.chars} chars` :
                         `${gapInfo.chars} char gap ${isGapExpanded ? "▾" : "▸"}`}
                        {isPhantom && isGapApproved && <span className="mix-panel-7d32f3">✓</span>}
                      </span>
                      <div className="mix-panel-750d2c" style={{ background: gapInfo.type === "overlap" ? "#ff6b6b33" : gapInfo.type === "adjacent" ? "#51cf6633" : "#c4b5fd33" }} />
                    </div>
                    {isPhantom && isGapExpanded && gapText && (
                      <div className="mix-panel-4f2ab6">
                        <div className="mix-panel-ca4cf6">
                          {gapText}
                        </div>
                        <div className="mix-panel-a60257">
                          <button className="mix-panel-fb6ccd"
                            disabled={isAdding}
                            onClick={() => {
                              if (!onAddPhantomBit || isAdding) return;
                              setAddingGaps((prev) => new Set(prev).add(gapKey));
                              onAddPhantomBit(
                                gapText,
                                gapInfo.gapStart,
                                gapInfo.gapEnd,
                                selectedTranscript.name,
                                selectedTranscript.id,
                              ).then(() => {
                                setAddingGaps((prev) => { const next = new Set(prev); next.delete(gapKey); return next; });
                                setExpandedGaps((prev) => { const next = new Set(prev); next.delete(gapKey); return next; });
                              }).catch(() => {
                                setAddingGaps((prev) => { const next = new Set(prev); next.delete(gapKey); return next; });
                              });
                            }}
                            style={{ background: isAdding ? "#333" : "#c4b5fd22", color: isAdding ? "#888" : "#c4b5fd", border: `1px solid ${isAdding ? "#333" : "#c4b5fd44"}`, borderRadius: 6, cursor: isAdding ? "default" : "pointer" }}
                          >
                            {isAdding ? "Adding..." : "Add as bit"}
                          </button>
                          {onReParseGap && (() => { const isReparsing = reparsingGaps.has(gapKey); return (
                            <button className="mix-panel-fb6ccd"
                              disabled={isReparsing}
                              onClick={() => {
                                if (isReparsing) return;
                                setReparsingGaps((prev) => new Set(prev).add(gapKey));
                                onReParseGap(gapText, gapInfo.gapStart, gapInfo.gapEnd, selectedTranscript.name, selectedTranscript.id)
                                  .then(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); setExpandedGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); })
                                  .catch(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); });
                              }}
                              style={{ background: isReparsing ? "#333" : "#ffa94d18", color: isReparsing ? "#888" : "#ffa94d", border: `1px solid ${isReparsing ? "#333" : "#ffa94d44"}`, borderRadius: 6, cursor: isReparsing ? "default" : "pointer" }}
                            >{isReparsing ? "Re-parsing..." : "Re-parse"}</button>
                          ); })()}
                          {onApproveGap && isPhantom && (() => {
                            const approveKey = `${selectedTranscript.name}:${gapInfo.gapStart}-${gapInfo.gapEnd}`;
                            const isApproved = (approvedGaps || []).includes(approveKey);
                            if (isApproved) return <button className="mix-panel-198913" onClick={() => onApproveGap(approveKey)}>Unapprove</button>;
                            return (
                              <button className="mix-panel-6724fc"
                                onClick={() => onApproveGap(approveKey)}
                              >Approve Gap</button>
                            );
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          );
        })}

        {/* Trailing gap — text after last bit */}
        {selectedTranscript && sortedBits.length > 0 && (() => {
          const lastEnd = sortedBits[sortedBits.length - 1].textPosition?.endChar || 0;
          const cleanText = selectedTranscript.text.replace(/\n/g, " ");
          const trailingSize = cleanText.length - lastEnd;
          if (trailingSize <= 10) return null;
          const gapKey = "trailing";
          const isGapExpanded = expandedGaps.has(gapKey);
          const isAdding = addingGaps.has(gapKey);
          const gapText = isGapExpanded ? cleanText.substring(lastEnd).trim() : "";
          const trailApproveKey = `${selectedTranscript.name}:${lastEnd}-${cleanText.length}`;
          const isTrailApproved = (approvedGaps || []).includes(trailApproveKey);
          return (
            <div id={`mix-gap-${gapKey}`}>
              <div className="mix-panel-ca5664"
                onClick={() => setExpandedGaps((prev) => { const next = new Set(prev); if (next.has(gapKey)) next.delete(gapKey); else next.add(gapKey); return next; })}
              >
                <div className="mix-panel-b435b3" />
                <span className="mix-panel-8cbd29">{trailingSize} char gap (end) {isGapExpanded ? "▾" : "▸"}{isTrailApproved && <span className="mix-panel-7d32f3">✓</span>}</span>
                <div className="mix-panel-b435b3" />
              </div>
              {isGapExpanded && gapText && (
                <div className="mix-panel-ffb882">
                  <div className="mix-panel-ca4cf6">{gapText}</div>
                  <div className="mix-panel-a60257">
                    <button className="mix-panel-fb6ccd"
                      disabled={isAdding}
                      onClick={() => {
                        if (!onAddPhantomBit || isAdding) return;
                        setAddingGaps((prev) => new Set(prev).add(gapKey));
                        onAddPhantomBit(gapText, lastEnd, cleanText.length, selectedTranscript.name, selectedTranscript.id)
                          .then(() => { setAddingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); setExpandedGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); })
                          .catch(() => { setAddingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); });
                      }}
                      style={{ background: isAdding ? "#333" : "#c4b5fd22", color: isAdding ? "#888" : "#c4b5fd", border: `1px solid ${isAdding ? "#333" : "#c4b5fd44"}`, borderRadius: 6, cursor: isAdding ? "default" : "pointer" }}
                    >{isAdding ? "Adding..." : "Add as bit"}</button>
                    {onReParseGap && (() => { const isReparsing = reparsingGaps.has(gapKey); return (
                      <button className="mix-panel-fb6ccd"
                        disabled={isReparsing}
                        onClick={() => {
                          if (isReparsing) return;
                          setReparsingGaps((prev) => new Set(prev).add(gapKey));
                          onReParseGap(gapText, lastEnd, cleanText.length, selectedTranscript.name, selectedTranscript.id)
                            .then(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); setExpandedGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); })
                            .catch(() => { setReparsingGaps((prev) => { const n = new Set(prev); n.delete(gapKey); return n; }); });
                        }}
                        style={{ background: isReparsing ? "#333" : "#ffa94d18", color: isReparsing ? "#888" : "#ffa94d", border: `1px solid ${isReparsing ? "#333" : "#ffa94d44"}`, borderRadius: 6, cursor: isReparsing ? "default" : "pointer" }}
                      >{isReparsing ? "Re-parsing..." : "Re-parse"}</button>
                    ); })()}
                    {onApproveGap && (() => {
                      const approveKey = `${selectedTranscript.name}:${lastEnd}-${cleanText.length}`;
                      const isApproved = (approvedGaps || []).includes(approveKey);
                      if (isApproved) return <button className="mix-panel-198913" onClick={() => onApproveGap(approveKey)}>Unapprove</button>;
                      return (
                        <button className="mix-panel-6724fc"
                          onClick={() => onApproveGap(approveKey)}
                        >Approve Gap</button>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

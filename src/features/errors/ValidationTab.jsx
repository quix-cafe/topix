import { useValidationTab } from "./useValidationTab";


/**
 * ValidationTab - Shows all bit validation issues with rectification UI
 */
export function ValidationTab({
  topics,
  transcripts,
  touchstones,
  matches,
  filter,
  onFilterChange,
  onUpdateBitPosition,
  onGoToMix,
  onSelectBit,
  approvedGaps,
  onApproveGap,
  onRevalidateBits,
  onJoinBits,
  onReParseGap,
  onImportGapBits,
  onDeleteBit,
  batchFixing,
  setBatchFixing,
  batchProgress,
  setBatchProgress,
  batchStopRef,
  universalCorrections = [],
  onUpdateUniversalCorrections,
}) {
  const {
    autoFixing,
    batchFixLabels,
    categorized,
    categoryColors,
    expandedIssue,
    filteredIssues,
    gapGeminiModel,
    getIssueCategory,
    handleAutoFix,
    handleBatchFixGaps,
    handleBatchFixGapsExternal,
    handleBatchFixJoins,
    handleBatchFixMismatch,
    handleBatchFixOverlaps,
    lastFixResult,
    newCorrFrom,
    newCorrPattern,
    newCorrTo,
    setExpandedIssue,
    setFilter,
    setGapGeminiModel,
    setNewCorrFrom,
    setNewCorrPattern,
    setNewCorrTo,
    transcriptMap,
    validation,
  } = useValidationTab({ topics, transcripts, touchstones, matches, filter, onFilterChange, onUpdateBitPosition, onGoToMix, onSelectBit, approvedGaps, onApproveGap, onRevalidateBits, onJoinBits, onReParseGap, onImportGapBits, onDeleteBit, batchFixing, setBatchFixing, batchProgress, setBatchProgress, batchStopRef, onUpdateUniversalCorrections, universalCorrections });

  if (topics.length === 0) {
    return (
      <div style={{ textAlign: "center", padding: 60, color: "var(--text-muted)" }}>
        No bits to validate. Parse some transcripts first.
      </div>
    );
  }

  return (
    <div>
      {/* Summary bar */}
      <div style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 16,
        padding: "14px 18px",
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-lg)",
        marginBottom: 16,
      }}>
        <div style={{
          fontSize: 24,
          color: filteredIssues.length === 0 ? "var(--teal)" : "var(--danger)",
        }}>
          {filteredIssues.length === 0 ? "\u2713" : "\u26A0"}
        </div>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: filteredIssues.length === 0 ? "var(--teal)" : "var(--danger)" }}>
            {filteredIssues.length === 0
              ? "All bits valid"
              : `${filteredIssues.length} issue${filteredIssues.length !== 1 ? "s" : ""} found`}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
            {validation.summary.total} bits total across {transcripts.length} transcript{transcripts.length !== 1 ? "s" : ""}
          </div>
        </div>

        {/* Category counts */}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
          {Object.entries(categoryColors).map(([key, { bg, label }]) => {
            const count = categorized[key].length;
            if (count === 0) return null;
            return (
              <div
                key={key}
                onClick={() => setFilter(filter === key ? "all" : key)}
                style={{
                  padding: "4px 10px",
                  background: filter === key ? bg : `${bg}20`,
                  color: filter === key ? "#000" : bg,
                  borderRadius: "12px",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                  transition: "all 0.15s",
                }}
              >
                {count} {label}
              </div>
            );
          })}
        </div>
      </div>

      {/* Batch fix button for filtered category */}
      {filter !== "all" && batchFixLabels[filter] && filteredIssues.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <button
            onClick={() => {
              if (batchFixing) return;
              if (filter === "mismatch") handleBatchFixMismatch();
              else if (filter === "gap") handleBatchFixGaps();
              else if (filter === "join") handleBatchFixJoins();
              else if (filter === "overlap") handleBatchFixOverlaps();
            }}
            disabled={!!batchFixing}
            style={{
              padding: "8px 16px",
              background: batchFixing === filter ? "#33333a" : `${categoryColors[filter]?.bg || "#888"}22`,
              border: `1px solid ${categoryColors[filter]?.bg || "#888"}44`,
              color: batchFixing === filter ? "#666" : categoryColors[filter]?.bg || "#888",
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 700,
              cursor: batchFixing ? "default" : "pointer",
            }}
          >
            {batchFixing === filter
              ? batchProgress
                ? `${batchProgress.done}/${batchProgress.total}${batchProgress.fixed != null ? ` (${batchProgress.fixed} fixed` + (batchProgress.skipped ? `, ${batchProgress.skipped} skipped` : "") + `)` : ""}...`
                : "Working..."
              : `${batchFixLabels[filter]} (${filteredIssues.length})`}
          </button>
          {batchFixing && (
            <button
              onClick={() => { batchStopRef.current = true; }}
              style={{
                padding: "8px 16px",
                background: "#ff6b6b",
                border: "none",
                color: "#fff",
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Stop
            </button>
          )}
          {filter === "overlap" && !batchFixing && (
            <span style={{ fontSize: 10, color: "#888" }}>
              Deletes large double-parsed bits that overlap 2+ smaller bits
            </span>
          )}
          {filter === "gap" && !batchFixing && onImportGapBits && (
            <>
              <span style={{ fontSize: 10, color: "#555" }}>or</span>
              <select
                value={gapGeminiModel}
                onChange={(e) => setGapGeminiModel(e.target.value)}
                className="dark-input"
                style={{ color: "var(--info)", fontSize: 11, padding: "5px 8px", fontWeight: 600 }}
              >
                <option value="thinking">Gemini Thinking</option>
                <option value="pro">Gemini Pro</option>
                <option value="flash">Gemini Flash</option>
                <option value="claude">Claude Sonnet</option>
              </select>
              <button
                onClick={() => {
                  if (batchFixing) return;
                  const provider = gapGeminiModel === "claude" ? "claude" : "gemini";
                  const model = gapGeminiModel === "claude" ? undefined : gapGeminiModel;
                  handleBatchFixGapsExternal(provider, model);
                }}
                style={{
                  padding: "8px 16px",
                  background: gapGeminiModel === "claude" ? "#c4946a22" : "#4285f422",
                  border: `1px solid ${gapGeminiModel === "claude" ? "#c4946a44" : "#4285f444"}`,
                  color: gapGeminiModel === "claude" ? "#c4946a" : "#4285f4",
                  borderRadius: 6, fontSize: 12, fontWeight: 700, cursor: "pointer",
                }}
              >
                Send to {gapGeminiModel === "claude" ? "Claude" : `Gemini ${gapGeminiModel.charAt(0).toUpperCase() + gapGeminiModel.slice(1)}`} ({filteredIssues.length})
              </button>
            </>
          )}
          {filter === "gap" && !batchFixing && !onImportGapBits && (
            <span style={{ fontSize: 10, color: "#888" }}>
              Re-parses each gap region with the LLM
            </span>
          )}
          {filter === "mismatch" && !batchFixing && (
            <span style={{ fontSize: 10, color: "#888" }}>
              Finds exact position of stored text in transcript (skips fuzzy matches)
            </span>
          )}
        </div>
      )}

      {/* Add new universal correction (transcription filter only) */}
      {filter === "transcription" && onUpdateUniversalCorrections && (
        <div style={{
          display: "flex", gap: 8, alignItems: "center", padding: "10px 14px",
          background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-md)", marginBottom: 12,
        }}>
          <span style={{ fontSize: 11, color: "#f783ac", fontWeight: 700, flexShrink: 0 }}>New:</span>
          <input
            type="text" value={newCorrFrom} onChange={(e) => setNewCorrFrom(e.target.value)}
            placeholder="Wrong word(s)" className="dark-input" style={{ flex: 1, padding: "5px 8px", color: "var(--danger)", fontSize: 12 }}
          />
          <span style={{ color: "var(--text-muted)", fontSize: 12 }}>&rarr;</span>
          <input
            type="text" value={newCorrTo} onChange={(e) => setNewCorrTo(e.target.value)}
            placeholder="Correct word(s)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && newCorrFrom.trim() && newCorrTo.trim()) {
                onUpdateUniversalCorrections([...universalCorrections, { from: newCorrFrom.trim(), to: newCorrTo.trim(), pattern: newCorrPattern }]);
                setNewCorrFrom(""); setNewCorrTo(""); setNewCorrPattern(false);
              }
            }}
            className="dark-input"
            style={{ flex: 1, padding: "5px 8px", color: "var(--success)", fontSize: 12 }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--text-secondary)", cursor: "pointer", flexShrink: 0 }}>
            <input type="checkbox" checked={newCorrPattern} onChange={(e) => setNewCorrPattern(e.target.checked)} style={{ accentColor: "#f783ac" }} />
            pattern
          </label>
          <button
            onClick={() => {
              if (!newCorrFrom.trim() || !newCorrTo.trim()) return;
              onUpdateUniversalCorrections([...universalCorrections, { from: newCorrFrom.trim(), to: newCorrTo.trim(), pattern: newCorrPattern }]);
              setNewCorrFrom(""); setNewCorrTo(""); setNewCorrPattern(false);
            }}
            disabled={!newCorrFrom.trim() || !newCorrTo.trim()}
            style={{
              padding: "5px 12px", background: newCorrFrom.trim() && newCorrTo.trim() ? "#f783ac22" : "none",
              border: "1px solid #f783ac44", color: newCorrFrom.trim() && newCorrTo.trim() ? "#f783ac" : "var(--text-muted)",
              borderRadius: 6, fontSize: 11, fontWeight: 600, cursor: newCorrFrom.trim() && newCorrTo.trim() ? "pointer" : "default",
            }}
          >
            Add Universal
          </button>
        </div>
      )}

      {/* Issues list */}
      {filteredIssues.length === 0 && filter !== "all" && (
        <div style={{ textAlign: "center", padding: 40, color: "var(--text-muted)", fontSize: 13 }}>
          No issues in this category
        </div>
      )}

      {filteredIssues.length === 0 && filter === "all" && (
        <div style={{ textAlign: "center", padding: 40, color: "var(--teal)", fontSize: 13 }}>
          All {validation.summary.total} bits pass validation checks.
        </div>
      )}

      {filteredIssues.map((issue, idx) => {
        const bit = topics.find((t) => t.id === issue.bitId);
        const category = getIssueCategory(issue);
        const catColor = categoryColors[category];
        const isExpanded = expandedIssue === idx;
        const canAutoFix = category === "mismatch" || category === "bounds";
        const transcript = bit
          ? transcriptMap[bit.sourceFile] || transcriptMap[bit.transcriptId]
          : issue.source ? transcriptMap[issue.source] : null;

        return (
          <div
            key={`${issue.bitId}-${idx}`}
            style={{
              background: "var(--bg-surface)",
              border: `1px solid ${isExpanded ? catColor.bg : "var(--border-subtle)"}`,
              borderRadius: "var(--radius-md)",
              marginBottom: 8,
              overflow: "hidden",
              transition: "all 0.15s",
            }}
          >
            {/* Issue header */}
            <div
              onClick={() => setExpandedIssue(isExpanded ? null : idx)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "12px 16px",
                cursor: "pointer",
              }}
            >
              <div style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: catColor.bg,
                flexShrink: 0,
              }} />

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: "var(--text-primary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}>
                  {issue.bitTitle || "Unknown bit"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 2 }}>
                  {issue.error}
                  {issue.severity && issue.severity !== Infinity && (
                    <span style={{ color: "var(--danger)", marginLeft: 6, fontWeight: 600 }}>
                      {issue.severity} chars
                    </span>
                  )}
                </div>
              </div>

              {issue.source && (
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    const tr = transcripts.find((t) => t.name === issue.source);
                    if (tr) onGoToMix(tr, issue.bitId, issue.type === "gap" ? { gapStart: issue.gapStart, gapEnd: issue.gapEnd } : null);
                  }}
                  style={{
                    padding: "3px 8px",
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "4px",
                    fontSize: 11,
                    color: "var(--info)",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                  title="View in mix"
                >
                  {issue.source}
                </div>
              )}

              <span style={{
                fontSize: 10,
                color: catColor.bg,
                background: `${catColor.bg}20`,
                padding: "2px 7px",
                borderRadius: "4px",
                fontWeight: 600,
                flexShrink: 0,
              }}>
                {catColor.label}
              </span>

              <span style={{ color: "var(--text-muted)", fontSize: 10 }}>
                {isExpanded ? "\u25B2" : "\u25BC"}
              </span>
            </div>

            {/* Expanded detail */}
            {isExpanded && (bit || category === "gap" || category === "join" || category === "transcription") && (
              <div style={{
                padding: "0 16px 16px",
                borderTop: "1px solid var(--border-subtle)",
              }}>
                {/* Bit info — only for non-gap issues */}
                {bit && (
                  <div style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 12,
                    marginTop: 12,
                    fontSize: 11,
                  }}>
                    <div>
                      <div style={{ color: "var(--text-muted)", marginBottom: 4 }}>Position</div>
                      <div style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}>
                        {bit.textPosition
                          ? `${bit.textPosition.startChar} - ${bit.textPosition.endChar} (${bit.textPosition.endChar - bit.textPosition.startChar} chars)`
                          : "No position data"}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--text-muted)", marginBottom: 4 }}>Source</div>
                      <div style={{ color: "var(--text-primary)" }}>{bit.sourceFile || "unknown"}</div>
                    </div>
                  </div>
                )}

                {/* Text comparison — mismatch only */}
                {category === "mismatch" && bit && bit.fullText && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 4 }}>Stored text (first 200 chars)</div>
                    <div style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      padding: "8px 12px",
                      borderRadius: "6px",
                      fontSize: 11,
                      color: "var(--text-secondary)",
                      lineHeight: 1.5,
                      fontFamily: "var(--font-mono)",
                      maxHeight: 80,
                      overflow: "hidden",
                    }}>
                      {bit.fullText.substring(0, 200)}{bit.fullText.length > 200 ? "..." : ""}
                    </div>
                  </div>
                )}
                {category === "mismatch" && bit && transcript && bit.textPosition && (
                  <div style={{ marginTop: 8 }}>
                    <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 4 }}>Text at position (first 200 chars)</div>
                    <div style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      padding: "8px 12px",
                      borderRadius: "6px",
                      fontSize: 11,
                      color: "var(--warning)",
                      lineHeight: 1.5,
                      fontFamily: "var(--font-mono)",
                      maxHeight: 80,
                      overflow: "hidden",
                    }}>
                      {transcript.text.replace(/\n/g, " ").substring(
                        bit.textPosition.startChar,
                        Math.min(bit.textPosition.endChar, bit.textPosition.startChar + 200)
                      )}
                      {(bit.textPosition.endChar - bit.textPosition.startChar) > 200 ? "..." : ""}
                    </div>
                  </div>
                )}

                {/* Overlap — show text of both overlapping bits */}
                {category === "overlap" && bit && (() => {
                  const otherBit = topics.find((t) => t.id === issue.overlappingBitId);
                  return (
                    <div style={{ marginTop: 12 }}>
                      <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 4 }}>
                        This bit: "{bit.title}" ({bit.textPosition ? `${bit.textPosition.startChar}-${bit.textPosition.endChar}` : "?"})
                      </div>
                      <div style={{
                        background: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                        padding: "8px 12px",
                        borderRadius: "6px",
                        fontSize: 11,
                        color: "var(--danger)",
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                        maxHeight: 120,
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}>
                        {bit.fullText ? bit.fullText.substring(0, 400) : "(no text)"}
                        {bit.fullText && bit.fullText.length > 400 ? "..." : ""}
                      </div>
                      {otherBit && (
                        <>
                          <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 4, marginTop: 8 }}>
                            Overlaps with: "{otherBit.title}" ({otherBit.textPosition ? `${otherBit.textPosition.startChar}-${otherBit.textPosition.endChar}` : "?"})
                          </div>
                          <div style={{
                            background: "var(--bg-input)",
                            border: "1px solid var(--border-subtle)",
                            padding: "8px 12px",
                            borderRadius: "6px",
                            fontSize: 11,
                            color: "var(--warning)",
                            lineHeight: 1.5,
                            fontFamily: "var(--font-mono)",
                            maxHeight: 120,
                            overflow: "auto",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}>
                            {otherBit.fullText ? otherBit.fullText.substring(0, 400) : "(no text)"}
                            {otherBit.fullText && otherBit.fullText.length > 400 ? "..." : ""}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                {/* Gap preview */}
                {category === "gap" && issue.gapPreview && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 4 }}>Gap text preview</div>
                    <div style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      padding: "8px 12px",
                      borderRadius: "6px",
                      fontSize: 11,
                      color: "var(--text-primary)",
                      lineHeight: 1.5,
                      fontFamily: "var(--font-mono)",
                      maxHeight: 240,
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}>
                      {issue.gapPreview}{issue.gapEnd - issue.gapStart > 600 ? "..." : ""}
                    </div>
                  </div>
                )}

                {/* Join suggestion detail */}
                {category === "join" && issue.joinBitIds && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ color: "var(--text-muted)", fontSize: 11, marginBottom: 6 }}>
                      Adjacent bits matching touchstone "{issue.touchstoneName}"
                    </div>
                    {issue.joinBitIds.map((jbId) => {
                      const jb = topics.find((t) => t.id === jbId);
                      if (!jb) return null;
                      return (
                        <div
                          key={jbId}
                          style={{
                            background: "var(--bg-input)",
                            border: "1px solid var(--border-subtle)",
                            padding: "6px 12px",
                            borderRadius: "6px",
                            marginBottom: 4,
                            fontSize: 11,
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <span style={{ color: "var(--teal)", fontWeight: 600, flexShrink: 0, fontFamily: "var(--font-mono)" }}>
                            {jb.textPosition ? `${jb.textPosition.startChar}-${jb.textPosition.endChar}` : "?"}
                          </span>
                          <span style={{ color: "var(--text-primary)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {jb.title}
                          </span>
                          <span
                            onClick={() => onSelectBit(jb)}
                            style={{ color: "var(--info)", cursor: "pointer", fontSize: 11, flexShrink: 0 }}
                          >
                            detail
                          </span>
                        </div>
                      );
                    })}
                    <div style={{ color: "var(--text-muted)", fontSize: 11, marginTop: 4 }}>
                      These bits are sequential in the transcript and all belong to the same touchstone.
                      Joining them will merge their text and titles into a single bit.
                    </div>
                  </div>
                )}

                {/* Transcription correction detail */}
                {category === "transcription" && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
                      <span style={{ fontSize: 11, color: "#ff8888", textDecoration: "line-through" }}>{issue.correctionFrom}</span>
                      <span style={{ fontSize: 11, color: "#555" }}>&rarr;</span>
                      <span style={{ fontSize: 11, color: "#51cf66" }}>{issue.correctionTo}</span>
                      {issue.isPattern && <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "#f783ac22", color: "#f783ac" }}>pattern</span>}
                    </div>
                    {issue.touchstoneNames && issue.touchstoneNames.length > 0 && (
                      <div style={{ fontSize: 10, color: "#888", marginBottom: 8 }}>
                        Used in: {issue.touchstoneNames.join(", ")}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 6 }}>
                      {!issue.isUniversal && onUpdateUniversalCorrections && (
                        <button
                          onClick={() => {
                            const updated = [...universalCorrections, { from: issue.correctionFrom, to: issue.correctionTo }];
                            onUpdateUniversalCorrections(updated);
                          }}
                          style={{
                            padding: "4px 10px", background: "#f783ac22", border: "1px solid #f783ac44",
                            color: "#f783ac", borderRadius: 4, fontSize: 10, fontWeight: 600, cursor: "pointer",
                          }}
                        >
                          Make Universal
                        </button>
                      )}
                      {issue.isUniversal && (
                        <span style={{ fontSize: 10, padding: "4px 10px", background: "#f783ac18", borderRadius: 4, color: "#f783ac", fontWeight: 600 }}>
                          Universal
                        </span>
                      )}
                      {issue.isUniversal && onUpdateUniversalCorrections && (
                        <button
                          onClick={() => {
                            const updated = universalCorrections.filter(c => !(c.from === issue.correctionFrom && c.to === issue.correctionTo));
                            onUpdateUniversalCorrections(updated);
                          }}
                          style={{
                            padding: "4px 10px", background: "#ff6b6b22", border: "1px solid #ff6b6b44",
                            color: "#ff6b6b", borderRadius: 4, fontSize: 10, fontWeight: 600, cursor: "pointer",
                          }}
                        >
                          Remove Universal
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Actions */}
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  {canAutoFix && (
                    <>
                      <button
                        onClick={() => handleAutoFix(issue)}
                        disabled={autoFixing === issue.bitId}
                        style={{
                          padding: "6px 12px",
                          background: "#4ecdc4",
                          border: "none",
                          color: "#000",
                          borderRadius: "4px",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                          opacity: autoFixing === issue.bitId ? 0.5 : 1,
                        }}
                      >
                        {autoFixing === issue.bitId ? "Fixing..." : "Auto-fix Position"}
                      </button>
                      {lastFixResult?.bitId === issue.bitId && (
                        <span style={{ fontSize: 10, color: lastFixResult.result === "fixed" ? "#4ecdc4" : "#ff6b6b" }}>
                          {lastFixResult.result === "fixed" ? `Fixed (${lastFixResult.method})` :
                           lastFixResult.result === "no_match" ? "Could not locate text in transcript" :
                           lastFixResult.result === "no_transcript" ? "Transcript not found (stale?)" :
                           lastFixResult.result === "no_bit" ? "Bit not found" : "Error"}
                        </span>
                      )}
                    </>
                  )}

                  {category === "gap" && onApproveGap && (
                    <button
                      onClick={() => onApproveGap(issue.gapKey)}
                      style={{
                        padding: "6px 12px",
                        background: "#51cf6622",
                        border: "1px solid #51cf6644",
                        color: "#51cf66",
                        borderRadius: "4px",
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Approve Gap
                    </button>
                  )}

                  {bit && (
                    <button
                      onClick={() => onSelectBit(bit)}
                      style={{
                        padding: "6px 12px",
                        background: "#1e1e30",
                        border: "1px solid #2a2a40",
                        color: "#ccc",
                        borderRadius: "4px",
                        fontSize: 11,
                        cursor: "pointer",
                      }}
                    >
                      View Detail
                    </button>
                  )}

                  {transcript && (
                    <button
                      onClick={() => onGoToMix(transcript, issue.bitId, issue.type === "gap" ? { gapStart: issue.gapStart, gapEnd: issue.gapEnd } : null)}
                      style={{
                        padding: "6px 12px",
                        background: "#1e1e30",
                        border: "1px solid #2a2a40",
                        color: "#74c0fc",
                        borderRadius: "4px",
                        fontSize: 11,
                        cursor: "pointer",
                      }}
                    >
                      View in Mix
                    </button>
                  )}

                  {category === "join" && issue.joinBitIds && (
                    <button
                      onClick={() => {
                        const tr = transcripts.find((t) => t.name === issue.source);
                        if (tr) onGoToMix(tr, issue.joinBitIds[0]);
                      }}
                      style={{
                        padding: "6px 12px",
                        background: "#4ecdc422",
                        border: "1px solid #4ecdc444",
                        color: "#4ecdc4",
                        borderRadius: "4px",
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      Join in Mix
                    </button>
                  )}

                  {category === "overlap" && issue.overlappingBitId && (
                    <button
                      onClick={() => {
                        const otherBit = topics.find((t) => t.id === issue.overlappingBitId);
                        if (otherBit) onSelectBit(otherBit);
                      }}
                      style={{
                        padding: "6px 12px",
                        background: "#1e1e30",
                        border: "1px solid #ff6b6b40",
                        color: "#ff6b6b",
                        borderRadius: "4px",
                        fontSize: 11,
                        cursor: "pointer",
                      }}
                    >
                      View Overlapping Bit
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

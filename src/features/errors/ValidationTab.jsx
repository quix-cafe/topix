import { useValidationTab } from "./useValidationTab";
import { GEMINI_VARIANTS, geminiVariantLabel } from "../../llm/geminiModels";
import "./ValidationTab.css";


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
      <div className="validation-tab-75fc08">
        No bits to validate. Parse some transcripts first.
      </div>
    );
  }

  return (
    <div>
      {/* Summary bar */}
      <div className="validation-tab-d2ca66">
        <div className="validation-tab-7f0901" style={{ color: filteredIssues.length === 0 ? "var(--teal)" : "var(--danger)" }}>
          {filteredIssues.length === 0 ? "\u2713" : "\u26A0"}
        </div>
        <div>
          <div className="validation-tab-bfd0a5" style={{ color: filteredIssues.length === 0 ? "var(--teal)" : "var(--danger)" }}>
            {filteredIssues.length === 0
              ? "All bits valid"
              : `${filteredIssues.length} issue${filteredIssues.length !== 1 ? "s" : ""} found`}
          </div>
          <div className="validation-tab-c5c618">
            {validation.summary.total} bits total across {transcripts.length} transcript{transcripts.length !== 1 ? "s" : ""}
          </div>
        </div>

        {/* Category counts */}
        <div className="validation-tab-705364">
          {Object.entries(categoryColors).map(([key, { bg, label }]) => {
            const count = categorized[key].length;
            if (count === 0) return null;
            return (
              <div className="validation-tab-4b7fe0"
                key={key}
                onClick={() => setFilter(filter === key ? "all" : key)}
                style={{ background: filter === key ? bg : `${bg}20`, color: filter === key ? "#000" : bg }}
              >
                {count} {label}
              </div>
            );
          })}
        </div>
      </div>

      {/* Batch fix button for filtered category */}
      {filter !== "all" && batchFixLabels[filter] && filteredIssues.length > 0 && (
        <div className="validation-tab-9911ba">
          <button className="validation-tab-a2df5d"
            onClick={() => {
              if (batchFixing) return;
              if (filter === "mismatch") handleBatchFixMismatch();
              else if (filter === "gap") handleBatchFixGaps();
              else if (filter === "join") handleBatchFixJoins();
              else if (filter === "overlap") handleBatchFixOverlaps();
            }}
            disabled={!!batchFixing}
            style={{ background: batchFixing === filter ? "#33333a" : `${categoryColors[filter]?.bg || "#888"}22`, border: `1px solid ${categoryColors[filter]?.bg || "#888"}44`, color: batchFixing === filter ? "#666" : categoryColors[filter]?.bg || "#888", borderRadius: 6, cursor: batchFixing ? "default" : "pointer" }}
          >
            {batchFixing === filter
              ? batchProgress
                ? `${batchProgress.done}/${batchProgress.total}${batchProgress.fixed != null ? ` (${batchProgress.fixed} fixed` + (batchProgress.skipped ? `, ${batchProgress.skipped} skipped` : "") + `)` : ""}...`
                : "Working..."
              : `${batchFixLabels[filter]} (${filteredIssues.length})`}
          </button>
          {batchFixing && (
            <button className="validation-tab-6d4bc1"
              onClick={() => { batchStopRef.current = true; }}
            >
              Stop
            </button>
          )}
          {filter === "overlap" && !batchFixing && (
            <span className="validation-tab-a842f3">
              Deletes large double-parsed bits that overlap 2+ smaller bits
            </span>
          )}
          {filter === "gap" && !batchFixing && onImportGapBits && (
            <>
              <span className="validation-tab-a47cd7">or</span>
              <select
                value={gapGeminiModel}
                onChange={(e) => setGapGeminiModel(e.target.value)}
                className="dark-input validation-tab-659aaf"
              >
                {GEMINI_VARIANTS.map((v) => (
                  <option key={v.id} value={v.id}>{v.menuLabel}</option>
                ))}
                <option value="claude">Claude Sonnet</option>
              </select>
              <button className="validation-tab-75348b"
                onClick={() => {
                  if (batchFixing) return;
                  const provider = gapGeminiModel === "claude" ? "claude" : "gemini";
                  const model = gapGeminiModel === "claude" ? undefined : gapGeminiModel;
                  handleBatchFixGapsExternal(provider, model);
                }}
                style={{ background: gapGeminiModel === "claude" ? "#c4946a22" : "#4285f422", border: `1px solid ${gapGeminiModel === "claude" ? "#c4946a44" : "#4285f444"}`, color: gapGeminiModel === "claude" ? "#c4946a" : "#4285f4", borderRadius: 6 }}
              >
                Send to {gapGeminiModel === "claude" ? "Claude" : geminiVariantLabel(gapGeminiModel)} ({filteredIssues.length})
              </button>
            </>
          )}
          {filter === "gap" && !batchFixing && !onImportGapBits && (
            <span className="validation-tab-a842f3">
              Re-parses each gap region with the LLM
            </span>
          )}
          {filter === "mismatch" && !batchFixing && (
            <span className="validation-tab-a842f3">
              Finds exact position of stored text in transcript (skips fuzzy matches)
            </span>
          )}
        </div>
      )}

      {/* Add new universal correction (transcription filter only) */}
      {filter === "transcription" && onUpdateUniversalCorrections && (
        <div className="validation-tab-fcffe3">
          <span className="validation-tab-4109c2">New:</span>
          <input
            type="text" value={newCorrFrom} onChange={(e) => setNewCorrFrom(e.target.value)}
            placeholder="Wrong word(s)" className="dark-input validation-tab-abdef0"
          />
          <span className="validation-tab-bfc60b">&rarr;</span>
          <input
            type="text" value={newCorrTo} onChange={(e) => setNewCorrTo(e.target.value)}
            placeholder="Correct word(s)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && newCorrFrom.trim() && newCorrTo.trim()) {
                onUpdateUniversalCorrections([...universalCorrections, { from: newCorrFrom.trim(), to: newCorrTo.trim(), pattern: newCorrPattern }]);
                setNewCorrFrom(""); setNewCorrTo(""); setNewCorrPattern(false);
              }
            }}
            className="dark-input validation-tab-9aad7b"
          />
          <label className="validation-tab-1e8f20">
            <input className="validation-tab-efdec7" type="checkbox" checked={newCorrPattern} onChange={(e) => setNewCorrPattern(e.target.checked)} />
            pattern
          </label>
          <button className="validation-tab-c48893"
            onClick={() => {
              if (!newCorrFrom.trim() || !newCorrTo.trim()) return;
              onUpdateUniversalCorrections([...universalCorrections, { from: newCorrFrom.trim(), to: newCorrTo.trim(), pattern: newCorrPattern }]);
              setNewCorrFrom(""); setNewCorrTo(""); setNewCorrPattern(false);
            }}
            disabled={!newCorrFrom.trim() || !newCorrTo.trim()}
            style={{ background: newCorrFrom.trim() && newCorrTo.trim() ? "#f783ac22" : "none", color: newCorrFrom.trim() && newCorrTo.trim() ? "#f783ac" : "var(--text-muted)", cursor: newCorrFrom.trim() && newCorrTo.trim() ? "pointer" : "default" }}
          >
            Add Universal
          </button>
        </div>
      )}

      {/* Issues list */}
      {filteredIssues.length === 0 && filter !== "all" && (
        <div className="validation-tab-04093c">
          No issues in this category
        </div>
      )}

      {filteredIssues.length === 0 && filter === "all" && (
        <div className="validation-tab-014711">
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
          <div className="validation-tab-df3208"
            key={`${issue.bitId}-${idx}`}
            style={{ border: `1px solid ${isExpanded ? catColor.bg : "var(--border-subtle)"}`, borderRadius: "var(--radius-md)" }}
          >
            {/* Issue header */}
            <div className="validation-tab-ff5d15"
              onClick={() => setExpandedIssue(isExpanded ? null : idx)}
            >
              <div className="validation-tab-5cd0cc" style={{ background: catColor.bg }} />

              <div className="validation-tab-15fa32">
                <div className="validation-tab-5fb469">
                  {issue.bitTitle || "Unknown bit"}
                </div>
                <div className="validation-tab-ec314d">
                  {issue.error}
                  {issue.severity && issue.severity !== Infinity && (
                    <span className="validation-tab-e5f57f">
                      {issue.severity} chars
                    </span>
                  )}
                </div>
              </div>

              {issue.source && (
                <div className="validation-tab-20aef6"
                  onClick={(e) => {
                    e.stopPropagation();
                    const tr = transcripts.find((t) => t.name === issue.source);
                    if (tr) onGoToMix(tr, issue.bitId, issue.type === "gap" ? { gapStart: issue.gapStart, gapEnd: issue.gapEnd } : null);
                  }}
                  title="View in mix"
                >
                  {issue.source}
                </div>
              )}

              <span className="validation-tab-943e83" style={{ color: catColor.bg, background: `${catColor.bg}20` }}>
                {catColor.label}
              </span>

              <span className="validation-tab-647426">
                {isExpanded ? "\u25B2" : "\u25BC"}
              </span>
            </div>

            {/* Expanded detail */}
            {isExpanded && (bit || category === "gap" || category === "join" || category === "transcription") && (
              <div className="validation-tab-19b21a">
                {/* Bit info — only for non-gap issues */}
                {bit && (
                  <div className="validation-tab-483d30">
                    <div>
                      <div className="validation-tab-c18a4f">Position</div>
                      <div className="validation-tab-2380e6">
                        {bit.textPosition
                          ? `${bit.textPosition.startChar} - ${bit.textPosition.endChar} (${bit.textPosition.endChar - bit.textPosition.startChar} chars)`
                          : "No position data"}
                      </div>
                    </div>
                    <div>
                      <div className="validation-tab-c18a4f">Source</div>
                      <div className="validation-tab-29dc4c">{bit.sourceFile || "unknown"}</div>
                    </div>
                  </div>
                )}

                {/* Text comparison — mismatch only */}
                {category === "mismatch" && bit && bit.fullText && (
                  <div className="validation-tab-9c9cee">
                    <div className="validation-tab-5fb06a">Stored text (first 200 chars)</div>
                    <div className="validation-tab-a511c5">
                      {bit.fullText.substring(0, 200)}{bit.fullText.length > 200 ? "..." : ""}
                    </div>
                  </div>
                )}
                {category === "mismatch" && bit && transcript && bit.textPosition && (
                  <div className="validation-tab-36ca0a">
                    <div className="validation-tab-5fb06a">Text at position (first 200 chars)</div>
                    <div className="validation-tab-46da02">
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
                    <div className="validation-tab-9c9cee">
                      <div className="validation-tab-5fb06a">
                        This bit: "{bit.title}" ({bit.textPosition ? `${bit.textPosition.startChar}-${bit.textPosition.endChar}` : "?"})
                      </div>
                      <div className="validation-tab-486d61">
                        {bit.fullText ? bit.fullText.substring(0, 400) : "(no text)"}
                        {bit.fullText && bit.fullText.length > 400 ? "..." : ""}
                      </div>
                      {otherBit && (
                        <>
                          <div className="validation-tab-9d8789">
                            Overlaps with: "{otherBit.title}" ({otherBit.textPosition ? `${otherBit.textPosition.startChar}-${otherBit.textPosition.endChar}` : "?"})
                          </div>
                          <div className="validation-tab-ea7b80">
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
                  <div className="validation-tab-9c9cee">
                    <div className="validation-tab-5fb06a">Gap text preview</div>
                    <div className="validation-tab-a7f7c6">
                      {issue.gapPreview}{issue.gapEnd - issue.gapStart > 600 ? "..." : ""}
                    </div>
                  </div>
                )}

                {/* Join suggestion detail */}
                {category === "join" && issue.joinBitIds && (
                  <div className="validation-tab-9c9cee">
                    <div className="validation-tab-c727a6">
                      Adjacent bits matching touchstone "{issue.touchstoneName}"
                    </div>
                    {issue.joinBitIds.map((jbId) => {
                      const jb = topics.find((t) => t.id === jbId);
                      if (!jb) return null;
                      return (
                        <div className="validation-tab-fbb4bf"
                          key={jbId}
                        >
                          <span className="validation-tab-a3e523">
                            {jb.textPosition ? `${jb.textPosition.startChar}-${jb.textPosition.endChar}` : "?"}
                          </span>
                          <span className="validation-tab-983c30">
                            {jb.title}
                          </span>
                          <span className="validation-tab-1bf50f"
                            onClick={() => onSelectBit(jb)}
                          >
                            detail
                          </span>
                        </div>
                      );
                    })}
                    <div className="validation-tab-e77a64">
                      These bits are sequential in the transcript and all belong to the same touchstone.
                      Joining them will merge their text and titles into a single bit.
                    </div>
                  </div>
                )}

                {/* Transcription correction detail */}
                {category === "transcription" && (
                  <div className="validation-tab-9c9cee">
                    <div className="validation-tab-019db4">
                      <span className="validation-tab-436d10">{issue.correctionFrom}</span>
                      <span className="validation-tab-7ad1bb">&rarr;</span>
                      <span className="validation-tab-d3ca58">{issue.correctionTo}</span>
                      {issue.isPattern && <span className="validation-tab-377bb3">pattern</span>}
                    </div>
                    {issue.touchstoneNames && issue.touchstoneNames.length > 0 && (
                      <div className="validation-tab-d75c49">
                        Used in: {issue.touchstoneNames.join(", ")}
                      </div>
                    )}
                    <div className="validation-tab-a60257">
                      {!issue.isUniversal && onUpdateUniversalCorrections && (
                        <button className="validation-tab-b7452e"
                          onClick={() => {
                            const updated = [...universalCorrections, { from: issue.correctionFrom, to: issue.correctionTo }];
                            onUpdateUniversalCorrections(updated);
                          }}
                        >
                          Make Universal
                        </button>
                      )}
                      {issue.isUniversal && (
                        <span className="validation-tab-6dd197">
                          Universal
                        </span>
                      )}
                      {issue.isUniversal && onUpdateUniversalCorrections && (
                        <button className="validation-tab-8f94d0"
                          onClick={() => {
                            const updated = universalCorrections.filter(c => !(c.from === issue.correctionFrom && c.to === issue.correctionTo));
                            onUpdateUniversalCorrections(updated);
                          }}
                        >
                          Remove Universal
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Actions */}
                <div className="validation-tab-3ef6f5">
                  {canAutoFix && (
                    <>
                      <button className="validation-tab-986d51"
                        onClick={() => handleAutoFix(issue)}
                        disabled={autoFixing === issue.bitId}
                        style={{ opacity: autoFixing === issue.bitId ? 0.5 : 1 }}
                      >
                        {autoFixing === issue.bitId ? "Fixing..." : "Auto-fix Position"}
                      </button>
                      {lastFixResult?.bitId === issue.bitId && (
                        <span className="validation-tab-cdc34a" style={{ color: lastFixResult.result === "fixed" ? "#4ecdc4" : "#ff6b6b" }}>
                          {lastFixResult.result === "fixed" ? `Fixed (${lastFixResult.method})` :
                           lastFixResult.result === "no_match" ? "Could not locate text in transcript" :
                           lastFixResult.result === "no_transcript" ? "Transcript not found (stale?)" :
                           lastFixResult.result === "no_bit" ? "Bit not found" : "Error"}
                        </span>
                      )}
                    </>
                  )}

                  {category === "gap" && onApproveGap && (
                    <button className="validation-tab-068f5c"
                      onClick={() => onApproveGap(issue.gapKey)}
                    >
                      Approve Gap
                    </button>
                  )}

                  {bit && (
                    <button className="validation-tab-7c9941"
                      onClick={() => onSelectBit(bit)}
                    >
                      View Detail
                    </button>
                  )}

                  {transcript && (
                    <button className="validation-tab-80628b"
                      onClick={() => onGoToMix(transcript, issue.bitId, issue.type === "gap" ? { gapStart: issue.gapStart, gapEnd: issue.gapEnd } : null)}
                    >
                      View in Mix
                    </button>
                  )}

                  {category === "join" && issue.joinBitIds && (
                    <button className="validation-tab-74d921"
                      onClick={() => {
                        const tr = transcripts.find((t) => t.name === issue.source);
                        if (tr) onGoToMix(tr, issue.joinBitIds[0]);
                      }}
                    >
                      Join in Mix
                    </button>
                  )}

                  {category === "overlap" && issue.overlappingBitId && (
                    <button className="validation-tab-a2ee9d"
                      onClick={() => {
                        const otherBit = topics.find((t) => t.id === issue.overlappingBitId);
                        if (otherBit) onSelectBit(otherBit);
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

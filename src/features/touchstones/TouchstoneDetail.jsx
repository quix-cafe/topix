import { TouchstonePicker } from "./TouchstonePicker";
import { TouchstoneIdealText } from "./TouchstoneIdealText";
import { KeywordBadge, StyledFilename, RELATIONSHIP_OPTIONS, COMMUNION_STATUS_CONFIG, pctColor } from "./touchstoneShared";
import { useTouchstoneDetail } from "./useTouchstoneDetail";
import { GEMINI_VARIANTS } from "../../llm/geminiModels";
import "./TouchstoneDetail.css";


export 
function TouchstoneDetail({ touchstone, bits, allTouchstones, onSelectBit, onBack, onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, mergeTargets, processing, autoOpenMerge, onConsumeAutoOpenMerge, autoOpenRelate, onConsumeAutoOpenRelate, onUpdateTouchstoneEdits, onCommuneTouchstone, onPruneTouchstone, onToggleCoreBit, onSynthesizeTouchstone, onSaintInstance, onRelateTouchstone, onUnrelateTouchstone, onNavigateToTouchstone, notes, onGoToNote, universalCorrections, selectedModel, onGenerateTags }) {
  const {
    addCorrection,
    addUserReason,
    applyCorrections,
    avgPct,
    buildAndCopyPrompt,
    confirmRename,
    copyFeedback,
    copyPromptOpen,
    corrections,
    correctionsOpen,
    editingTitle,
    expandedInstances,
    flowNeighborsOpen,
    handleAutoRename,
    handlePasteSubmit,
    instances,
    keywordDraft,
    llmResponse,
    matchedNotesOpen,
    mergeOpen,
    mergeResult,
    mergeSearch,
    newCorrFrom,
    newCorrTo,
    newReason,
    newTagInput,
    pasteResponseType,
    pasteText,
    rejectedReasons,
    rejectedReasonsOpen,
    relateOpen,
    relateSearch,
    removeCorrection,
    removeReason,
    renamePending,
    sendPromptType,
    sendToProvider,
    sendingTo,
    setCopyPromptOpen,
    setCorrectionsOpen,
    setEditingTitle,
    setFlowNeighborsOpen,
    setKeywordDraft,
    setLlmResponse,
    setMatchedNotesOpen,
    setMergeOpen,
    setMergeResult,
    setMergeSearch,
    setNewCorrFrom,
    setNewCorrTo,
    setNewReason,
    setNewTagInput,
    setPasteResponseType,
    setPasteText,
    setRejectedReasonsOpen,
    setRelateOpen,
    setRelateSearch,
    setRenamePending,
    setSendPromptType,
    setTitleDraft,
    titleDraft,
    toggleExpand,
    unRejectReason,
    userReasons,
  } = useTouchstoneDetail({ touchstone, bits, allTouchstones, onSelectBit, onBack, onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, mergeTargets, processing, autoOpenMerge, onConsumeAutoOpenMerge, autoOpenRelate, onConsumeAutoOpenRelate, onUpdateTouchstoneEdits, onCommuneTouchstone, onPruneTouchstone, onToggleCoreBit, onSynthesizeTouchstone, onSaintInstance, onRelateTouchstone, onUnrelateTouchstone, onNavigateToTouchstone, notes, onGoToNote, universalCorrections, selectedModel, onGenerateTags });

  return (
    <div>
      <button className="touchstone-detail-5f3eb6" onClick={onBack}>
        &larr; Back to Touchstones
      </button>

      <div className="touchstone-detail-b75fad">
        <div className="touchstone-detail-32b84c">
          {editingTitle ? (
            <div className="touchstone-detail-ff81aa">
              <input className="touchstone-detail-f7d726"
                type="text"
                value={keywordDraft}
                onChange={(e) => setKeywordDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && titleDraft.trim()) {
                    onUpdateTouchstoneEdits?.(touchstone.id, { name: titleDraft.trim(), keyword: keywordDraft.trim(), manualName: true });
                    setEditingTitle(false);
                  } else if (e.key === "Escape") setEditingTitle(false);
                }}
                placeholder="keyword"
              />
              <span className="touchstone-detail-f14e35">—</span>
              <input className="touchstone-detail-9a8f6a"
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && titleDraft.trim()) {
                    onUpdateTouchstoneEdits?.(touchstone.id, { name: titleDraft.trim(), keyword: keywordDraft.trim(), manualName: true });
                    setEditingTitle(false);
                  } else if (e.key === "Escape") setEditingTitle(false);
                }}
                autoFocus
                placeholder="title"
              />
              <button className="touchstone-detail-3cebb3" onClick={() => {
                if (titleDraft.trim()) {
                  onUpdateTouchstoneEdits?.(touchstone.id, { name: titleDraft.trim(), keyword: keywordDraft.trim(), manualName: true });
                  setEditingTitle(false);
                }
              }}>Save</button>
              <button className="touchstone-detail-b5e8c0" onClick={() => setEditingTitle(false)}>Cancel</button>
            </div>
          ) : (
            <h2 className="touchstone-detail-25419f"
              onClick={() => {
                setKeywordDraft(touchstone.keyword || "");
                setTitleDraft(touchstone.name || "");
                setEditingTitle(true);
              }}
              title="Click to edit title"
            >
              <KeywordBadge keyword={touchstone.keyword} />
              <span>{touchstone.name}</span>
              {touchstone.manualName && <span className="touchstone-detail-cf4b25">edited</span>}
            </h2>
          )}
          <span className="touchstone-detail-8014c7" style={{ background: pctColor(avgPct) }}>{avgPct}%</span>
          <span className="touchstone-detail-fa452a" style={{ color: touchstone.category === "confirmed" ? "#51cf66" : touchstone.category === "rejected" ? "#666" : "#ffa94d" }}>
            {touchstone.category === "confirmed" ? "Confirmed" : touchstone.category === "rejected" ? "Rejected" : "Possible"}
          </span>
          {renamePending?.loading && <span className="touchstone-detail-7ad1bb">generating...</span>}
        </div>

        {/* Tags */}
        <div className="touchstone-detail-2df4ab">
          {(touchstone.themeTags || []).map(tag => (
            <span className="touchstone-detail-ca9050" key={tag}>
              {tag}
              <button className="touchstone-detail-c58955" onClick={() => {
                const newTags = (touchstone.themeTags || []).filter(t => t !== tag);
                onUpdateTouchstoneEdits?.(touchstone.id, { themeTags: newTags });
              }}>x</button>
            </span>
          ))}
          <input className="touchstone-detail-fdbdb6"
            type="text"
            value={newTagInput}
            onChange={(e) => setNewTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newTagInput.trim()) {
                const tag = newTagInput.trim().toLowerCase();
                if (!(touchstone.themeTags || []).includes(tag)) {
                  onUpdateTouchstoneEdits?.(touchstone.id, { themeTags: [...(touchstone.themeTags || []), tag] });
                }
                setNewTagInput("");
              }
            }}
            placeholder="+ add tag"
          />
          {onGenerateTags && (
            <button className="touchstone-detail-ff3d46" onClick={() => onGenerateTags(touchstone.id)} disabled={processing}
              title="Auto-generate tags using local Ollama (qwen3.5:9b)"
              style={{ color: processing ? "#555" : "#4ecdc4", cursor: processing ? "default" : "pointer" }}>
              AI Tag
            </button>
          )}
        </div>

        {/* Action buttons — grouped by category */}
        <div className="touchstone-detail-26f1bc">
          {/* — State changes — */}
          {onConfirmTouchstone && (
            <button className="touchstone-detail-4f9abc" onClick={() => onConfirmTouchstone(touchstone.id)}>
              Confirm
            </button>
          )}
          {onRestoreTouchstone && (
            <button className="touchstone-detail-c71073" onClick={() => onRestoreTouchstone(touchstone.id)}>
              Restore
            </button>
          )}
          {onRemoveTouchstone && (
            <button className="touchstone-detail-1baa6c" onClick={() => onRemoveTouchstone(touchstone.id)}>
              Reject
            </button>
          )}

          <span className="touchstone-detail-e2f2b7" />

          {/* — Naming & organization — */}
          {onGenerateTitle && !renamePending && !editingTitle && (
            <button className="touchstone-detail-a9e7bb" onClick={handleAutoRename}>
              {touchstone.manualName ? "AI Rename" : "Rename"}
            </button>
          )}
          {onMergeTouchstone && mergeTargets && mergeTargets.length > 0 && (
            <button className="touchstone-detail-6e7171" onClick={() => { setMergeOpen(!mergeOpen); setMergeSearch(""); setMergeResult(null); }}
              style={{ background: mergeOpen ? "#c4b5fd22" : "none" }}>
              {mergeOpen ? "Cancel merge" : "Merge into..."}
            </button>
          )}
          {onRelateTouchstone && (
            <button className="touchstone-detail-e1dbbd" onClick={() => { setRelateOpen(!relateOpen); setRelateSearch(""); }}
              style={{ background: relateOpen ? "#e599f722" : "none" }}>
              {relateOpen ? "Cancel relate" : "Relate..."}
            </button>
          )}

          <span className="touchstone-detail-e2f2b7" />

          {/* — LLM ops — */}
          {onPruneTouchstone && touchstone.bitIds.length > 2 && (
            <button className="touchstone-detail-6c7f44" onClick={() => onPruneTouchstone(touchstone.id)} disabled={processing}
              title="Ask the LLM to audit all bits in this touchstone and remove any that don't actually match this joke"
              style={{ background: processing ? "none" : "#ff6b6b11", color: processing ? "#555" : "#ff6b6b", cursor: processing ? "default" : "pointer" }}>
              Prune Bad Fits
            </button>
          )}
          {onCommuneTouchstone && (
            <button className="touchstone-detail-908e10" onClick={() => onCommuneTouchstone(touchstone.id)} disabled={processing}
              title="LLM-grade every bit in this touchstone (Sainted / Blessed / Purgatory / Damned) against the core premise"
              style={{ background: processing ? "none" : "#c4b5fd11", color: processing ? "#555" : "#c4b5fd", cursor: processing ? "default" : "pointer" }}>
              Score Bit Fits
            </button>
          )}
          {onSynthesizeTouchstone && (
            <button className="touchstone-detail-57f237" onClick={() => onSynthesizeTouchstone(touchstone.id)} disabled={processing || touchstone.manualIdealText}
              title={touchstone.manualIdealText ? "Ideal text is manually edited — unlock it first" : "Synthesize all performances of this touchstone into one polished 'ideal' version of the joke"}
              style={{ background: processing || touchstone.manualIdealText ? "none" : "#74c0fc11", color: processing || touchstone.manualIdealText ? "#555" : "#74c0fc", cursor: processing || touchstone.manualIdealText ? "default" : "pointer" }}>
              {touchstone.manualIdealText ? "Synthesize (locked)" : touchstone.idealText ? "Re-synthesize Ideal" : "Synthesize Ideal"}
            </button>
          )}

          <span className="touchstone-detail-e2f2b7" />

          {/* — Clipboard & external — */}
          <div className="touchstone-detail-50666a">
            <button className="touchstone-detail-8011b8" onClick={() => { setCopyPromptOpen(!copyPromptOpen); setSendPromptType(null); setPasteResponseType(null); }}
              style={{ background: copyFeedback ? "#51cf6611" : "#c4b5fd11", border: `1px solid ${copyFeedback ? "#51cf6633" : "#c4b5fd33"}`, color: copyFeedback ? "#51cf66" : "#c4b5fd", borderRadius: 4 }}>
              {copyFeedback ? "Copied!" : "Copy Prompt"}
            </button>
            {copyPromptOpen && (
              <div className="touchstone-detail-ddfa51">
                <button className="touchstone-detail-ee7419" onClick={() => buildAndCopyPrompt("synthesize")}
                  onMouseEnter={(e) => e.target.style.background = "#74c0fc11"} onMouseLeave={(e) => e.target.style.background = "none"}>
                  Synthesize
                </button>
                <button className="touchstone-detail-44346a" onClick={() => buildAndCopyPrompt("commune")}
                  onMouseEnter={(e) => e.target.style.background = "#c4b5fd11"} onMouseLeave={(e) => e.target.style.background = "none"}>
                  Commune
                </button>
                <button className="touchstone-detail-a1b8ae" onClick={() => buildAndCopyPrompt("why_matched")} disabled={instances.length < 2} style={{ color: instances.length < 2 ? "#555" : "#ffa94d", cursor: instances.length < 2 ? "default" : "pointer" }}
                  onMouseEnter={(e) => { if (instances.length >= 2) e.target.style.background = "#ffa94d11"; }} onMouseLeave={(e) => e.target.style.background = "none"}>
                  Why Matched
                </button>
              </div>
            )}
          </div>
          {/* Paste Response */}
          <div className="touchstone-detail-50666a">
            <button className="touchstone-detail-8011b8" onClick={() => { setPasteResponseType(pasteResponseType ? null : "pick"); setCopyPromptOpen(false); setSendPromptType(null); }}
              style={{ background: pasteResponseType ? "#51cf6611" : "#c4b5fd11", border: `1px solid ${pasteResponseType ? "#51cf6633" : "#c4b5fd33"}`, color: pasteResponseType ? "#51cf66" : "#c4b5fd", borderRadius: 4 }}>
              Paste Response
            </button>
            {pasteResponseType === "pick" && (
              <div className="touchstone-detail-ddfa51">
                <div className="touchstone-detail-2bf2ef">Parse response as:</div>
                {["synthesize", "commune", ...(instances.length >= 2 ? ["why_matched"] : [])].map((type) => (
                  <button className="touchstone-detail-cf35ee" key={type} onClick={() => { setPasteResponseType(type); setPasteText(""); }}
                    style={{ color: type === "synthesize" ? "#74c0fc" : type === "commune" ? "#c4b5fd" : "#ffa94d" }}
                    onMouseEnter={(e) => e.target.style.background = "#ffffff08"} onMouseLeave={(e) => e.target.style.background = "none"}>
                    {type === "why_matched" ? "Why Matched" : type.charAt(0).toUpperCase() + type.slice(1)}
                  </button>
                ))}
              </div>
            )}
            {pasteResponseType && pasteResponseType !== "pick" && (
              <div className="touchstone-detail-285e12">
                <div className="touchstone-detail-2cfc6e">
                  Paste <span className="touchstone-detail-5c05f4" style={{ color: pasteResponseType === "synthesize" ? "#74c0fc" : pasteResponseType === "commune" ? "#c4b5fd" : "#ffa94d" }}>
                    {pasteResponseType === "why_matched" ? "Why Matched" : pasteResponseType.charAt(0).toUpperCase() + pasteResponseType.slice(1)}
                  </span> JSON response:
                </div>
                <textarea className="touchstone-detail-9ab7d2"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder='{"idealText": "...", "notes": "..."}'
                />
                <div className="touchstone-detail-0e6aa1">
                  <button className="touchstone-detail-1a3486" onClick={() => { setPasteResponseType("pick"); setPasteText(""); }}>
                    Back
                  </button>
                  <button className="touchstone-detail-096376" onClick={handlePasteSubmit} disabled={!pasteText.trim()}
                    style={{ background: pasteText.trim() ? "#51cf6622" : "none", border: `1px solid ${pasteText.trim() ? "#51cf6644" : "#333"}`, color: pasteText.trim() ? "#51cf66" : "#555", borderRadius: 4, cursor: pasteText.trim() ? "pointer" : "default" }}>
                    Parse
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Send to... with model selection */}
          <div className="touchstone-detail-50666a">
            <button className="touchstone-detail-8bf18e" onClick={() => { setSendPromptType(sendPromptType ? null : "pick"); setCopyPromptOpen(false); setPasteResponseType(null); }}
              disabled={!!sendingTo}
              style={{ background: sendingTo ? "#ffa94d11" : "none", color: sendingTo ? "#ffa94d" : "#aaa", cursor: sendingTo ? "wait" : "pointer" }}>
              {sendingTo ? `Sending to ${sendingTo}...` : "Send to..."}
            </button>
            {sendPromptType === "pick" && (
              <div className="touchstone-detail-27ea40">
                <div className="touchstone-detail-2bf2ef">Choose prompt, then provider</div>
                {["synthesize", "commune", ...(instances.length >= 2 ? ["why_matched"] : [])].map((type) => (
                  <button className="touchstone-detail-cf35ee" key={type} onClick={() => setSendPromptType(type)}
                    style={{ color: type === "synthesize" ? "#74c0fc" : type === "commune" ? "#c4b5fd" : "#ffa94d" }}
                    onMouseEnter={(e) => e.target.style.background = "#ffffff08"} onMouseLeave={(e) => e.target.style.background = "none"}>
                    {type === "why_matched" ? "Why Matched" : type.charAt(0).toUpperCase() + type.slice(1)}
                  </button>
                ))}
              </div>
            )}
            {sendPromptType && sendPromptType !== "pick" && (
              <div className="touchstone-detail-27ea40">
                <div className="touchstone-detail-2bf2ef">
                  Send "{sendPromptType}" to:
                </div>
                {[
                  { id: "gemini", label: "Gemini", color: "#4285f4", variants: GEMINI_VARIANTS.map((v) => ({ id: `gemini-${v.id}`, label: v.label })) },
                  { id: "claude", label: "Claude Sonnet", color: "#c4946a" },
                  { id: "ollama-high", label: "Ollama (high-end)", color: "#51cf66" },
                ].map((provider) => provider.variants ? (
                  <div key={provider.id}>
                    <div className="touchstone-detail-cc37aa" style={{ color: provider.color }}>{provider.label}</div>
                    {provider.variants.map((v) => (
                      <button className="touchstone-detail-a0c6ce" key={v.id} onClick={() => sendToProvider(v.id, sendPromptType)}
                        style={{ color: provider.color }}
                        onMouseEnter={(e) => e.target.style.background = provider.color + "11"} onMouseLeave={(e) => e.target.style.background = "none"}>
                        {v.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <button className="touchstone-detail-cf35ee" key={provider.id} onClick={() => sendToProvider(provider.id, sendPromptType)}
                    style={{ color: provider.color }}
                    onMouseEnter={(e) => e.target.style.background = provider.color + "11"} onMouseLeave={(e) => e.target.style.background = "none"}>
                    {provider.label}
                  </button>
                ))}
                <button className="touchstone-detail-2b3df3" onClick={() => setSendPromptType("pick")}
                  onMouseEnter={(e) => e.target.style.background = "#ffffff08"} onMouseLeave={(e) => e.target.style.background = "none"}>
                  Back
                </button>
              </div>
            )}
          </div>
        </div>

        {/* LLM Response panel */}
        {llmResponse && (
          <div className="touchstone-detail-949596" style={{ borderRadius: 8, border: `1px solid ${llmResponse.parsed ? "#51cf6644" : "#333"}` }}>
            <div className="touchstone-detail-8d7976">
              <span className="touchstone-detail-d2adc0">
                Response from <span style={{ color: llmResponse.provider === "gemini" ? "#4285f4" : llmResponse.provider === "claude" ? "#c4946a" : "#51cf66" }}>{llmResponse.provider}</span>
                <span className="touchstone-detail-f14e35"> ({llmResponse.type})</span>
                {llmResponse.parsed && <span className="touchstone-detail-7115db">parsed</span>}
              </span>
              <div className="touchstone-detail-a60257">
                {llmResponse.type === "synthesize" && llmResponse.parsed && (
                  <button className="touchstone-detail-1913e1" onClick={() => {
                    // Use this synthesis as the active ideal text
                    const versions = touchstone.idealTextVersions || [];
                    const latest = versions[versions.length - 1];
                    if (latest) {
                      onUpdateTouchstoneEdits?.(touchstone.id, { idealText: latest.idealText, idealTextNotes: latest.notes || "", manualIdealText: false });
                    }
                  }}>
                    Use as ideal text
                  </button>
                )}
                <button className="touchstone-detail-829661" onClick={async () => {
                  try { await navigator.clipboard.writeText(llmResponse.text); } catch {}
                }}>
                  Copy
                </button>
                <button className="touchstone-detail-9951e7" onClick={() => setLlmResponse(null)}>
                  Close
                </button>
              </div>
            </div>
            <div className="touchstone-detail-01aeb9">
              {llmResponse.text}
            </div>
          </div>
        )}

        {/* Merge picker */}
        {mergeOpen && (
          <TouchstonePicker
            accentColor="#c4b5fd"
            header="Merge this touchstone's bits into an existing one. The LLM will verify each bit belongs."
            targets={mergeTargets.filter((t) => t.id !== touchstone.id)}
            search={mergeSearch}
            setSearch={setMergeSearch}
            disabled={processing}
            result={mergeResult}
            onSelect={async (target) => {
              if (!window.confirm(`Merge "${touchstone.name}" into "${target.name}"? The LLM will verify each bit.`)) return;
              setMergeOpen(false);
              try {
                const result = await onMergeTouchstone(touchstone.id, target.id);
                setMergeResult(result);
                if (result && (result.accepted > 0 || result.alreadyMerged)) onBack();
              } catch (err) {
                console.error("[MergePicker] Error:", err);
              }
            }}
          />
        )}

        {/* Relate picker */}
        {relateOpen && onRelateTouchstone && (
          <TouchstonePicker
            accentColor="#e599f7"
            header="Link a touchstone that often appears adjacent in setlists / performance flows."
            targets={allTouchstones.filter((t) => t.id !== touchstone.id && !(touchstone.relatedTouchstoneIds || []).includes(t.id) && t.category !== "rejected")}
            search={relateSearch}
            setSearch={setRelateSearch}
            onSelect={(target) => {
              onRelateTouchstone(touchstone.id, target.id);
              setRelateOpen(false);
            }}
          />
        )}

        {renamePending && !renamePending.loading && renamePending.suggested != null && (
          <div className="touchstone-detail-33baa7">
            <input className="touchstone-detail-fbd695" type="text" value={renamePending.suggested} onChange={(e) => setRenamePending((p) => ({ ...p, suggested: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") confirmRename(); else if (e.key === "Escape") setRenamePending(null); }} autoFocus />
            <button className="touchstone-detail-cec28f" onClick={confirmRename}>OK</button>
            <button className="touchstone-detail-fff8cc" onClick={() => setRenamePending(null)}>Cancel</button>
          </div>
        )}

      </div>

      <TouchstoneIdealText touchstone={touchstone} onUpdateTouchstoneEdits={onUpdateTouchstoneEdits} />

      {/* Word Corrections */}
      {onUpdateTouchstoneEdits && (
        <div className="card touchstone-detail-4ecc56">
          <div className="touchstone-detail-8d7976">
            <div className="touchstone-detail-19f36a">
              Word Corrections {corrections.length > 0 && `(${corrections.length})`}
            </div>
            <button className="touchstone-detail-c599a0"
              onClick={() => setCorrectionsOpen(!correctionsOpen)}
              style={{ color: correctionsOpen ? "#4ecdc4" : "#888" }}
            >
              {correctionsOpen ? "Hide" : corrections.length > 0 ? "Edit" : "Add"}
            </button>
          </div>
          {corrections.length > 0 && !correctionsOpen && (
            <div className="touchstone-detail-1a1daa">
              {corrections.map((c, i) => (
                <span className="touchstone-detail-312d9b" key={i}>
                  {c.from} &rarr; {c.to}
                </span>
              ))}
            </div>
          )}
          {correctionsOpen && (
            <div>
              {corrections.map((c, i) => (
                <div className="touchstone-detail-4ff531" key={i}>
                  <span className="touchstone-detail-ffc81f">{c.from}</span>
                  <span className="touchstone-detail-f14e35">&rarr;</span>
                  <span className="touchstone-detail-9a92f8">{c.to}</span>
                  <button className="touchstone-detail-8de2c9"
                    onClick={() => removeCorrection(i)}
                  >
                    &times;
                  </button>
                </div>
              ))}
              <div className="touchstone-detail-86f2e3">
                <input className="touchstone-detail-c70e58"
                  type="text"
                  value={newCorrFrom}
                  onChange={(e) => setNewCorrFrom(e.target.value)}
                  placeholder="Wrong word"
                />
                <span className="touchstone-detail-33ea33">&rarr;</span>
                <input className="touchstone-detail-d82fb6"
                  type="text"
                  value={newCorrTo}
                  onChange={(e) => setNewCorrTo(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") addCorrection(); }}
                  placeholder="Correct word"
                />
                <button className="touchstone-detail-5fb871"
                  onClick={addCorrection}
                  disabled={!newCorrFrom.trim() || !newCorrTo.trim()}
                  style={{ background: newCorrFrom.trim() && newCorrTo.trim() ? "#4ecdc422" : "none", color: newCorrFrom.trim() && newCorrTo.trim() ? "#4ecdc4" : "#555", cursor: newCorrFrom.trim() && newCorrTo.trim() ? "pointer" : "default" }}
                >
                  Add
                </button>
              </div>
              <div className="touchstone-detail-5495de">
                Corrections are applied when sending text to the LLM and when displaying instance text.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Match details & reasoning */}
      <div className="card touchstone-detail-4ecc56">
          {(() => {
            const liveSameBit = instances.filter((i) => i.relationship === "same_bit").length;
            const liveEvolved = instances.filter((i) => i.relationship === "evolved").length;
            const liveRelated = instances.filter((i) => i.relationship === "related").length;
            const liveCallback = instances.filter((i) => i.relationship === "callback").length;
            const hasDetails = liveSameBit > 0 || liveEvolved > 0 || liveRelated > 0 || liveCallback > 0;
            if (!hasDetails) return null;
            return (
              <>
                <div className="touchstone-detail-ddae00">Match Details</div>
                <div className="touchstone-detail-333920">
                  {liveSameBit > 0 && <div>{liveSameBit} same-bit match{liveSameBit > 1 ? "es" : ""}</div>}
                  {liveEvolved > 0 && <div>{liveEvolved} evolved version{liveEvolved > 1 ? "s" : ""}</div>}
                  {liveRelated > 0 && <div>{liveRelated} related match{liveRelated > 1 ? "es" : ""}</div>}
                  {liveCallback > 0 && <div>{liveCallback} callback{liveCallback > 1 ? "s" : ""}</div>}
                </div>
              </>
            );
          })()}
          <div style={{ marginTop: instances.length > 0 ? 10 : 0, borderTop: instances.length > 0 ? "1px solid #1a1a2a" : "none", paddingTop: instances.length > 0 ? 8 : 0 }}>
            <div className="touchstone-detail-c7e44a">
              <span className="touchstone-detail-a842f3">Why matched:</span>
              <div className="touchstone-detail-d2f87c">
                {onRefreshReasons && instances.length >= 2 && (
                  <button className="touchstone-detail-d3c1a5"
                    onClick={() => onRefreshReasons(touchstone.id)}
                    disabled={processing}
                    style={{ color: processing ? "#555" : "#c4b5fd", cursor: processing ? "default" : "pointer" }}
                  >
                    Refresh
                  </button>
                )}
              </div>
            </div>
            {(() => {
              const llmReasons = (touchstone.matchInfo?.reasons || []).filter((r) => !userReasons.includes(r));
              const llmSlots = Math.max(0, 6 - userReasons.length);
              const displayLlm = llmReasons.slice(0, llmSlots);
              return (
                <>
                  {userReasons.map((reason, idx) => (
                    <div className="touchstone-detail-9155df" key={`u-${idx}`}>
                      <div className="touchstone-detail-c3f49d">
                        <span className="touchstone-detail-a84488">USER</span>
                        {reason}
                      </div>
                      {onUpdateTouchstoneEdits && (
                        <button className="touchstone-detail-229685"
                          onClick={() => removeReason(reason, -1)}
                          title="Remove your reason"
                        >
                          &times;
                        </button>
                      )}
                    </div>
                  ))}
                  {displayLlm.map((reason, idx) => (
                    <div className="touchstone-detail-9155df" key={`l-${idx}`}>
                      <div className="touchstone-detail-5ab6bd">
                        {reason}
                      </div>
                      {onUpdateTouchstoneEdits && (
                        <button className="touchstone-detail-229685"
                          onClick={() => removeReason(reason, idx)}
                          title="Remove this reason (won't come back on refresh)"
                        >
                          &times;
                        </button>
                      )}
                    </div>
                  ))}
                </>
              );
            })()}
            {/* Add reason */}
            {onUpdateTouchstoneEdits && (
              <div className="touchstone-detail-86f2e3">
                <input className="touchstone-detail-ecba24"
                  type="text"
                  value={newReason}
                  onChange={(e) => setNewReason(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") addUserReason(); }}
                  placeholder="Add your own matching rationale..."
                />
                <button className="touchstone-detail-32b528"
                  onClick={addUserReason}
                  disabled={!newReason.trim()}
                  style={{ background: newReason.trim() ? "#ffa94d22" : "none", color: newReason.trim() ? "#ffa94d" : "#555", cursor: newReason.trim() ? "pointer" : "default" }}
                >
                  Add
                </button>
              </div>
            )}
            {/* Show rejected reasons so user can un-reject — collapsed by default */}
            {rejectedReasons.length > 0 && (
              <div className="touchstone-detail-36ca0a">
                <div className="touchstone-detail-19825c"
                  onClick={() => setRejectedReasonsOpen(!rejectedReasonsOpen)}
                >
                  <span>{rejectedReasonsOpen ? "▾" : "▸"}</span>
                  Rejected reasons ({rejectedReasons.length})
                </div>
                {rejectedReasonsOpen && rejectedReasons.map((reason, idx) => (
                  <div className="touchstone-detail-8e1ce1" key={idx}>
                    <div className="touchstone-detail-0db475">{reason}</div>
                    <button className="touchstone-detail-dd9514"
                      onClick={() => unRejectReason(reason)}
                      title="Allow this reason to be regenerated"
                    >
                      undo
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

      {/* Flow Neighbors (collapsed) */}
      {(() => {
        const relatedIds = touchstone.relatedTouchstoneIds || [];
        if (relatedIds.length === 0) return null;
        const relatedTs = relatedIds.map(id => allTouchstones.find(t => t.id === id)).filter(Boolean);
        if (relatedTs.length === 0) return null;
        return (
          <div className="card touchstone-detail-4ecc56">
            <div className="touchstone-detail-1fbf2f"
              onClick={() => setFlowNeighborsOpen(!flowNeighborsOpen)}
            >
              <div className="touchstone-detail-aa5b7b">
                Flow Neighbors ({relatedTs.length})
              </div>
              <span className="touchstone-detail-a8d81f">{flowNeighborsOpen ? "▾" : "▸"}</span>
            </div>
            {flowNeighborsOpen && (
              <div className="touchstone-detail-36ca0a">
                {relatedTs.map(rt => (
                  <div className="touchstone-detail-9a3cde"
                    key={rt.id}
                    onClick={() => onNavigateToTouchstone?.(rt.id)}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = "#e599f7"; }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = "#1a1a2a"; }}
                  >
                    <span className="touchstone-detail-3c5577">
                      <KeywordBadge keyword={rt.keyword} />
                      {rt.name}
                    </span>
                    <span className="touchstone-detail-db3f98" style={{ background: rt.category === "confirmed" ? "#51cf6618" : "#ffa94d18", color: rt.category === "confirmed" ? "#51cf66" : "#ffa94d" }}>
                      {rt.category}
                    </span>
                    {onUnrelateTouchstone && (
                      <button className="touchstone-detail-ca24d7"
                        onClick={(e) => { e.stopPropagation(); onUnrelateTouchstone(touchstone.id, rt.id); }}
                        title="Unlink flow neighbor"
                      >
                        &times;
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Matched notes (collapsed) */}
      {(() => {
        const matchedNotes = (notes || []).filter(n => n.matchedTouchstoneId === touchstone.id);
        if (matchedNotes.length === 0) return null;
        return (
          <div className="card touchstone-detail-4ecc56">
            <div className="touchstone-detail-1fbf2f"
              onClick={() => setMatchedNotesOpen(!matchedNotesOpen)}
            >
              <div className="touchstone-detail-19f36a">
                Notes ({matchedNotes.length})
              </div>
              <span className="touchstone-detail-a8d81f">{matchedNotesOpen ? "▾" : "▸"}</span>
            </div>
            {matchedNotesOpen && matchedNotes.map(note => (
              <div className="touchstone-detail-34521e"
                key={note.id}
                onClick={() => onGoToNote?.(note)}
                style={{ cursor: onGoToNote ? "pointer" : "default" }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = "#da77f2"; }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = "#1a1a2a"; }}
              >
                <div className="touchstone-detail-c779fa">
                  <span className="touchstone-detail-fe9786">
                    {note.title || "Untitled"}
                  </span>
                  {(note.tags || []).length > 0 && (
                    <span className="touchstone-detail-65fbed">
                      {note.tags[0]}
                    </span>
                  )}
                  <span className="touchstone-detail-2e3b80">
                    {note.source}
                  </span>
                  {note.matchScore != null && (
                    <span className="touchstone-detail-d966af">
                      {Math.round(note.matchScore * 100)}%
                    </span>
                  )}
                </div>
                {note.text && (
                  <div className="touchstone-detail-71bbbf">
                    {note.text}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })()}

      {/* Instances */}
      <div className="touchstone-detail-045aac">
        <div className="touchstone-detail-ddae00">
          Instances ({instances.length})
        </div>

        {[...instances].sort((a, b) => {
          const aCore = (touchstone.coreBitIds || []).includes(a.bitId) ? 1 : 0;
          const bCore = (touchstone.coreBitIds || []).includes(b.bitId) ? 1 : 0;
          return bCore - aCore;
        }).map((instance) => {
          const bit = bits.find((b) => b.id === instance.bitId);
          if (!bit) return null;
          const isExpanded = expandedInstances.has(instance.bitId);
          const isCore = (touchstone.coreBitIds || []).includes(instance.bitId);

          const relColor = { same_bit: "#51cf66", evolved: "#ffa94d", related: "#4ecdc4", callback: "#cc5de8", "tag-on": "#74c0fc" }[instance.relationship] || "#888";

          return (
            <div key={instance.bitId} className="card touchstone-detail-ae8966" style={{ borderLeft: isCore ? "3px solid #ffd43b" : "3px solid transparent" }}>
              {/* Top row: action buttons */}
              <div className="touchstone-detail-2898cf">
                <div className="touchstone-detail-d4b45f">
                  <button className="touchstone-detail-34e707" onClick={() => onSelectBit(bit)}>Detail</button>
                  {onGoToMix && (
                    <button className="touchstone-detail-f38113" onClick={() => onGoToMix(bit)}>Mix</button>
                  )}
                  <button className="touchstone-detail-e79a1a" onClick={() => toggleExpand(instance.bitId)} style={{ background: isExpanded ? "#252538" : "none", color: isExpanded ? "#4ecdc4" : "#888" }}>
                    {isExpanded ? "Hide" : "Text"}
                  </button>
                </div>
                <div className="touchstone-detail-d4b45f">
                  {/* Relationship selector */}
                  <select className="touchstone-detail-8ca15e"
                    value={instance.relationship || "matched"}
                    onChange={(e) => {
                      onUpdateInstanceRelationship?.(touchstone.id, instance.bitId, e.target.value);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{ background: `${relColor}18`, color: relColor, border: `1px solid ${relColor}44`, borderRadius: 4 }}
                  >
                    {RELATIONSHIP_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>{opt.replace("_", " ")}</option>
                    ))}
                  </select>
                  {/* Communion status selector */}
                  {onSaintInstance && (() => {
                    const cs = instance.communionStatus || 'purgatory';
                    const cfg = COMMUNION_STATUS_CONFIG[cs] || COMMUNION_STATUS_CONFIG.purgatory;
                    return (
                      <select className="touchstone-detail-8ca15e"
                        value={cs}
                        onChange={(e) => onSaintInstance(touchstone.id, instance.bitId, e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        style={{ background: `${cfg.bg}`, color: cfg.color, border: `1px solid ${cfg.border}`, borderRadius: 4 }}
                      >
                        {Object.entries(COMMUNION_STATUS_CONFIG).map(([key, val]) => (
                          <option key={key} value={key}>{val.icon} {val.label}</option>
                        ))}
                      </select>
                    );
                  })()}
                  {(instance.matchPercentage || instance.confidence) > 0 && <span className="touchstone-detail-a8d81f">{Math.round(instance.matchPercentage || (instance.confidence * 100))}%</span>}
                  {onRemoveInstance && instances.length > 1 && (
                    <button className="touchstone-detail-430b8c"
                      onClick={() => { if (window.confirm(`Remove "${bit.title}" from this touchstone?`)) onRemoveInstance(touchstone.id, instance.bitId); }}
                    >
                      &times;
                    </button>
                  )}
                </div>
              </div>
              {/* Content */}
              <div>
                <div className="touchstone-detail-a7853e">
                  <span>#{instance.instanceNumber} — {applyCorrections(bit.title)}</span>
                  {onToggleCoreBit && (
                    <button className="touchstone-detail-074ce8"
                      onClick={(e) => { e.stopPropagation(); onToggleCoreBit(touchstone.id, instance.bitId); }}
                      title={isCore ? "Remove from core bits" : "Mark as core bit (anchor for prune/commune)"}
                      style={{ borderRadius: 3, background: isCore ? "#ffd43b22" : "none", color: isCore ? "#ffd43b" : "#555", border: `1px solid ${isCore ? "#ffd43b44" : "#333"}` }}
                    >
                      Core
                    </button>
                  )}
                </div>
                <div className="touchstone-detail-622bc2"><StyledFilename sourceFile={bit.sourceFile} /></div>
                {bit.summary && <div className="touchstone-detail-2ac51b">{applyCorrections(bit.summary)}</div>}
              </div>

              {isExpanded && bit.fullText && (
                <div className="touchstone-detail-0fd5fb">
                  {applyCorrections(bit.fullText)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

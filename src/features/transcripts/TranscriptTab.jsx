import { reapplyTouchstones } from "../../api/jobs";
import { callLlm } from "../../api/llm";
import { useState, useEffect, useRef } from "react";
import { MixPanel } from "./MixPanel";
import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { SYSTEM_PARSE_V3 } from "../../llm/prompts";
import { extractCompleteJsonObjects } from "../../llm/jsonParser";
import { useTranscriptTab } from "./useTranscriptTab";
import { GEMINI_VARIANTS, parseGeminiVariant } from "../../llm/geminiModels";
import "./TranscriptTab.css";



const TOUCHSTONE_PALETTE = [
  // Primary Distinct Set (High contrast sequence)
  "#ff8787", "#339af0", "#51cf66", "#fcc419", // Red, Blue, Green, Yellow
  "#f06595", "#22b8cf", "#94d82d", "#ff922b", // Pink, Cyan, Lime, Orange
  "#cc5de8", "#20c997", "#f08c00", "#5c7cfa", // Purple, Teal, Dark Orange, Indigo
  
  // Secondary High-Luminance Set
  "#845ef7", "#38d9a9", "#ffd43b", "#ff6b6b", // Violet, Mint, Bright Yellow, Soft Red
  "#4dabf7", "#69db7c", "#ffa94d", "#da77f2", // Light Blue, Light Green, Peach, Lavender
  "#15aabf", "#a9e34b", "#fd7e14", "#e64980", // Ocean, Chartreuse, Burnt Orange, Rose
  
  // Tertiary Differentiation Set
  "#74c0fc", "#63e6be", "#fcc419", "#ffc9c9", // Sky, Seafoam, Gold, Pale Red
  "#be4bdb", "#3bc9db", "#82c91e", "#fab005", // Grape, Electric Blue, Olive-Lime, Amber
  "#748ffc", "#96f2d7", "#f783ac", "#4ecdc4"  // Periwinkle, Aquamarine, Flamingo, Turquoise
];
function hashStr(str) { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) & 0xffffffff; return Math.abs(h); }
function tsColor(tsId) { return TOUCHSTONE_PALETTE[hashStr(tsId) % TOUCHSTONE_PALETTE.length]; }
const ROW_DURATION = 900; // 10 min in seconds


/**
 * PageTimeline - Interactive horizontal bit lane for a single transcript's page view.
 * Shows bit segments sized by word count, colored by touchstone, with hover details.
 */
function PageTimeline({ timeline, onViewBitDetail, onSelectBit, topics }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const hoveredBit = hoveredIdx !== null ? timeline.bits[hoveredIdx] : null;

  return (
    <div className="transcript-tab-08c9f1">
      <div className="transcript-tab-d89e15">Set Timeline</div>
      <div className="transcript-tab-137c9e">
        {timeline.bits.map((bit, bIdx) => {
          const isHovered = hoveredIdx === bIdx;
          const bitDur = bit.wordCount * (timeline.duration / timeline.totalWords);
          const pct = (bitDur / ROW_DURATION) * 100;

          let bg, border;
          if (bit.tsId) {
            bg = tsColor(bit.tsId);
            border = "none";
          } else if (bit.isConnected) {
            bg = "#1e2a2a";
            border = "1px solid #4ecdc466";
          } else {
            bg = "#16161f";
            border = "1px solid #1e1e30";
          }

          return (
            <div className="transcript-tab-3b50b3"
              key={bit.id}
              onMouseEnter={() => setHoveredIdx(bIdx)}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => {
                if (onSelectBit) {
                  onSelectBit(bit.id);
                } else {
                  const fullBit = topics.find(t => t.id === bit.id);
                  if (fullBit && onViewBitDetail) onViewBitDetail(fullBit);
                }
              }}
              style={{ width: `${pct}%`, background: bg, border, borderRadius: 2, opacity: isHovered ? 1 : 0.8, boxShadow: isHovered ? `0 0 0 1px ${bit.tsId ? tsColor(bit.tsId) : "#4ecdc4"}` : "none", boxSizing: "border-box" }}
            >
              {bit.tsKeyword && pct > 3 && (
                <span className="transcript-tab-377ea3">
                  {bit.tsKeyword}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="transcript-tab-5a4528" style={{ background: hoveredBit ? "#0d0d18" : "transparent", borderRadius: 4, borderLeft: hoveredBit ? `2px solid ${hoveredBit.tsId ? tsColor(hoveredBit.tsId) : "#4ecdc4"}` : "2px solid transparent", visibility: hoveredBit ? "visible" : "hidden" }}>
        <span className="transcript-tab-c373d7">{hoveredBit?.title || "\u00A0"}</span>
        {hoveredBit?.tsKeyword && <span className="transcript-tab-32b7df">{hoveredBit.tsKeyword}</span>}
        {hoveredBit?.tsName && <span className="transcript-tab-314576">· {hoveredBit.tsName}</span>}
        {hoveredBit?.tags?.length > 0 && <span className="transcript-tab-4631c3">{hoveredBit.tags.slice(0, 3).join(", ")}</span>}
        <span className="transcript-tab-a2630b">{hoveredBit?.wordCount || 0}w</span>
      </div>
    </div>
  );
}

/**
 * ReParseMenu — dropdown replacing the old Re-parse button.
 * Options: Ollama (default), Gemini/Claude via server.py, paste raw JSON, copy prompt.
 */
const PASTE_MODEL_OPTIONS = [
  ...GEMINI_VARIANTS.map((v) => ({ value: `gemini-${v.id}`, label: v.menuLabel })),
  { value: "claude", label: "Claude" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "other", label: "Other..." },
];

function ReParseMenu({ transcript, processing, reParseTranscript, onImportParsedJSON, actionBtnStyle, selectedModel }) {
  const [open, setOpen] = useState(null); // null | "menu" | "paste"
  const [pasteText, setPasteText] = useState("");
  const [pasteModel, setPasteModel] = useState("qwen3.5:9b");
  const [customModel, setCustomModel] = useState("");
  const [copyFeedback, setCopyFeedback] = useState(false);
  const menuRef = useRef(null);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setOpen(null); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const buildParsePrompt = () => {
    const text = transcript.text?.replace(/\n/g, " ") || "";
    return { system: SYSTEM_PARSE_V3, user: `Parse this comedy transcript:\n\n${text}` };
  };

  const handleCopyPrompt = async () => {
    const { system, user } = buildParsePrompt();
    const text = `${system}\n\n${user}`;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      // navigator.clipboard is undefined outside secure contexts (plain HTTP from another machine).
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopyFeedback(true);
    setTimeout(() => setCopyFeedback(false), 1500);
    setOpen(null);
  };

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const handleExternalReparse = async (provider, geminiModel) => {
    setOpen(null);
    setBusy(true);
    setError(null);
    const { system, user } = buildParsePrompt();
    try {
      const data = { result: await callLlm({ provider, system, user, ...(geminiModel ? parseGeminiVariant(geminiModel) : {}) }) };

      // Try direct JSON.parse first, fall back to extracting objects from markdown-wrapped response
      let parsed;
      try {
        parsed = JSON.parse(data.result);
      } catch {
        parsed = extractCompleteJsonObjects(data.result);
      }
      if (Array.isArray(parsed) && parsed.length > 0) {
        const modelName = provider === "gemini" ? `gemini-${geminiModel || "unknown"}` : provider;
        onImportParsedJSON(transcript, parsed, { model: modelName });
      } else {
        throw new Error(`No bits found in ${provider} response`);
      }
    } catch (e) {
      console.error(`[Re-parse] ${provider} error:`, e.message);
      setError(e.message);
      setTimeout(() => setError(null), 5000);
    } finally {
      setBusy(false);
    }
  };

  const handlePasteSubmit = () => {
    try {
      const parsed = JSON.parse(pasteText);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const model = pasteModel === "other" ? (customModel.trim() || "unknown") : pasteModel;
        onImportParsedJSON(transcript, parsed, { model });
        setOpen(null);
        setPasteText("");
      }
    } catch (e) {
      console.error("[Re-parse] Invalid JSON:", e.message);
    }
  };

  const menuItemStyle = (color) => ({
    display: "block", width: "100%", background: "none", border: "none", color,
    padding: "5px 10px", fontSize: 11, cursor: "pointer", textAlign: "left", borderRadius: 4, fontWeight: 600,
  });

  return (
    <div className="transcript-tab-5c6489" ref={menuRef}>
      <button
        onClick={() => setOpen(open ? null : "menu")}
        disabled={processing || busy}
        style={actionBtnStyle(error ? "#ff6b6b" : copyFeedback ? "#51cf66" : busy ? "#888" : "#ffa94d", { disabled: processing || busy })}
      >
        {error ? "Error" : busy ? "Waiting..." : copyFeedback ? "Copied!" : "Re-parse \u25BE"}
      </button>
      {open === "menu" && (
        <div className="transcript-tab-1056e9">
          <button onClick={() => { setOpen(null); reParseTranscript(transcript); }} style={menuItemStyle("#ffa94d")}
            onMouseEnter={(e) => e.target.style.background = "#ffa94d11"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Ollama (local)
          </button>
          <div className="transcript-tab-02b8c2" />
          <div className="transcript-tab-00f168">Gemini</div>
          {GEMINI_VARIANTS.map((v) => (
            <button key={v.id} onClick={() => handleExternalReparse("gemini", v.id)} style={menuItemStyle("#4285f4")}
              onMouseEnter={(e) => e.target.style.background = "#4285f411"} onMouseLeave={(e) => e.target.style.background = "none"}>
              <span className="transcript-tab-6a57db">{v.label}</span>
            </button>
          ))}
          <button onClick={() => handleExternalReparse("claude")} style={menuItemStyle("#c4946a")}
            onMouseEnter={(e) => e.target.style.background = "#c4946a11"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Claude Sonnet
          </button>
          <div className="transcript-tab-02b8c2" />
          <button onClick={() => { setOpen("paste"); setPasteText(""); }} style={menuItemStyle("#4ecdc4")}
            onMouseEnter={(e) => e.target.style.background = "#4ecdc411"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Paste JSON...
          </button>
          <button onClick={handleCopyPrompt} style={menuItemStyle("#aaa")}
            onMouseEnter={(e) => e.target.style.background = "#ffffff08"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Copy prompt
          </button>
        </div>
      )}
      {open === "paste" && (
        <div className="transcript-tab-ca6d7d">
          <div className="transcript-tab-5304f0">Paste parsed JSON array:</div>
          <textarea className="transcript-tab-3e3c6f"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder='[{"title":"...","fullText":"...","summary":"...","tags":[...],"keywords":[...],"textPosition":{"startChar":0,"endChar":100}}]'
          />
          <div className="transcript-tab-7999c4">
            <span className="transcript-tab-39b52b">Model:</span>
            <select className="transcript-tab-7e6a01"
              value={pasteModel}
              onChange={(e) => setPasteModel(e.target.value)}
            >
              {selectedModel && <option value={selectedModel}>{selectedModel} (Ollama)</option>}
              {PASTE_MODEL_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {pasteModel === "other" && (
              <input className="transcript-tab-6886b6"
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder="model name"
              />
            )}
          </div>
          <div className="transcript-tab-0e6aa1">
            <button className="transcript-tab-1a3486" onClick={() => setOpen("menu")}>
              Back
            </button>
            <button className="transcript-tab-096376" onClick={handlePasteSubmit} disabled={!pasteText.trim()}
              style={{ background: pasteText.trim() ? "#51cf6622" : "none", border: `1px solid ${pasteText.trim() ? "#51cf6644" : "#333"}`, color: pasteText.trim() ? "#51cf66" : "#555", borderRadius: 4, cursor: pasteText.trim() ? "pointer" : "default" }}>
              Import
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TranscriptTab({
  transcripts,
  topics,
  touchstones,
  matches,
  selectedTranscript,
  selectedTopic,
  processing,
  selectedModel,
  parseAll,
  parseUnparsed,
  setShouldStop,
  abortControllerRef,
  setSelectedTranscript,
  setSelectedTopic,
  reParseTranscript,
  onImportParsedJSON,
  purgeTranscriptData,
  removeTranscript,
  onHuntTranscript,
  // MixPanel props
  onJoinBits,
  onSplitBit,
  onTakeOverlap,
  onDeleteBit,
  onScrollBoundary,
  onGenerateTitle,
  onConfirmRename,
  onAddPhantomBit,
  onReParseGap,
  onViewBitDetail,
  mixTranscriptInit,
  mixBitInit,
  mixGapInit,
  onConsumeMixInit,
  approvedGaps,
  onApproveGap,
  onGoToPlay,
  onRemoveOrphans,
  onAbsorbUnmatched,
  onCreateSetFromTranscript,
  sortCol: sortColProp,
  sortDir: sortDirProp,
  onSortChange,
}) {
  const {
    handleSort,
    rows,
    searchFilter,
    setSearchFilter,
    setTimelineScrollBitId,
    sortCol,
    sortDir,
    sortedRows,
    timelineScrollBitId,
    unmatchedCount,
  } = useTranscriptTab({ transcripts, topics, touchstones, matches, selectedTranscript, selectedTopic, processing, selectedModel, parseAll, parseUnparsed, setShouldStop, abortControllerRef, setSelectedTranscript, setSelectedTopic, reParseTranscript, onImportParsedJSON, purgeTranscriptData, removeTranscript, onHuntTranscript, onJoinBits, onSplitBit, onTakeOverlap, onDeleteBit, onScrollBoundary, onGenerateTitle, onConfirmRename, onAddPhantomBit, onReParseGap, onViewBitDetail, mixTranscriptInit, mixBitInit, mixGapInit, onConsumeMixInit, approvedGaps, onApproveGap, onGoToPlay, onRemoveOrphans, onAbsorbUnmatched, onCreateSetFromTranscript, sortCol: sortColProp, sortDir: sortDirProp, onSortChange });

  if (transcripts.length === 0) {
    return (
      <div className="transcript-tab-3c8d90">
        <div className="transcript-tab-c050c0">{"📄"}</div>
        No transcripts loaded. Upload transcripts in the Upload tab.
      </div>
    );
  }

  const thStyle = (col) => ({
    padding: "11px 8px",
    textAlign: col === "file" ? "left" : "center",
    color: sortCol === col ? "var(--accent)" : "var(--text-muted)",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.55px",
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
    transition: "color 0.15s",
    fontSize: 10.5,
  });

  const sortArrow = (col) => {
    if (sortCol !== col) return "";
    return sortDir === "asc" ? " ▲" : " ▼";
  };

  const actionBtnStyle = (color, opts = {}) => ({
    padding: "5px 10px",
    background: `${color}18`,
    border: `1px solid ${color}44`,
    color: color,
    borderRadius: "6px",
    fontSize: "11.5px",
    fontWeight: 600,
    cursor: opts.disabled ? "not-allowed" : "pointer",
    marginRight: 3,
    opacity: opts.disabled ? 0.45 : 1,
  });

  // Page view: when a transcript is selected, show full-page MixPanel
  // Always look up from the transcripts array to get the freshest version
  // (selectedTranscript is a separate state ref that goes stale after sync/trim)
  if (selectedTranscript) {
    const freshTranscript = transcripts.find(t => t.id === selectedTranscript.id) || selectedTranscript;
    const selectedParsed = parseFilenameClient(freshTranscript.name);
    const selectedRow = rows.find(r => r.tr.id === freshTranscript.id);
    return (
      <div>
        <div className="tr-detail-bar">
          <button
            onClick={() => setSelectedTranscript(null)}
            className="btn-sm"
          >
            &larr; Back
          </button>
          {onGoToPlay && (
            <button
              onClick={() => onGoToPlay(freshTranscript)}
              className="btn-sm transcript-tab-22ac95"
            >
              Play
            </button>
          )}
          {onCreateSetFromTranscript && (() => {
            const trBits = topics.filter(t => t.sourceFile === freshTranscript.name || t.transcriptId === freshTranscript.id);
            const allTs = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
            const tsBits = trBits.filter(b => allTs.some(ts => (ts.instances || []).some(inst => inst.bitId === b.id)));
            const hasTouchstones = tsBits.length > 0;
            return hasTouchstones ? (
              <button
                onClick={() => onCreateSetFromTranscript(freshTranscript, trBits, allTs)}
                className="btn-sm btn-green"
              >
                + Set
              </button>
            ) : null;
          })()}
          <div className="transcript-tab-15fa32">
            <div className="transcript-tab-3088da">
              {selectedParsed.rating && (
                <span style={{ ...RATING_FONT, fontSize: 11, padding: "2px 6px", borderRadius: 4, background: ratingColor(selectedParsed.rating).bg, color: ratingColor(selectedParsed.rating).fg }}>
                  {selectedParsed.rating}
                </span>
              )}
              <span className="tr-detail-title">
                {selectedParsed.title || freshTranscript.name.replace(/\.\w+$/, "")}
              </span>
              {selectedParsed.duration && <span className="mono transcript-tab-c9a1c3">{selectedParsed.duration}</span>}
            </div>
            <div className="mono transcript-tab-2b8593">
              {selectedRow && <span className="transcript-tab-2ab631">{selectedRow.bitsParsed.length} bits</span>}
              {selectedRow && selectedRow.bitsParsed.length > 0 && (
                <span style={{ color: selectedRow.coverage >= 80 ? "var(--success)" : selectedRow.coverage >= 50 ? "var(--warning)" : "var(--danger)" }}>
                  {selectedRow.coverage}% cov
                </span>
              )}
              {selectedRow && (() => {
                const trBits = topics.filter(t => t.sourceFile === freshTranscript.name || t.transcriptId === freshTranscript.id);
                const allTs = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
                const inTs = trBits.filter(b => allTs.some(ts => (ts.instances || []).some(inst => inst.bitId === b.id))).length;
                if (inTs === 0 || trBits.length === 0) return null;
                const pct = Math.round((inTs / trBits.length) * 100);
                return <span className="transcript-tab-62e782">{pct}% in touchstones</span>;
              })()}
              {selectedRow?.bitsParsed.length > 0 && selectedRow.lastModel !== "-" && (
                <span className="transcript-tab-1b4fa1">
                  via {selectedRow.lastModel}
                </span>
              )}
            </div>
          </div>
          <div className="transcript-tab-d4b45f">
            <button onClick={() => onHuntTranscript?.(freshTranscript)} disabled={processing || !selectedRow?.bitsParsed.length} style={actionBtnStyle("#a78bfa", { disabled: processing || !selectedRow?.bitsParsed.length })}>Hunt</button>
            <ReParseMenu transcript={freshTranscript} processing={processing} reParseTranscript={reParseTranscript} onImportParsedJSON={onImportParsedJSON} actionBtnStyle={actionBtnStyle} selectedModel={selectedModel} />
            {(freshTranscript?.priorTouchstones || []).length > 0 && (
              <button disabled={processing || !selectedRow?.bitsParsed.length}
                onClick={async () => {
                  try {
                    const r = await reapplyTouchstones(freshTranscript.id);
                    window.alert(r.status + (r.lines?.length ? "\n\n" + r.lines.map((l) => `• ${l.touchstone}: ${l.result}${l.now ? ` → "${l.now}"` : ""}`).join("\n") : ""));
                  } catch (e) { window.alert(`Couldn't re-apply: ${e.message}`); }
                }}
                title={`Before re-transcribing, ${freshTranscript.priorTouchstones.length} bit(s) here belonged to touchstones (${[...new Set(freshTranscript.priorTouchstones.map((p) => p.touchstoneName))].join(", ")}). Match them to the new bits and add them back.`}
                style={actionBtnStyle("#2dd4bf", { disabled: processing || !selectedRow?.bitsParsed.length })}>
                Re-apply touchstones ({freshTranscript.priorTouchstones.length})
              </button>
            )}
            <button onClick={() => purgeTranscriptData(freshTranscript)} disabled={processing} style={actionBtnStyle("#f87171", { disabled: processing })}>Purge</button>
          </div>
        </div>
        {/* Set Timeline */}
        {selectedRow && selectedRow.timeline.bits.length > 0 && <PageTimeline
          timeline={selectedRow.timeline}
          onSelectBit={(bitId) => setTimelineScrollBitId(bitId)}
          topics={topics}
        />}

        <MixPanel
          hideHeader
          onGoToPlay={onGoToPlay ? () => onGoToPlay(freshTranscript) : null}
          topics={topics}
          transcripts={transcripts}
          touchstones={touchstones}
          onJoinBits={onJoinBits}
          onSplitBit={onSplitBit}
          onTakeOverlap={onTakeOverlap}
          onDeleteBit={onDeleteBit}
          onScrollBoundary={onScrollBoundary}
          onGenerateTitle={onGenerateTitle}
          onConfirmRename={onConfirmRename}
          onAddPhantomBit={onAddPhantomBit}
          onReParseGap={onReParseGap}
          onViewBitDetail={onViewBitDetail}
          scrollToBitId={timelineScrollBitId}
          onConsumeScrollToBit={() => setTimelineScrollBitId(null)}
          initialTranscript={freshTranscript}
          initialBitId={mixTranscriptInit?.id === freshTranscript.id ? mixBitInit : null}
          initialGap={mixTranscriptInit?.id === freshTranscript.id ? mixGapInit : null}
          onConsumeInitialTranscript={onConsumeMixInit}
          approvedGaps={approvedGaps}
          onApproveGap={onApproveGap}
          onBack={() => setSelectedTranscript(null)}
        />
      </div>
    );
  }

  return (
    <div>
      {/* Unified Toolbar: Search + Actions + Live Summary */}
      {(() => {
        const unparsedCount = transcripts.filter(
          (tr) => !topics.some((t) => t.sourceFile === tr.name || t.transcriptId === tr.id)
        ).length;
        const parsedRows = rows.filter((r) => r.bitsParsed.length > 0);
        const avgCov = parsedRows.length
          ? Math.round(parsedRows.reduce((acc, r) => acc + r.coverage, 0) / parsedRows.length)
          : 0;
        return (
          <div className="tr-toolbar">
            <div className="tr-search-wrap">
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Filter transcripts by title or filename..."
                className="play-search-input transcript-tab-49b031"
              />
              {searchFilter && (
                <button
                  onClick={() => setSearchFilter("")}
                  className="play-search-clear"
                  aria-label="Clear filter"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="tr-toolbar-actions">
              <span className="mono transcript-tab-e3cb11">
                {sortedRows.length} shows · {avgCov}% avg cov
              </span>
              {parseAll && (
                <button
                  className="btn btn-primary transcript-tab-157e74"
                  onClick={() => parseAll()}
                  disabled={processing}
                >
                  {processing ? "Parsing..." : `Parse All (${selectedModel})`}
                </button>
              )}
              {parseUnparsed && unparsedCount > 0 && unparsedCount < transcripts.length && (
                <button
                  onClick={parseUnparsed}
                  disabled={processing}
                  className="btn-sm btn-green transcript-tab-151de8"
                >
                  {processing ? "..." : `Parse ${unparsedCount} Unparsed`}
                </button>
              )}
              {processing && setShouldStop && (
                <button
                  onClick={() => {
                    setShouldStop(true);
                    if (abortControllerRef?.current) abortControllerRef.current.abort();
                  }}
                  className="stop-btn"
                >
                  Stop
                </button>
              )}
              {onAbsorbUnmatched && unmatchedCount > 0 && !processing && (
                <button
                  onClick={onAbsorbUnmatched}
                  className="btn-sm transcript-tab-68f5e3"
                  title="Automatically assign unmatched bits into existing touchstones when they have a strong match score"
                >
                  Auto-Assign {unmatchedCount} Unmatched
                </button>
              )}
              {onRemoveOrphans && !processing && (
                <button
                  onClick={onRemoveOrphans}
                  className="btn-sm btn-red transcript-tab-151de8"
                  title="Delete orphan bits whose source transcript no longer exists in the vault"
                >
                  Delete Orphan Bits
                </button>
              )}
            </div>
          </div>
        );
      })()}

      <div className="tr-table-wrap">
        <div className="transcript-tab-42d445">
        <table className="tr-table">
          <colgroup>
            <col />{/* file - takes remaining */}
            <col className="transcript-tab-f77879" />{/* rating */}
            <col className="transcript-tab-c10c02" />{/* dur */}
            <col className="transcript-tab-185a29" />{/* size */}
            <col className="transcript-tab-6a94f2" />{/* bits */}
            <col className="transcript-tab-5d249a" />{/* model */}
            <col className="transcript-tab-2d4b1c" />{/* cov */}
            <col className="transcript-tab-2d4b1c" />{/* unmatched */}
            <col className="transcript-tab-1e5691" />{/* ts */}
            <col className="transcript-tab-185a29" />{/* avg bit len */}
          </colgroup>
          <thead>
            <tr>
              <th style={thStyle("file")} onClick={() => handleSort("file")}>File{sortArrow("file")}</th>
              <th style={thStyle("rating")} onClick={() => handleSort("rating")}>★{sortArrow("rating")}</th>
              <th style={thStyle("duration")} onClick={() => handleSort("duration")}>Dur{sortArrow("duration")}</th>
              <th style={thStyle("size")} onClick={() => handleSort("size")}>Size{sortArrow("size")}</th>
              <th style={thStyle("bits")} onClick={() => handleSort("bits")}>Bits{sortArrow("bits")}</th>
              <th style={thStyle("model")} onClick={() => handleSort("model")}>Model{sortArrow("model")}</th>
              <th style={thStyle("coverage")} onClick={() => handleSort("coverage")}>Cov{sortArrow("coverage")}</th>
              <th style={thStyle("unmatched")} onClick={() => handleSort("unmatched")}>UNM{sortArrow("unmatched")}</th>
              <th style={thStyle("touchstones")} onClick={() => handleSort("touchstones")}>TS{sortArrow("touchstones")}</th>
              <th style={thStyle("avgBit")} onClick={() => handleSort("avgBit")}>Avg Bit{sortArrow("avgBit")}</th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map(({ tr, bitsParsed, lastModel, wordCount, coverage, touchstonePct, unmatchedPct, bitsInTouchstone, parsed, timeline }) => {
              return (
                <tr
                  key={tr.id}
                  id={`transcript-row-${tr.id}`}
                  onClick={() => setSelectedTranscript(tr)}
                >
                  <td className="transcript-tab-29391f"
                    title={tr.name}
                  >
                    <div className="transcript-tab-ff2193">
                      <span className="tr-file-name">
                        {parsed.title || tr.name.replace(/\.\w+$/, "")}
                      </span>
                    </div>
                    {timeline.bits.length > 0 && (
                      <div className="transcript-tab-97a7dd">
                        {timeline.bits.map((bit) => {
                          const bitDur = bit.wordCount * (timeline.duration / timeline.totalWords);
                          const pct = (bitDur / ROW_DURATION) * 100;
                          let bg;
                          if (bit.tsId) bg = tsColor(bit.tsId);
                          else if (bit.isConnected) bg = "var(--info)";
                          else bg = "var(--border-strong)";
                          return <div className="transcript-tab-1b9bbf" key={bit.id} style={{ width: `${pct}%`, background: bg }} />;
                        })}
                      </div>
                    )}
                  </td>
                  <td className="transcript-tab-1cd64a">
                    {parsed.rating && (
                      <span style={{
                        ...RATING_FONT, fontSize: 10.5, padding: "2px 5px",
                        borderRadius: 4, letterSpacing: 1,
                        background: ratingColor(parsed.rating).bg,
                        color: ratingColor(parsed.rating).fg,
                      }}>
                        {parsed.rating}
                      </span>
                    )}
                  </td>
                  <td className="mono transcript-tab-8cce01">
                    {parsed.duration || "-"}
                  </td>
                  <td className="mono transcript-tab-666fe9">
                    {wordCount.toLocaleString()}w
                  </td>
                  <td className="mono transcript-tab-0e7fe5">
                    {bitsParsed.length}
                  </td>
                  <td className="mono transcript-tab-59d2b8" title={lastModel}>
                    {bitsParsed.length > 0 ? lastModel : "-"}
                  </td>
                  <td className="mono transcript-tab-1cd64a">
                    {bitsParsed.length > 0 ? (
                      <span className="transcript-tab-42acb6" style={{ color: coverage >= 80 ? "var(--success)" : coverage >= 50 ? "var(--warning)" : "var(--danger)" }}>
                        {coverage}%
                      </span>
                    ) : (
                      <span className="transcript-tab-527cd5">-</span>
                    )}
                  </td>
                  <td className="mono transcript-tab-1cd64a">
                    {bitsParsed.length > 0 ? (
                      <span className="transcript-tab-42acb6" style={{ color: unmatchedPct >= 50 ? "var(--danger)" : unmatchedPct >= 20 ? "var(--warning)" : "var(--success)" }}>
                        {unmatchedPct}%
                      </span>
                    ) : (
                      <span className="transcript-tab-527cd5">-</span>
                    )}
                  </td>
                  <td className="mono transcript-tab-1cd64a">
                    {bitsParsed.length > 0 ? (
                      <span className="transcript-tab-42acb6" title={`${bitsInTouchstone}/${bitsParsed.length} bits in touchstones`} style={{ color: touchstonePct >= 60 ? "var(--accent)" : touchstonePct > 0 ? "var(--info)" : "var(--text-dim)" }}>
                        {touchstonePct}%
                        <span className="transcript-tab-7a0fd8">
                          ({bitsInTouchstone}/{bitsParsed.length})
                        </span>
                      </span>
                    ) : (
                      <span className="transcript-tab-527cd5">-</span>
                    )}
                  </td>
                  <td className="mono transcript-tab-666fe9">
                    {(() => {
                      const dur = parsed.duration;
                      if (!dur || bitsParsed.length === 0) return "-";
                      const [m, s] = dur.split(":").map(Number);
                      const totalSecs = m * 60 + s;
                      const avg = Math.round(totalSecs / bitsParsed.length);
                      const am = Math.floor(avg / 60);
                      const as = avg % 60;
                      return am > 0 ? `${am}:${String(as).padStart(2, "0")}` : `${as}s`;
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}

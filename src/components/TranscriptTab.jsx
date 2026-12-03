import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { MixPanel } from "./MixPanel";
import { parseFilenameClient, ratingColor, ratingValue, RATING_FONT } from "../utils/filenameUtils";
import { SYSTEM_PARSE_V3 } from "../utils/prompts";
import { extractCompleteJsonObjects } from "../utils/jsonParser";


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
const WORDS_PER_MINUTE = 150;
const ROW_DURATION = 900; // 10 min in seconds


/**
 * PageTimeline - Interactive horizontal bit lane for a single transcript's page view.
 * Shows bit segments sized by word count, colored by touchstone, with hover details.
 */
function PageTimeline({ timeline, onViewBitDetail, onSelectBit, topics }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const hoveredBit = hoveredIdx !== null ? timeline.bits[hoveredIdx] : null;

  return (
    <div style={{ marginBottom: 16, padding: "10px 12px", background: "#0a0a14", borderRadius: 8, border: "1px solid #1e1e30" }}>
      <div style={{ fontSize: 10, color: "#555", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.5px" }}>Set Timeline</div>
      <div style={{ display: "flex", flexWrap: "wrap", width: "100%", borderRadius: 3, overflow: "hidden" }}>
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
            <div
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
              style={{
                width: `${pct}%`,
                height: 20,
                minWidth: 2,
                background: bg,
                border,
                borderRadius: 2,
                opacity: isHovered ? 1 : 0.8,
                transition: "opacity 0.1s",
                cursor: "pointer",
                boxShadow: isHovered ? `0 0 0 1px ${bit.tsId ? tsColor(bit.tsId) : "#4ecdc4"}` : "none",
                boxSizing: "border-box",
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {bit.tsKeyword && pct > 3 && (
                <span style={{ fontSize: 7, fontWeight: 700, color: "#000", opacity: 0.7, textTransform: "uppercase", letterSpacing: 0.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", padding: "0 2px" }}>
                  {bit.tsKeyword}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div style={{
        marginTop: 4,
        padding: "3px 8px",
        background: hoveredBit ? "#0d0d18" : "transparent",
        borderRadius: 4,
        fontSize: 10,
        borderLeft: hoveredBit ? `2px solid ${hoveredBit.tsId ? tsColor(hoveredBit.tsId) : "#4ecdc4"}` : "2px solid transparent",
        display: "flex",
        gap: 8,
        alignItems: "baseline",
        flexWrap: "wrap",
        minHeight: 18,
        visibility: hoveredBit ? "visible" : "hidden",
      }}>
        <span style={{ color: "#ddd", fontWeight: 600 }}>{hoveredBit?.title || "\u00A0"}</span>
        {hoveredBit?.tsKeyword && <span style={{ fontSize: 9, fontWeight: 700, color: "#4ecdc4", background: "#4ecdc418", padding: "0 4px", borderRadius: 2, border: "1px solid #4ecdc433", textTransform: "uppercase" }}>{hoveredBit.tsKeyword}</span>}
        {hoveredBit?.tsName && <span style={{ color: "#888" }}>· {hoveredBit.tsName}</span>}
        {hoveredBit?.tags?.length > 0 && <span style={{ color: "#555", fontSize: 9 }}>{hoveredBit.tags.slice(0, 3).join(", ")}</span>}
        <span style={{ color: "#444", fontSize: 9, marginLeft: "auto" }}>{hoveredBit?.wordCount || 0}w</span>
      </div>
    </div>
  );
}

/**
 * ReParseMenu — dropdown replacing the old Re-parse button.
 * Options: Ollama (default), Gemini/Claude via server.py, paste raw JSON, copy prompt.
 */
const PASTE_MODEL_OPTIONS = [
  { value: "gemini-thinking", label: "Gemini Thinking" },
  { value: "gemini-pro", label: "Gemini Pro" },
  { value: "gemini-flash", label: "Gemini Flash" },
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
    await navigator.clipboard.writeText(`${system}\n\n${user}`);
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
      const res = await fetch("/api/llm/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, system, user, ...(geminiModel && { gemini_model: geminiModel }) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "API call failed");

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
    <div ref={menuRef} style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={() => setOpen(open ? null : "menu")}
        disabled={processing || busy}
        style={actionBtnStyle(error ? "#ff6b6b" : copyFeedback ? "#51cf66" : busy ? "#888" : "#ffa94d", { disabled: processing || busy })}
      >
        {error ? "Error" : busy ? "Waiting..." : copyFeedback ? "Copied!" : "Re-parse \u25BE"}
      </button>
      {open === "menu" && (
        <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 4, background: "#1a1a2e", border: "1px solid #333", borderRadius: 6, padding: 4, zIndex: 100, minWidth: 180 }}>
          <button onClick={() => { setOpen(null); reParseTranscript(transcript); }} style={menuItemStyle("#ffa94d")}
            onMouseEnter={(e) => e.target.style.background = "#ffa94d11"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Ollama (local)
          </button>
          <div style={{ borderTop: "1px solid #252538", margin: "2px 0" }} />
          <div style={{ fontSize: 10, color: "#4285f4", padding: "4px 10px", fontWeight: 600 }}>Gemini</div>
          {[{ id: "pro", label: "Pro" }, { id: "thinking", label: "Thinking" }, { id: "flash", label: "Flash" }].map((v) => (
            <button key={v.id} onClick={() => handleExternalReparse("gemini", v.id)} style={menuItemStyle("#4285f4")}
              onMouseEnter={(e) => e.target.style.background = "#4285f411"} onMouseLeave={(e) => e.target.style.background = "none"}>
              <span style={{ paddingLeft: 8 }}>{v.label}</span>
            </button>
          ))}
          <button onClick={() => handleExternalReparse("claude")} style={menuItemStyle("#c4946a")}
            onMouseEnter={(e) => e.target.style.background = "#c4946a11"} onMouseLeave={(e) => e.target.style.background = "none"}>
            Claude Sonnet
          </button>
          <div style={{ borderTop: "1px solid #252538", margin: "2px 0" }} />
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
        <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 4, background: "#1a1a2e", border: "1px solid #333", borderRadius: 6, padding: 8, zIndex: 100, minWidth: 340 }}>
          <div style={{ fontSize: 10, color: "#4ecdc4", marginBottom: 6, fontWeight: 600 }}>Paste parsed JSON array:</div>
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder='[{"title":"...","fullText":"...","summary":"...","tags":[...],"keywords":[...],"textPosition":{"startChar":0,"endChar":100}}]'
            style={{ width: "100%", minHeight: 140, background: "#0d0d16", border: "1px solid #333", borderRadius: 4, color: "#ccc", fontSize: 11, fontFamily: "'JetBrains Mono', monospace", padding: 8, resize: "vertical", boxSizing: "border-box" }}
          />
          <div style={{ display: "flex", gap: 6, marginTop: 6, alignItems: "center" }}>
            <span style={{ fontSize: 9, color: "#888" }}>Model:</span>
            <select
              value={pasteModel}
              onChange={(e) => setPasteModel(e.target.value)}
              style={{ background: "#0d0d16", border: "1px solid #333", borderRadius: 4, color: "#ccc", fontSize: 10, padding: "3px 6px", flex: 1 }}
            >
              {selectedModel && <option value={selectedModel}>{selectedModel} (Ollama)</option>}
              {PASTE_MODEL_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {pasteModel === "other" && (
              <input
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder="model name"
                style={{ background: "#0d0d16", border: "1px solid #333", borderRadius: 4, color: "#ccc", fontSize: 10, padding: "3px 6px", width: 100 }}
              />
            )}
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 6, justifyContent: "flex-end" }}>
            <button onClick={() => setOpen("menu")}
              style={{ background: "none", border: "1px solid #333", color: "#666", borderRadius: 4, padding: "3px 10px", fontSize: 10, cursor: "pointer" }}>
              Back
            </button>
            <button onClick={handlePasteSubmit} disabled={!pasteText.trim()}
              style={{ background: pasteText.trim() ? "#51cf6622" : "none", border: `1px solid ${pasteText.trim() ? "#51cf6644" : "#333"}`, color: pasteText.trim() ? "#51cf66" : "#555", borderRadius: 4, padding: "3px 10px", fontSize: 10, cursor: pasteText.trim() ? "pointer" : "default", fontWeight: 600 }}>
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
  // Sort state: use parent-managed props if provided (persists across tab switches), else local
  const [localSortCol, setLocalSortCol] = useState("file");
  const [localSortDir, setLocalSortDir] = useState("asc");
  const sortCol = sortColProp ?? localSortCol;
  const sortDir = sortDirProp ?? localSortDir;
  const [searchFilter, setSearchFilter] = useState("");
  const [timelineScrollBitId, setTimelineScrollBitId] = useState(null);
  const prevSelectedRef = useRef(null);
  const listScrollY = useRef(0);

  // When entering page view: save list scroll position, scroll to top
  // When returning to list: restore saved scroll position
  useEffect(() => {
    if (selectedTranscript && selectedTranscript !== prevSelectedRef.current) {
      // Entering page view — save current scroll, then scroll to top
      if (!prevSelectedRef.current) {
        listScrollY.current = window.scrollY;
      }
      requestAnimationFrame(() => window.scrollTo(0, 0));
    } else if (!selectedTranscript && prevSelectedRef.current) {
      // Returning to list — restore scroll position
      requestAnimationFrame(() => window.scrollTo(0, listScrollY.current));
    }
    prevSelectedRef.current = selectedTranscript;
  }, [selectedTranscript]);

  // Build set of all bit IDs that belong to any touchstone
  const touchstoneBitIds = useMemo(() => {
    const ids = new Set();
    const all = [
      ...(touchstones?.confirmed || []),
      ...(touchstones?.possible || []),
    ];
    for (const ts of all) {
      for (const id of ts.bitIds || []) ids.add(id);
    }
    return ids;
  }, [touchstones]);

  // Count bits that have strong matches to touchstone members but aren't in any touchstone
  const unmatchedCount = useMemo(() => {
    if (!matches || !topics) return 0;
    const seen = new Set();
    for (const m of matches) {
      const mp = m.matchPercentage || (m.confidence || 0) * 100;
      if (mp < 85) continue;
      const rel = m.relationship;
      if (rel !== 'same_bit' && rel !== 'evolved') continue;
      if (touchstoneBitIds.has(m.sourceId) && !touchstoneBitIds.has(m.targetId)) seen.add(m.targetId);
      else if (touchstoneBitIds.has(m.targetId) && !touchstoneBitIds.has(m.sourceId)) seen.add(m.sourceId);
    }
    return seen.size;
  }, [matches, topics, touchstoneBitIds]);

  // Build bit→touchstone and touchstone-by-id maps for timeline coloring
  const { bitToTouchstone, tsById } = useMemo(() => {
    const btMap = new Map();
    const byId = new Map();
    const all = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
    for (const ts of all) {
      byId.set(ts.id, ts);
      for (const inst of (ts.instances || [])) btMap.set(inst.bitId, ts.id);
    }
    return { bitToTouchstone: btMap, tsById: byId };
  }, [touchstones]);

  const connectedBitIds = useMemo(() => {
    return new Set((matches || []).flatMap(m => [m.sourceId, m.targetId]));
  }, [matches]);

  // Pre-compute row data
  const rows = useMemo(() => {
    return transcripts.map((tr) => {
      const bitsParsed = topics.filter((t) => t.sourceFile === tr.name || t.transcriptId === tr.id);
      const lastModelRaw = bitsParsed.length > 0
        ? ([...bitsParsed].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0]?.parsedWithModel || "unknown")
        : "-";
      const bareGemini = new Set(["pro", "thinking", "flash"]);
      const lastModel = bareGemini.has(lastModelRaw) ? `gemini-${lastModelRaw}` : lastModelRaw;
      const wordCount = tr.text.split(/\s+/).length;

      const textLen = tr.text.length;
      let coveredChars = 0;
      const sorted = [...bitsParsed]
        .filter(b => b.textPosition?.startChar != null && b.textPosition?.endChar != null)
        .sort((a, b) => a.textPosition.startChar - b.textPosition.startChar);
      let lastEnd = 0;
      for (const bit of sorted) {
        const s = Math.max(bit.textPosition.startChar, lastEnd);
        const e = bit.textPosition.endChar;
        if (e > s) {
          coveredChars += e - s;
          lastEnd = e;
        }
      }
      // Subtract approved gap chars from denominator so they don't drag coverage down
      let approvedGapChars = 0;
      const prefix = `${tr.name}:`;
      for (const key of (approvedGaps || [])) {
        if (key.startsWith(prefix)) {
          const range = key.slice(prefix.length);
          const [s, e] = range.split("-").map(Number);
          if (!isNaN(s) && !isNaN(e) && e > s) approvedGapChars += e - s;
        }
      }
      const effectiveLen = textLen - approvedGapChars;
      const coverage = effectiveLen > 0 ? Math.min(100, Math.round((coveredChars / effectiveLen) * 100)) : 0;

      const bitsInTouchstone = bitsParsed.filter(b => touchstoneBitIds.has(b.id)).length;
      const touchstonePct = bitsParsed.length > 0 ? Math.round((bitsInTouchstone / bitsParsed.length) * 100) : 0;
      
      const matchedBitIds = new Set((matches || []).flatMap(m => [m.sourceId, m.targetId]));
      const unmatchedCount = bitsParsed.filter(b => !matchedBitIds.has(b.id)).length;
      const unmatchedPct = bitsParsed.length > 0 ? Math.round((unmatchedCount / bitsParsed.length) * 100) : 0;

      const parsed = parseFilenameClient(tr.name);

      // Timeline data for this transcript
      const sortedBits = [...bitsParsed].sort((a, b) => (a.textPosition?.startChar ?? 0) - (b.textPosition?.startChar ?? 0));
      const timelineBits = sortedBits.map((bit) => {
        const wc = bit.fullText ? bit.fullText.trim().split(/\s+/).length : 1;
        const tsId = bitToTouchstone.get(bit.id) || null;
        const ts = tsId ? tsById.get(tsId) : null;
        return {
          id: bit.id,
          title: bit.title || "Untitled",
          wordCount: Math.max(wc, 1),
          tsId,
          tsName: ts?.name || null,
          tsKeyword: ts?.keyword || null,
          tags: bit.tags || [],
          isConnected: connectedBitIds.has(bit.id),
        };
      });
      const totalWords = timelineBits.reduce((s, b) => s + b.wordCount, 0);
      let realDuration = 0;
      if (parsed.duration) {
        const [m, s] = parsed.duration.split(":").map(Number);
        realDuration = (m * 60) + s;
      }
      const timeline = {
        source: tr.name,
        bits: timelineBits,
        totalWords,
        duration: realDuration || (totalWords / WORDS_PER_MINUTE) * 60,
      };

      const avgBitLen = bitsParsed.length > 0 && realDuration > 0 ? realDuration / bitsParsed.length : 0;

      return { tr, bitsParsed, lastModel, wordCount, coverage, touchstonePct, unmatchedPct, bitsInTouchstone, parsed, timeline, avgBitLen };
    });
  }, [transcripts, topics, touchstoneBitIds, matches, approvedGaps]);

  // Filter by search
  const filteredRows = useMemo(() => {
    if (!searchFilter.trim()) return rows;
    const q = searchFilter.toLowerCase();
    return rows.filter(({ tr }) => tr.name.toLowerCase().includes(q));
  }, [rows, searchFilter]);

  // Sort rows
  const sortedRows = useMemo(() => {
    const sorted = [...filteredRows];
    const dir = sortDir === "asc" ? 1 : -1;
    sorted.sort((a, b) => {
      switch (sortCol) {
        case "file": return dir * (a.parsed.title || a.tr.name).localeCompare(b.parsed.title || b.tr.name, undefined, { numeric: true });
        case "size": return dir * (a.wordCount - b.wordCount);
        case "bits": return dir * (a.bitsParsed.length - b.bitsParsed.length);
        case "model": return dir * (a.lastModel || "").localeCompare(b.lastModel || "");
        case "coverage": return dir * (a.coverage - b.coverage);
        case "touchstones": return dir * (a.touchstonePct - b.touchstonePct);
        case "unmatched": return dir * (a.unmatchedPct - b.unmatchedPct);
        case "avgBit": return dir * (a.avgBitLen - b.avgBitLen);
        case "rating": return dir * (ratingValue(a.parsed.rating) - ratingValue(b.parsed.rating));
        case "duration": {
          const durSecs = (d) => { if (!d) return 0; const [m, s] = d.split(":").map(Number); return m * 60 + s; };
          return dir * (durSecs(a.parsed.duration) - durSecs(b.parsed.duration));
        }
        default: return 0;
      }
    });
    return sorted;
  }, [filteredRows, sortCol, sortDir]);

  const handleSort = (col) => {
    const newDir = sortCol === col ? (sortDir === "asc" ? "desc" : "asc") : "asc";
    const newCol = col;
    if (onSortChange) {
      onSortChange(newCol, newDir);
    } else {
      setLocalSortCol(newCol);
      setLocalSortDir(newDir);
    }
  };

  if (transcripts.length === 0) {
    return (
      <div style={{ textAlign: "center", padding: 60, color: "#444" }}>
        <div style={{ fontSize: 32, marginBottom: 8 }}>{"📄"}</div>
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
              className="btn-sm"
              style={{ color: "var(--info)", borderColor: "var(--info-border)", background: "var(--info-soft)" }}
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
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {selectedParsed.rating && (
                <span style={{ ...RATING_FONT, fontSize: 11, padding: "2px 6px", borderRadius: 4, background: ratingColor(selectedParsed.rating).bg, color: ratingColor(selectedParsed.rating).fg }}>
                  {selectedParsed.rating}
                </span>
              )}
              <span className="tr-detail-title">
                {selectedParsed.title || freshTranscript.name.replace(/\.\w+$/, "")}
              </span>
              {selectedParsed.duration && <span className="mono" style={{ fontSize: 12, color: "var(--info)" }}>{selectedParsed.duration}</span>}
            </div>
            <div className="mono" style={{ display: "flex", gap: 12, fontSize: 12, fontWeight: 600, marginTop: 4 }}>
              {selectedRow && <span style={{ color: "var(--success)" }}>{selectedRow.bitsParsed.length} bits</span>}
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
                return <span style={{ color: "var(--info)" }}>{pct}% in touchstones</span>;
              })()}
              {selectedRow?.bitsParsed.length > 0 && selectedRow.lastModel !== "-" && (
                <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                  via {selectedRow.lastModel}
                </span>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <button onClick={() => onHuntTranscript?.(freshTranscript)} disabled={processing || !selectedRow?.bitsParsed.length} style={actionBtnStyle("#a78bfa", { disabled: processing || !selectedRow?.bitsParsed.length })}>Hunt</button>
            <ReParseMenu transcript={freshTranscript} processing={processing} reParseTranscript={reParseTranscript} onImportParsedJSON={onImportParsedJSON} actionBtnStyle={actionBtnStyle} selectedModel={selectedModel} />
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
                className="play-search-input"
                style={{ padding: "7px 32px 7px 12px", fontSize: 13 }}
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
              <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", marginRight: 4 }}>
                {sortedRows.length} shows · {avgCov}% avg cov
              </span>
              {parseAll && (
                <button
                  className="btn btn-primary"
                  onClick={() => parseAll()}
                  disabled={processing}
                  style={{ padding: "6px 14px", fontSize: 12 }}
                >
                  {processing ? "Parsing..." : `Parse All (${selectedModel})`}
                </button>
              )}
              {parseUnparsed && unparsedCount > 0 && unparsedCount < transcripts.length && (
                <button
                  onClick={parseUnparsed}
                  disabled={processing}
                  className="btn-sm btn-green"
                  style={{ padding: "6px 12px", fontWeight: 600 }}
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
                  className="btn-sm"
                  title="Automatically assign unmatched bits into existing touchstones when they have a strong match score"
                  style={{ padding: "6px 12px", color: "var(--info)", borderColor: "var(--info-border)", background: "var(--info-soft)", fontWeight: 600 }}
                >
                  Auto-Assign {unmatchedCount} Unmatched
                </button>
              )}
              {onRemoveOrphans && !processing && (
                <button
                  onClick={onRemoveOrphans}
                  className="btn-sm btn-red"
                  title="Delete orphan bits whose source transcript no longer exists in the vault"
                  style={{ padding: "6px 12px", fontWeight: 600 }}
                >
                  Delete Orphan Bits
                </button>
              )}
            </div>
          </div>
        );
      })()}

      <div className="tr-table-wrap">
        <div style={{ overflowX: "auto" }}>
        <table className="tr-table">
          <colgroup>
            <col />{/* file - takes remaining */}
            <col style={{ width: 72 }} />{/* rating */}
            <col style={{ width: 56 }} />{/* dur */}
            <col style={{ width: 62 }} />{/* size */}
            <col style={{ width: 46 }} />{/* bits */}
            <col style={{ width: 92 }} />{/* model */}
            <col style={{ width: 52 }} />{/* cov */}
            <col style={{ width: 52 }} />{/* unmatched */}
            <col style={{ width: 82 }} />{/* ts */}
            <col style={{ width: 62 }} />{/* avg bit len */}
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
                  <td
                    title={tr.name}
                    style={{ padding: "11px 10px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, overflow: "hidden" }}>
                      <span className="tr-file-name">
                        {parsed.title || tr.name.replace(/\.\w+$/, "")}
                      </span>
                    </div>
                    {timeline.bits.length > 0 && (
                      <div style={{ display: "flex", width: "100%", height: 5, marginTop: 5, borderRadius: 3, overflow: "hidden", background: "var(--bg-elevated)" }}>
                        {timeline.bits.map((bit) => {
                          const bitDur = bit.wordCount * (timeline.duration / timeline.totalWords);
                          const pct = (bitDur / ROW_DURATION) * 100;
                          let bg;
                          if (bit.tsId) bg = tsColor(bit.tsId);
                          else if (bit.isConnected) bg = "var(--info)";
                          else bg = "var(--border-strong)";
                          return <div key={bit.id} style={{ width: `${pct}%`, minWidth: 1, background: bg }} />;
                        })}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: "11px 6px", textAlign: "center" }}>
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
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center", color: "var(--info)", fontSize: 11.5 }}>
                    {parsed.duration || "-"}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center", color: "var(--text-muted)", fontSize: 11.5 }}>
                    {wordCount.toLocaleString()}w
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center", color: "var(--success)", fontWeight: 700 }}>
                    {bitsParsed.length}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center", fontSize: 10.5, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={lastModel}>
                    {bitsParsed.length > 0 ? lastModel : "-"}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center" }}>
                    {bitsParsed.length > 0 ? (
                      <span style={{
                        color: coverage >= 80 ? "var(--success)" : coverage >= 50 ? "var(--warning)" : "var(--danger)",
                        fontWeight: 700,
                      }}>
                        {coverage}%
                      </span>
                    ) : (
                      <span style={{ color: "var(--text-dim)" }}>-</span>
                    )}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center" }}>
                    {bitsParsed.length > 0 ? (
                      <span style={{
                        color: unmatchedPct >= 50 ? "var(--danger)" : unmatchedPct >= 20 ? "var(--warning)" : "var(--success)",
                        fontWeight: 700,
                      }}>
                        {unmatchedPct}%
                      </span>
                    ) : (
                      <span style={{ color: "var(--text-dim)" }}>-</span>
                    )}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center" }}>
                    {bitsParsed.length > 0 ? (
                      <span title={`${bitsInTouchstone}/${bitsParsed.length} bits in touchstones`} style={{
                        color: touchstonePct >= 60 ? "var(--accent)" : touchstonePct > 0 ? "var(--info)" : "var(--text-dim)",
                        fontWeight: 700,
                      }}>
                        {touchstonePct}%
                        <span style={{ color: "var(--text-muted)", fontWeight: 400, fontSize: 10, marginLeft: 3 }}>
                          ({bitsInTouchstone}/{bitsParsed.length})
                        </span>
                      </span>
                    ) : (
                      <span style={{ color: "var(--text-dim)" }}>-</span>
                    )}
                  </td>
                  <td className="mono" style={{ padding: "11px 6px", textAlign: "center", color: "var(--text-muted)", fontSize: 11.5 }}>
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

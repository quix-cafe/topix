import { useState, useMemo, useEffect, useRef } from "react";
import { parseFilenameClient, ratingValue } from "../../shared/filenameUtils";
import { WORDS_PER_MINUTE } from "./TranscriptTab.helpers";

export function useTranscriptTab({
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

  return {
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
  };
}

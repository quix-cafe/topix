import { useState, useMemo, useEffect, useRef } from "react";
import { uid } from "../../llm/ollama";

export function useMixPanel({ topics, transcripts, touchstones, onJoinBits, onSplitBit, onTakeOverlap, onDeleteBit, onScrollBoundary, onGenerateTitle, onConfirmRename, onAddPhantomBit, onReParseGap, onViewBitDetail, initialTranscript, initialBitId, initialGap, onConsumeInitialTranscript, approvedGaps, onApproveGap, onBack, onGoToPlay, hideHeader, scrollToBitId, onConsumeScrollToBit }) {
  const [selectedTranscript, setSelectedTranscript] = useState(null);

  const [pendingScrollBitId, setPendingScrollBitId] = useState(null);
  const [pendingScrollGap, setPendingScrollGap] = useState(null);

  // Accept pre-selected transcript from parent (e.g. clicking from Upload tab)
  useEffect(() => {
    if (!initialTranscript) return;
    setSelectedTranscript(initialTranscript);
    if (initialBitId) {
      setSelectedIds(new Set([initialBitId]));
      setExpandedIds(new Set([initialBitId]));
      setPendingScrollBitId(initialBitId);
    } else {
      setSelectedIds(new Set());
      setExpandedIds(new Set());
    }
    if (initialGap) {
      setPendingScrollGap(initialGap);
    }
    onConsumeInitialTranscript?.();
  }, [initialTranscript]);

  // Timeline click: scroll to and select a bit
  useEffect(() => {
    if (!scrollToBitId) return;
    setSelectedIds(new Set([scrollToBitId]));
    setExpandedIds((prev) => new Set(prev).add(scrollToBitId));
    setPendingScrollBitId(scrollToBitId);
    onConsumeScrollToBit?.();
  }, [scrollToBitId]);

  const [selectedIds, setSelectedIds] = useState(new Set());
  const [expandedIds, setExpandedIds] = useState(new Set());
  const [joinTitle, setJoinTitle] = useState("");
  const mixRootRef = useRef(null);
  const [joinBarRect, setJoinBarRect] = useState(null);
  useEffect(() => {
    if (!mixRootRef.current) return;
    const ro = new ResizeObserver(() => {
      const r = mixRootRef.current?.getBoundingClientRect();
      if (r) setJoinBarRect({ left: r.left, width: r.width });
    });
    ro.observe(mixRootRef.current);
    return () => ro.disconnect();
  }, [selectedTranscript]);
  // renamePending: { [bitId]: { loading: bool, suggested: string|null } }
  const [renamePending, setRenamePending] = useState({});
  // Track which phantom gaps are expanded and which are being added
  const [expandedGaps, setExpandedGaps] = useState(new Set());
  const [addingGaps, setAddingGaps] = useState(new Set());
  const [reparsingGaps, setReparsingGaps] = useState(new Set());

  // Get transcripts that have bits
  const transcriptsWithBits = useMemo(() => {
    const sourceFiles = new Set(topics.map((t) => t.sourceFile));
    return transcripts.filter((tr) => sourceFiles.has(tr.name));
  }, [topics, transcripts]);

  // Get bits for selected transcript, sorted by position
  // Build map of bitId -> touchstone name for display
  const bitTouchstoneMap = useMemo(() => {
    const map = new Map();
    const allTs = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
    for (const ts of allTs) {
      for (const id of ts.bitIds || []) {
        if (!map.has(id)) map.set(id, []);
        map.get(id).push({ name: ts.name, keyword: ts.keyword, category: ts.category });
      }
    }
    return map;
  }, [touchstones]);

  const sortedBits = useMemo(() => {
    if (!selectedTranscript) return [];
    return topics
      .filter((t) => t.sourceFile === selectedTranscript.name)
      .sort((a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0));
  }, [topics, selectedTranscript]);

  // Scroll to a bit after the DOM has rendered it
  useEffect(() => {
    if (!pendingScrollBitId || sortedBits.length === 0) return;
    if (!sortedBits.some((b) => b.id === pendingScrollBitId)) return;
    // Bits are now in sortedBits — wait for DOM paint then scroll
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = document.getElementById(`mix-bit-${pendingScrollBitId}`);
        if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
        setPendingScrollBitId(null);
      });
    });
  }, [pendingScrollBitId, sortedBits]);

  // Arrow key navigation — use functional setState to avoid stale closure on rapid presses
  useEffect(() => {
    if (!selectedTranscript || sortedBits.length === 0) return;
    const bits = sortedBits; // capture current snapshot
    const handler = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();

      setSelectedIds((prev) => {
        const currentIdx = bits.findIndex((b) => prev.has(b.id));
        let nextIdx;
        if (e.key === "ArrowDown") {
          nextIdx = currentIdx < 0 ? 0 : Math.min(currentIdx + 1, bits.length - 1);
        } else {
          nextIdx = currentIdx < 0 ? 0 : Math.max(currentIdx - 1, 0);
        }
        const el = document.getElementById(`mix-bit-${bits[nextIdx].id}`);
        if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return new Set([bits[nextIdx].id]);
      });
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedTranscript, sortedBits]);

  // Detect gaps and overlaps between adjacent bits (including trailing gap after last bit)
  const bitAnalysis = useMemo(() => {
    const analysis = [];
    const textLen = selectedTranscript?.text?.length || 0;
    for (let i = 0; i < sortedBits.length; i++) {
      const bit = sortedBits[i];
      const next = sortedBits[i + 1];
      let gapInfo = null;
      if (next) {
        const gapStart = bit.textPosition?.endChar || 0;
        const gapEnd = next.textPosition?.startChar || 0;
        const gapSize = gapEnd - gapStart;
        if (gapSize < 0) {
          gapInfo = { type: "overlap", chars: Math.abs(gapSize) };
        } else if (gapSize <= 10) {
          gapInfo = { type: "adjacent", chars: gapSize };
        } else {
          gapInfo = { type: "gap", chars: gapSize, gapStart, gapEnd };
        }
      } else if (textLen > 0) {
        // Trailing gap after last bit
        const gapStart = bit.textPosition?.endChar || 0;
        const trailingSize = textLen - gapStart;
        if (trailingSize > 10) {
          gapInfo = { type: "trailing", chars: trailingSize, gapStart, gapEnd: textLen };
        }
      }
      analysis.push({ bit, gapInfo, index: i });
    }
    return analysis;
  }, [sortedBits, selectedTranscript]);

  // Auto-expand and scroll to a gap when navigating from ValidationTab
  useEffect(() => {
    if (!pendingScrollGap || bitAnalysis.length === 0) return;
    const { gapStart, gapEnd } = pendingScrollGap;
    // Find matching gap key
    let targetKey = null;
    // Check leading gap
    if (sortedBits.length > 0) {
      const firstStart = sortedBits[0].textPosition?.startChar || 0;
      if (gapStart === 0 && gapEnd === firstStart) targetKey = "leading";
    }
    // Check inter-bit gaps
    if (!targetKey) {
      for (const { gapInfo, index } of bitAnalysis) {
        if (gapInfo && gapInfo.gapStart === gapStart && gapInfo.gapEnd === gapEnd) {
          targetKey = `${index}`;
          break;
        }
      }
    }
    // Check trailing gap
    if (!targetKey && sortedBits.length > 0) {
      const lastEnd = sortedBits[sortedBits.length - 1].textPosition?.endChar || 0;
      if (gapStart === lastEnd) targetKey = "trailing";
    }
    if (targetKey) {
      setExpandedGaps((prev) => new Set(prev).add(targetKey));
      requestAnimationFrame(() => {
        const el = document.getElementById(`mix-gap-${targetKey}`);
        if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    }
    setPendingScrollGap(null);
  }, [pendingScrollGap, bitAnalysis]);

  const selectedBits = sortedBits.filter((b) => selectedIds.has(b.id));

  // Build overlap ranges for selected bits, tracking which bits are involved
  const overlapData = useMemo(() => {
    if (selectedBits.length < 2) return { ranges: [], byBitId: {} };
    const ranges = selectedBits
      .filter((b) => b.textPosition && b.textPosition.endChar > b.textPosition.startChar)
      .map((b) => ({ start: b.textPosition.startChar, end: b.textPosition.endChar, id: b.id }))
      .sort((a, b) => a.start - b.start);

    const overlaps = [];
    const byBitId = {}; // bitId -> [{start, end, otherBitId}]
    for (let i = 0; i < ranges.length; i++) {
      for (let j = i + 1; j < ranges.length; j++) {
        const oStart = Math.max(ranges[i].start, ranges[j].start);
        const oEnd = Math.min(ranges[i].end, ranges[j].end);
        if (oEnd > oStart) {
          overlaps.push({ start: oStart, end: oEnd, bitIds: [ranges[i].id, ranges[j].id] });
          if (!byBitId[ranges[i].id]) byBitId[ranges[i].id] = [];
          if (!byBitId[ranges[j].id]) byBitId[ranges[j].id] = [];
          byBitId[ranges[i].id].push({ start: oStart, end: oEnd, otherBitId: ranges[j].id });
          byBitId[ranges[j].id].push({ start: oStart, end: oEnd, otherBitId: ranges[i].id });
        }
      }
    }
    return { ranges: overlaps, byBitId };
  }, [selectedBits]);

  const overlapRanges = overlapData.ranges;

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleExpand = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectRange = (fromIdx, toIdx) => {
    const start = Math.min(fromIdx, toIdx);
    const end = Math.max(fromIdx, toIdx);
    const ids = new Set();
    for (let i = start; i <= end; i++) {
      ids.add(sortedBits[i].id);
    }
    setSelectedIds(ids);
  };

  // Handle "take" — this bit claims the overlapping text, shrinking conflicting bits
  const handleTake = (takerId) => {
    const overlaps = overlapData.byBitId[takerId];
    if (!overlaps || overlaps.length === 0) return;

    const takerBit = sortedBits.find((b) => b.id === takerId);
    if (!takerBit) return;

    const conflictingUpdates = [];
    for (const overlap of overlaps) {
      const otherBit = sortedBits.find((b) => b.id === overlap.otherBitId);
      if (!otherBit || !otherBit.textPosition) continue;

      const otherStart = otherBit.textPosition.startChar;
      const otherEnd = otherBit.textPosition.endChar;
      const takerStart = takerBit.textPosition?.startChar || 0;
      const takerEnd = takerBit.textPosition?.endChar || 0;

      let newStart = otherStart;
      let newEnd = otherEnd;

      // If the taker's range covers the start of the other bit, push other's start forward
      if (takerStart <= otherStart && takerEnd > otherStart && takerEnd < otherEnd) {
        newStart = takerEnd;
      }
      // If the taker's range covers the end of the other bit, pull other's end back
      else if (takerStart > otherStart && takerStart < otherEnd && takerEnd >= otherEnd) {
        newEnd = takerStart;
      }
      // If the taker completely contains the other bit, shrink to nothing
      else if (takerStart <= otherStart && takerEnd >= otherEnd) {
        newStart = otherEnd;
        newEnd = otherEnd;
      }
      // If the taker is fully inside the other bit, split: keep the larger side
      else if (takerStart > otherStart && takerEnd < otherEnd) {
        const leftSize = takerStart - otherStart;
        const rightSize = otherEnd - takerEnd;
        if (leftSize >= rightSize) {
          newEnd = takerStart;
        } else {
          newStart = takerEnd;
        }
      }

      if (newStart !== otherStart || newEnd !== otherEnd) {
        // Check we haven't already added this bit
        if (!conflictingUpdates.some((u) => u.id === otherBit.id)) {
          conflictingUpdates.push({
            id: otherBit.id,
            newPosition: { startChar: newStart, endChar: newEnd },
          });
        }
      }
    }

    if (conflictingUpdates.length > 0 && onTakeOverlap) {
      onTakeOverlap(takerId, conflictingUpdates);
    }
  };

  // Check if selected bits can be joined
  const canJoin = useMemo(() => {
    if (selectedBits.length < 2) return false;
    const sorted = [...selectedBits].sort(
      (a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0)
    );
    for (let i = 0; i < sorted.length - 1; i++) {
      const gap = (sorted[i + 1].textPosition?.startChar || 0) - (sorted[i].textPosition?.endChar || 0);
      if (gap > 500) return false;
    }
    return true;
  }, [selectedBits]);

  const handleJoin = () => {
    if (!canJoin || !selectedTranscript) return;
    const sorted = [...selectedBits].sort(
      (a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0)
    );
    const startChar = sorted[0].textPosition?.startChar || 0;
    const endChar = sorted[sorted.length - 1].textPosition?.endChar || 0;
    const fullText = selectedTranscript.text.replace(/\n/g, " ").substring(startChar, endChar);
    const allTags = [...new Set(sorted.flatMap((b) => b.tags || []))];
    const allKeywords = [...new Set(sorted.flatMap((b) => b.keywords || []))].slice(0, 8);

    const joinedBit = {
      id: uid(),
      title: joinTitle || sorted.map((b) => b.title).join(" + "),
      summary: sorted.map((b) => b.summary).join(" "),
      fullText,
      tags: allTags,
      keywords: allKeywords,
      textPosition: { startChar, endChar },
      sourceFile: selectedTranscript.name,
      transcriptId: selectedTranscript.id,
      editHistory: [{
        timestamp: Date.now(),
        action: "join",
        details: { joinedBitIds: sorted.map((b) => b.id), mergedFrom: sorted.length },
      }],
    };

    onJoinBits(sorted, joinedBit);
    setSelectedIds(new Set());
    setJoinTitle("");
  };

  /**
   * Render full text with overlap regions highlighted.
   * overlapRanges are in original-text coordinates.
   * bit.textPosition maps the bit's text into original coordinates.
   */

  return {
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
  };
}

import { callLlm } from "../../api/llm";
import { useState, useMemo } from "react";
import { validateAllBits } from "../../engine/textContinuityValidator";
import { SYSTEM_PARSE_V3 } from "../../llm/prompts";
import { extractCompleteJsonObjects } from "../../llm/jsonParser";
import { DEFAULT_GEMINI_VARIANT, parseGeminiVariant } from "../../llm/geminiModels";

export function useValidationTab({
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
  const [expandedIssue, setExpandedIssue] = useState(null);
  const [autoFixing, setAutoFixing] = useState(null);
  const [newCorrFrom, setNewCorrFrom] = useState("");
  const [newCorrTo, setNewCorrTo] = useState("");
  const [newCorrPattern, setNewCorrPattern] = useState(false);
  const [gapGeminiModel, setGapGeminiModel] = useState(DEFAULT_GEMINI_VARIANT);
  const setFilter = onFilterChange;

  // Build transcript map
  const transcriptMap = useMemo(() => {
    const map = {};
    transcripts.forEach((tr) => {
      map[tr.name] = tr;
      map[tr.id] = tr;
    });
    return map;
  }, [transcripts]);

  // Run validation
  const validation = useMemo(
    () => validateAllBits(topics, transcripts),
    [topics, transcripts]
  );

  // Detect significant gaps in transcript coverage
  const gapIssues = useMemo(() => {
    const MIN_GAP_CHARS = 100; // Only show gaps >= 100 chars
    const gaps = [];
    const approvedSet = new Set(approvedGaps || []);
    for (const tr of transcripts) {
      const trBits = topics
        .filter((t) => t.sourceFile === tr.name || t.transcriptId === tr.id)
        .filter((t) => t.textPosition && t.textPosition.endChar > t.textPosition.startChar)
        .sort((a, b) => a.textPosition.startChar - b.textPosition.startChar);
      if (trBits.length === 0) continue;
      const cleanText = tr.text.replace(/\n/g, " ");
      // Leading gap
      const firstStart = trBits[0].textPosition.startChar;
      if (firstStart >= MIN_GAP_CHARS) {
        const gapKey = `${tr.name}:0-${firstStart}`;
        gaps.push({
          bitId: null, bitTitle: `Gap in "${tr.name}"`, source: tr.name,
          error: `Uncovered gap: chars 0-${firstStart} (${firstStart} chars)`,
          severity: firstStart, type: "gap", gapStart: 0, gapEnd: firstStart,
          gapKey, approved: approvedSet.has(gapKey),
          gapPreview: cleanText.substring(0, Math.min(firstStart, 600)),
        });
      }
      // Inter-bit gaps
      for (let i = 0; i < trBits.length - 1; i++) {
        const gapStart = trBits[i].textPosition.endChar;
        const gapEnd = trBits[i + 1].textPosition.startChar;
        const gapSize = gapEnd - gapStart;
        if (gapSize >= MIN_GAP_CHARS) {
          const gapKey = `${tr.name}:${gapStart}-${gapEnd}`;
          gaps.push({
            bitId: trBits[i].id, bitTitle: `Gap after "${trBits[i].title}"`, source: tr.name,
            error: `Uncovered gap: chars ${gapStart}-${gapEnd} (${gapSize} chars)`,
            severity: gapSize, type: "gap", gapStart, gapEnd,
            gapKey, approved: approvedSet.has(gapKey),
            gapPreview: cleanText.substring(gapStart, Math.min(gapEnd, gapStart + 600)),
          });
        }
      }
      // Trailing gap
      const lastEnd = trBits[trBits.length - 1].textPosition.endChar;
      const trailingSize = cleanText.length - lastEnd;
      if (trailingSize >= MIN_GAP_CHARS) {
        const gapKey = `${tr.name}:${lastEnd}-${cleanText.length}`;
        gaps.push({
          bitId: null, bitTitle: `Gap at end of "${tr.name}"`, source: tr.name,
          error: `Uncovered gap: chars ${lastEnd}-${cleanText.length} (${trailingSize} chars)`,
          severity: trailingSize, type: "gap", gapStart: lastEnd, gapEnd: cleanText.length,
          gapKey, approved: approvedSet.has(gapKey),
          gapPreview: cleanText.substring(lastEnd, Math.min(cleanText.length, lastEnd + 600)),
        });
      }
    }
    return gaps;
  }, [topics, transcripts, approvedGaps]);

  // Detect adjacent bits in the same transcript that belong to the same touchstone
  const joinSuggestions = useMemo(() => {
    const allTs = [
      ...(touchstones?.confirmed || []),
      ...(touchstones?.possible || []),
    ];
    if (allTs.length === 0) return [];

    // Build bitId → touchstone(s) lookup
    const bitToTouchstones = new Map();
    for (const ts of allTs) {
      for (const bitId of ts.bitIds || []) {
        if (!bitToTouchstones.has(bitId)) bitToTouchstones.set(bitId, []);
        bitToTouchstones.get(bitId).push(ts);
      }
    }

    const suggestions = [];

    for (const tr of transcripts) {
      // Get bits for this transcript, sorted by position
      const trBits = topics
        .filter((t) => t.sourceFile === tr.name || t.transcriptId === tr.id)
        .filter((t) => t.textPosition && t.textPosition.startChar != null)
        .sort((a, b) => a.textPosition.startChar - b.textPosition.startChar);

      if (trBits.length < 2) continue;

      // For each touchstone, find runs of adjacent bits
      const touchstoneRuns = new Map(); // tsId → array of bit indices in trBits

      for (let i = 0; i < trBits.length; i++) {
        const bitTs = bitToTouchstones.get(trBits[i].id) || [];
        for (const ts of bitTs) {
          if (!touchstoneRuns.has(ts.id)) touchstoneRuns.set(ts.id, []);
          touchstoneRuns.get(ts.id).push(i);
        }
      }

      for (const [tsId, indices] of touchstoneRuns) {
        if (indices.length < 2) continue;
        const ts = allTs.find((t) => t.id === tsId);

        // Find runs of consecutive indices (adjacent in transcript order)
        let runStart = 0;
        for (let i = 1; i <= indices.length; i++) {
          if (i < indices.length && indices[i] === indices[i - 1] + 1) continue;
          // End of a run: indices[runStart..i-1]
          const runLen = i - runStart;
          if (runLen >= 2) {
            const runBits = [];
            for (let j = runStart; j < i; j++) {
              runBits.push(trBits[indices[j]]);
            }
            const titles = runBits.map((b) => `"${b.title}"`).join(", ");
            suggestions.push({
              bitId: runBits[0].id,
              bitTitle: `Join ${runLen} adjacent bits`,
              source: tr.name,
              error: `${runLen} adjacent bits all match touchstone "${ts.name || ts.manualName || "unnamed"}": ${titles}`,
              severity: runLen * 100,
              type: "join",
              joinBitIds: runBits.map((b) => b.id),
              touchstoneName: ts.name || ts.manualName || "unnamed",
              touchstoneId: tsId,
            });
          }
          runStart = i;
        }
      }
    }

    return suggestions;
  }, [topics, transcripts, touchstones]);

  // Collect all word corrections from touchstones for the transcription category
  const transcriptionIssues = useMemo(() => {
    const allTs = [
      ...(touchstones?.confirmed || []),
      ...(touchstones?.possible || []),
      ...(touchstones?.rejected || []),
    ];
    const corrections = [];
    const universalSet = new Set(universalCorrections.map(c => `${c.from}→${c.to}`));

    for (const ts of allTs) {
      for (const c of ts.corrections || []) {
        corrections.push({
          type: "transcription",
          bitId: null,
          bitTitle: `"${c.from}" → "${c.to}"`,
          source: ts.name || "unnamed",
          error: `Touchstone "${ts.name || 'unnamed'}" corrects "${c.from}" → "${c.to}"`,
          severity: 10,
          correctionFrom: c.from,
          correctionTo: c.to,
          touchstoneId: ts.id,
          touchstoneName: ts.name || "unnamed",
          isUniversal: universalSet.has(`${c.from}→${c.to}`),
        });
      }
    }

    // Add universal corrections not already represented by a touchstone
    for (const c of universalCorrections) {
      const key = `${c.from}→${c.to}`;
      if (!corrections.some(cr => `${cr.correctionFrom}→${cr.correctionTo}` === key)) {
        corrections.push({
          type: "transcription",
          bitId: null,
          bitTitle: `"${c.from}" → "${c.to}"`,
          source: "universal",
          error: `Universal correction: "${c.from}" → "${c.to}"${c.pattern ? " (pattern)" : ""}`,
          severity: 10,
          correctionFrom: c.from,
          correctionTo: c.to,
          touchstoneId: null,
          touchstoneName: null,
          isUniversal: true,
          isPattern: !!c.pattern,
        });
      }
    }

    // Deduplicate by from→to
    const seen = new Map();
    for (const c of corrections) {
      const key = `${c.correctionFrom}→${c.correctionTo}`;
      if (!seen.has(key)) {
        seen.set(key, { ...c, touchstoneNames: [c.touchstoneName].filter(Boolean) });
      } else {
        const existing = seen.get(key);
        if (c.touchstoneName && !existing.touchstoneNames.includes(c.touchstoneName)) {
          existing.touchstoneNames.push(c.touchstoneName);
        }
        if (c.isUniversal) existing.isUniversal = true;
      }
    }

    return [...seen.values()];
  }, [touchstones, universalCorrections]);

  // Categorize issues (excluding trivial ones <= 10 chars)
  const categorized = useMemo(() => {
    const cats = { overlap: [], mismatch: [], missing: [], bounds: [], gap: [], join: [], transcription: [] };
    (validation.issues || []).filter((issue) => (issue.severity || 0) > 10).forEach((issue) => {
      if (issue.error.includes("Overlaps with")) cats.overlap.push(issue);
      else if (issue.error.includes("mismatch") || issue.error.includes("similarity")) cats.mismatch.push(issue);
      else if (issue.error.includes("not found") || issue.error.includes("No position")) cats.missing.push(issue);
      else cats.bounds.push(issue);
    });
    cats.gap = gapIssues.filter((g) => !g.approved);
    cats.join = joinSuggestions;
    cats.transcription = transcriptionIssues;
    return cats;
  }, [validation, gapIssues, joinSuggestions, transcriptionIssues]);

  const allIssues = useMemo(() => {
    const base = (validation.issues || []).filter((issue) => (issue.severity || 0) > 10);
    const unapprovedGaps = gapIssues.filter((g) => !g.approved);
    return [...base, ...unapprovedGaps, ...joinSuggestions, ...transcriptionIssues];
  }, [validation, gapIssues, joinSuggestions, transcriptionIssues]);

  const filteredIssues = (filter === "all"
    ? allIssues
    : categorized[filter] || [])
    .sort((a, b) => (b.severity || 0) - (a.severity || 0));

  const [lastFixResult, setLastFixResult] = useState(null); // {bitId, result: "fixed"|"no_match"|"no_transcript"|"no_bit"}

  const handleAutoFix = async (issue) => {
    const bit = topics.find((t) => t.id === issue.bitId);
    if (!bit) { setLastFixResult({ bitId: issue.bitId, result: "no_bit" }); return; }

    const transcript = transcriptMap[bit.sourceFile] || transcriptMap[bit.transcriptId];
    if (!transcript) { setLastFixResult({ bitId: issue.bitId, result: "no_transcript" }); return; }

    setAutoFixing(issue.bitId);
    try {
      const cleanText = transcript.text.replace(/\n/g, " ");
      const found = findTextPosition(bit.fullText, cleanText, bit.textPosition);

      if (found) {
        await onUpdateBitPosition(issue.bitId, { startChar: found.startChar, endChar: found.endChar });
        setLastFixResult({ bitId: issue.bitId, result: "fixed", method: found.method });
      } else {
        setLastFixResult({ bitId: issue.bitId, result: "no_match" });
      }
    } catch (err) {
      console.error("[AutoFix] Error:", err);
      setLastFixResult({ bitId: issue.bitId, result: "error" });
    }
    setAutoFixing(null);
  };

  // Smart position finder: tries multiple strategies to locate stored text in transcript.
  // The stored fullText is authoritative — we just need to find where it lives.
  const findTextPosition = (storedText, transcriptText, currentPos) => {
    const needle = storedText.trim();
    if (!needle) return null;

    // 1. Exact match
    const exact = transcriptText.indexOf(needle);
    if (exact !== -1) return { startChar: exact, endChar: exact + needle.length, method: "exact" };

    // 2. Whitespace-normalized match (collapse runs of whitespace to single space)
    const normalize = (s) => s.replace(/\s+/g, " ").trim();
    const normNeedle = normalize(needle);
    const normHaystack = normalize(transcriptText);
    const normPos = normHaystack.indexOf(normNeedle);
    if (normPos !== -1) {
      // Map normalized position back to original position
      let origIdx = 0, normIdx = 0;
      while (normIdx < normPos && origIdx < transcriptText.length) {
        if (/\s/.test(transcriptText[origIdx])) {
          while (origIdx < transcriptText.length && /\s/.test(transcriptText[origIdx])) origIdx++;
          normIdx++; // normalized has single space
        } else {
          origIdx++;
          normIdx++;
        }
      }
      const startChar = origIdx;
      // Now walk through the needle length in the original
      let needleNormIdx = 0;
      while (needleNormIdx < normNeedle.length && origIdx < transcriptText.length) {
        if (/\s/.test(transcriptText[origIdx])) {
          while (origIdx < transcriptText.length && /\s/.test(transcriptText[origIdx])) origIdx++;
          needleNormIdx++;
        } else {
          origIdx++;
          needleNormIdx++;
        }
      }
      return { startChar, endChar: origIdx, method: "whitespace-normalized" };
    }

    // 3. Anchor search: find a distinctive chunk from the stored text, then expand
    //    Use a ~80 char substring from 20% into the text (avoids noisy edges)
    const anchorLen = Math.min(80, Math.floor(needle.length * 0.4));
    if (anchorLen >= 30) {
      const anchorStart = Math.floor(needle.length * 0.2);
      const anchor = needle.substring(anchorStart, anchorStart + anchorLen);
      const anchorPos = transcriptText.indexOf(anchor);
      if (anchorPos !== -1) {
        // Found anchor — estimate full bit boundaries
        const estStart = Math.max(0, anchorPos - anchorStart);
        const estEnd = Math.min(transcriptText.length, estStart + needle.length);
        return { startChar: estStart, endChar: estEnd, method: "anchor" };
      }
      // Try normalized anchor
      const normAnchor = normalize(anchor);
      const normAnchorPos = normHaystack.indexOf(normAnchor);
      if (normAnchorPos !== -1) {
        // Map back to original
        let origI = 0, normI = 0;
        while (normI < normAnchorPos && origI < transcriptText.length) {
          if (/\s/.test(transcriptText[origI])) {
            while (origI < transcriptText.length && /\s/.test(transcriptText[origI])) origI++;
            normI++;
          } else { origI++; normI++; }
        }
        const estStart = Math.max(0, origI - anchorStart);
        const estEnd = Math.min(transcriptText.length, estStart + needle.length);
        return { startChar: estStart, endChar: estEnd, method: "anchor-normalized" };
      }
    }

    // 4. Neighborhood search: if we have a current position, search ±500 chars around it
    //    using word-level matching to find best alignment
    if (currentPos && currentPos.startChar != null) {
      const searchStart = Math.max(0, currentPos.startChar - 500);
      const searchEnd = Math.min(transcriptText.length, currentPos.endChar + 500);
      const neighborhood = transcriptText.substring(searchStart, searchEnd);

      const needleWords = needle.toLowerCase().match(/\b\w{2,}\b/g) || [];
      if (needleWords.length >= 3) {
        // Sliding window: find the window of ~needle.length chars with best word overlap
        const windowSize = needle.length;
        let bestScore = 0, bestOffset = 0;
        const step = Math.max(1, Math.floor(windowSize / 20));
        for (let off = 0; off <= neighborhood.length - Math.floor(windowSize * 0.5); off += step) {
          const window = neighborhood.substring(off, off + windowSize);
          const windowWords = window.toLowerCase().match(/\b\w{2,}\b/g) || [];
          const windowSet = new Set(windowWords);
          const overlap = needleWords.filter((w) => windowSet.has(w)).length;
          const score = overlap / needleWords.length;
          if (score > bestScore) { bestScore = score; bestOffset = off; }
        }
        if (bestScore >= 0.7) {
          const startChar = searchStart + bestOffset;
          const endChar = Math.min(transcriptText.length, startChar + needle.length);
          return { startChar, endChar, method: `neighborhood (${Math.round(bestScore * 100)}% words)` };
        }
      }
    }

    return null;
  };

  // Batch fix: mismatch — stored text is correct, find its exact position in transcript
  const handleBatchFixMismatch = async () => {
    const issues = categorized.mismatch;
    if (issues.length === 0) return;
    batchStopRef.current = false;
    setBatchFixing("mismatch");
    setBatchProgress({ done: 0, total: issues.length, fixed: 0, skipped: 0 });
    let fixed = 0, skipped = 0;
    for (let i = 0; i < issues.length; i++) {
      if (batchStopRef.current) break;
      const issue = issues[i];
      const bit = topics.find((t) => t.id === issue.bitId);
      if (!bit?.fullText) { skipped++; setBatchProgress({ done: i + 1, total: issues.length, fixed, skipped }); continue; }
      const transcript = transcriptMap[bit.sourceFile] || transcriptMap[bit.transcriptId];
      if (!transcript) { skipped++; setBatchProgress({ done: i + 1, total: issues.length, fixed, skipped }); continue; }
      const cleanText = transcript.text.replace(/\n/g, " ");
      const found = findTextPosition(bit.fullText, cleanText, bit.textPosition);
      if (found) {
        await onUpdateBitPosition(issue.bitId, { startChar: found.startChar, endChar: found.endChar });
        fixed++;
      } else {
        skipped++;
      }
      setBatchProgress({ done: i + 1, total: issues.length, fixed, skipped });
    }
    setBatchFixing(null);
    setBatchProgress(null);
  };

  // Batch fix: gaps — re-parse each gap region
  const handleBatchFixGaps = async () => {
    const issues = categorized.gap;
    if (issues.length === 0 || !onReParseGap) return;
    batchStopRef.current = false;
    setBatchFixing("gap");
    setBatchProgress({ done: 0, total: issues.length });
    for (let i = 0; i < issues.length; i++) {
      if (batchStopRef.current) break;
      const issue = issues[i];
      const transcript = transcriptMap[issue.source];
      if (!transcript) continue;
      const cleanText = transcript.text.replace(/\n/g, " ");
      const gapText = cleanText.substring(issue.gapStart, issue.gapEnd);
      await onReParseGap(gapText, issue.gapStart, issue.gapEnd, transcript.name, transcript.id);
      setBatchProgress({ done: i + 1, total: issues.length });
    }
    setBatchFixing(null);
    setBatchProgress(null);
  };

  // Batch fix: gaps via external LLM (Gemini/Claude)
  const handleBatchFixGapsExternal = async (provider, geminiModel) => {
    const issues = categorized.gap;
    if (issues.length === 0 || !onImportGapBits) return;
    batchStopRef.current = false;
    setBatchFixing("gap");
    setBatchProgress({ done: 0, total: issues.length });
    for (let i = 0; i < issues.length; i++) {
      if (batchStopRef.current) break;
      const issue = issues[i];
      const transcript = transcriptMap[issue.source];
      if (!transcript) continue;
      const cleanText = transcript.text.replace(/\n/g, " ");
      const gapText = cleanText.substring(issue.gapStart, issue.gapEnd);
      try {
        const data = {
          result: await callLlm({
            provider,
            system: SYSTEM_PARSE_V3,
            user: `Parse this comedy transcript excerpt:\n\n${gapText}`,
            ...(geminiModel ? parseGeminiVariant(geminiModel) : {}),
          }),
        };
        let parsed;
        try { parsed = JSON.parse(data.result); } catch { parsed = extractCompleteJsonObjects(data.result); }
        if (Array.isArray(parsed) && parsed.length > 0) {
          await onImportGapBits(parsed, issue.gapStart, issue.gapEnd, transcript.name, transcript.id);
        }
      } catch (e) {
        console.error(`[BatchGapExternal] Error on gap ${i + 1}:`, e.message);
      }
      setBatchProgress({ done: i + 1, total: issues.length });
    }
    setBatchFixing(null);
    setBatchProgress(null);
  };

  // Batch fix: joins — auto-join each group of adjacent bits
  const handleBatchFixJoins = async () => {
    const issues = categorized.join;
    if (issues.length === 0 || !onJoinBits) return;
    batchStopRef.current = false;
    setBatchFixing("join");
    setBatchProgress({ done: 0, total: issues.length });
    for (let i = 0; i < issues.length; i++) {
      if (batchStopRef.current) break;
      const issue = issues[i];
      const bitsToJoin = issue.joinBitIds.map((id) => topics.find((t) => t.id === id)).filter(Boolean);
      if (bitsToJoin.length < 2) { setBatchProgress({ done: i + 1, total: issues.length }); continue; }
      bitsToJoin.sort((a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0));
      const transcript = transcriptMap[bitsToJoin[0].sourceFile] || transcriptMap[bitsToJoin[0].transcriptId];
      const cleanText = transcript ? transcript.text.replace(/\n/g, " ") : "";
      const startChar = bitsToJoin[0].textPosition?.startChar || 0;
      const endChar = bitsToJoin[bitsToJoin.length - 1].textPosition?.endChar || 0;
      const joinedBit = {
        title: bitsToJoin[0].title,
        fullText: cleanText ? cleanText.substring(startChar, endChar) : bitsToJoin.map((b) => b.fullText).join(" "),
        summary: bitsToJoin[0].summary,
        tags: [...new Set(bitsToJoin.flatMap((b) => b.tags || []))],
        keywords: [...new Set(bitsToJoin.flatMap((b) => b.keywords || []))],
        textPosition: { startChar, endChar },
        sourceFile: bitsToJoin[0].sourceFile,
        transcriptId: bitsToJoin[0].transcriptId,
        editHistory: [{ timestamp: Date.now(), action: "join", details: { joined: bitsToJoin.map((b) => b.id) } }],
      };
      await onJoinBits(bitsToJoin, joinedBit);
      setBatchProgress({ done: i + 1, total: issues.length });
    }
    setBatchFixing(null);
    setBatchProgress(null);
  };

  // Batch fix: overlaps — find large double-parsed bits trampling smaller ones, delete the large one
  const handleBatchFixOverlaps = async () => {
    const issues = categorized.overlap;
    if (issues.length === 0 || !onDeleteBit) return;
    batchStopRef.current = false;
    setBatchFixing("overlap");

    const bitsToDelete = new Set();
    for (const issue of issues) {
      const bitA = topics.find((t) => t.id === issue.bitId);
      const bitB = topics.find((t) => t.id === issue.overlappingBitId);
      if (!bitA || !bitB) continue;
      if (bitsToDelete.has(bitA.id) || bitsToDelete.has(bitB.id)) continue;

      const startA = bitA.textPosition?.startChar || 0;
      const endA = bitA.textPosition?.endChar || 0;
      const startB = bitB.textPosition?.startChar || 0;
      const endB = bitB.textPosition?.endChar || 0;
      const sizeA = endA - startA;
      const sizeB = endB - startB;
      const overlapStart = Math.max(startA, startB);
      const overlapEnd = Math.min(endA, endB);
      const overlapSize = Math.max(0, overlapEnd - overlapStart);
      const smallerSize = Math.min(sizeA, sizeB);

      // If overlap covers >50% of the smaller bit, delete the larger (likely double-parse)
      if (smallerSize > 0 && overlapSize / smallerSize > 0.5) {
        bitsToDelete.add(sizeA >= sizeB ? bitA.id : bitB.id);
      }
    }

    setBatchProgress({ done: 0, total: bitsToDelete.size });
    let done = 0;
    for (const bitId of bitsToDelete) {
      if (batchStopRef.current) break;
      await onDeleteBit(bitId);
      done++;
      setBatchProgress({ done, total: bitsToDelete.size });
    }

    setBatchFixing(null);
    setBatchProgress(null);
  };

  const categoryColors = {
    overlap: { bg: "#ff6b6b", label: "Overlap" },
    mismatch: { bg: "#ffa94d", label: "Text Mismatch" },
    missing: { bg: "#a78bfa", label: "Missing Data" },
    bounds: { bg: "#74c0fc", label: "Bounds Error" },
    gap: { bg: "#c4b5fd", label: "Gap" },
    join: { bg: "#4ecdc4", label: "Join" },
    transcription: { bg: "#f783ac", label: "Transcription" },
  };

  const batchFixLabels = {
    mismatch: "Fix All Mismatches",
    gap: "Re-parse All Gaps",
    join: "Join All",
    overlap: "Fix Overlaps",
  };

  const getIssueCategory = (issue) => {
    if (issue.type === "transcription") return "transcription";
    if (issue.type === "join") return "join";
    if (issue.type === "gap") return "gap";
    if (issue.error.includes("Overlaps with")) return "overlap";
    if (issue.error.includes("mismatch") || issue.error.includes("similarity")) return "mismatch";
    if (issue.error.includes("not found") || issue.error.includes("No position")) return "missing";
    return "bounds";
  };

  return {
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
  };
}

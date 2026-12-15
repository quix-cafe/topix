import { useCallback } from "react";
import { parseTranscriptV2 } from "../../api/engine";
import { saveVaultState } from "../../storage/database";
import { collectPriorTouchstones, withPriorTouchstones } from "./priorTouchstones";

/**
 * Transcript parsing. All LLM work happens server-side (POST /api/v2/parse): a full
 * single-pass parse for unparsed transcripts, or a gap parse that only covers text no
 * existing bit spans. New bits are saved, added to state, and live-matched.
 */

const normBitText = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();

function appendUniqueBits(prev, incoming) {
  const existingIds = new Set(prev.map((b) => b.id));
  const existingKeys = new Set(
    prev.map((b) => `${b.sourceFile || ""}::${normBitText(b.fullText)}`)
  );
  const toAdd = [];
  for (const bit of incoming) {
    if (!bit || existingIds.has(bit.id)) continue;
    const key = `${bit.sourceFile || ""}::${normBitText(bit.fullText)}`;
    if (normBitText(bit.fullText) && existingKeys.has(key)) continue;
    existingIds.add(bit.id);
    existingKeys.add(key);
    toAdd.push(bit);
  }
  return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
}

/** Spans of `tr` already covered by parsed bits. */
function coveredRangesFor(tr, topics) {
  return topics
    .filter((b) => (b.sourceFile === tr.name || b.transcriptId === tr.id) && b.textPosition && b.textPosition.endChar > b.textPosition.startChar)
    .map((b) => ({ startChar: b.textPosition.startChar, endChar: b.textPosition.endChar }));
}

export function useParsing(ctx, matchBitLiveRef) {
  const { dispatch, stateRef, setShouldStop, abortControllerRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });
  const update = (field, fn) => dispatch({ type: 'UPDATE', field, fn });

  /** Parse `tr` on the server (gaps only when `coveredRanges` is non-empty) and add the bits. */
  const parseOnServer = useCallback(async (tr, coveredRanges, controller) => {
    const selectedModel = stateRef.current.selectedModel;
    const res = await parseTranscriptV2({
      transcriptId: tr.id,
      sourceFile: tr.name,
      text: tr.text,
      model: selectedModel,
      coveredRanges,
      signal: controller.signal,
    });
    const bits = Array.isArray(res?.bits) ? res.bits : [];
    if (bits.length > 0) {
      const hadOtherBits = stateRef.current.topics.length > 0;
      update('topics', (prev) => appendUniqueBits(prev, bits));
      update('foundBits', (prev) => appendUniqueBits(prev, bits));
      // Live-match each new bit against the rest of the corpus (as the old streaming parser did)
      // One server job for all of them (saves them server-side first)
      const matchBitLive = matchBitLiveRef.current;
      if (matchBitLive && hadOtherBits) {
        matchBitLive(bits, null, controller.signal)
          .catch((err) => { if (err.name !== "AbortError") console.error("Live match error:", err); });
      }
    }
    return { bits, coveragePercent: res?.coveragePercent ?? 0, gapParse: Boolean(res?.gapParse), model: selectedModel };
  }, []);

  const parseAll = useCallback(async (transcriptSubset) => {
    const toProcess = transcriptSubset || stateRef.current.transcripts;
    if (toProcess.length === 0) { set('status', "No transcripts to parse."); return; }

    set('processing', true);
    setShouldStop(false);
    set('foundBits', []);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    for (const tr of toProcess) {
      if (stateRef.current.shouldStop) { set('status', "Processing stopped by user."); break; }
      try {
        try { sessionStorage.setItem("topix-parsing", JSON.stringify({ transcript: tr.name, startedAt: Date.now() })); } catch {}
        const covered = coveredRangesFor(tr, stateRef.current.topics);
        set('status', `${covered.length ? "Parsing gaps in" : "Parsing"} "${tr.name}" with ${stateRef.current.selectedModel}...`);
        set('huntProgress', null);
        set('streamingProgress', { status: "parsing", currentBit: 0, totalBits: 0, streamedText: "" });
        const { bits, coveragePercent, gapParse } = await parseOnServer(tr, covered, controller);
        set('status', `"${tr.name}": ${bits.length} ${gapParse ? "new " : ""}bits, ${coveragePercent}% coverage`);
      } catch (err) {
        if (err.name === "AbortError") { set('status', "Processing stopped by user."); break; }
        set('status', `Error parsing "${tr.name}": ${err.message}`);
      }
    }

    try { sessionStorage.removeItem("topix-parsing"); } catch {}
    if (!stateRef.current.shouldStop) set('status', "Done! Bits parsed and matched in real-time. Check the Database and Graph tabs.");
    set('streamingProgress', null);
    set('processing', false);
    setShouldStop(false);
    abortControllerRef.current = null;
  }, [parseOnServer]);

  const parseUnparsed = useCallback(() => {
    const s = stateRef.current;
    const unparsed = s.transcripts.filter((tr) => !s.topics.some((t) => t.sourceFile === tr.name || t.transcriptId === tr.id));
    if (unparsed.length === 0) { set('status', "All transcripts already parsed."); return; }
    return parseAll(unparsed);
  }, [parseAll]);

  const reParseTranscript = useCallback(async (tr) => {
    setShouldStop(false);
    set('processing', true);
    set('huntProgress', null);
    set('streamingProgress', { status: "parsing", currentBit: 0, totalBits: 0, streamedText: "" });
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      // Clear existing bits, their matches, and stale references from touchstones
      const existingBitIds = new Set(stateRef.current.topics.filter(t => t.sourceFile === tr.name || t.transcriptId === tr.id).map(t => t.id));
      if (existingBitIds.size > 0) {
        // Keep their touchstone links on the transcript, to re-apply to the new bits
        const s = stateRef.current;
        const prior = collectPriorTouchstones(s, existingBitIds);
        if (prior.length) {
          const transcripts = s.transcripts.map((t) => (t.id === tr.id ? withPriorTouchstones(t, prior) : t));
          dispatch({ type: 'MERGE', payload: { transcripts } });
          await saveVaultState({ transcripts });
        }
        update('topics', prev => prev.filter(t => !existingBitIds.has(t.id)));
        update('matches', prev => prev.filter(m => !existingBitIds.has(m.sourceId) && !existingBitIds.has(m.targetId)));
        update('touchstones', prev => {
          const clean = list => (list || []).map(ts => {
            const staleBits = (ts.bitIds || []).filter(id => existingBitIds.has(id));
            if (staleBits.length === 0) return ts;
            const instances = (ts.instances || []).filter(i => !existingBitIds.has(i.bitId));
            return { ...ts, bitIds: ts.bitIds.filter(id => !existingBitIds.has(id)), instances, frequency: instances.length };
          });
          return { ...prev, confirmed: clean(prev.confirmed), possible: clean(prev.possible), rejected: prev.rejected || [] };
        });
      }

      set('status', `Re-parsing "${tr.name}" with ${stateRef.current.selectedModel}...`);
      const { bits, coveragePercent } = await parseOnServer(tr, [], controller);
      set('status', `Re-parsed "${tr.name}": ${bits.length} bits, ${coveragePercent}% coverage`);
    } catch (err) {
      if (err.name !== "AbortError") set('status', `Error re-parsing "${tr.name}": ${err.message}`);
    } finally {
      set('processing', false);
      set('streamingProgress', null);
      abortControllerRef.current = null;
    }
  }, [parseOnServer]);

  return { parseAll, parseUnparsed, reParseTranscript };
}

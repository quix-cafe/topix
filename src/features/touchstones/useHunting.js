import { useCallback, useRef } from "react";
import { callOllama, uid } from "../../llm/ollama";
import { SYSTEM_HUNT_BATCH } from "../../llm/prompts";

import { recalcMatchScores } from "../../engine/touchstoneDetector";
import { getHybridCandidatesV2 } from "../../api/engine";
import { cancelJob, getActiveHunt, jobEventsUrl, startHunt, TERMINAL_JOB_STATES } from "../../api/jobs";

export function useHunting(ctx) {
  const { dispatch, stateRef, addDebugEntry, huntControllerRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });
  const update = (field, fn) => dispatch({ type: 'UPDATE', field, fn });

  /**
   * Immediately absorb a bit into any touchstone that contains a strong match target.
   * For confirmed touchstones, target must be core, sainted, or blessed.
   * For possible touchstones, any member qualifies.
   */
  const absorbIntoTouchstones = useCallback((bit, strongMatchTargets) => {
    if (strongMatchTargets.length === 0) return;
    const ts = stateRef.current.touchstones || {};
    const allTouchstones = [...(ts.confirmed || []), ...(ts.possible || [])];
    const absorbed = new Set();
    for (const { targetId, mp, rel } of strongMatchTargets) {
      for (const touchstone of allTouchstones) {
        if (absorbed.has(touchstone.id)) continue;
        if (!touchstone.bitIds.includes(targetId)) continue;
        if (touchstone.bitIds.includes(bit.id)) continue;
        const removedSet = new Set(touchstone.removedBitIds || []);
        if (removedSet.has(bit.id)) continue;

        // For confirmed touchstones, only absorb if target is core, sainted, or blessed
        if (touchstone.category === 'confirmed') {
          const coreSet = new Set(touchstone.coreBitIds || []);
          const saintedIds = new Set((touchstone.instances || []).filter(i => i.communionStatus === 'sainted').map(i => i.bitId));
          const blessedIds = new Set((touchstone.instances || []).filter(i => i.communionStatus === 'blessed').map(i => i.bitId));
          if (!coreSet.has(targetId) && !saintedIds.has(targetId) && !blessedIds.has(targetId)) continue;
        }

        absorbed.add(touchstone.id);
        const category = touchstone.category || 'possible';
        const newInstance = {
          bitId: bit.id, sourceFile: bit.sourceFile, title: bit.title,
          instanceNumber: touchstone.instances.length + 1,
          confidence: mp / 100, relationship: rel,
        };
        update('touchstones', (prev) => {
          const list = prev[category] || [];
          // Re-check in the updater since state may have changed between dispatch calls
          const existing = list.find(t => t.id === touchstone.id);
          if (!existing || existing.bitIds.includes(bit.id)) return prev;
          return {
            ...prev,
            [category]: list.map(t => t.id !== touchstone.id ? t : {
              ...t,
              bitIds: [...t.bitIds, bit.id],
              instances: [...t.instances, newInstance],
              frequency: t.instances.length + 1,
            }),
          };
        });
        console.log(`[Absorb] "${bit.title}" into ${category} "${touchstone.name}" (${mp}% ${rel})`);
      }
    }
  }, []);

  /**
   * Auto-absorb orphan bits that match 90%+ to 2+ bits in the same touchstone.
   * Stricter than absorbAllUnmatched — requires convergent evidence from multiple members.
   */
  const autoAbsorbConvergent = useCallback(() => {
    const s = stateRef.current;
    const ts = s.touchstones || {};
    const allTouchstones = [...(ts.confirmed || []), ...(ts.possible || [])];
    const touchstoneBitIds = new Set(allTouchstones.flatMap(t => t.bitIds));
    const bitsById = new Map(s.topics.map(b => [b.id, b]));

    // Build map: bitId → touchstoneId for all touchstone members
    const bitToTsId = new Map();
    for (const touchstone of allTouchstones) {
      for (const bid of touchstone.bitIds) bitToTsId.set(bid, touchstone.id);
    }

    // For each orphan bit, collect 90%+ matches grouped by touchstone
    const orphans = s.topics.filter(b => !touchstoneBitIds.has(b.id));
    let totalAbsorbed = 0;

    for (const bit of orphans) {
      const tsMatchCounts = new Map(); // tsId → [{ targetId, mp, rel }]
      for (const m of (s.matches || [])) {
        const mp = m.matchPercentage || (m.confidence || 0) * 100;
        if (mp < 90) continue;
        let otherId = null;
        if (m.sourceId === bit.id) otherId = m.targetId;
        else if (m.targetId === bit.id) otherId = m.sourceId;
        else continue;

        const tsId = bitToTsId.get(otherId);
        if (!tsId) continue;
        if (!tsMatchCounts.has(tsId)) tsMatchCounts.set(tsId, []);
        tsMatchCounts.get(tsId).push({ targetId: otherId, mp: Math.round(mp), rel: m.relationship || 'same_bit' });
      }

      // Absorb if 2+ matches point to the same touchstone
      for (const [tsId, targets] of tsMatchCounts) {
        if (targets.length < 2) continue;
        const touchstone = allTouchstones.find(t => t.id === tsId);
        if (!touchstone) continue;
        if (touchstone.bitIds.includes(bit.id)) continue;
        const removedSet = new Set(touchstone.removedBitIds || []);
        if (removedSet.has(bit.id)) continue;

        // Convergent evidence (2+ members at 90%+) is strong enough —
        // skip the core/sainted/blessed gate that blocks single-match absorption
        const best = targets.sort((a, b) => b.mp - a.mp)[0];
        const category = touchstone.category || 'possible';
        const newInstance = {
          bitId: bit.id, sourceFile: bit.sourceFile, title: bit.title,
          instanceNumber: touchstone.instances.length + 1,
          confidence: best.mp / 100, relationship: best.rel,
        };
        update('touchstones', (prev) => {
          const list = prev[category] || [];
          const existing = list.find(t => t.id === tsId);
          if (!existing || existing.bitIds.includes(bit.id)) return prev;
          return {
            ...prev,
            [category]: list.map(t => t.id !== tsId ? t : {
              ...t,
              bitIds: [...t.bitIds, bit.id],
              instances: [...t.instances, newInstance],
              frequency: t.instances.length + 1,
            }),
          };
        });
        console.log(`[AutoAbsorb] "${bit.title}" into ${category} "${touchstone.name}" (convergent: ${targets.length} matches, best ${best.mp}%)`);
        touchstoneBitIds.add(bit.id);
        totalAbsorbed++;
        break; // only absorb into one touchstone per bit
      }
    }

    if (totalAbsorbed > 0) {
      console.log(`[AutoAbsorb] Convergent absorption: ${totalAbsorbed} bit(s)`);
    }
    return totalAbsorbed;
  }, [absorbIntoTouchstones]);

  /**
   * Hunting runs as a server job (backend/app/services/hunt.py — same prompt, candidates,
   * score validation and absorption rules as the old browser loop). The job writes matches and
   * touchstone absorptions to the vault, which reach this tab through live sync; here we only
   * start it, mirror its progress into `huntProgress`, and cancel it on Stop / Hard stop.
   * It keeps running if the tab closes; a reloaded tab re-attaches (resumeHunt).
   */
  const watching = useRef(null);

  const watchHunt = useCallback((job) => {
    if (watching.current === job.id) return;
    watching.current = job.id;
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      cancelJob(job.id).catch((err) => console.warn("[Hunt] Cancel failed:", err.message));
    };
    set('processing', true);
    huntControllerRef.current = { abort: stop };
    set('huntProgress', {
      current: job.progress_current || 0, total: job.progress_total || 0, found: job.found || 0,
      recentMatches: [], lastPrompt: null, lastResponse: null, status: job.message || 'Starting hunt…',
    });

    const es = new EventSource(jobEventsUrl(job.id));
    const finish = (status) => {
      es.close();
      if (watching.current === job.id) watching.current = null;
      if (huntControllerRef.current?.abort === stop) huntControllerRef.current = null;
      set('processing', false);
      update('huntProgress', (prev) => prev && ({ ...prev, status }));
    };
    es.onmessage = (ev) => {
      let e;
      try { e = JSON.parse(ev.data); } catch { return; }
      if (e.error && !e.status) { finish(`Hunt: ${e.error}`); return; }
      if (stateRef.current.shouldStop) stop();
      update('huntProgress', (prev) => {
        const p = prev || {};
        const seen = new Set((p.recentMatches || []).map((m) => `${m.sourceTitle}|${m.candidateTitle}`));
        const fresh = (e.recentMatches || []).filter((m) => !seen.has(`${m.sourceTitle}|${m.candidateTitle}`));
        return {
          ...p,
          current: e.progress_current ?? p.current,
          total: e.progress_total ?? p.total,
          found: e.found ?? e.result?.found ?? p.found,
          status: e.status === 'running' && e.message ? e.message : p.status,
          ...(e.lastPrompt !== undefined ? { lastPrompt: e.lastPrompt } : {}),
          ...(e.lastResponse !== undefined ? { lastResponse: e.lastResponse } : {}),
          recentMatches: fresh.length ? [...(p.recentMatches || []), ...fresh].slice(-20) : p.recentMatches,
        };
      });
      if (!TERMINAL_JOB_STATES.includes(e.status)) return;
      if (e.status === 'completed') {
        update('huntProgress', (prev) => prev && ({ ...prev, current: prev.total, found: e.result?.found ?? prev.found }));
        finish(e.result?.status || 'Done.');
      } else if (e.status === 'cancelled') finish('Stopped.');
      else if (e.status === 'interrupted') finish('Hunt interrupted (server restarted).');
      else finish(`Hunt failed: ${e.error || 'unknown error'}`);
    };
  }, []);

  const runServerHunt = useCallback(async (transcript) => {
    const s = stateRef.current;
    if (s.processing) return;
    try {
      const job = await startHunt({
        model: s.selectedModel,
        ...(transcript ? { transcript: { id: transcript.id, name: transcript.name } } : {}),
      });
      watchHunt(job);
    } catch (err) {
      if (err.status === 409) {
        const active = await getActiveHunt().catch(() => null);
        if (active) { watchHunt(active); return; }
      }
      set('huntProgress', { current: 0, total: 0, found: 0, status: `Couldn't start hunt: ${err.message}` });
    }
  }, [watchHunt]);

  const huntTouchstones = useCallback(() => runServerHunt(null), [runServerHunt]);
  const huntTranscript = useCallback((transcript) => runServerHunt(transcript), [runServerHunt]);

  /** Re-attach to a hunt that is still running on the server (after a reload / in another tab). */
  const resumeHunt = useCallback(async () => {
    const active = await getActiveHunt().catch(() => null);
    if (active) watchHunt(active);
  }, [watchHunt]);

  const matchBitLive = useCallback(async (newBit, existingTopics, signal) => {
    try {
      if (signal?.aborted) return;
      const crossTranscript = existingTopics.filter((b) => b.sourceFile !== newBit.sourceFile);
      if (crossTranscript.length === 0) return;

      const newBitWords = (newBit.fullText || "").split(/\s+/).length;
      if (newBitWords < 15) return;

      // Server hybrid retrieval (dense + BM25) over the mirrored corpus; the new bit is
      // embedded server-side on the way in.
      let candidates;
      try {
        set('status', `Matching "${newBit.title}" — finding candidates...`);
        const res = await getHybridCandidatesV2({
          bits: [newBit],
          queryBitIds: [newBit.id],
          topK: 10,
          crossTranscriptOnly: true,
          embedModel: stateRef.current.embeddingModel || "qwen3-embedding:0.6b",
          signal,
        });
        const byId = new Map(crossTranscript.map((b) => [b.id, b]));
        candidates = (res?.candidatesByBitId?.[newBit.id] || []).map((n) => byId.get(n.bitId)).filter(Boolean);
        set('status', `Matching "${newBit.title}" — ${candidates.length} candidates`);
      } catch (err) {
        if (err.name !== "AbortError") console.warn("[MatchLive] Candidate retrieval failed; skipping live match:", err.message);
        return;
      }

      // Filter out very short candidates
      candidates = candidates.filter(c => (c.fullText || "").split(/\s+/).length >= 15);
      if (candidates.length === 0) return;

      // Batch match: single LLM call for all candidates (same approach as Hunt)
      const selectedModel = stateRef.current.selectedModel;
      const debugMode = stateRef.current.debugMode;

      set('status', `Matching "${newBit.title}" — batch comparing ${candidates.length} candidates...`);

      try {
        const candidateList = candidates.map((c, i) =>
          `CANDIDATE ${i + 1}:\nTitle: ${c.title}\nFull text: ${c.fullText}`
        ).join('\n\n');

        const userMsg = `SOURCE BIT:\nTitle: ${newBit.title}\nFull text: ${newBit.fullText}\n\n${candidateList}`;

        const result = await callOllama(SYSTEM_HUNT_BATCH, userMsg, () => {}, selectedModel, debugMode ? addDebugEntry : null, signal);
        const hits = Array.isArray(result) ? result : [result];

        const rawMatches = [];
        for (const hit of hits) {
          if (!hit || typeof hit.match_percentage !== 'number' || typeof hit.candidate !== 'number') continue;
          const candIdx = hit.candidate - 1;
          if (candIdx < 0 || candIdx >= candidates.length) continue;
          const mp = Math.round(hit.match_percentage);
          const rel = hit.relationship || 'none';
          if (mp < 75 || (rel !== 'same_bit' && rel !== 'evolved')) continue;

          rawMatches.push({
            id: uid(),
            sourceId: newBit.id,
            targetId: candidates[candIdx].id,
            confidence: mp / 100,
            matchPercentage: mp,
            relationship: rel,
            reason: hit.reason || '',
            timestamp: Date.now(),
          });
        }

        // Validate LLM scores against actual text overlap before storing
        const allBits = [newBit, ...candidates];
        const { updated: validated, stats } = recalcMatchScores(rawMatches, allBits);
        if (stats.capped > 0 || stats.removed > 0) {
          console.log(`[MatchLive] Score validation: ${stats.capped} capped, ${stats.removed} removed, ${stats.unchanged} unchanged`);
        }

        const strongMatchTargets = [];
        for (const m of validated) {
          update('matches', (prev) => [...prev, m]);
          if (m.matchPercentage >= 85) strongMatchTargets.push({ targetId: m.targetId, mp: m.matchPercentage, rel: m.relationship });
          console.log(`[MatchLive] "${newBit.title}" vs "${candidates.find(c => c.id === m.targetId)?.title}": ${m.matchPercentage}% (${m.relationship})${m._priorMatchPercentage ? ` [LLM: ${m._priorMatchPercentage}%]` : ''}`);
        }

        // Immediate touchstone absorption (using validated scores)
        absorbIntoTouchstones(newBit, strongMatchTargets);

        set('status', `Matched "${newBit.title}" — ${validated.length} match(es) from ${candidates.length} candidates`);
      } catch (err) {
        if (err.name === "AbortError") return;
        console.error(`[MatchLive] Batch error for "${newBit.title}":`, err.message);
      }
    } catch (err) {
      if (err.name === "AbortError") return;
      console.error("Error matching bit live:", err);
    }
  }, [addDebugEntry, absorbIntoTouchstones]);

  /**
   * Scan all matches for bits that are bit-matched (85%+ same_bit/evolved)
   * to a touchstone member but not yet in that touchstone. Absorb them.
   */
  const absorbAllUnmatched = useCallback(() => {
    const s = stateRef.current;
    const ts = s.touchstones || {};
    const allTouchstones = [...(ts.confirmed || []), ...(ts.possible || [])];
    const touchstoneBitIds = new Set(allTouchstones.flatMap(t => t.bitIds));
    const bitsById = new Map(s.topics.map(b => [b.id, b]));
    let totalAbsorbed = 0;

    for (const m of (s.matches || [])) {
      const mp = m.matchPercentage || (m.confidence || 0) * 100;
      if (mp < 85) continue;
      const rel = m.relationship;
      if (rel !== 'same_bit' && rel !== 'evolved') continue;

      // Check both directions: if one end is in a touchstone and the other isn't
      const srcInTs = touchstoneBitIds.has(m.sourceId);
      const tgtInTs = touchstoneBitIds.has(m.targetId);

      if (srcInTs && !tgtInTs) {
        const bit = bitsById.get(m.targetId);
        if (bit) {
          absorbIntoTouchstones(bit, [{ targetId: m.sourceId, mp: Math.round(mp), rel }]);
          touchstoneBitIds.add(m.targetId); // track so we don't double-absorb
          totalAbsorbed++;
        }
      } else if (tgtInTs && !srcInTs) {
        const bit = bitsById.get(m.sourceId);
        if (bit) {
          absorbIntoTouchstones(bit, [{ targetId: m.targetId, mp: Math.round(mp), rel }]);
          touchstoneBitIds.add(m.sourceId);
          totalAbsorbed++;
        }
      }
    }

    // Also run convergent absorption for orphans with 2+ matches to same touchstone
    totalAbsorbed += autoAbsorbConvergent();

    set('status', totalAbsorbed > 0
      ? `Absorbed ${totalAbsorbed} bit(s) into touchstones`
      : 'No unmatched bits to absorb — all strong matches already in touchstones');
    return totalAbsorbed;
  }, [absorbIntoTouchstones, autoAbsorbConvergent]);

  return { huntTouchstones, huntTranscript, resumeHunt, matchBitLive, absorbAllUnmatched };
}

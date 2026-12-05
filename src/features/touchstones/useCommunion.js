import { useCallback } from "react";
import { communeBits, communeTouchstones, synthesizeTouchstone, watchJob } from "../../api/jobs";
import { saveVaultState } from "../../storage/database";
import { pruneWeakBits, recalcMatchScores, rebuildMatchInfo } from "../../engine/touchstoneDetector";

export function useCommunion(ctx) {
  const { dispatch, stateRef, setShouldStop } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  /**
   * Communion and synthesis run as server jobs (backend/app/services/communion.py — same
   * prompts and rules as before). Each result is written as it is produced and reaches this
   * tab through live sync; here we start the job, show its progress in the status line, and
   * cancel it when Stop is pressed.
   */
  const runJob = async (start, { exclusive = false, label = "Job" } = {}) => {
    if (exclusive) {
      if (stateRef.current.processing) return null;
      set('processing', true);
      setShouldStop(false);
    }
    try {
      const job = await start(stateRef.current.selectedModel);
      const stop = new AbortController();
      const final = await watchJob(job, (e) => {
        if (e.status === 'running' && e.message && e.progress_total) set('status', e.message);
        if (stateRef.current.shouldStop) stop.abort();
      }, stop.signal).catch((err) => {
        if (err.name === 'AbortError') return { status: 'cancelled' };
        throw err;
      });
      if (final.status === 'completed') {
        if (final.result?.status) set('status', final.result.status);
        return final.result;
      }
      set('status', final.status === 'cancelled' ? `${label} stopped.` : `${label} failed: ${final.error || final.status}`);
      return null;
    } catch (err) {
      set('status', `${label} failed: ${err.message}`);
      return null;
    } finally {
      if (exclusive) {
        set('processing', false);
        setShouldStop(false);
      }
    }
  };

  const handleCommuneBit = useCallback((bitId) =>
    runJob((model) => communeBits({ model, bit_id: bitId }), { label: 'Communion' }), []);

  const handleMassCommunion = useCallback(() =>
    runJob((model) => communeBits({ model }), { exclusive: true, label: 'Mass communion' }), []);

  const handleCommuneTouchstone = useCallback((touchstoneId) =>
    runJob((model) => communeTouchstones({ model, touchstone_id: touchstoneId }), { label: 'Touchstone communion' }), []);

  const handleSynthesizeTouchstone = useCallback((touchstoneId) =>
    runJob((model) => synthesizeTouchstone(touchstoneId, { model }), { exclusive: true, label: 'Synthesis' }), []);

  const handleMassTouchstoneCommunion = useCallback(() =>
    runJob((model) => communeTouchstones({ model }), { exclusive: true, label: 'Mass touchstone communion' }), []);

  const handlePruneTouchstone = useCallback((touchstoneId) => {
    const s = stateRef.current;
    const allTs = [...(s.touchstones.confirmed || []), ...(s.touchstones.possible || []), ...(s.touchstones.rejected || [])];
    const ts = allTs.find(t => t.id === touchstoneId);
    if (!ts) return;

    // Step 1: Recalc match scores for this touchstone's bits (caps inflated LLM scores)
    const bitIdSet = new Set(ts.bitIds);
    const touchstoneMatches = s.matches.filter(m => bitIdSet.has(m.sourceId) && bitIdSet.has(m.targetId));
    const otherMatches = s.matches.filter(m => !(bitIdSet.has(m.sourceId) && bitIdSet.has(m.targetId)));
    const { updated: recalcedMatches, stats: recalcStats } = recalcMatchScores(touchstoneMatches, s.topics);
    const updatedMatches = [...otherMatches, ...recalcedMatches];

    // Step 2: Rebuild touchstone matchInfo from recalced matches
    const rebuiltTs = rebuildMatchInfo(ts, recalcedMatches);

    // Step 3: Prune weak bits using corrected match data
    const { pruned, removed, details } = pruneWeakBits(rebuiltTs, updatedMatches, s.topics);

    for (const d of details) {
      console.log(`[Prune] Removed "${d.title}": anchorSim=${(d.anchorSim * 100).toFixed(0)}%, avgSim=${(d.avgSim * 100).toFixed(0)}%, neighbors=${d.neighbors}, threshold=${(d.threshold * 100).toFixed(0)}%`);
    }

    // Step 4: Rebuild matchInfo again on the pruned result
    const remainingBitIds = new Set(pruned.bitIds);
    const finalTsMatches = updatedMatches.filter(m => remainingBitIds.has(m.sourceId) && remainingBitIds.has(m.targetId));
    const finalTs = rebuildMatchInfo(pruned, finalTsMatches);

    const curTouchstones = stateRef.current.touchstones;
    const applyUpdate = (list) => list.map(t => t.id === touchstoneId ? finalTs : t).filter(Boolean);
    const updatedTouchstones = {
      confirmed: applyUpdate(curTouchstones.confirmed || []),
      possible: applyUpdate(curTouchstones.possible || []),
      rejected: applyUpdate(curTouchstones.rejected || []),
    };

    dispatch({ type: 'MERGE', payload: { touchstones: updatedTouchstones, matches: updatedMatches } });

    const s2 = stateRef.current;
    saveVaultState({ topics: s2.topics, matches: updatedMatches, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);

    const scoreParts = [];
    if (recalcStats.capped > 0) scoreParts.push(`${recalcStats.capped} scores capped`);
    if (recalcStats.downgraded > 0) scoreParts.push(`${recalcStats.downgraded} downgraded`);
    if (recalcStats.removed > 0) scoreParts.push(`${recalcStats.removed} matches removed`);
    const prunePart = removed.length > 0 ? `removed ${removed.length} bit(s)` : 'no bits pruned';
    set('status', `"${ts.name}": ${prunePart}${scoreParts.length ? `, ${scoreParts.join(', ')}` : ''}.`);
    return { removed: removed.length };
  }, []);

  const handleMassPrune = useCallback(() => {
    const s = stateRef.current;
    const categories = ['confirmed', 'possible', 'rejected'];
    let totalRemoved = 0, totalPruned = 0, totalCapped = 0;

    let currentMatches = [...s.matches];
    const updatedTouchstones = { ...s.touchstones };

    for (const cat of categories) {
      updatedTouchstones[cat] = (s.touchstones[cat] || []).map(ts => {
        const bitIdSet = new Set(ts.bitIds);
        const tsMatches = currentMatches.filter(m => bitIdSet.has(m.sourceId) && bitIdSet.has(m.targetId));
        const otherMatches = currentMatches.filter(m => !(bitIdSet.has(m.sourceId) && bitIdSet.has(m.targetId)));
        const { updated: recalced, stats } = recalcMatchScores(tsMatches, s.topics);
        currentMatches = [...otherMatches, ...recalced];
        totalCapped += stats.capped;

        const rebuilt = rebuildMatchInfo(ts, recalced);
        const { pruned, removed, details } = pruneWeakBits(rebuilt, currentMatches, s.topics);
        if (removed.length > 0) {
          totalRemoved += removed.length;
          totalPruned++;
          for (const d of details) {
            console.log(`[MassPrune] "${ts.name}" → removed "${d.title}": anchorSim=${(d.anchorSim * 100).toFixed(0)}%, avgSim=${(d.avgSim * 100).toFixed(0)}%`);
          }
        }
        const remainingIds = new Set(pruned.bitIds);
        const finalMatches = currentMatches.filter(m => remainingIds.has(m.sourceId) && remainingIds.has(m.targetId));
        return rebuildMatchInfo(pruned, finalMatches);
      }).filter(Boolean);
    }

    if (totalRemoved === 0 && totalCapped === 0) {
      set('status', 'All touchstones well-connected — nothing to prune or recalc.');
      return;
    }

    dispatch({ type: 'MERGE', payload: { touchstones: updatedTouchstones, matches: currentMatches } });
    const s2 = stateRef.current;
    saveVaultState({ topics: s2.topics, matches: currentMatches, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);
    set('status', `Mass prune: ${totalPruned} touchstone(s) pruned (${totalRemoved} bits removed), ${totalCapped} match scores recalculated.`);
  }, []);

  const handleRecalcScores = useCallback(async () => {
    const s = stateRef.current;
    if (s.matches.length === 0) {
      set('status', 'No matches to recalculate.');
      return;
    }

    set('status', `Recalculating ${s.matches.length} match scores using text similarity...`);
    const { updated, stats } = recalcMatchScores(s.matches, s.topics);

    console.log(`[Recalc] ${stats.capped} capped, ${stats.downgraded} downgraded, ${stats.removed} removed, ${stats.unchanged} unchanged`);

    // Also rebuild matchInfo on all touchstones
    const rebuildAll = (list) => list.map(ts => rebuildMatchInfo(ts, updated));
    const updatedTouchstones = {
      confirmed: rebuildAll(s.touchstones.confirmed || []),
      possible: rebuildAll(s.touchstones.possible || []),
      rejected: rebuildAll(s.touchstones.rejected || []),
    };

    dispatch({ type: 'MERGE', payload: { matches: updated, touchstones: updatedTouchstones } });
    const s2 = stateRef.current;
    await saveVaultState({ topics: s2.topics, matches: updated, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);

    const parts = [];
    if (stats.capped > 0) parts.push(`${stats.capped} capped`);
    if (stats.downgraded > 0) parts.push(`${stats.downgraded} downgraded`);
    if (stats.removed > 0) parts.push(`${stats.removed} removed`);
    if (stats.unchanged > 0) parts.push(`${stats.unchanged} unchanged`);
    set('status', `Recalculated match scores: ${parts.join(', ')}.`);
  }, []);

  const handleRecalcBitConnections = useCallback(async (bitId) => {
    const s = stateRef.current;
    const bitMatches = s.matches.filter(m => m.sourceId === bitId || m.targetId === bitId);
    const otherMatches = s.matches.filter(m => m.sourceId !== bitId && m.targetId !== bitId);
    if (bitMatches.length === 0) {
      set('status', 'No connections to recalculate.');
      return;
    }

    const { updated, stats } = recalcMatchScores(bitMatches, s.topics);
    const newMatches = [...otherMatches, ...updated];

    // Rebuild matchInfo on touchstones that contain this bit
    const allTs = [...(s.touchstones.confirmed || []), ...(s.touchstones.possible || []), ...(s.touchstones.rejected || [])];
    const affectedTsIds = new Set(allTs.filter(ts => ts.bitIds.includes(bitId)).map(ts => ts.id));
    const rebuildIfAffected = (list) => list.map(ts => affectedTsIds.has(ts.id) ? rebuildMatchInfo(ts, newMatches) : ts);
    const updatedTouchstones = {
      confirmed: rebuildIfAffected(s.touchstones.confirmed || []),
      possible: rebuildIfAffected(s.touchstones.possible || []),
      rejected: rebuildIfAffected(s.touchstones.rejected || []),
    };

    dispatch({ type: 'MERGE', payload: { matches: newMatches, touchstones: updatedTouchstones } });
    const s2 = stateRef.current;
    await saveVaultState({ topics: s2.topics, matches: newMatches, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);

    const parts = [];
    if (stats.capped > 0) parts.push(`${stats.capped} capped`);
    if (stats.downgraded > 0) parts.push(`${stats.downgraded} downgraded`);
    if (stats.removed > 0) parts.push(`${stats.removed} removed`);
    if (stats.unchanged > 0) parts.push(`${stats.unchanged} unchanged`);
    set('status', `Recalculated ${bitMatches.length} connections: ${parts.join(', ')}.`);
  }, []);

  return { handleCommuneBit, handleMassCommunion, handleCommuneTouchstone, handleSynthesizeTouchstone, handleMassTouchstoneCommunion, handlePruneTouchstone, handleMassPrune, handleRecalcScores, handleRecalcBitConnections };
}

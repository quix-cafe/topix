import { useCallback } from "react";
import { communeBits, communeTouchstones, pruneTouchstones, recalcMatches, synthesizeTouchstone, watchJob } from "../../api/jobs";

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

  // Prune / recalc are instant server commands (services/maintenance.py); live sync brings
  // the result.
  const runMaintenance = async (call, label) => {
    try {
      const res = await call();
      if (res?.status) set('status', res.status);
      return res;
    } catch (err) {
      set('status', `${label} failed: ${err.message}`);
      return null;
    }
  };

  const handlePruneTouchstone = useCallback(async (touchstoneId) => {
    const res = await runMaintenance(() => pruneTouchstones({ touchstone_id: touchstoneId }), "Prune");
    return { removed: res?.removedBits || 0 };
  }, []);

  const handleMassPrune = useCallback(() => runMaintenance(() => pruneTouchstones(), "Mass prune"), []);

  const handleRecalcScores = useCallback(() => runMaintenance(() => recalcMatches(), "Recalculate"), []);

  const handleRecalcBitConnections = useCallback((bitId) =>
    runMaintenance(() => recalcMatches({ bit_id: bitId }), "Recalculate"), []);

  return { handleCommuneBit, handleMassCommunion, handleCommuneTouchstone, handleSynthesizeTouchstone, handleMassTouchstoneCommunion, handlePruneTouchstone, handleMassPrune, handleRecalcScores, handleRecalcBitConnections };
}

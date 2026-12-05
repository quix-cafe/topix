import { useCallback, useRef } from "react";
import { revalidateMatches, watchJob } from "../../api/jobs";

export function useMatchRevalidation(ctx) {
  const { dispatch, stateRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  const revalidateMatchesRef = useRef(null);
  const revalidateTimerRef = useRef(null);
  const revalidatePendingBitsRef = useRef(new Set());

  /**
   * Re-judge the matches of bits whose boundaries changed — a server job
   * (communion.run_revalidate: same prompt and rules). Results arrive through live sync.
   */
  const revalidateMatchesForBits = useCallback(async (changedBitIds) => {
    if (!changedBitIds?.length) return;
    try {
      const job = await revalidateMatches({ bit_ids: changedBitIds, model: stateRef.current.selectedModel });
      const final = await watchJob(job, (e) => {
        if (e.status === 'running' && e.message && e.progress_total) set('status', e.message);
      });
      if (final.status === 'completed' && final.result?.status) set('status', final.result.status);
      else if (final.status === 'failed') console.warn("[Revalidate] Failed:", final.error);
    } catch (err) {
      console.warn("[Revalidate] Failed:", err.message);
    }
  }, []);
  revalidateMatchesRef.current = revalidateMatchesForBits;

  const debouncedRevalidate = useCallback((bitIds) => {
    for (const id of bitIds) revalidatePendingBitsRef.current.add(id);
    if (revalidateTimerRef.current) clearTimeout(revalidateTimerRef.current);
    revalidateTimerRef.current = setTimeout(() => {
      const pending = [...revalidatePendingBitsRef.current];
      revalidatePendingBitsRef.current.clear();
      revalidateTimerRef.current = null;
      if (pending.length === 0) return;
      const s = stateRef.current;
      revalidateMatchesRef.current?.(pending, s.topics, s.matches);
    }, 30000);
  }, []);

  return { revalidateMatchesForBits, debouncedRevalidate, revalidateMatchesRef };
}

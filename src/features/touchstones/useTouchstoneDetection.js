import { useCallback, useEffect, useRef } from "react";
import { cancelJob, detectTouchstones, watchJob } from "../../api/jobs";

/** Show the server's automatic "why matched" refresh (services/reason_refresh.py) in the status bar. */
const DETECTION_KEY = "topix.lastDetectionKey";

export function watchReasonRefresh(jobId, set) {
  watchJob({ id: jobId }, (e) => {
    if (e.status === 'running' && e.message) set('status', `Auto: ${e.message}`);
  }).then((f) => { if (f.result?.status) set('status', f.result.status); }).catch(() => {});
}

export function useTouchstoneDetection(ctx, { topics, matches, processing }) {
  const { dispatch, stateRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  const touchstoneNameCache = useRef(new Map());
  const touchstoneNamingController = useRef(null);
  const namingInFlight = useRef(new Set());
  // Remembered across page loads: a reload with the same bits and matches doesn't re-run detection
  // (which would re-queue reason refreshes and re-propose groups for nothing).
  const lastDetectionKey = useRef((() => { try { return localStorage.getItem(DETECTION_KEY) || ""; } catch { return ""; } })());
  const rememberDetectionKey = (key) => {
    lastDetectionKey.current = key;
    try { localStorage.setItem(DETECTION_KEY, key); } catch { /* private mode: in-memory only */ }
  };

  // Names live server-side now (touchstones:nameCache); these stay for callers that seed/clear
  const findCachedName = useCallback(() => null, []);
  const setCachedName = useCallback(() => {}, []);

  /**
   * Detection runs on the server (services/touchstone_detection.py): Leiden → assembly with the
   * existing touchstones → flow relations, written through the vault model (live sync brings
   * the result), then auto-naming as a follow-up job. Returns the job result
   * ({status, summary: [{id, bitCount, instanceCount, hasReasons}], naming_job}).
   */
  const detectOnServer = useCallback(async ({ naming, renameGrown }) => {
    const job = await detectTouchstones({ model: stateRef.current.selectedModel, naming, rename_grown: renameGrown });
    const final = await watchJob(job);
    if (final.status !== 'completed') throw new Error(final.error || final.status);
    const res = final.result || {};
    if (res.reasons_job) watchReasonRefresh(res.reasons_job, set);
    if (res.naming_job) {
      const namingId = res.naming_job;
      touchstoneNamingController.current = { abort: () => cancelJob(namingId).catch(() => {}) };
      watchJob({ id: namingId }, (e) => {
        if (e.status === 'running' && e.message && e.progress_total) set('status', e.message);
      }).then((f) => { if (f.result?.status) set('status', f.result.status); }).catch(() => {});
    }
    return res;
  }, []);

  const runDetection = useCallback(async () => {
    const s = stateRef.current;
    if (!s.topics || s.topics.length < 2) return;
    let res = null, lastErr = null;
    for (let attempt = 0; attempt < 2 && !res; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1200)); // uvicorn may be mid-reload
      try { res = await detectOnServer({ naming: true, renameGrown: false }); } catch (err) { lastErr = err; }
    }
    if (!res) {
      set('status', `Touchstone detection unavailable (${lastErr?.message || "backend offline"}) — existing touchstones kept.`);
      return;
    }
    rememberDetectionKey(`${stateRef.current.topics.length}:${(stateRef.current.matches || []).length}`);
    set('status', res.status);
  }, [detectOnServer]);

  useEffect(() => {
    if (processing) return;

    const debounceTimer = setTimeout(async () => {
      if (topics.length < 2) return;

      // Skip re-detection if topics and matches haven't meaningfully changed
      const detectionKey = `${topics.length}:${matches.length}`;
      if (detectionKey === lastDetectionKey.current) return;
      rememberDetectionKey(detectionKey);

      const splitJoinCooldown = stateRef.current.lastSplitJoinTime && (Date.now() - stateRef.current.lastSplitJoinTime < 30000);
      try {
        // (the server also queues the "why matched" refresh of new / 25 %-grown touchstones)
        await detectOnServer({ naming: !splitJoinCooldown, renameGrown: true });
      } catch (err) {
        console.warn("[Touchstones] Auto-detect skipped (backend unavailable):", err.message);
      }
    }, 2000);

    return () => clearTimeout(debounceTimer);
  }, [topics, matches, processing]);

  return { touchstoneNameCache, touchstoneNamingController, namingInFlight, findCachedName, setCachedName, runDetection };
}

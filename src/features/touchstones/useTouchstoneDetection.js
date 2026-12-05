import { useCallback, useEffect, useRef } from "react";
import { cancelJob, detectTouchstones, watchJob } from "../../api/jobs";

export function useTouchstoneDetection(ctx, { topics, matches, processing }) {
  const { dispatch, stateRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  const touchstoneNameCache = useRef(new Map());
  const touchstoneNamingController = useRef(null);
  const namingInFlight = useRef(new Set());
  const lastDetectionKey = useRef("");
  const reasonRefreshQueue = useRef([]);
  const lastReasonBitCount = useRef(new Map()); // tsId → bitCount at last reason refresh/baseline
  const lastReasonRefreshTime = useRef(new Map()); // tsId → timestamp of last successful refresh
  const reasonRefreshFailCount = useRef(new Map()); // tsId → consecutive failure count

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
    lastDetectionKey.current = `${stateRef.current.topics.length}:${(stateRef.current.matches || []).length}`;
    set('status', res.status);
  }, [detectOnServer]);

  useEffect(() => {
    if (processing) return;

    let cancelled = false;
    const debounceTimer = setTimeout(async () => {
      if (topics.length < 2) return;

      // Skip re-detection if topics and matches haven't meaningfully changed
      const detectionKey = `${topics.length}:${matches.length}`;
      if (detectionKey === lastDetectionKey.current) return;
      lastDetectionKey.current = detectionKey;

      const splitJoinCooldown = stateRef.current.lastSplitJoinTime && (Date.now() - stateRef.current.lastSplitJoinTime < 30000);
      let res = null;
      try {
        res = await detectOnServer({ naming: !splitJoinCooldown, renameGrown: true });
      } catch (err) {
        console.warn("[Touchstones] Auto-detect skipped (backend unavailable):", err.message);
      }
      if (cancelled || !res) return;

      // Track touchstones with 25%+ content growth for reason refresh
      const REASON_COOLDOWN_MS = 120_000; // 2 minutes between refreshes per touchstone
      const now = Date.now();
      for (const ts of res.summary || []) {
        if (ts.instanceCount < 2) continue;
        if (reasonRefreshQueue.current.includes(ts.id)) continue;

        // Cooldown: skip if recently refreshed
        const lastTime = lastReasonRefreshTime.current.get(ts.id);
        if (lastTime && (now - lastTime) < REASON_COOLDOWN_MS) continue;

        // Back off on repeated failures (double cooldown per failure, max 5 min)
        const fails = reasonRefreshFailCount.current.get(ts.id) || 0;
        if (fails > 0 && lastTime && (now - lastTime) < Math.min(REASON_COOLDOWN_MS * Math.pow(2, fails), 300_000)) continue;

        const prevCount = lastReasonBitCount.current.get(ts.id);
        const curCount = ts.bitCount;
        if (prevCount === undefined) {
          // First time seeing this touchstone — set baseline; refresh only if it has no reasons yet
          lastReasonBitCount.current.set(ts.id, curCount);
          if (!ts.hasReasons) reasonRefreshQueue.current.push(ts.id);
          continue;
        }
        if (curCount > prevCount && (curCount - prevCount) / prevCount >= 0.25) {
          reasonRefreshQueue.current.push(ts.id);
          lastReasonBitCount.current.set(ts.id, curCount);
        }
      }
    }, 2000);

    return () => {
      cancelled = true;
      clearTimeout(debounceTimer);
    };
  }, [topics, matches, processing]);

  return { touchstoneNameCache, touchstoneNamingController, namingInFlight, findCachedName, setCachedName, runDetection, reasonRefreshQueue, lastReasonBitCount, lastReasonRefreshTime, reasonRefreshFailCount };
}

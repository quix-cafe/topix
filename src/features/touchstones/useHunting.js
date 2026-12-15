import { useCallback, useRef } from "react";
import { absorbUnmatched, cancelJob, getActiveHunt, jobEventsUrl, matchBits, startHunt, TERMINAL_JOB_STATES, watchJob } from "../../api/jobs";
import { flushVaultSaves } from "../../storage/database";
import { VisibleEventSource } from "../../api/visibleEventSource";

export function useHunting(ctx) {
  const { dispatch, stateRef, huntControllerRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });
  const update = (field, fn) => dispatch({ type: 'UPDATE', field, fn });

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

    const es = new VisibleEventSource(jobEventsUrl(job.id));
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
      await flushVaultSaves(); // the server hunts what it has: send pending edits (saved touchstone links) first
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

  /**
   * Live-match new or edited bits (after parse, split, join, baptize) on the server: the bits
   * are saved there, each is judged against its top cross-transcript candidates, and strong
   * matches pull it into touchstones (services/hunt.run_match_bits). Results arrive through
   * live sync. Accepts one bit or a list; resolves when the job ends.
   */
  const matchBitLive = useCallback(async (bitOrBits, _existingTopics, signal) => {
    const bits = (Array.isArray(bitOrBits) ? bitOrBits : [bitOrBits]).filter(Boolean);
    if (!bits.length) return null;
    await flushVaultSaves(); // e.g. the transcript's saved touchstone links, re-applied before matching
    const job = await matchBits({ bits, model: stateRef.current.selectedModel });
    const final = await watchJob(job, (e) => {
      if (e.status === 'running' && e.message && e.progress_total) set('status', e.message);
    }, signal);
    if (final.status === 'completed') {
      const { found = 0, absorbed = 0 } = final.result || {};
      const what = bits.length === 1 ? `"${bits[0].title}"` : `${bits.length} bits`;
      set('status', `Matched ${what} — ${found} match(es)${absorbed ? `, ${absorbed} touchstone assignment(s)` : ''}`);
    } else if (final.status === 'failed') {
      console.error("[MatchLive] Failed:", final.error);
    }
    return final.result || null;
  }, []);

  /** Auto-assign (server command): returns how many bits joined a touchstone. */
  const absorbAllUnmatched = useCallback(async () => {
    try {
      const res = await absorbUnmatched();
      for (const j of res.joined || []) console.log(`[Absorb] ${j}`);
      set('status', res.absorbed > 0
        ? `Absorbed ${res.absorbed} bit(s) into touchstones`
        : 'No unmatched bits to absorb — all strong matches already in touchstones');
      return res.absorbed;
    } catch (err) {
      set('status', `Auto-assign failed: ${err.message}`);
      return 0;
    }
  }, []);

  return { huntTouchstones, huntTranscript, resumeHunt, matchBitLive, absorbAllUnmatched };
}

/** Server jobs (long LLM work that runs on the backend and survives closing the tab). */
import { getJson, postJson, request } from "./http";

const V2 = "/api/v2";

export const jobEventsUrl = (jobId) => `${V2}/jobs/${encodeURIComponent(jobId)}/events`;
export const cancelJob = (jobId) => postJson(`${V2}/jobs/${encodeURIComponent(jobId)}/cancel`);

/** Start a hunt job: {model, transcript?: {id, name}} → job. 409 while one is running. */
export const startHunt = (body) => postJson(`${V2}/hunt`, body);
export const getActiveHunt = async () => (await getJson(`${V2}/hunt/active`))?.job || null;

export const TERMINAL_JOB_STATES = ["completed", "failed", "cancelled", "interrupted"];

/** Match new/edited bits (saved server-side first): {bits, model} → job. */
export const matchBits = (body) => postJson(`${V2}/match-bits`, body);

/** Auto-assign unassigned bits into touchstones they strongly match → {absorbed, joined, revision}. */
export const absorbUnmatched = () => postJson(`${V2}/touchstones/absorb-unmatched`);

/**
 * Follow a job's events until it ends → its final event. `onEvent` sees every event.
 * Aborting `signal` cancels the job and rejects with an AbortError.
 */
export function watchJob(job, onEvent, signal) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(jobEventsUrl(job.id));
    const onAbort = () => {
      es.close();
      cancelJob(job.id).catch(() => {});
      reject(new DOMException("Job cancelled", "AbortError"));
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    es.onmessage = (ev) => {
      let e;
      try { e = JSON.parse(ev.data); } catch { return; }
      try { onEvent?.(e); } catch { /* display only */ }
      if (e.error && !e.status) { es.close(); signal?.removeEventListener("abort", onAbort); reject(new Error(e.error)); }
      else if (TERMINAL_JOB_STATES.includes(e.status)) { es.close(); signal?.removeEventListener("abort", onAbort); resolve(e); }
    };
  });
}

/** Pair communion: {model, bit_id?} (omit bit_id for mass communion) → job. */
export const communeBits = (body) => postJson(`${V2}/communion/bits`, body);
/** Touchstone communion: {model, touchstone_id?} (omit for every touchstone with criteria) → job. */
export const communeTouchstones = (body) => postJson(`${V2}/communion/touchstones`, body);
/** Ideal-text synthesis for one touchstone → job. */
export const synthesizeTouchstone = (touchstoneId, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/synthesize`, body);

/** Re-judge the matches of bits whose boundaries changed → job. */
export const revalidateMatches = (body) => postJson(`${V2}/matches/revalidate`, body);
/** Tag-merge proposals (nothing changes until applied) → job; result {proposals, unchanged, masterCount, status}. */
export const proposeTagMerges = (body) => postJson(`${V2}/tags/merge-proposals`, body);
/** Apply reviewed merges {mapping: {from: to}} → {bits, descriptions, status}. */
export const applyTagMerges = (mapping) => postJson(`${V2}/tags/merge`, { mapping });

/** Touchstone detection (+ follow-up naming job) → job; coalesces with a running one. */
export const detectTouchstones = (body) => postJson(`${V2}/touchstones/detect`, body);
/** Forget learned auto-names (after resetting touchstones). */
export const clearTouchstoneNameCache = () => request("DELETE", `${V2}/touchstones/name-cache`);

/** Bit metadata from its text: {bit_ids, model, mode: baptize|split_baptize|join_baptize|retag|phantom, then_match, delay_s} → job. */
export const bitMetadata = (body) => postJson(`${V2}/bits/metadata`, body);
export const reparseBitTags = (bitId, body) => postJson(`${V2}/bits/${encodeURIComponent(bitId)}/reparse-tags`, body);
export const refreshTouchstoneReasons = (touchstoneId, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/refresh-reasons`, body);
/** {model, touchstone_ids?} — omit ids for every untagged confirmed/possible touchstone. */
export const touchstoneThemeTags = (body) => postJson(`${V2}/touchstones/theme-tags`, body);
export const modernizeTouchstoneTitles = (body) => postJson(`${V2}/touchstones/modernize-titles`, body);
export const mergeTouchstones = (body) => postJson(`${V2}/touchstones/merge`, body);

/** Instant text-based maintenance: {touchstone_id?} / {bit_id?} → {status, …}. */
export const pruneTouchstones = (body = {}) => postJson(`${V2}/maintenance/prune`, body);
export const recalcMatches = (body = {}) => postJson(`${V2}/maintenance/recalc`, body);

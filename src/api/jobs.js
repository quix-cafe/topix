/** Server jobs (long LLM work that runs on the backend and survives closing the tab). */
import { getJson, postJson, request } from "./http";
import { VisibleEventSource } from "./visibleEventSource";

const V2 = "/api/v2";

export const jobEventsUrl = (jobId) => `${V2}/jobs/${encodeURIComponent(jobId)}/events`;
export const cancelJob = (jobId) => postJson(`${V2}/jobs/${encodeURIComponent(jobId)}/cancel`);
/** Running and queued server jobs (no payloads/results — cheap to poll): {jobs}. */
export const listActiveJobs = () => getJson(`${V2}/jobs/active`);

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
    let es = null;
    let done = false;
    let retry = null;
    const finish = (fn, v) => { done = true; clearTimeout(retry); es?.close(); signal?.removeEventListener("abort", onAbort); fn(v); };
    const onAbort = () => {
      cancelJob(job.id).catch(() => {});
      finish(reject, new DOMException("Job cancelled", "AbortError"));
    };
    const handle = (e) => {
      try { onEvent?.(e); } catch { /* display only */ }
      if (e.error && !e.status) finish(reject, new Error(e.error));
      else if (TERMINAL_JOB_STATES.includes(e.status)) finish(resolve, e);
    };
    // The browser gives up on an event stream after an error response (e.g. while the backend
    // restarts), so reconnect ourselves — first asking for the job's current state directly
    const connect = () => {
      if (done) return;
      es = new VisibleEventSource(jobEventsUrl(job.id));
      es.onmessage = (ev) => {
        let e;
        try { e = JSON.parse(ev.data); } catch { return; }
        handle(e);
      };
      es.onerror = () => {
        if (done || es.readyState !== EventSource.CLOSED) return;
        retry = setTimeout(async () => {
          try {
            const cur = await getJson(`${V2}/jobs/${encodeURIComponent(job.id)}`);
            if (cur) handle(cur);
          } catch { /* still down — try again */ }
          connect();
        }, 2000);
      };
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    connect();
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
/** After a manual add: the server refreshes reasons if the touchstone qualifies → {job | null}. */
export const considerReasonRefresh = (body) => postJson(`${V2}/touchstones/reasons/consider`, body);
export const refreshTouchstoneReasons = (touchstoneId, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/refresh-reasons`, body);
/** {model, touchstone_ids?} — omit ids for every untagged confirmed/possible touchstone. */
export const touchstoneThemeTags = (body) => postJson(`${V2}/touchstones/theme-tags`, body);
export const modernizeTouchstoneTitles = (body) => postJson(`${V2}/touchstones/modernize-titles`, body);
export const mergeTouchstones = (body) => postJson(`${V2}/touchstones/merge`, body);

/** Instant text-based maintenance: {touchstone_id?} / {bit_id?} → {status, …}. */
export const pruneTouchstones = (body = {}) => postJson(`${V2}/maintenance/prune`, body);
export const recalcMatches = (body = {}) => postJson(`${V2}/maintenance/recalc`, body);
/** An external LLM's Commune / Why Matched reply, mapped to bit ids, applied as ground truth:
 *  {kind: "commune", provider, results: [{bitId, userScore, generatedScore, reasoning}]} or
 *  {kind: "verify", provider, reasons, candidates: [{bitId, accepted, relationship, confidence}]}. */
/** Local autofix (center → judge → overlap → ideal → prune) → job; its result is a report. */
export const autofixTouchstone = (touchstoneId, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/autofix`, body);
/** External task (synthesize | commune | verify | autofix) via the passthru → job; result is a report. */
export const externalTouchstoneTask = (touchstoneId, task, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/external/${task}`, body);
/** One job's current state. */
export const getJob = (jobId) => getJson(`${V2}/jobs/${encodeURIComponent(jobId)}`);
/** Forget an interrupted Autofix's checkpoint. */
export const discardAutofixCheckpoint = (touchstoneId) => request("DELETE", `${V2}/touchstones/${encodeURIComponent(touchstoneId)}/autofix/checkpoint`);
/** Copy-paste use: the prompt ({system, user, text, layout}) and the pasted reply ({text, layout}). */
export const getExternalPrompt = (touchstoneId, task) =>
  getJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/external/${task}/prompt`);
export const postExternalReply = (touchstoneId, task, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/external/${task}/reply`, body);
/** After re-transcribing: re-apply the recorded touchstone links to the new bits → {applied, left, lines, status}. */
export const reapplyTouchstones = (transcriptId) => postJson(`${V2}/transcripts/${encodeURIComponent(transcriptId)}/reapply-touchstones`);
/** Premise & punchline only, for touchstones without one → job. */
export const generateCenters = (body) => postJson(`${V2}/touchstones/centers/generate`, body);
/** The joke-genre list: {version, categories: [{id, name, blurb, genres: [{id, name, description}]}]}. */
export const getGenres = () => getJson(`${V2}/genres`);
/** Every genre verdict recorded (notes + touchstones, every provider): {rows, labels}. */
export const getGenreHistory = () => getJson(`${V2}/genres/history`);
/** Classify touchstones' premise/punchline by genre (manual only) → job. */
/** Notes: sort into Fragment / Premise / One-Liner / Bit / List / null (job). */
export const classifyNoteKinds = (body) => postJson(`${V2}/notes/kinds/classify`, body);
/** Notes: joke genres for a subset (job; notes of kind null are skipped). */
export const classifyNoteGenres = (body) => postJson(`${V2}/notes/genres/classify`, body);
export const classifyGenres = (body) => postJson(`${V2}/touchstones/genres/classify`, body);
/** Link notes to touchstones by embedding similarity (server job; notes are embedded once and cached). */
export const matchNotes = (body = {}) => postJson(`${V2}/notes/match`, body);
export const applyExternalVerdict = (touchstoneId, body) =>
  postJson(`${V2}/touchstones/${encodeURIComponent(touchstoneId)}/external-verdict`, body);

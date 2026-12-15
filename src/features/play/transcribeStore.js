import { useEffect, useSyncExternalStore } from "react";
import { getJson, postJson } from "../../api/http";
import { watchJob } from "../../api/jobs";

/**
 * The timed-transcription run, kept outside the Play tab: the job runs on the server, and this
 * store follows it whether or not the tab is mounted. Opening the tab (or reloading the page)
 * re-attaches to a job that is still running.
 *
 * state: null | { jobId, filename, hash, running, status, lines[], filesDone, filesTotal }
 */
let state = null;
let watching = null; // job id being watched
let hooks = {};      // latest completion callbacks from the mounted Play tab / app
const subs = new Set();

const set = (next) => {
  state = typeof next === "function" ? next(state) : next;
  subs.forEach((fn) => fn());
};
const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };
const snapshot = () => state;

function follow(job, payload) {
  if (watching === job.id) return;
  watching = job.id;
  const filename = payload?.filename || null;
  const hash = payload?.hash || null;
  const parseModel = payload?.parse_model || null;
  set((prev) => ({
    jobId: job.id, filename, hash, parseModel, running: true,
    status: job.message && job.message !== "Queued" ? job.message : (filename ? `Timed transcribing ${filename}…` : "Starting timed transcription…"),
    lines: prev?.jobId === job.id ? prev.lines : [],
    filesDone: job.progress_current || 0, filesTotal: job.progress_total || (filename ? 1 : 0),
    parseDone: job.parseDone ?? prev?.parseDone ?? 0,
    parseTotal: job.parseTotal ?? prev?.parseTotal ?? 0,
    parseFailed: job.parseFailed ?? prev?.parseFailed ?? 0,
    parseStatus: job.parseStatus ?? prev?.parseStatus ?? null,
  }));
  watchJob(job, (e) => {
    if (e.status !== "running") return;
    set((prev) => {
      if (!prev) return prev;
      const msg = e.message && e.message !== "Starting..." ? e.message : prev.status;
      const nextLines = e.message && e.message !== "Starting..." && prev.lines[prev.lines.length - 1] !== e.message
        ? [...prev.lines.slice(-2), e.message]
        : prev.lines;
      return {
        ...prev,
        status: msg,
        filesDone: e.progress_current ?? prev.filesDone,
        filesTotal: e.progress_total || prev.filesTotal,
        lines: nextLines,
        parseModel: e.parseModel ?? prev.parseModel,
        parseDone: e.parseDone ?? prev.parseDone,
        parseTotal: e.parseTotal ?? prev.parseTotal,
        parseFailed: e.parseFailed ?? prev.parseFailed,
        parseStatus: e.parseStatus ?? prev.parseStatus,
      };
    });
  }).then(async (final) => {
    watching = null;
    const ok = final.status === "completed";
    const resolvedParseModel = final.result?.parse_model ?? parseModel;
    set((prev) => ({
      ...(prev || {}),
      running: false,
      parseModel: resolvedParseModel,
      status: ok
        ? (final.result?.status || "Timed transcription & laugh analysis complete")
        : `Transcription ${final.status}: ${final.error || ""}`.trim(),
    }));
    try {
      await hooks.onFinished?.({
        ok,
        filename,
        hash,
        files: final.result?.files || [],
        parseModel: resolvedParseModel,
      });
    } catch { /* the tab may be gone */ }
  }).catch((err) => {
    watching = null;
    set((prev) => ({ ...(prev || {}), running: false, status: `Error: ${err.message}` }));
  });
}

/** Start a run (one file, forced; or every recording without a timed transcript). */
export async function startTranscription(filename, hash, parseModel = null) {
  if (state?.running) return;
  const cleanParseModel = typeof parseModel === "string" && parseModel.trim() ? parseModel.trim() : null;
  set({
    jobId: null, filename, hash, parseModel: cleanParseModel, running: true, lines: [],
    filesDone: 0, filesTotal: filename ? 1 : 0,
    parseDone: 0, parseTotal: 0, parseFailed: 0, parseStatus: null,
    status: filename ? `Timed transcribing ${filename}…` : "Starting timed transcription…",
  });
  try {
    const body = filename
      ? { filename, force: true, hash, ...(cleanParseModel ? { parse_model: cleanParseModel } : {}) }
      : (cleanParseModel ? { parse_model: cleanParseModel } : {});
    const job = await postJson("/api/v2/audio/transcribe-job", body);
    follow(job, { filename, hash, parse_model: cleanParseModel });
  } catch (err) {
    set((prev) => ({ ...(prev || {}), running: false, status: `Error: ${err.message}` }));
  }
}

export const clearTranscription = () => { if (!state?.running) set(null); };

/** Re-attach to a transcription job still running on the server (after a reload). */
async function reattach() {
  if (watching) return;
  try {
    const { jobs } = await getJson("/api/v2/jobs?limit=30");
    const job = (jobs || []).find((j) => j.type === "transcribe_audio" && ["queued", "running"].includes(j.status));
    if (job) follow(job, job.payload);
  } catch { /* server unreachable: nothing to attach to */ }
}

/** The Play tab's view of the run; `onFinished` runs once the job ends (the latest one passed wins). */
export function useTranscription(onFinished) {
  hooks.onFinished = onFinished;
  useEffect(() => { reattach(); }, []);
  return useSyncExternalStore(subscribe, snapshot);
}

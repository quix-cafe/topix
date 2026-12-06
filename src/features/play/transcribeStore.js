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
  set((prev) => ({
    jobId: job.id, filename, hash, running: true,
    status: job.message && job.message !== "Queued" ? job.message : (filename ? `Timed transcribing ${filename}…` : "Starting timed transcription…"),
    lines: prev?.jobId === job.id ? prev.lines : [],
    filesDone: job.progress_current || 0, filesTotal: job.progress_total || (filename ? 1 : 0),
  }));
  watchJob(job, (e) => {
    if (e.status !== "running" || !e.message || e.message === "Starting...") return;
    set((prev) => prev && ({
      ...prev, status: e.message, filesDone: e.progress_current ?? prev.filesDone, filesTotal: e.progress_total || prev.filesTotal,
      lines: prev.lines[prev.lines.length - 1] === e.message ? prev.lines : [...prev.lines.slice(-2), e.message],
    }));
  }).then(async (final) => {
    watching = null;
    const ok = final.status === "completed";
    set((prev) => ({ ...(prev || {}), running: false,
      status: ok ? "Timed transcription & laugh analysis complete" : `Transcription ${final.status}: ${final.error || ""}`.trim() }));
    try { await hooks.onFinished?.({ ok, filename, hash }); } catch { /* the tab may be gone */ }
  }).catch((err) => {
    watching = null;
    set((prev) => ({ ...(prev || {}), running: false, status: `Error: ${err.message}` }));
  });
}

/** Start a run (one file, forced; or every recording missing a transcript). */
export async function startTranscription(filename, hash) {
  if (state?.running) return;
  set({ jobId: null, filename, hash, running: true, lines: [], filesDone: 0, filesTotal: filename ? 1 : 0,
    status: filename ? `Timed transcribing ${filename}…` : "Starting timed transcription…" });
  try {
    const job = await postJson("/api/v2/audio/transcribe-job", filename ? { filename, force: true, hash } : {});
    follow(job, { filename, hash });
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

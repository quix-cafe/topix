/**
 * Run a server job from a UI handler: start it, mirror its progress into the status line,
 * cancel it when Stop is pressed, and report how it ended. Returns the job's result (or null).
 */
import { watchJob } from "../api/jobs";

export async function runServerJob({ dispatch, stateRef, setShouldStop }, start, { exclusive = false, label = "Job", quiet = false } = {}) {
  const set = (field, value) => dispatch({ type: "SET", field, value });
  if (exclusive) {
    if (stateRef.current.processing) return null;
    set("processing", true);
    setShouldStop?.(false);
  }
  try {
    const job = await start(stateRef.current.selectedModel);
    const stop = new AbortController();
    const final = await watchJob(job, (e) => {
      if (!quiet && e.status === "running" && e.message) set("status", e.message);
      if (stateRef.current.shouldStop) stop.abort();
    }, stop.signal).catch((err) => {
      if (err.name === "AbortError") return { status: "cancelled" };
      throw err;
    });
    if (final.status === "completed") {
      if (final.result?.status && !quiet) set("status", final.result.status);
      return final.result || {};
    }
    set("status", final.status === "cancelled" ? `${label} stopped.` : `${label} failed: ${final.error || final.status}`);
    return null;
  } catch (err) {
    set("status", `${label} failed: ${err.message}`);
    return null;
  } finally {
    if (exclusive) {
      set("processing", false);
      setShouldStop?.(false);
    }
  }
}

import { useEffect, useState } from "react";
import { cancelJob, listActiveJobs } from "../api/jobs";
import "./RunningJobs.css";

/** Friendly names for server job types (the job's own progress message is shown when it has one). */
const JOB_LABELS = {
  classify_note_kinds: "Categorizing notes",
  classify_note_genres: "Note genres",
  classify_genres: "Touchstone genres",
  detect_touchstones: "Detecting touchstones",
  match_notes: "Matching notes",
};
const label = (j) => JOB_LABELS[j.type] || j.type.replace(/_/g, " ");

/**
 * Server jobs that are running or queued. Polls /jobs/active (first after 4s, then every 2.5s while something runs,
 * 8s when idle; slower while the tab is hidden). `stop(job)` / `stopAll()` cancel them.
 */
export function useRunningJobs() {
  const [jobs, setJobs] = useState([]);
  const [stopping, setStopping] = useState({});
  useEffect(() => {
    let alive = true;
    let timer = null;
    const tick = async () => {
      let active = [];
      try {
        active = (await listActiveJobs())?.jobs || [];
        if (alive) setJobs(active);
      } catch { /* server away: try again later */ }
      if (alive) timer = setTimeout(tick, document.hidden ? 15000 : active.length ? 2500 : 8000);
    };
    timer = setTimeout(tick, 4000); // first look after start-up, so it doesn't slow the vault load
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  const stop = async (j) => {
    setStopping((s) => ({ ...s, [j.id]: true }));
    try { await cancelJob(j.id); } catch (e) { console.warn("[Jobs] Stop failed:", e.message); }
  };
  const stopAll = () => Promise.all(jobs.map(stop));
  return { jobs, stopping, stop, stopAll };
}

/** Header pill showing the running server jobs; click for the list, each with its own Stop.
 * (The header's STOP button stops everything at once.) */
export function RunningJobs({ jobs, stopping, stop }) {
  const [open, setOpen] = useState(false);
  if (!jobs.length) return null;
  const first = jobs[0];
  const progress = (j) => (j.progress_total ? ` ${j.progress_current}/${j.progress_total}` : "");
  return (
    <div className="rj">
      <button className="rj-pill" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        title={jobs.map((j) => `${label(j)}${progress(j)} — ${j.message || j.status}`).join("\n")}>
        <span className="pulse-dot" />
        <span className="rj-text">{label(first)}{progress(first)}</span>
        {jobs.length > 1 && <span className="rj-more">+{jobs.length - 1}</span>}
      </button>
      {open && (
        <>
          <div className="rj-scrim" onClick={() => setOpen(false)} />
          <div className="rj-menu" role="menu">
            {jobs.map((j) => (
              <div key={j.id} className="rj-row">
                <div className="rj-row-text">
                  <b>{label(j)}</b>{progress(j)} <span className="rj-status">{j.status}</span>
                  {j.message && <div className="rj-msg">{j.message}</div>}
                </div>
                <button className="rj-stop" onClick={() => stop(j)} disabled={stopping[j.id]}>{stopping[j.id] ? "Stopping…" : "Stop"}</button>
              </div>
            ))}
            <div className="rj-foot">Stopping keeps whatever finished batches already saved.</div>
          </div>
        </>
      )}
    </div>
  );
}

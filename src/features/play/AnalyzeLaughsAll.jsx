import { useEffect, useState } from "react";
import { getJson, postJson } from "../../api/http";
import { watchJob } from "../../api/jobs";

/** "Analyze laughs" for every recording without laugh timing — a server job (shows in the debug
 * feed, survives leaving the tab; re-attaches when the tab opens again). */
export function AnalyzeLaughsAll({ files, onDone }) {
  const missing = (files || []).filter((f) => f.has_audio && !f.has_laughs).length;
  const [running, setRunning] = useState(null);

  const follow = (job) => {
    setRunning(job.message && job.message !== "Queued" ? job.message : "Starting…");
    watchJob(job, (e) => { if (e.status === "running" && e.message && e.message !== "Starting...") setRunning(e.message); })
      .finally(() => { setRunning(null); onDone?.(); });
  };

  useEffect(() => {
    getJson("/api/v2/jobs?limit=30")
      .then(({ jobs }) => {
        const job = (jobs || []).find((j) => j.type === "analyze_laughs_missing" && ["queued", "running"].includes(j.status));
        if (job) follow(job);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async () => {
    try {
      const job = await postJson("/api/v2/audio/analyze-laughs-missing", {});
      if (job?.id) follow(job);
      else onDone?.();
    } catch { setRunning(null); }
  };

  return (
    <button className="play-laughs-btn" onClick={start} disabled={!!running || !missing}
      title={running || (missing ? `Find laughs (YAMNet) in the ${missing} recording(s) without laugh timing` : "Every recording has laugh timing")}>
      <span className="play-orb on" aria-hidden="true" />
      {running ? (running.match(/\d+\/\d+/)?.[0] || "Analyzing…") : `Analyze laughs${missing ? ` (${missing})` : ""}`}
    </button>
  );
}

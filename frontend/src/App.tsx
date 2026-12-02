import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, FileText, GitBranch, Headphones, Radar, X } from "lucide-react";
import { api } from "./api";
import { useJobStream } from "./hooks/useJobStream";
import { TouchstonesView } from "./views/TouchstonesView";
import { HuntView } from "./views/HuntView";
import { TranscriptsView } from "./views/TranscriptsView";
import { PlayView } from "./views/PlayView";
import { LibraryView } from "./views/LibraryView";

type TabKey = "touchstones" | "hunt" | "transcripts" | "play" | "library";

export function App() {
  const [tab, setTab] = useState<TabKey>("touchstones");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    refetchInterval: 15000,
  });

  const activeJob = useJobStream(activeJobId);
  const h = healthQuery.data;

  const progressPct =
    activeJob && activeJob.progress_total > 0
      ? Math.min(100, Math.round((activeJob.progress_current / activeJob.progress_total) * 100))
      : 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Topix</span>
          <span className="brand-badge">v2</span>
        </div>

        <nav className="nav-tabs">
          <button
            className={`nav-tab ${tab === "touchstones" ? "active" : ""}`}
            onClick={() => setTab("touchstones")}
          >
            <GitBranch size={15} />
            Touchstones & Leiden
          </button>
          <button
            className={`nav-tab ${tab === "hunt" ? "active" : ""}`}
            onClick={() => setTab("hunt")}
          >
            <Radar size={15} />
            Hybrid Hunt
          </button>
          <button
            className={`nav-tab ${tab === "transcripts" ? "active" : ""}`}
            onClick={() => setTab("transcripts")}
          >
            <FileText size={15} />
            Transcripts & Mix
          </button>
          <button
            className={`nav-tab ${tab === "play" ? "active" : ""}`}
            onClick={() => setTab("play")}
          >
            <Headphones size={15} />
            Play & Audio
          </button>
          <button
            className={`nav-tab ${tab === "library" ? "active" : ""}`}
            onClick={() => setTab("library")}
          >
            <BookOpen size={15} />
            Search & Library
          </button>
        </nav>

        <div className="status-pills">
          <span className="pill">
            <span className={`dot ${h?.ollama.healthy ? "ok" : "err"}`} />
            {h?.ollama.healthy ? h.config.llm_model : "Ollama offline"}
          </span>
          {h && (
            <span className="pill mono">
              {h.stats.touchstones_confirmed} TS · {h.stats.bits} bits · {h.stats.embedded_bits} vecs
            </span>
          )}
        </div>
      </header>

      {activeJob && (
        <div className="job-bar">
          <div className="row">
            <span className="tag tag-cyan mono">{activeJob.type}</span>
            <strong>{activeJob.status}</strong>
            <span className="muted">{activeJob.message}</span>
          </div>
          <div className="row">
            {activeJob.progress_total > 0 && (
              <>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <span className="mono muted">
                  {activeJob.progress_current}/{activeJob.progress_total}
                </span>
              </>
            )}
            {activeJob.status === "running" || activeJob.status === "queued" ? (
              <button className="btn btn-danger" onClick={() => api.cancelJob(activeJob.id)}>
                Cancel
              </button>
            ) : (
              <button className="btn" onClick={() => setActiveJobId(null)}>
                <X size={13} /> Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {tab === "touchstones" && <TouchstonesView />}
      {tab === "hunt" && <HuntView onJobStarted={setActiveJobId} />}
      {tab === "transcripts" && <TranscriptsView onJobStarted={setActiveJobId} />}
      {tab === "play" && <PlayView onJobStarted={setActiveJobId} />}
      {tab === "library" && <LibraryView />}
    </div>
  );
}

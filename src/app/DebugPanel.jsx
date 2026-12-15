import { useEffect, useMemo, useRef, useState } from "react";
import { onQueueChange, getQueueSnapshot, cancelPendingGenerations } from "../llm/ollama";
import "./DebugPanel.css";
import { VisibleEventSource } from "../api/visibleEventSource";

/**
 * DEBUG — a live feed of everything the backend does (services/activity.py): jobs and their
 * progress, local and external LLM calls (prompt, reply, timing), autofix steps, prunes, vault
 * changes, API writes — plus browser-side entries (transcription). Click an entry for detail.
 */
const ACTIVITY_URL = "/api/v2/activity";
const KINDS = [
  { id: "all", label: "All" },
  { id: "llm", label: "Local LLM" },
  { id: "external", label: "External" },
  { id: "job", label: "Jobs" },
  { id: "step", label: "Steps" },
  { id: "prune", label: "Prune" },
  { id: "vault", label: "Vault" },
  { id: "api", label: "API" },
  { id: "error", label: "Errors" },
];
const MAX = 1500;
const HEIGHT_KEY = "topix.debugHeight";

/** The panel height lives in a CSS variable (--dbg-h) so the page padding and stacked layout follow it. */
function applyHeight(px) {
  document.documentElement.style.setProperty("--dbg-h", `${px}px`);
}
try {
  const saved = Number(localStorage.getItem(HEIGHT_KEY));
  if (saved > 0) applyHeight(saved);
} catch { /* private mode */ }

function startResize(e) {
  e.preventDefault();
  const move = (ev) => {
    const h = Math.max(140, Math.min(window.innerHeight * 0.9, window.innerHeight - ev.clientY));
    applyHeight(Math.round(h));
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    document.body.style.userSelect = "";
    const v = getComputedStyle(document.documentElement).getPropertyValue("--dbg-h").trim();
    try { if (v.endsWith("px")) localStorage.setItem(HEIGHT_KEY, String(parseFloat(v))); } catch { /* ignore */ }
  };
  document.body.style.userSelect = "none";
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/** Keep the mouse wheel inside the panel: never scroll the page behind it (Firefox chains
 *  wheel scrolls to the page when the hovered area is at its end or can't scroll at all). */
function useWheelTrap(ref) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const onWheel = (e) => {
      let el = e.target;
      while (el && el !== root) {
        const style = getComputedStyle(el);
        const scrollable = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
        if (scrollable) {
          const atTop = el.scrollTop <= 0;
          const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
          if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atBottom)) return; // it scrolls itself
        }
        el = el.parentElement;
      }
      e.preventDefault();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [ref]);
}

function QueueStatus() {
  const [queue, setQueue] = useState(getQueueSnapshot);
  useEffect(() => onQueueChange(setQueue), []);
  if (queue.total === 0) return <span className="dbg-muted">browser queue idle</span>;
  return (
    <span className="dbg-queue">
      browser queue: {queue.active ? `running "${queue.active.label}"` : "waiting"}
      {queue.pending.length > 0 && ` + ${queue.pending.length} pending`}
      {queue.pending.length > 0 && <button className="dbg-btn" onClick={cancelPendingGenerations}>cancel pending</button>}
    </span>
  );
}

function useActivity() {
  const [entries, setEntries] = useState([]);
  const [connected, setConnected] = useState(false);
  const lastId = useRef(0);
  useEffect(() => {
    let es = null;
    let stopped = false;
    let retry = null;
    const connect = () => {
      es = new VisibleEventSource(() => `${ACTIVITY_URL}/events?after=${lastId.current}`);
      es.onopen = () => setConnected(true);
      es.onmessage = (ev) => {
        try {
          const e = JSON.parse(ev.data);
          if (e.id <= lastId.current) return;
          lastId.current = e.id;
          setEntries((prev) => (prev.length >= MAX ? [...prev.slice(-MAX + 1), e] : [...prev, e]));
        } catch { /* keep-alive */ }
      };
      es.onerror = () => {
        setConnected(false);
        es.close();
        if (!stopped) retry = setTimeout(connect, 1500);
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(retry); es?.close(); };
  }, []);
  const clear = async () => {
    try { await fetch(ACTIVITY_URL, { method: "DELETE" }); } catch { /* offline */ }
    setEntries([]);
  };
  return { entries, connected, clear };
}

const fmtMs = (ms) => (ms == null ? "" : ms < 1000 ? `${ms}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

function Detail({ entry }) {
  if (!entry) return <div className="dbg-empty">Select an entry to see its detail.</div>;
  const d = entry.detail || {};
  const textKeys = ["system", "user", "prompt", "reply", "error"];
  const rest = Object.fromEntries(Object.entries(d).filter(([k]) => !textKeys.includes(k)));
  return (
    <div className="dbg-detail">
      <div className="dbg-detail-head">
        <span className={`dbg-kind ${entry.kind} ${entry.level}`}>{entry.kind}</span>
        <b>{entry.title}</b>
      </div>
      <div className="dbg-muted">
        {new Date(entry.ts).toLocaleString()}{entry.duration_ms != null ? ` · ${fmtMs(entry.duration_ms)}` : ""}
        {entry.job ? ` · job ${entry.job.type} (${entry.job.id})` : ""}
      </div>
      {textKeys.filter((k) => d[k]).map((k) => (
        <div key={k} className="dbg-block">
          <div className="dbg-label">{k === "user" ? "prompt (user)" : k} · {String(d[k]).length} chars</div>
          <pre>{d[k]}</pre>
        </div>
      ))}
      {Object.keys(rest).length > 0 && (
        <div className="dbg-block">
          <div className="dbg-label">detail</div>
          <pre>{JSON.stringify(rest, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}

export function DebugPanel({ log, onClear, docked }) {
  const { entries, connected, clear } = useActivity();
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  const [follow, setFollow] = useState(true);
  const listRef = useRef(null);
  const rootRef = useRef(null);
  useWheelTrap(rootRef);

  // Browser-side entries (e.g. transcription lines) join the feed as "browser"
  const merged = useMemo(() => {
    const local = (log || []).map((e) => ({
      id: `b-${e.id}`, ts: e.timestamp, kind: "browser", level: e.timedOut ? "warn" : "info",
      title: `${e.type === "prompt" ? "▶ prompt" : "◀ response"} · ${e.model || ""}`,
      detail: { system: e.system, user: e.userMsg, reply: e.rawText },
    }));
    return local.length ? [...entries, ...local].sort((a, b) => a.ts - b.ts) : entries;
  }, [entries, log]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return merged.filter((e) => (kind === "all" || (kind === "error" ? e.level === "error" : e.kind === kind))
      && (!q || e.title.toLowerCase().includes(q) || JSON.stringify(e.detail || {}).toLowerCase().includes(q)));
  }, [merged, kind, query]);

  useEffect(() => {
    if (follow && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [shown.length, follow]);

  const entry = shown.find((e) => e.id === selected) || null;
  const counts = useMemo(() => {
    const c = { all: merged.length, error: 0 };
    for (const e of merged) { c[e.kind] = (c[e.kind] || 0) + 1; if (e.level === "error") c.error += 1; }
    return c;
  }, [merged]);

  return (
    <div className={`dbg ${docked ? "docked" : ""}`} ref={rootRef}>
      <div className="dbg-resize" onPointerDown={startResize} title="Drag to resize" />
      <div className="dbg-bar">
        <span className="dbg-title">DEBUG</span>
        <span className={`dbg-dot ${connected ? "on" : ""}`} title={connected ? "Live" : "Reconnecting…"} />
        <span className="dbg-kinds">
          {KINDS.map((k) => (
            <button key={k.id} className={`dbg-chip ${kind === k.id ? "on" : ""} ${k.id}`} onClick={() => setKind(k.id)}>
              {k.label}{counts[k.id] ? <span className="dbg-count">{counts[k.id]}</span> : null}
            </button>
          ))}
        </span>
        <input className="dbg-search" placeholder="filter…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="dbg-muted dbg-follow"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow</label>
        <QueueStatus />
        <button className="dbg-btn" onClick={() => { clear(); setSelected(null); }}>clear</button>
        <button className="dbg-btn" onClick={onClear}>close</button>
      </div>
      <div className="dbg-body">
        <div className="dbg-list" ref={listRef} onScroll={(e) => {
          const el = e.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
          if (atBottom !== follow) setFollow(atBottom);
        }}>
          {shown.length === 0 && <div className="dbg-empty">{connected ? "Nothing yet — activity shows up here as it happens." : "Connecting to the backend…"}</div>}
          {shown.map((e) => (
            <div key={e.id} className={`dbg-row ${e.level} ${selected === e.id ? "selected" : ""}`} onClick={() => setSelected(e.id)}>
              <span className="dbg-time">{fmtTime(e.ts)}</span>
              <span className={`dbg-kind ${e.kind} ${e.level}`}>{e.kind}</span>
              <span className="dbg-row-title">{e.title}</span>
              {e.job && <span className="dbg-job">{e.job.type}</span>}
              <span className="dbg-ms">{fmtMs(e.duration_ms)}</span>
            </div>
          ))}
        </div>
        <Detail entry={entry} />
      </div>
    </div>
  );
}

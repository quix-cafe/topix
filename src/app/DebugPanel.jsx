import { useState, useEffect } from "react";
import { onQueueChange, getQueueSnapshot, cancelPendingGenerations } from "../llm/ollama";
import "./DebugPanel.css";

function QueueStatus() {
  const [queue, setQueue] = useState(getQueueSnapshot);
  useEffect(() => onQueueChange(setQueue), []);

  if (queue.total === 0) return <span className="debug-panel-f14e35">Queue: idle</span>;
  return (
    <span className="debug-panel-23b34f">
      <span className="debug-panel-931ea3">
        Queue: {queue.active ? `running "${queue.active.label}"` : "waiting"}
        {queue.pending.length > 0 && ` + ${queue.pending.length} pending`}
      </span>
      {queue.pending.length > 0 && (
        <button className="debug-panel-fdee4c"
          onClick={cancelPendingGenerations}
        >
          cancel pending
        </button>
      )}
    </span>
  );
}

export function DebugPanel({ log, onClear, docked }) {
  const [selected, setSelected] = useState(log.length > 0 ? log[log.length - 1].id : null);
  useEffect(() => {
    if (log.length > 0) setSelected(log[log.length - 1].id);
  }, [log.length]);
  const entry = log.find((e) => e.id === selected) || log[log.length - 1];

  if (log.length === 0) {
    return (
      <div style={{
        ...(docked ? {} : { position: "fixed", bottom: 0, left: 0, right: 0 }),
        background: "#090910", borderTop: "2px solid #51cf66",
        padding: "12px 16px", fontSize: 11, color: "#555",
        fontFamily: "'JetBrains Mono', monospace",
        display: "flex", alignItems: "center", gap: 12,
        ...(docked ? { height: "100%" } : {}),
      }}>
        <span className="debug-panel-3d5665">DEBUG</span>
        <QueueStatus />
        <span>Waiting for Ollama calls...</span>
        <button className="debug-panel-256ee2" onClick={onClear}>close</button>
      </div>
    );
  }

  return (
    <div style={{
      ...(docked ? {} : { position: "fixed", bottom: 0, left: 0, right: 0 }),
      background: "#090910", borderTop: "2px solid #51cf66",
      height: docked ? "100%" : undefined,
      maxHeight: docked ? "100%" : "40vh",
      overflow: "hidden",
      display: "flex", flexDirection: "column",
      fontFamily: "'JetBrains Mono', monospace", fontSize: 11,
      zIndex: docked ? undefined : 1000,
    }}>
      {/* Header bar */}
      <div className="debug-panel-e5d349">
        <span className="debug-panel-371977">DEBUG</span>
        <QueueStatus />
        <span className="debug-panel-766e7e">|</span>
        <div className="debug-panel-a49d34">
          {log.map((e) => (
            <button className="debug-panel-3f0ea8"
              key={e.id}
              onClick={() => setSelected(e.id)}
              style={{ borderRadius: 4, background: selected === e.id ? (e.type === "prompt" ? "#1a2a3a" : "#1a2a1a") : "#111", border: `1px solid ${selected === e.id ? (e.type === "prompt" ? "#4ecdc4" : "#51cf66") : "#222"}`, color: selected === e.id ? (e.type === "prompt" ? "#4ecdc4" : "#51cf66") : "#555" }}
            >
              {e.type === "prompt" ? "▶ prompt" : "◀ response"}
              {e.timedOut ? " (frozen)" : ""}
              <span className="debug-panel-6eff7d">
                {new Date(e.timestamp).toLocaleTimeString()}
              </span>
            </button>
          ))}
        </div>
        <button className="debug-panel-590313"
          onClick={onClear}
        >
          clear
        </button>
      </div>

      {/* Content */}
      {entry && (
        <div className="debug-panel-2f1f72">
          {entry.type === "prompt" ? (
            <>
              <div className="debug-panel-2f01c0">
                <div className="debug-panel-e1014f">System Prompt · {entry.model}</div>
                <pre className="debug-panel-44ee00">{entry.system}</pre>
              </div>
              <div className="debug-panel-7cde9b">
                <div className="debug-panel-e1014f">User Message</div>
                <pre className="debug-panel-da612d">{entry.userMsg}</pre>
              </div>
            </>
          ) : (
            <div className="debug-panel-7cde9b">
              <div className="debug-panel-e1014f">
                Raw Response · {entry.model}{entry.timedOut ? " · FROZEN/TIMEOUT" : ""}
              </div>
              <pre className="debug-panel-18d21e">{entry.rawText}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

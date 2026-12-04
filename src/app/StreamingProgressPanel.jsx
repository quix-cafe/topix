
import "./StreamingProgressPanel.css";export function StreamingProgressPanel({ progress, foundBits, processing, status, huntProgress, onDismiss, docked }) {
  // Show panel whenever ANY LLM process is active
  const hasActivity = progress || processing || huntProgress;
  if (!hasActivity) return null;

  // Determine the active process type for header color/label
  const isStreaming = !!progress;
  const isHunting = !!huntProgress && !huntProgress.status?.startsWith("Done");

  const accentColor = isStreaming ? "#ffa94d" : isHunting ? "#da77f2" : "#4ecdc4";
  const processLabel = isStreaming ? "PARSING"
    : isHunting ? "HUNTING TOUCHSTONES"
    : "PROCESSING";

  return (
    <div style={{
      ...(docked ? {} : { position: "fixed", bottom: 0, left: 0, right: 0 }),
      background: "#0a0a14",
      borderTop: `3px solid ${accentColor}`,
      height: docked ? "100%" : undefined,
      maxHeight: docked ? "100%" : "350px",
      overflowY: "auto",
      padding: docked ? "10px 24px" : "16px 32px",
      zIndex: docked ? undefined : (isHunting ? 1001 : 50),
      boxShadow: docked ? undefined : `0 -8px 24px ${accentColor}26`,
      fontFamily: "'JetBrains Mono', monospace",
    }}>
      {/* Header */}
      <div className="streaming-progress-panel-489793">
        <div className="streaming-progress-panel-3088da">
          <div className="streaming-progress-panel-08ef62" style={{ background: accentColor, boxShadow: `0 0 8px ${accentColor}cc` }} />
          <span className="streaming-progress-panel-834151" style={{ color: accentColor }}>
            {processLabel}
          </span>
          {progress?.transcriptName && (
            <span className="streaming-progress-panel-160a86">
              — {progress.transcriptName}
            </span>
          )}
        </div>
        <div className="streaming-progress-panel-829878">
          {progress && <span>{progress.currentBit} bits found</span>}
          {huntProgress && <span>{huntProgress.found} matches found</span>}
          {onDismiss && (
            <button className="streaming-progress-panel-7203d2"
              onClick={onDismiss}
              title="Dismiss"
            >
              &times;
            </button>
          )}
        </div>
      </div>

      {/* Progress bar — parsing */}
      {progress && progress.totalBits > 0 && (
        <div className="streaming-progress-panel-72d6c3">
          <div className="streaming-progress-panel-3088da">
            <div className="streaming-progress-panel-b1e4fb">
              <div className="streaming-progress-panel-e5580c" style={{ width: `${(progress.currentBit / progress.totalBits) * 100}%`, background: `linear-gradient(90deg, ${accentColor}, #ff6b6b)` }} />
            </div>
            <span className="streaming-progress-panel-6b95b6" style={{ color: accentColor }}>
              {Math.round((progress.currentBit / progress.totalBits) * 100)}%
            </span>
          </div>
        </div>
      )}

      {/* Progress bar — hunt */}
      {huntProgress && huntProgress.total > 0 && (
        <div className="streaming-progress-panel-72d6c3">
          <div className="streaming-progress-panel-3088da">
            <div className="streaming-progress-panel-b1e4fb">
              <div className="streaming-progress-panel-846b68" style={{ width: `${(huntProgress.current / huntProgress.total) * 100}%` }} />
            </div>
            <span className="streaming-progress-panel-0fe410">
              {huntProgress.current}/{huntProgress.total}
            </span>
          </div>
        </div>
      )}

      {/* Status line — always shown when there's a status */}
      {status && (
        <div className="streaming-progress-panel-7d2158" style={{ borderRadius: "8px", borderLeft: `4px solid ${accentColor}`, color: accentColor }}>
          {status}
        </div>
      )}

      {/* Streamed text output — parsing only */}
      {progress && progress.streamedText && (
        <div className="streaming-progress-panel-246355">
          <div className="streaming-progress-panel-a92bfb">
            Ollama Output:
          </div>
          {progress.streamedText.substring(Math.max(0, progress.streamedText.length - 800))}
        </div>
      )}

      {/* Hunt status detail */}
      {huntProgress && huntProgress.status && (
        <div className="streaming-progress-panel-f3fda5">
          {huntProgress.status}
        </div>
      )}

      {/* Hunt LLM prompt/response */}
      {huntProgress && huntProgress.lastPrompt && (
        <div className="streaming-progress-panel-72d6c3">
          <div className="streaming-progress-panel-edc66f">
            <div className="streaming-progress-panel-89052b">
              <span>LLM Prompt</span>
              <span className="streaming-progress-panel-299da2">Batch {huntProgress.current}/{huntProgress.total}</span>
            </div>
            <pre className="streaming-progress-panel-3f6c07">{huntProgress.lastPrompt}</pre>
          </div>
          {huntProgress.lastResponse && (
            <div className="streaming-progress-panel-4c9fba">
              <div className="streaming-progress-panel-23bfaf">
                LLM Response
              </div>
              <pre className="streaming-progress-panel-3f6c07">{huntProgress.lastResponse}</pre>
            </div>
          )}
        </div>
      )}

      {/* Hunt matches found */}
      {huntProgress && huntProgress.recentMatches && huntProgress.recentMatches.length > 0 && (
        <div className="streaming-progress-panel-fc4f86">
          <div className="streaming-progress-panel-2a6a12">
            Matches Found ({huntProgress.recentMatches.length}):
          </div>
          {huntProgress.recentMatches.map((m, idx) => (
            <div className="streaming-progress-panel-ec8f94" key={idx}>
              <div className="streaming-progress-panel-c2bcea">
                <span className="streaming-progress-panel-c373d7">
                  "{m.sourceTitle}" ↔ "{m.candidateTitle}"
                </span>
                <span className="streaming-progress-panel-6e4777" style={{ color: m.relationship === "same_bit" ? "#ff6b6b" : "#ffa94d" }}>
                  {m.percentage}% {m.relationship}
                </span>
              </div>
              {m.reason && (
                <div className="streaming-progress-panel-07bc04">
                  {m.reason}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Recent found bits */}
      {foundBits && foundBits.length > 0 && (
        <div className="streaming-progress-panel-08bbdb">
          <div className="streaming-progress-panel-2a6a12">
            Found Bits:
          </div>
          {foundBits.slice(-5).map((bit, idx) => (
            <div className="streaming-progress-panel-2309df" key={idx}>
              <span className="streaming-progress-panel-42acb6">{bit.title}</span>
              {bit.tags && <span className="streaming-progress-panel-c9461c">({bit.tags.slice(0, 2).join(", ")})</span>}
            </div>
          ))}
        </div>
      )}

      {/* Waiting indicator — only when streaming with no output yet */}
      {progress && !progress.streamedText && (
        <div className="streaming-progress-panel-c5af4b">
          Waiting for streaming output from Ollama...
        </div>
      )}

      <style>{`
        @keyframes pulse {
          0%,100% { opacity: 1; }
          50% { opacity: 0.6; }
        }
      `}</style>
    </div>
  );
}

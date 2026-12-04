import { getLlmConfig, restartPassthru, saveLlmConfig } from "../../api/llm";
import { OLLAMA_URL } from "../../llm/ollama";
import { useState, useEffect } from "react";
import "./LLMConfigPanel.css";

const INPUT_STYLE = {
  background: "#0f172a",
  border: "1px solid #2a2a40",
  color: "#ccc",
  padding: "8px 12px",
  borderRadius: 6,
  fontSize: 13,
  fontFamily: "'DM Sans', sans-serif",
  width: "100%",
  boxSizing: "border-box",
};

const LABEL_STYLE = {
  fontSize: 11,
  color: "#888",
  marginBottom: 4,
  fontWeight: 600,
  textTransform: "uppercase",
  letterSpacing: 1,
};

export default function LLMConfigPanel() {
  const [geminiKey, setGeminiKey] = useState("");
  const [claudeKey, setClaudeKey] = useState("");
  const [ollamaHighModel, setOllamaHighModel] = useState("");
  const [ollamaModels, setOllamaModels] = useState([]);
  const [status, setStatus] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    getLlmConfig()
      .then((data) => {
        setGeminiKey(data.geminiKey || "");
        setClaudeKey(data.claudeKey || "");
        setOllamaHighModel(data.ollamaHighModel || "");
        setLoaded(true);
      })
      .catch(() => setStatus("Failed to load config"));

    fetch(`${OLLAMA_URL}/api/tags`)
      .then((r) => r.json())
      .then((data) => {
        const models = (data.models || []).map((m) => m.name);
        // Add passthru providers (Claude/Gemini via web UI)
        models.push("claude", "gemini");
        setOllamaModels(models);
      })
      .catch(() => setOllamaModels(["claude", "gemini"]));
  }, []);

  const save = async () => {
    setStatus("Saving...");
    try {
      await saveLlmConfig({ geminiKey, claudeKey, ollamaHighModel });
      setStatus("Saved");
      setTimeout(() => setStatus(""), 2000);
    } catch (e) {
      setStatus(`Error: ${e.message}`);
    }
  };

  if (!loaded) return <div className="llmconfig-panel-5aff1d">Loading config...</div>;

  return (
    <div className="llmconfig-panel-8ef476">
      <div className="llmconfig-panel-f78060">
        <div>
          <div style={LABEL_STYLE}>Gemini API Key</div>
          <input
            type="password"
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value)}
            placeholder="AIza..."
            style={INPUT_STYLE}
          />
        </div>
        <div>
          <div style={LABEL_STYLE}>Claude API Key</div>
          <input
            type="password"
            value={claudeKey}
            onChange={(e) => setClaudeKey(e.target.value)}
            placeholder="sk-ant-..."
            style={INPUT_STYLE}
          />
        </div>
      </div>
      <div>
        <div style={LABEL_STYLE}>Ollama High-End Model</div>
        <div className="llmconfig-panel-693434">
          {ollamaModels.length > 0 ? (
            <select
              value={ollamaHighModel}
              onChange={(e) => setOllamaHighModel(e.target.value)}
              style={{ ...INPUT_STYLE, width: "auto", minWidth: 250, cursor: "pointer" }}
            >
              <option value="">None</option>
              {ollamaModels.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={ollamaHighModel}
              onChange={(e) => setOllamaHighModel(e.target.value)}
              placeholder="e.g. llama3.3:70b"
              style={{ ...INPUT_STYLE, maxWidth: 300 }}
            />
          )}
        </div>
        <div className="llmconfig-panel-5495de">
          A larger model than your default for high-quality prompts (e.g. 70b+ parameter models)
        </div>
      </div>
      <div className="llmconfig-panel-0879c3">
        <button className="llmconfig-panel-7f4ed8"
          onClick={save}
        >
          Save
        </button>
        <button className="llmconfig-panel-b276ac"
          onClick={async () => {
            setStatus("Restarting passthru server...");
            try {
              const data = await restartPassthru().catch((e) => ({ detail: e.message }));
              if (data.status === "restarted") {
                setStatus("Passthru server restarted");
              } else {
                // Backend returns {detail} with the tail of passthru.log when the server crashes
                setStatus(`Error: ${(data.detail || data.error || "unknown error").split("\n").slice(-1)[0]}`);
              }
              setTimeout(() => setStatus(""), 4000);
            } catch (e) {
              setStatus(`Restart failed: ${e.message}`);
            }
          }}
        >
          Restart Passthru Server
        </button>
        {status && <span className="llmconfig-panel-7a4594" style={{ color: status.startsWith("Error") || status.startsWith("Restart failed") ? "#ff6b6b" : "#51cf66" }}>{status}</span>}
      </div>
    </div>
  );
}

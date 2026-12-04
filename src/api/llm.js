/** Backend LLM plumbing: Claude/Gemini passthru, ollama-high proxy, config, Ollama control. */
import { getJson, postJson } from "./http.js";

/**
 * One-shot completion through the backend (`claude` | `gemini` via the web-UI passthru,
 * or `ollama-high`). Resolves to the raw response text.
 */
export async function callLlm({ provider, system = "", user, geminiModel, thinkingLevel }, opts) {
  const body = { provider, system, user };
  if (geminiModel) body.gemini_model = geminiModel;
  if (thinkingLevel) body.thinking_level = thinkingLevel;
  const data = await postJson("/api/llm/call", body, opts);
  return data?.result || "";
}

export const getPassthruHealth = async () =>
  Boolean((await getJson("/api/passthru/health", { timeout: 3000 }))?.healthy);
/** Starts the passthru if needed and waits until it is healthy (or throws with its crash log). */
export const startPassthru = () => postJson("/api/passthru/start");
export const restartPassthru = () => postJson("/api/passthru/restart");

/** {geminiKey, claudeKey (masked), ollamaHighModel} */
export const getLlmConfig = () => getJson("/api/llm/config");
export const saveLlmConfig = (config) => postJson("/api/llm/config", config);

/** Ollama liveness as seen by the backend (the route answers 503 when Ollama is down). */
export async function getOllamaHealth({ timeout = 5000 } = {}) {
  try {
    return (await getJson("/api/health", { timeout }))?.healthy === true;
  } catch (err) {
    if (err?.status === 503) return false;
    throw err; // backend itself unreachable
  }
}
export const restartOllama = (opts) => postJson("/api/restart-ollama", {}, opts);

/**
 * LLM client: Ollama (via the backend proxy) and Claude/Gemini (via the backend passthru), with a
 * single prioritized generation queue so browser-side LLM work never contends on the GPU.
 */

import { ApiError } from "../api/http";
import { callLlm, getOllamaHealth, getPassthruHealth, restartOllama, startPassthru } from "../api/llm";
import { tryParsePartialJSON, extractRawJsonObjects } from "./jsonParser.js";

// Re-export from extracted modules for backward compatibility
export { tryParsePartialJSON, tryParsePartialBits, extractCompleteJsonObjects, extractCompleteJsonObjectsFrom, extractRawJsonObjects } from "./jsonParser.js";
export { calculateCharPosition, extractTextByPosition, adjustBoundary, findWordBoundary, getLineColumn, getLineBoundaries } from "../engine/positionTracker.js";

/** Ollama API, reached through the backend's streaming pass-through (backend/app/routes/ollama_proxy.py). */
export const OLLAMA_URL = "/api/ollama";

// ─── Passthru support (Claude / Gemini via web UI automation) ────────
// All passthru traffic goes through the FastAPI backend (/api/passthru/*, /api/llm/call),
// which spawns backend/passthru/server.py on demand. The browser never talks to :8899.
const PASSTHRU_PROVIDERS = { claude: "claude", gemini: "gemini" };

/**
 * Check if a model name refers to a passthru provider (claude/gemini).
 * Returns the provider name or null.
 */
export function getPassthruProvider(model) {
  if (!model) return null;
  const m = model.toLowerCase();
  for (const key of Object.keys(PASSTHRU_PROVIDERS)) {
    if (m === key || m.startsWith(key + "/") || m.startsWith(key + ":")) {
      return PASSTHRU_PROVIDERS[key];
    }
  }
  return null;
}

/**
 * Check if the passthru server is running.
 */
export async function checkPassthruHealth() {
  try {
    return await getPassthruHealth();
  } catch {
    return false;
  }
}

/**
 * Start the passthru server if it's not running.
 * The backend spawns it and waits until it is healthy (or reports why it crashed).
 */
export async function ensurePassthruRunning() {
  if (await checkPassthruHealth()) return true;
  try {
    await startPassthru();
    return true;
  } catch (e) {
    if (e instanceof ApiError) {
      console.warn("[Passthru] Failed to start passthru server:", e.message);
      return false;
    }
    console.error("[Passthru] Error starting passthru:", e);
    return false;
  }
}

/**
 * Send a prompt to Claude or Gemini via the backend passthru proxy.
 * The backend combines system + user messages into a single web-UI prompt.
 * Returns the raw text response (caller handles JSON parsing).
 */
async function callPassthru(provider, system, userMsg, externalSignal) {
  try {
    return await callLlm({ provider, system: system || "", user: userMsg }, { signal: externalSignal });
  } catch (e) {
    if (e instanceof ApiError) throw new Error(`Passthru ${provider} error ${e.status}: ${e.message}`);
    throw e;
  }
}

// ─── Global generation queue ─────────────────────────────────────────
// Ollama can only run one generation at a time on a single GPU.
// This queue serializes all LLM calls (chat + stream) to prevent contention.
// Supports priority levels: "high" (user-initiated) runs before "normal" (background).

const _genQueue = [];
let _genRunning = false;
let _genActive = null; // { label, startedAt } for the currently running item
const _genListeners = new Set();
let _consecutiveHighCount = 0; // Fairness: after 3 consecutive high-priority tasks, let a normal one through
const _FAIRNESS_THRESHOLD = 3;

/** Subscribe to queue state changes. Returns unsubscribe function. */
export function onQueueChange(fn) {
  _genListeners.add(fn);
  return () => _genListeners.delete(fn);
}

function _notifyListeners() {
  const snapshot = getQueueSnapshot();
  for (const fn of _genListeners) fn(snapshot);
}

/** Get a snapshot of the current queue state. */
export function getQueueSnapshot() {
  return {
    active: _genActive,
    pending: _genQueue.map(q => ({ label: q.label, priority: q.priority })),
    total: _genQueue.length + (_genActive ? 1 : 0),
  };
}

/** Cancel all pending (not active) queue items. */
export function cancelPendingGenerations() {
  while (_genQueue.length > 0) {
    const item = _genQueue.pop();
    item.reject(new Error("Cancelled"));
  }
  _notifyListeners();
}

function enqueueGeneration(fn, label = "generation", priority = "normal") {
  return new Promise((resolve, reject) => {
    const item = { fn, resolve, reject, label, priority };
    // Insert high-priority items before normal-priority ones
    if (priority === "high") {
      const insertIdx = _genQueue.findIndex(q => q.priority !== "high");
      if (insertIdx === -1) _genQueue.push(item);
      else _genQueue.splice(insertIdx, 0, item);
    } else {
      _genQueue.push(item);
    }
    _notifyListeners();
    _drainGenQueue();
  });
}

async function _drainGenQueue() {
  if (_genRunning || _genQueue.length === 0) return;
  _genRunning = true;
  while (_genQueue.length > 0) {
    // Fairness: after N consecutive high-priority tasks, let a normal-priority task through
    let pickIdx = 0;
    if (_consecutiveHighCount >= _FAIRNESS_THRESHOLD) {
      const normalIdx = _genQueue.findIndex(q => q.priority !== "high");
      if (normalIdx !== -1) pickIdx = normalIdx;
    }
    const [item] = _genQueue.splice(pickIdx, 1);
    const { fn, resolve, reject, label, priority } = item;
    if (priority === "high") {
      _consecutiveHighCount++;
    } else {
      _consecutiveHighCount = 0;
    }
    _genActive = { label, startedAt: Date.now() };
    _notifyListeners();
    try {
      resolve(await fn());
    } catch (e) {
      reject(e);
    }
  }
  _genActive = null;
  _genRunning = false;
  _notifyListeners();
}

// ─── JSON repair for truncated responses ────────────────────────────
/**
 * Try to repair a truncated JSON object by closing open strings, arrays, and braces.
 * Handles cases where the LLM ran out of tokens mid-response.
 */
function tryRepairTruncatedObject(text) {
  const cleaned = text.replace(/```json\s?|```/g, "").trim();
  // Must start with { or [ to be JSON
  const objStart = cleaned.search(/[{\[]/);
  if (objStart === -1) return null;

  const attempt = cleaned.substring(objStart);

  // Quick check: if it parses already, no repair needed
  try { const p = JSON.parse(attempt); if (p && typeof p === 'object') return null; } catch {}

  // Strategy: progressively trim from the end and try closing brackets.
  // Find the last position where we can cleanly truncate, then close.
  const closers = [
    // Try closing as-is (just needs brackets)
    (s) => s,
    // Trim truncated string value: cut back to last complete quote
    (s) => {
      const lastQuote = s.lastIndexOf('"');
      return lastQuote > 0 ? s.substring(0, lastQuote + 1) : s;
    },
    // Trim to last complete array element (before trailing comma + partial string)
    (s) => {
      const match = s.match(/^([\s\S]*"[^"]*")\s*[,\]}\s]*$/);
      return match ? match[1] : s;
    },
    // Trim to last complete key-value pair boundary
    (s) => {
      // Find last comma or colon that's outside a string, then trim after prior complete value
      let inStr = false, esc = false, lastComma = -1;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (esc) { esc = false; continue; }
        if (c === '\\' && inStr) { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (!inStr && c === ',') lastComma = i;
      }
      return lastComma > 0 ? s.substring(0, lastComma) : s;
    },
  ];

  for (const trimmer of closers) {
    const trimmed = trimmer(attempt);
    // Count unclosed structures
    let inString = false, escaped = false, braces = 0, brackets = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) { escaped = false; continue; }
      if (ch === '\\' && inString) { escaped = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      else if (ch === '[') brackets++;
      else if (ch === ']') brackets--;
    }

    // Build closing sequence
    let repaired = trimmed;
    if (inString) repaired += '"';
    for (let i = 0; i < brackets; i++) repaired += ']';
    for (let i = 0; i < braces; i++) repaired += '}';

    try {
      const parsed = JSON.parse(repaired);
      if (parsed && typeof parsed === 'object') {
        console.warn(`[callOllama] Repaired truncated JSON (closed ${braces} braces, ${brackets} brackets, inString=${inString})`);
        // Flag repaired results so callers know fields may be incomplete
        if (Array.isArray(parsed)) {
          parsed.forEach(item => { if (item && typeof item === 'object') item._incomplete = true; });
        } else {
          parsed._incomplete = true;
        }
        return parsed;
      }
    } catch { /* try next strategy */ }
  }

  return null;
}

// ─── Utility helpers ────────────────────────────────────────────────
// crypto.randomUUID only exists in secure contexts (HTTPS or localhost), so it is
// undefined when the app is opened over plain HTTP from another machine on the LAN.
// crypto.getRandomValues works in every context.
export const uid = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 8);
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

// ─── Model management ────────────────────────────────────────────────
/**
 * Fetch available models from Ollama
 * @returns {Promise<Array>} Array of available model names
 */
export async function getAvailableModels() {
  const models = [];
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`);
    if (res.ok) {
      const data = await res.json();
      if (data.models) models.push(...data.models.map((m) => m.name));
    }
  } catch (error) {
    console.error("[Ollama] Error fetching available models:", error);
    if (models.length === 0) models.push("qwen3.5:9b");
  }
  // Add passthru providers (Claude/Gemini via web UI)
  models.push("claude", "gemini");
  return models;
}

// ─── Non-streaming call with retry ──────────────────────────────────
async function callOllamaOnce(system, userMsg, onStatus, model, debugCallback, externalSignal, ollamaOptions = {}, returnRawText = false) {
  debugCallback?.({ type: "prompt", system, userMsg, model });

  // Route through passthru for Claude/Gemini
  const provider = getPassthruProvider(model);
  if (provider) {
    onStatus?.(`Calling ${model} via web passthru...`);
    await ensurePassthruRunning();
    let text = await callPassthru(provider, system, userMsg, externalSignal);
    debugCallback?.({ type: "response", rawText: text, model });
    text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    text = text.replace(/```json\s?|```/g, "").trim();
    try {
      return JSON.parse(text);
    } catch (e) {
      const rawObjects = extractRawJsonObjects(text);
      if (rawObjects.length > 0) return rawObjects;
      const parsed = tryParsePartialJSON(text);
      if (parsed && Array.isArray(parsed) && parsed.length > 0) return parsed;
      const repaired = tryRepairTruncatedObject(text);
      if (repaired) return repaired;
      // For passthru, if no JSON is expected, return raw text wrapped
      return text;
    }
  }

  const messages = [
    { role: "system", content: system },
    { role: "user", content: userMsg }
  ];

  debugCallback?.({ type: "prompt", system, userMsg, model });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000); // 120s timeout

  // If an external signal is provided, forward its abort to our controller
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeout);
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: model,
      messages,
      stream: false,
      think: false,
      options: { num_predict: 8192, num_ctx: 16384, ...ollamaOptions },
    }),
    signal: controller.signal,
  });

  clearTimeout(timeout);

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Ollama API error ${res.status}: ${err}`);
  }

  const data = await res.json();
  let text = data.message?.content || "";

  debugCallback?.({ type: "response", rawText: text, model });

  // Strip <think>...</think> blocks (some models ignore think:false)
  text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  // Strip markdown fences
  text = text.replace(/```json\s?|```/g, "").trim();

  // Return cleaned text without JSON parsing when requested
  if (returnRawText) return text;

  // Try multiple parsing strategies
  // 1. Strict JSON parse
  try {
    return JSON.parse(text);
  } catch (e) {
    // 2. Try extracting raw JSON objects (works for both bit and non-bit responses)
    const rawObjects = extractRawJsonObjects(text);
    if (rawObjects.length > 0) return rawObjects;

    // 3. Try extracting a JSON array with partial-JSON parser (normalizes as bits)
    const parsed = tryParsePartialJSON(text);
    if (parsed && Array.isArray(parsed) && parsed.length > 0) return parsed;

    // 4. Try to repair truncated JSON objects (e.g. cut off mid-string in group_reasoning)
    const repaired = tryRepairTruncatedObject(text);
    if (repaired) return repaired;

    console.error(`[callOllama] All JSON parse strategies failed. Raw text:`, text.substring(0, 500));
    throw new Error(`Failed to parse JSON response: ${text.substring(0, 200)}`);
  }
}

export async function callOllama(system, userMsg, onStatus, model = "qwen3.5:9b", debugCallback = null, externalSignal = null, { label = "chat", priority = "normal", ollamaOptions = {}, rawText: returnRawText = false } = {}) {
  return enqueueGeneration(async () => {
    onStatus?.("Calling " + model + " via Ollama...");

    try {
      return await callOllamaOnce(system, userMsg, onStatus, model, debugCallback, externalSignal, ollamaOptions, returnRawText);
    } catch (e) {
      // Don't retry user-initiated aborts
      if (e.name === "AbortError") throw e;

      // Retry once on transient errors (connection, 503, parse failures)
      const isTransient = e.message?.includes("fetch") ||
        e.message?.includes("503") ||
        e.message?.includes("Failed to parse") ||
        e.message?.includes("network");
      if (isTransient) {
        console.warn(`[callOllama] Retrying after transient error: ${e.message}`);
        onStatus?.("Retrying " + model + "...");
        await new Promise(r => setTimeout(r, 2000));
        return await callOllamaOnce(system, userMsg, onStatus, model, debugCallback, externalSignal, ollamaOptions, returnRawText);
      }
      throw e;
    }
  }, label, priority);
}

// ─── Health check and restart helpers ────────────────────────────────
/**
 * Check if Ollama is healthy via backend API
 * @returns {Promise<boolean>} True if Ollama is responding
 */
export async function checkOllamaHealth() {
  try {
    return await getOllamaHealth({ timeout: 5000 });
  } catch {
    // Backend not running — ask Ollama directly
    try {
      const response = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
      return response.ok;
    } catch {
      return false;
    }
  }
}

/**
 * Request Ollama restart via backend API
 * @returns {Promise<object>} Result of restart attempt
 */



export async function requestOllamaRestart() {
  try {
    console.log("[Ollama] Requesting process restart...");
    const data = await restartOllama({ timeout: 5000 }).catch((e) => {
      if (e instanceof ApiError && e.body && typeof e.body === "object") return e.body; // {success:false, message}
      throw e;
    });
    console.log("[Ollama] Restart result:", data);
    return data;
  } catch (error) {
    console.warn("[Ollama] Restart skipped (backend unavailable):", error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Normalize a parsed bit object — fill in missing fields with sensible defaults.
 * Accepts any object that has at least `fullText` and turns it into a complete bit.
 */
export function normalizeBit(raw) {
  if (!raw || typeof raw !== "object") return null;

  // Strip leading/trailing quotes from all string fields
  const unquote = (v) => {
    if (typeof v !== "string") return v;
    const trimmed = v.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
      return trimmed.slice(1, -1).trim();
    }
    return trimmed;
  };

  // Accept multiple fallback keys for fullText
  let fullText = unquote(raw.fullText) || unquote(raw.full_text) || unquote(raw.text) || unquote(raw.content) || unquote(raw.transcript) || "";
  if (!fullText || typeof fullText !== "string" || fullText.trim().length === 0) {
    // Salvage: if summary exists and is long enough, use it as fullText (LLM sometimes swaps fields)
    const summary = unquote(raw.summary);
    if (summary && typeof summary === "string" && summary.trim().length > 50) {
      fullText = summary.trim();
      console.warn("[normalizeBit] Salvaged fullText from summary field");
    } else {
      return null;
    }
  }

  const clean = (v, fallback) => {
    const uv = unquote(v);
    return uv != null && typeof uv === "string" && uv.trim().length > 0 ? uv.trim() : fallback;
  };

  const cleanArray = (v) => {
    if (Array.isArray(v)) return v.map(unquote).filter((x) => typeof x === "string" && x.trim().length > 0);
    if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
    return [];
  };

  // Generate title from first 5 words if missing (reads better than first 40 chars)
  const generateTitle = (text) => {
    const words = text.trim().split(/\s+/).slice(0, 5).join(" ");
    return words + (text.trim().split(/\s+/).length > 5 ? "..." : "");
  };

  const title = clean(raw.title, generateTitle(fullText));
  const summary = clean(raw.summary, fullText.substring(0, 120).replace(/\s+/g, " ").trim());

  // Accept `tag` (singular) as fallback for `tags`
  const tagsRaw = raw.tags || raw.tag;

  let textPosition = { startChar: 0, endChar: 0 };
  if (raw.textPosition && typeof raw.textPosition === "object") {
    const s = parseInt(raw.textPosition.startChar, 10);
    const e = parseInt(raw.textPosition.endChar, 10);
    if (!isNaN(s) && !isNaN(e) && e > s) {
      textPosition = { startChar: s, endChar: e };
    }
  }

  return {
    title,
    summary,
    fullText: fullText.trim(),
    tags: cleanArray(tagsRaw).map((t) => t.replace(/\s+/g, "-").toLowerCase()),
    keywords: cleanArray(raw.keywords),
    textPosition,
  };
}

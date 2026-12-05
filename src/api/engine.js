/**
 * Client bridge to the Topix v2 Python FastAPI engine (/api/v2/*).
 * Provides single-pass sentence-indexed parsing, Hybrid (qwen3-embedding:0.6b + FTS5 BM25)
 * candidate retrieval, and Leiden community detection — with automatic fallback if offline.
 */

import { getJson, postJson } from "./http.js";

let _v2HealthCache = { checkedAt: 0, ok: false };

export async function isV2EngineAvailable() {
  const now = Date.now();
  if (now - _v2HealthCache.checkedAt < 10_000) return _v2HealthCache.ok;
  try {
    await getJson("/api/v2/health", { timeout: 1500 });
    const ok = true;
    _v2HealthCache = { checkedAt: now, ok };
    return ok;
  } catch {
    _v2HealthCache = { checkedAt: now, ok: false };
    return false;
  }
}

/**
 * Server-side single-pass structured parse (Ollama, or Claude/Gemini via the passthru).
 * With `coveredRanges` ([{startChar, endChar}]) only the uncovered gaps are parsed.
 * Resolves to { bits, utterances, coveragePercent, gapParse }; throws if the backend fails.
 */
export async function parseTranscriptV2({
  transcriptId,
  sourceFile,
  text,
  model,
  granularity = "fine",
  coveredRanges,
  signal,
}) {
  return postJson(
    "/api/v2/parse",
    { transcriptId, sourceFile, text, model, granularity, ...(coveredRanges?.length ? { coveredRanges } : {}) },
    { signal },
  );
}

/**
 * Leiden community detection (res=6.0, 72.9% Pair F1) returning exact v1 detectTouchstones shape.
 * Returns { confirmed, possible, rejected } or null if v2 engine is unavailable.
 */
export async function detectTouchstonesLeidenV2({
  topics,
  matches,
  minFrequency = 2,
  resolution,
  minEdgeScore,
}) {
  if (!(await isV2EngineAvailable())) return null;
  return postJson(
    "/api/v2/leiden-detect",
    { topics, matches, minFrequency, resolution, minEdgeScore },
    { timeout: 15_000 },
  );
}

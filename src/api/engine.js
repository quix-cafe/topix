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
 * Hybrid Retrieval (qwen3-embedding:0.6b + SQLite FTS5 BM25) for a batch of query bits.
 * Returns { embedStats, candidatesByBitId } or null if v2 engine is unavailable.
 */
export async function getHybridCandidatesV2({
  bits,
  queryBitIds,
  topK = 16,
  crossTranscriptOnly = true,
  embedModel = "qwen3-embedding:0.6b",
  signal,
}) {
  if (!(await isV2EngineAvailable())) return null;
  const payloadBits = bits.map((b) => ({
    id: b.id,
    title: b.title || "",
    summary: b.summary || "",
    fullText: b.fullText || "",
    sourceFile: b.sourceFile || "",
    transcriptId: b.transcriptId || null,
  }));
  return postJson(
    "/api/v2/hybrid-candidates",
    { bits: payloadBits, queryBitIds, topK, crossTranscriptOnly, embedModel },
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

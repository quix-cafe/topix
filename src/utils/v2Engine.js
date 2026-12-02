/**
 * Client bridge to the Topix v2 Python FastAPI engine (/api/v2/*).
 * Provides single-pass sentence-indexed parsing, Hybrid (qwen3-embedding:0.6b + FTS5 BM25)
 * candidate retrieval, and Leiden community detection — with automatic fallback if offline.
 */

let _v2HealthCache = { checkedAt: 0, ok: false };

export async function isV2EngineAvailable() {
  const now = Date.now();
  if (now - _v2HealthCache.checkedAt < 10_000) return _v2HealthCache.ok;
  try {
    const res = await fetch("/api/v2/health", { signal: AbortSignal.timeout(1500) });
    const ok = res.ok;
    _v2HealthCache = { checkedAt: now, ok };
    return ok;
  } catch {
    _v2HealthCache = { checkedAt: now, ok: false };
    return false;
  }
}

/**
 * Single-pass sentence-indexed structured parse via FastAPI + Ollama JSON Schema.
 * Returns { bits, utterances, coveragePercent } in exact v1 bit shape, or null if unavailable.
 */
export async function parseTranscriptV2({
  transcriptId,
  sourceFile,
  text,
  model,
  granularity = "standard",
  signal,
}) {
  if (!(await isV2EngineAvailable())) return null;
  const res = await fetch("/api/v2/parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcriptId, sourceFile, text, model, granularity }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`v2 parse failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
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
  const res = await fetch("/api/v2/hybrid-candidates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bits: payloadBits,
      queryBitIds,
      topK,
      crossTranscriptOnly,
      embedModel,
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`v2 hybrid-candidates failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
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
  const res = await fetch("/api/v2/leiden-detect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topics, matches, minFrequency, resolution, minEdgeScore }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`v2 leiden-detect failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

/**
 * Embedding-based semantic search using Ollama's /api/embed endpoint.
 * Stores embeddings in IndexedDB, caches in memory for fast cosine similarity search.
 */

import { OLLAMA_URL } from "../llm/ollama";
import { getDB } from "../storage/database.js";

const EMBEDDINGS_STORE = "embeddings";
const BATCH_SIZE = 50;

// ─── Embedding queue ─────────────────────────────────────────────────
// Serializes all embedding API calls to prevent Ollama contention.

const _embedQueue = [];
let _embedRunning = false;
let _embedPaused = false;

/** Pause or resume the embedding queue. While paused, queued work waits. */
export function setEmbedPaused(paused) {
  _embedPaused = paused;
  if (!paused) _drainEmbedQueue(); // resume draining
}

export function isEmbedPaused() {
  return _embedPaused;
}

/** Number of embedding tasks currently queued (not yet running). */
export function getEmbedQueueDepth() {
  return _embedQueue.length;
}

/** Whether an embedding task is actively running. */
export function isEmbedRunning() {
  return _embedRunning;
}

function enqueueEmbed(fn) {
  return new Promise((resolve, reject) => {
    _embedQueue.push({ fn, resolve, reject });
    _drainEmbedQueue();
  });
}

async function _drainEmbedQueue() {
  if (_embedRunning || _embedPaused || _embedQueue.length === 0) return;
  _embedRunning = true;
  while (_embedQueue.length > 0) {
    if (_embedPaused) break;
    const { fn, resolve, reject } = _embedQueue.shift();
    try {
      resolve(await fn());
    } catch (e) {
      reject(e);
    }
  }
  _embedRunning = false;
}

/**
 * Generate embedding for a single text
 */
export async function embedText(text, model = "qwen3-embedding:0.6b") {
  return enqueueEmbed(async () => {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, input: text }),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Embedding API error ${res.status}: ${err}`);
    }
    const data = await res.json();
    if (!data.embeddings || !data.embeddings[0]) {
      throw new Error("No embedding returned");
    }
    return new Float32Array(data.embeddings[0]);
  });
}

/**
 * Generate embeddings for multiple texts in batches
 * @param {function} onBatchProgress - callback({batchDone, batchTotal}) called after each batch
 */
export async function embedBatch(texts, model = "qwen3-embedding:0.6b", onBatchProgress) {
  return enqueueEmbed(async () => {
    const results = [];
    const totalBatches = Math.ceil(texts.length / BATCH_SIZE);
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const batchNum = Math.floor(i / BATCH_SIZE) + 1;
      onBatchProgress?.({ batchDone: batchNum - 1, batchTotal: totalBatches, textsDone: i, textsTotal: texts.length });
      const res = await fetch(`${OLLAMA_URL}/api/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: batch }),
      });
      if (!res.ok) {
        const err = await res.text();
        throw new Error(`Embedding API error ${res.status}: ${err}`);
      }
      const data = await res.json();
      if (!data.embeddings) {
        throw new Error("No embeddings returned");
      }
      for (const emb of data.embeddings) {
        results.push(new Float32Array(emb));
      }
      onBatchProgress?.({ batchDone: batchNum, batchTotal: totalBatches, textsDone: Math.min(i + BATCH_SIZE, texts.length), textsTotal: texts.length });
    }
    return results;
  });
}

/**
 * Cosine similarity between two vectors
 */
export function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Simple text fingerprint for staleness detection
 */
function textHash(bit) {
  const ft = bit.fullText || "";
  return ft.length + ":" + ft.slice(0, 50);
}

/**
 * Build the text sent to the embedding model for a bit.
 * Deliberately excludes tags/keywords — those cause false positives.
 * Truncates to ~2000 chars to stay within mxbai-embed-large's 512 token context window.
 */
const MAX_EMBED_CHARS = 24000;

function bitToEmbedText(bit) {
  const title = bit.title || "";
  const summary = bit.summary || "";
  const fullText = bit.fullText || "";
  const prefix = `Title: ${title}\nSummary: ${summary}\nText: `;
  const remaining = Math.max(0, MAX_EMBED_CHARS - prefix.length);
  return prefix + fullText.slice(0, remaining);
}

// ─── IndexedDB helpers for embeddings ───────────────────────────────

async function saveEmbeddingToDB(record) {
  const db = await getDB();
  const tx = db.transaction([EMBEDDINGS_STORE], "readwrite");
  // Convert Float32Array to regular array for storage
  tx.objectStore(EMBEDDINGS_STORE).put({
    ...record,
    vector: Array.from(record.vector),
  });
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadAllEmbeddingsFromDB() {
  const db = await getDB();
  if (!db.objectStoreNames.contains(EMBEDDINGS_STORE)) return [];
  const tx = db.transaction([EMBEDDINGS_STORE], "readonly");
  const store = tx.objectStore(EMBEDDINGS_STORE);
  return new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result || []);
  });
}

async function deleteEmbeddingFromDB(id) {
  const db = await getDB();
  if (!db.objectStoreNames.contains(EMBEDDINGS_STORE)) return;
  const tx = db.transaction([EMBEDDINGS_STORE], "readwrite");
  tx.objectStore(EMBEDDINGS_STORE).delete(id);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearEmbeddingsFromDB() {
  const db = await getDB();
  if (!db.objectStoreNames.contains(EMBEDDINGS_STORE)) return;
  const tx = db.transaction([EMBEDDINGS_STORE], "readwrite");
  tx.objectStore(EMBEDDINGS_STORE).clear();
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ─── EmbeddingStore class ────────────────────────────────────────────

export class EmbeddingStore {
  constructor() {
    // In-memory cache: bitId → { vector: Float32Array, model, textHash }
    this.cache = new Map();
    this.model = null;
  }

  /**
   * Load all embeddings from IndexedDB into memory
   */
  async loadFromDB() {
    try {
      const records = await loadAllEmbeddingsFromDB();
      for (const rec of records) {
        this.cache.set(rec.id, {
          vector: new Float32Array(rec.vector),
          model: rec.model,
          textHash: rec.textHash,
        });
      }
      console.log(`[Embeddings] Loaded ${records.length} embeddings from DB`);
    } catch (err) {
      console.warn("[Embeddings] Failed to load from DB:", err.message);
    }
  }

  /**
   * Get count of cached embeddings
   */
  get size() {
    return this.cache.size;
  }

  /**
   * Compute missing/stale embeddings for a set of bits.
   * @param {Array} bits - bits to embed
   * @param {string} model - embedding model name
   * @param {function} onProgress - callback({done, total, status})
   */
  async ensureEmbeddings(bits, model, onProgress) {
    // Find bits that need (re-)embedding
    const toEmbed = bits.filter(bit => {
      const cached = this.cache.get(bit.id);
      if (!cached) return true;
      if (cached.model !== model) return true;
      if (cached.textHash !== textHash(bit)) return true;
      return false;
    });

    const cached = bits.length - toEmbed.length;

    if (toEmbed.length === 0) {
      onProgress?.({ done: bits.length, total: bits.length, status: `All ${bits.length} bits already embedded` });
      return;
    }

    console.log(`[Embeddings] Computing ${toEmbed.length} embeddings (${cached} cached) using ${model}`);

    const texts = toEmbed.map(bitToEmbedText);
    const vectors = await embedBatch(texts, model, ({ textsDone, textsTotal }) => {
      const totalDone = cached + textsDone;
      onProgress?.({
        done: totalDone,
        total: bits.length,
        status: `Embedding with ${model}: ${totalDone}/${bits.length} bits (${cached} cached, ${textsDone}/${textsTotal} computing...)`,
      });
    });

    for (let i = 0; i < toEmbed.length; i++) {
      const bit = toEmbed[i];
      const record = {
        id: bit.id,
        vector: vectors[i],
        model,
        textHash: textHash(bit),
        timestamp: Date.now(),
      };
      this.cache.set(bit.id, record);

      // Persist to DB (fire-and-forget batched)
      saveEmbeddingToDB(record).catch(err =>
        console.warn(`[Embeddings] DB save failed for ${bit.id}:`, err.message)
      );
    }

    onProgress?.({ done: bits.length, total: bits.length, status: `Embedded ${bits.length} bits (${cached} were cached, ${toEmbed.length} computed)` });

    // Prune stale embeddings for deleted bits
    const validIds = new Set(bits.map(b => b.id));
    this.prune(validIds);
  }

  /**
   * Find k nearest neighbors to a given bit ID
   * @returns {Array<{bitId, score}>} sorted by descending similarity
   */
  findNearest(queryBitId, k = 8, excludeIds = new Set()) {
    const queryEntry = this.cache.get(queryBitId);
    if (!queryEntry) return [];

    return this.findNearestByVector(queryEntry.vector, k, new Set([...excludeIds, queryBitId]));
  }

  /**
   * Find k nearest neighbors to a raw vector
   * @returns {Array<{bitId, score}>} sorted by descending similarity
   */
  findNearestByVector(vec, k = 8, excludeIds = new Set()) {
    const results = [];
    for (const [bitId, entry] of this.cache) {
      if (excludeIds.has(bitId)) continue;
      const score = cosineSimilarity(vec, entry.vector);
      results.push({ bitId, score });
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, k);
  }

  /**
   * Store a pre-computed embedding vector for a bit
   */
  set(bitId, vector, model) {
    const record = { id: bitId, vector, model: model || this.model, textHash: "", timestamp: Date.now() };
    this.cache.set(bitId, record);
    saveEmbeddingToDB(record).catch(err =>
      console.warn(`[Embeddings] DB save failed for ${bitId}:`, err.message)
    );
  }

  /**
   * Invalidate a bit's embedding (called on split/join/boundary change)
   */
  invalidate(bitId) {
    this.cache.delete(bitId);
    deleteEmbeddingFromDB(bitId).catch(err =>
      console.warn(`[Embeddings] DB delete failed for ${bitId}:`, err.message)
    );
  }

  /**
   * Remove embeddings for bits that no longer exist
   * @param {Set|Array} validBitIds - IDs of bits that still exist
   * @returns {number} count of pruned entries
   */
  prune(validBitIds) {
    const validSet = validBitIds instanceof Set ? validBitIds : new Set(validBitIds);
    let pruned = 0;
    for (const bitId of this.cache.keys()) {
      if (!validSet.has(bitId)) {
        this.cache.delete(bitId);
        deleteEmbeddingFromDB(bitId).catch(() => {});
        pruned++;
      }
    }
    if (pruned > 0) console.log(`[Embeddings] Pruned ${pruned} stale embeddings`);
    return pruned;
  }

  /**
   * Clear all embeddings (model change, DB import, DB wipe)
   */
  clear() {
    this.cache.clear();
    clearEmbeddingsFromDB().catch(err =>
      console.warn("[Embeddings] DB clear failed:", err.message)
    );
    console.log("[Embeddings] Cleared all embeddings");
  }
}

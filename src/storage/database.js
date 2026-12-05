/**
 * Vault persistence (P4: the server is the only store).
 *
 * The vault is loaded from the server (/api/v2/state/load) and every edit is sent as an
 * entity-level diff against the server's copy (the "shadow"): POST /api/v2/vault/batch for
 * transcripts / bits / matches / touchstones / corrections; notes and sets use their own
 * per-entity commands (api/vault.js). Nothing is persisted in the browser any more — if the
 * backend is down the app says so instead of collecting divergent local edits. A failed
 * batch is retried while the tab is open, and closing the tab with unsent edits warns.
 *
 * IndexedDB remains only for the browser embedding cache (engine/embeddings.js).
 */

import { importVaultToServer, loadVaultFromServer } from "../api/state";
import { diffById, postVaultBatch } from "../api/vault";

const DB_NAME = "comedy-parser-vault";
const DB_VERSION = 5; // v5: adds sets store

const STORES = {
  transcripts: "transcripts",
  topics: "topics",
  matches: "matches",
  touchstones: "touchstones",
  metadata: "metadata",
};

/**
 * Initialize the database with versioned migrations
 */
function initDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      const oldVersion = event.oldVersion;

      // v0 → v1: create all stores
      if (oldVersion < 1) {
        Object.entries(STORES).forEach(([, storeName]) => {
          if (!db.objectStoreNames.contains(storeName)) {
            const store = db.createObjectStore(storeName, { keyPath: "id" });
            store.createIndex("timestamp", "timestamp", { unique: false });
            if (storeName !== "metadata") {
              store.createIndex("sourceFile", "sourceFile", { unique: false });
            }
          }
        });
      }

      // v1 → v2: ensure all stores exist (safe for existing DBs)
      if (oldVersion < 2) {
        Object.entries(STORES).forEach(([, storeName]) => {
          if (!db.objectStoreNames.contains(storeName)) {
            const store = db.createObjectStore(storeName, { keyPath: "id" });
            store.createIndex("timestamp", "timestamp", { unique: false });
            if (storeName !== "metadata") {
              store.createIndex("sourceFile", "sourceFile", { unique: false });
            }
          }
        });
      }

      // v2 → v3: add embeddings store (derived data, not included in exports)
      if (oldVersion < 3) {
        if (!db.objectStoreNames.contains("embeddings")) {
          db.createObjectStore("embeddings", { keyPath: "id" });
        }
      }

      // v3 → v4: add notes store
      if (oldVersion < 4) {
        if (!db.objectStoreNames.contains("notes")) {
          const store = db.createObjectStore("notes", { keyPath: "id" });
          store.createIndex("source", "source", { unique: false });
          store.createIndex("generation", "generation", { unique: false });
          store.createIndex("date", "date", { unique: false });
        }
      }

      // v4 → v5: add sets store
      if (oldVersion < 5) {
        if (!db.objectStoreNames.contains("sets")) {
          db.createObjectStore("sets", { keyPath: "id" });
        }
      }
    };
  });
}

/** Cached database connection */
let dbPromise = null;

/**
 * Get (or create) a cached database connection
 */
export function getDB() {
  if (!dbPromise) dbPromise = initDatabase();
  return dbPromise;
}

// ─── Server revision ────────────────────────────────────────────────────────
const MIRROR_RETRY_MS = 15_000;
// Newest server vault revision this browser has caught up to (load, own writes, live updates)
let _knownRevision = 0;

export function getKnownRevision() {
  return _knownRevision;
}

export function noteRevision(rev) {
  if (Number.isFinite(rev) && rev > _knownRevision) _knownRevision = rev;
}

// Collections with edits the server hasn't acknowledged yet (queued or in flight)
const _unsynced = new Set();

/** Collections with local edits the server hasn't acknowledged yet. */
export function getUnsyncedKeys() {
  return new Set(_unsynced);
}

function setUnsyncedKeys(keys) {
  _unsynced.clear();
  for (const k of keys) _unsynced.add(k);
}

export function hasUnsyncedChanges() {
  return _unsynced.size > 0;
}

// ─── Entity-level batches (P2) ──────────────────────────────────────────────
// Autosaved collections are no longer sent whole: each save is diffed against the server's
// version of the collection ("shadow": what we loaded, last sent, or merged from live
// updates) and only changed/removed entities go out, as one POST /api/v2/vault/batch.
// Batches run one at a time; while one is in flight newer saves coalesce into the next.
const BATCH_KEYS = ["transcripts", "topics", "matches", "touchstones", "universalCorrections"];
const BATCH_DEBOUNCE_MS = 300;
let _shadow = {};
let _latest = {};
let _batchTimer = null;
let _batchInFlight = false;

/** The server's copy of the batch-written collections (what local edits are diffed against). */
export function getServerShadow() {
  return _shadow;
}

/** Record collections as the server currently has them (load, live merges). */
export function setServerShadow(patch) {
  for (const k of BATCH_KEYS) if (patch[k] !== undefined) _shadow[k] = patch[k];
}

function queueVaultBatch(patch) {
  const keys = BATCH_KEYS.filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  for (const k of keys) _latest[k] = patch[k];
  setUnsyncedKeys(new Set([...getUnsyncedKeys(), ...keys]));
  scheduleVaultBatch(BATCH_DEBOUNCE_MS);
}

function scheduleVaultBatch(delay) {
  if (_batchTimer) clearTimeout(_batchTimer);
  _batchTimer = setTimeout(flushVaultBatch, delay);
}

const TS_CATS = ["confirmed", "possible", "rejected"];
const sameValue = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

function flatTouchstones(grouped) {
  const m = new Map();
  for (const cat of TS_CATS) for (const t of grouped?.[cat] || []) m.set(t.id, { cat, t });
  return m;
}

/** Diff `sending` against the shadow → the /vault/batch body ({} when nothing changed). */
function buildVaultBatch(sending) {
  const body = {};
  const side = {};
  for (const k of ["transcripts", "topics", "matches"]) {
    if (sending[k] === undefined) continue;
    const d = diffById(_shadow[k] || [], sending[k] || []);
    if (d.upsert.length || d.delete.length) body[k] = d;
  }
  if (sending.touchstones !== undefined) {
    const before = flatTouchstones(_shadow.touchstones);
    const after = flatTouchstones(sending.touchstones);
    const upsert = [];
    for (const [id, { cat, t }] of after) {
      const old = before.get(id);
      if (!old || old.cat !== cat || !sameValue(old.t, t)) upsert.push({ category: cat, touchstone: t });
    }
    const del = [...before.keys()].filter((id) => !after.has(id));
    if (upsert.length || del.length) body.touchstones = { upsert, delete: del };
    const pairs = sending.touchstones?._unlinkedPairs;
    if (pairs !== undefined && !sameValue(pairs, _shadow.touchstones?._unlinkedPairs)) side.unlinkedPairs = pairs;
  }
  if (sending.universalCorrections !== undefined && !sameValue(sending.universalCorrections, _shadow.universalCorrections)) {
    side.universalCorrections = sending.universalCorrections;
  }
  if (Object.keys(side).length) body.side = side;
  return body;
}

async function flushVaultBatch() {
  _batchTimer = null;
  if (_batchInFlight) return; // the running flush reschedules itself when it finishes
  const keys = Object.keys(_latest);
  if (!keys.length) return;
  const sending = { ..._latest };
  const body = buildVaultBatch(sending);
  const generation = _loadGeneration;
  _batchInFlight = true;
  let ok = false;
  try {
    if (Object.keys(body).length) {
      const res = await postVaultBatch(body);
      noteRevision(res?.revision);
      if (res?.skipped?.matches?.length) {
        console.warn(`[Vault] Server skipped ${res.skipped.matches.length} match(es) referencing missing bits`);
      }
    }
    if (generation !== _loadGeneration) return; // the vault was reloaded meanwhile: its shadow is newer
    for (const k of keys) {
      _shadow[k] = sending[k];
      if (_latest[k] === sending[k]) delete _latest[k];
    }
    const pending = getUnsyncedKeys();
    for (const k of keys) if (!(k in _latest)) pending.delete(k);
    setUnsyncedKeys(pending);
    ok = true;
  } catch (err) {
    console.warn("[Vault] Batch save failed; will retry:", err?.message || err);
  } finally {
    _batchInFlight = false;
    if (!ok) scheduleVaultBatch(MIRROR_RETRY_MS);
    else if (Object.keys(_latest).length) scheduleVaultBatch(BATCH_DEBOUNCE_MS);
  }
}

/**
 * Queue the given collections for saving. Collections not provided (undefined) are left
 * untouched; an explicit [] deletes everything in that collection (diffed against the
 * server copy). Resolves once queued.
 */
export async function saveVaultState(vaultData) {
  const patch = {};
  for (const k of BATCH_KEYS) if (vaultData[k] !== undefined) patch[k] = vaultData[k];
  queueVaultBatch(patch);
}

// ─── Side data (note list categories, removed journals) ─────────────────────
// Held in memory: loaded with the vault, updated by live sync and by the notes commands.
const _side = { noteListMeta: {}, removedJournals: [] };

export async function loadNoteListMeta() {
  return _side.noteListMeta || {};
}

export async function saveNoteListMeta(listMeta) {
  _side.noteListMeta = listMeta || {};
}

export async function loadRemovedJournals() {
  return new Set(_side.removedJournals || []);
}

export async function saveRemovedJournals(sourceFiles) {
  _side.removedJournals = [...sourceFiles];
}

/** Side data that arrived via a live update. */
export async function cacheServerSideStores(upserted = {}, skip = new Set()) {
  if (upserted.noteListMeta !== undefined && !skip.has("noteListMeta")) _side.noteListMeta = upserted.noteListMeta || {};
  if (upserted.removedJournals !== undefined && !skip.has("removedJournals")) _side.removedJournals = upserted.removedJournals || [];
}

// ─── Load / export / import ─────────────────────────────────────────────────
function normalizeRemote(remote) {
  return {
    transcripts: remote.transcripts || [],
    topics: remote.topics || [],
    matches: remote.matches || [],
    touchstones: remote.touchstones || { confirmed: [], possible: [], rejected: [] },
    notes: remote.notes || [],
    sets: remote.sets || [],
    universalCorrections: remote.universalCorrections || [],
  };
}

let _counts = {};
let _loadGeneration = 0;

/**
 * Load the vault from the server (throws when the backend is unreachable — the app then
 * shows that and pauses saving). Resets the server shadow; anything still queued from
 * before is dropped (it was diffed against the old shadow).
 */
export async function loadVaultState() {
  const remote = await loadVaultFromServer();
  const vault = normalizeRemote(remote);
  _loadGeneration += 1;
  _shadow = {};
  _latest = {};
  setUnsyncedKeys([]);
  setServerShadow(vault);
  _side.noteListMeta = remote.noteListMeta || {};
  _side.removedJournals = remote.removedJournals || [];
  _knownRevision = Number(remote.revision) || 0;
  _counts = { notes: vault.notes.length, sets: vault.sets.length };
  console.info(`[Vault] loaded from server (${vault.topics.length} bits, revision ${_knownRevision})`);
  return vault;
}

/** The whole vault as the server has it, for a JSON backup download. */
export async function exportDatabaseAsJSON() {
  const remote = await loadVaultFromServer();
  const { revision, hasSnapshot, ...data } = remote;
  return { version: 3, exportDate: new Date().toISOString(), metadata: { revision }, data };
}

/**
 * Restore a JSON backup: the server takes a DB backup, replaces the vault with it (every
 * collection present in the file, exactly), and tells all tabs to reload.
 */
export async function importDatabaseFromJSON(jsonData) {
  if (!jsonData?.data) throw new Error("Invalid import format");
  await importVaultToServer(jsonData.data);
  try {
    const db = await getDB(); // derived browser embeddings are stale after a restore
    if (db.objectStoreNames.contains("embeddings")) {
      const tx = db.transaction(["embeddings"], "readwrite");
      tx.objectStore("embeddings").clear();
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    }
  } catch (err) {
    console.warn("[DB] Failed to clear embeddings on import:", err.message);
  }
  return true;
}

/** Collection sizes as the server last had them (info-bar tooltip). */
export async function getDatabaseStats() {
  const ts = _shadow.touchstones || {};
  return {
    transcripts: (_shadow.transcripts || []).length,
    topics: (_shadow.topics || []).length,
    matches: (_shadow.matches || []).length,
    touchstones: TS_CATS.reduce((n, c) => n + (ts[c] || []).length, 0),
    ..._counts,
    unsynced: [..._unsynced],
  };
}

/**
 * Resolve once every queued edit has reached the server (or `timeoutMs` passes). Call before
 * starting a server job that reads data you just changed locally.
 */
export async function flushVaultSaves(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  if (Object.keys(_latest).length && !_batchInFlight) scheduleVaultBatch(0);
  while ((Object.keys(_latest).length || _batchInFlight) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return !Object.keys(_latest).length && !_batchInFlight;
}

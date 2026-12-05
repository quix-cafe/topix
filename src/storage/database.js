/**
 * Vault persistence.
 *
 * The backend (SQLite via /api/v2/state/*) is the source of truth; IndexedDB is a local
 * cache that keeps the app usable offline and holds changes until the server has them.
 *
 * Every save writes IndexedDB first, then queues a debounced mirror to the server. The
 * names of collections with unacknowledged edits are kept in localStorage; on the next
 * load the server copy is the base and only those collections are taken from (and pushed
 * from) the local cache — so a stale or partially refreshed cache can never overwrite
 * good server data.
 */

import { loadVaultFromServer, syncVaultToServer } from "../api/state";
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

/**
 * Sync a store within an existing transaction.
 * Put all records, delete any DB records whose IDs are not in the new set.
 */
async function syncStoreInTx(store, records) {
  const newIds = new Set(records.map((r) => r.id));

  // Get existing keys to find stale records
  const existingKeys = await new Promise((resolve, reject) => {
    const req = store.getAllKeys();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result || []);
  });

  // Delete records not in the new set
  for (const key of existingKeys) {
    if (!newIds.has(key)) {
      store.delete(key);
    }
  }

  // Put all current records
  const ts = Date.now();
  for (const record of records) {
    store.put({ ...record, timestamp: ts });
  }
}

/**
 * Sync a store: put all records, delete any DB records whose IDs are not in the new set.
 * Uses a single transaction so it's atomic.
 */
async function syncStore(storeName, records) {
  const db = await getDB();
  const tx = db.transaction([storeName], "readwrite");
  const store = tx.objectStore(storeName);

  await syncStoreInTx(store, records);

  // Wait for the whole transaction to complete
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

export async function saveTranscripts(transcripts) {
  await syncStore(STORES.transcripts, transcripts);
}

/**
 * Load transcripts from database
 */
export async function loadTranscripts() {
  const db = await getDB();
  const store = db.transaction([STORES.transcripts], "readonly").objectStore(STORES.transcripts);

  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });
}

/**
 * Save topics (bits) to database
 */
export async function saveTopics(topics) {
  await syncStore(STORES.topics, topics);
}

/**
 * Immediately persist a single topic to the database.
 * Does NOT delete other records — just a single put so the bit
 * is durable the moment the LLM returns it.
 */
export async function saveSingleTopic(topic) {
  const db = await getDB();
  const tx = db.transaction([STORES.topics], "readwrite");
  tx.objectStore(STORES.topics).put({ ...topic, timestamp: Date.now() });
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Load topics from database
 */
export async function loadTopics() {
  const db = await getDB();
  const store = db.transaction([STORES.topics], "readonly").objectStore(STORES.topics);

  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      // Drop the deprecated bitFlow ("joke structure") field so it's
      // purged from storage on the next autosave.
      const topics = (request.result || []).map(({ bitFlow, ...topic }) => topic);
      resolve(topics);
    };
  });
}

/**
 * Save matches to database
 */
export async function saveMatches(matches) {
  await syncStore(STORES.matches, matches);
}

/**
 * Save notes to database
 */
export async function saveNotes(notes, { mirror = true } = {}) {
  if (mirror) scheduleSqliteSync({ notes });
  const db = await getDB();
  const tx = db.transaction(["notes"], "readwrite");
  const store = tx.objectStore("notes");
  store.clear();
  const ts = Date.now();
  for (const note of notes) {
    store.put({ ...note, timestamp: ts });
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Load notes from database
 */
export async function loadNotes() {
  const db = await getDB();
  if (!db.objectStoreNames.contains("notes")) return [];
  const store = db.transaction(["notes"], "readonly").objectStore("notes");
  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });
}

/**
 * Save note list metadata (list categories like setlist/set)
 */
export async function saveNoteListMeta(listMeta) {
  const db = await getDB();
  const tx = db.transaction([STORES.metadata], "readwrite");
  tx.objectStore(STORES.metadata).put({ id: "note-list-meta", data: listMeta });
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Load note list metadata
 */
export async function loadNoteListMeta() {
  const db = await getDB();
  const store = db.transaction([STORES.metadata], "readonly").objectStore(STORES.metadata);
  return new Promise((resolve, reject) => {
    const request = store.get("note-list-meta");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result?.data || {});
  });
}

/**
 * Save removed journal sourceFiles set
 */
export async function saveRemovedJournals(sourceFiles) {
  const db = await getDB();
  const tx = db.transaction([STORES.metadata], "readwrite");
  tx.objectStore(STORES.metadata).put({ id: "removed-journals", data: [...sourceFiles] });
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Load removed journal sourceFiles set
 */
export async function loadRemovedJournals() {
  const db = await getDB();
  const store = db.transaction([STORES.metadata], "readonly").objectStore(STORES.metadata);
  return new Promise((resolve, reject) => {
    const request = store.get("removed-journals");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(new Set(request.result?.data || []));
  });
}

/**
 * Clear all notes from database
 */
export async function clearNotes() {
  const db = await getDB();
  if (!db.objectStoreNames.contains("notes")) return;
  const tx = db.transaction(["notes"], "readwrite");
  tx.objectStore("notes").clear();
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Save sets to database
 */
export async function saveSets(sets, { mirror = true } = {}) {
  if (mirror) scheduleSqliteSync({ sets });
  const db = await getDB();
  const tx = db.transaction(["sets"], "readwrite");
  const store = tx.objectStore("sets");
  store.clear();
  const ts = Date.now();
  for (const s of sets) {
    store.put({ ...s, timestamp: ts });
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Load sets from database
 */
export async function loadSets() {
  const db = await getDB();
  if (!db.objectStoreNames.contains("sets")) return [];
  const store = db.transaction(["sets"], "readonly").objectStore("sets");
  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });
}

/**
 * Load matches from database
 */
export async function loadMatches() {
  const db = await getDB();
  const store = db.transaction([STORES.matches], "readonly").objectStore(STORES.matches);

  return new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });
}

/**
 * Flatten touchstones object to array for DB storage
 */
function flattenTouchstones(touchstones) {
  if (Array.isArray(touchstones)) return touchstones;
  if (touchstones && typeof touchstones === "object") {
    return [
      ...(touchstones.confirmed || []).map((t) => ({ ...t, category: "confirmed" })),
      ...(touchstones.possible || []).map((t) => ({ ...t, category: "possible" })),
      ...(touchstones.rejected || []).map((t) => ({ ...t, category: "rejected" })),
    ];
  }
  return [];
}

/**
 * Save touchstones to database
 */
export async function saveTouchstones(touchstones) {
  await syncStore(STORES.touchstones, flattenTouchstones(touchstones));
}

/**
 * Load touchstones from database
 */
export async function loadTouchstones() {
  const db = await getDB();
  const tx = db.transaction([STORES.touchstones, STORES.metadata], "readonly");
  const store = tx.objectStore(STORES.touchstones);

  const records = await new Promise((resolve, reject) => {
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });

  // Load unlinked flow pairs from metadata
  const metaStore = tx.objectStore(STORES.metadata);
  const unlinkedRecord = await new Promise((resolve, reject) => {
    const req = metaStore.get("unlinked-flow-pairs");
    req.onerror = () => resolve(null);
    req.onsuccess = () => resolve(req.result);
  });

  // Reconstruct { confirmed, possible, rejected } from flat array
  // Legacy records without a category default to confirmed
  return {
    confirmed: records.filter((t) => !t.category || t.category === "confirmed"),
    possible: records.filter((t) => t.category === "possible"),
    rejected: records.filter((t) => t.category === "rejected"),
    _unlinkedPairs: unlinkedRecord?.data || [],
  };
}

/**
 * Save entire vault state atomically — all stores in one transaction.
 * If any store fails, the entire save rolls back.
 */
export async function saveVaultState(vaultData, { mirror = true } = {}) {
  // Collections not provided (undefined) are left untouched — locally and on the server.
  // (They used to be cleared, and an unchanged collection re-sent from a stale snapshot
  // could revert another tab's newer edit.) An explicit [] still clears.
  const has = (k) => vaultData[k] !== undefined;

  // Queue the entity-level batch *before* the slow IndexedDB rewrite (marks the collections
  // pending, so live updates arriving meanwhile don't merge over data about to be pushed).
  if (mirror) {
    const patch = {};
    for (const k of BATCH_KEYS) if (has(k)) patch[k] = vaultData[k];
    queueVaultBatch(patch);
  }

  const db = await getDB();
  const storeNames = [STORES.transcripts, STORES.topics, STORES.matches, STORES.touchstones, STORES.metadata];
  const tx = db.transaction(storeNames, "readwrite");

  const flatTouchstones = has("touchstones") ? flattenTouchstones(vaultData.touchstones || {}) : null;

  // Clear-and-rewrite each provided store: faster than getAllKeys + diff
  const pairs = [
    has("transcripts") && [tx.objectStore(STORES.transcripts), vaultData.transcripts || []],
    has("topics") && [tx.objectStore(STORES.topics), vaultData.topics || []],
    has("matches") && [tx.objectStore(STORES.matches), vaultData.matches || []],
    flatTouchstones && [tx.objectStore(STORES.touchstones), flatTouchstones],
  ].filter(Boolean);

  const ts = Date.now();
  for (const [store, records] of pairs) {
    store.clear();
    for (const record of records) {
      store.put({ ...record, timestamp: ts });
    }
  }

  if (has("topics") && has("matches") && flatTouchstones) {
    tx.objectStore(STORES.metadata).put({
      id: "vault-state",
      lastSaved: Date.now(),
      stats: {
        totalBits: vaultData.topics?.length || 0,
        totalMatches: vaultData.matches?.length || 0,
        totalTouchstones: flatTouchstones.length,
      },
    });
  }

  // Persist unlinked flow pairs (manually broken touchstone relationships)
  const unlinkedPairs = vaultData.touchstones?._unlinkedPairs;
  if (unlinkedPairs) {
    tx.objectStore(STORES.metadata).put({ id: "unlinked-flow-pairs", data: unlinkedPairs });
  }

  // Persist universal corrections
  if (vaultData.universalCorrections) {
    tx.objectStore(STORES.metadata).put({ id: "universal-corrections", data: vaultData.universalCorrections });
  }

  // Wait for the entire transaction to commit
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

// ─── Server mirror ──────────────────────────────────────────────────────────
const PENDING_KEY = "topix.serverSync.pendingKeys";
const MIRROR_DEBOUNCE_MS = 800;
const MIRROR_RETRY_MS = 15_000;

let _sqliteSyncTimer = null;
let _pendingSqlitePatch = {};
// Newest server vault revision this browser has caught up to (load, own syncs, live updates)
let _knownRevision = 0;

export function getKnownRevision() {
  return _knownRevision;
}

export function noteRevision(rev) {
  if (Number.isFinite(rev) && rev > _knownRevision) _knownRevision = rev;
}
// Set when the session was hydrated from the lossy relational fallback (no server
// snapshot, empty local cache): mirroring that back would overwrite real data later.
let _mirrorBlocked = false;

/** Collections with local edits the server hasn't acknowledged yet. */
export function getUnsyncedKeys() {
  try { return new Set(JSON.parse(localStorage.getItem(PENDING_KEY) || "[]")); } catch { return new Set(); }
}

function setUnsyncedKeys(keys) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify([...keys])); } catch { /* storage unavailable */ }
}

export function hasUnsyncedChanges() {
  return getUnsyncedKeys().size > 0;
}

function scheduleSqliteSync(patch, { delay = MIRROR_DEBOUNCE_MS } = {}) {
  if (_mirrorBlocked) return;
  _pendingSqlitePatch = { ..._pendingSqlitePatch, ...patch };
  setUnsyncedKeys(new Set([...getUnsyncedKeys(), ...Object.keys(patch)]));
  if (_sqliteSyncTimer) clearTimeout(_sqliteSyncTimer);
  _sqliteSyncTimer = setTimeout(flushSqliteSync, delay);
}

async function flushSqliteSync() {
  const payload = _pendingSqlitePatch;
  _pendingSqlitePatch = {};
  _sqliteSyncTimer = null;
  if (Object.keys(payload).length === 0) return;
  try {
    const res = await syncVaultToServer(payload);
    noteRevision(res?.revision);
    // Acknowledge what was sent, except keys re-queued while the request was in flight
    const stillPending = getUnsyncedKeys();
    for (const k of Object.keys(payload)) if (!(k in _pendingSqlitePatch)) stillPending.delete(k);
    setUnsyncedKeys(stillPending);
  } catch (err) {
    console.warn("[Vault] Server mirror failed; will retry:", err?.message || err);
    // Re-queue without clobbering anything newer that was queued meanwhile
    _pendingSqlitePatch = { ...payload, ..._pendingSqlitePatch };
    if (_sqliteSyncTimer) clearTimeout(_sqliteSyncTimer);
    _sqliteSyncTimer = setTimeout(flushSqliteSync, MIRROR_RETRY_MS);
  }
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
  if (_mirrorBlocked) return;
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
 * Load entire vault state
 */
export async function loadUniversalCorrections() {
  const db = await getDB();
  const store = db.transaction([STORES.metadata], "readonly").objectStore(STORES.metadata);
  return new Promise((resolve, reject) => {
    const request = store.get("universal-corrections");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result?.data || []);
  });
}

async function loadLocalVault() {
  return {
    transcripts: await loadTranscripts(),
    topics: await loadTopics(),
    matches: await loadMatches(),
    touchstones: await loadTouchstones(),
    notes: await loadNotes(),
    sets: await loadSets(),
    universalCorrections: await loadUniversalCorrections(),
  };
}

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

async function putMeta(id, data) {
  const db = await getDB();
  const tx = db.transaction([STORES.metadata], "readwrite");
  tx.objectStore(STORES.metadata).put({ id, data });
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}

/** Cache side data that arrived via a live update (no mirror back: it came from the server). */
export async function cacheServerSideStores(upserted = {}, skip = new Set()) {
  if (upserted.noteListMeta !== undefined && !skip.has("noteListMeta")) await putMeta("note-list-meta", upserted.noteListMeta || {});
  if (upserted.removedJournals !== undefined && !skip.has("removedJournals")) await putMeta("removed-journals", upserted.removedJournals || []);
}

/** Refresh the local cache from the server copy without queueing a mirror back. */
async function cacheServerVault(remote, vault) {
  // Small side-stores first: useNotes reads these straight from IndexedDB on mount
  if (remote.noteListMeta) await putMeta("note-list-meta", remote.noteListMeta);
  if (remote.removedJournals) await putMeta("removed-journals", remote.removedJournals);
  // mirror:false — these writes come *from* the server; real edits made meanwhile still mirror
  await saveVaultState(vault, { mirror: false });
  await saveNotes(vault.notes, { mirror: false });
  await saveSets(vault.sets, { mirror: false });
}

async function loadLocalSideStores() {
  return { noteListMeta: await loadNoteListMeta(), removedJournals: [...(await loadRemovedJournals())] };
}

const VAULT_KEYS = ["transcripts", "topics", "matches", "touchstones", "universalCorrections", "notes", "sets"];

/**
 * Load the vault.
 *  - server snapshot → server copy is the base; collections with unacknowledged local
 *    edits are overlaid from the local cache and re-pushed; the cache is refreshed
 *  - no server snapshot but local data (first run after upgrade) → local copy, pushed in full
 *  - no snapshot and empty local cache → lossy relational reconstruction, read-only (not mirrored)
 *  - backend unreachable → local cache
 */
export async function loadVaultState() {
  const local = await loadLocalVault();
  const localHasData = local.topics.length > 0 || local.transcripts.length > 0;

  let remote = null;
  try {
    remote = await loadVaultFromServer();
  } catch (err) {
    console.info("[Vault] source: local cache (backend unreachable:", err?.message || err, ")");
    setServerShadow(local); // best guess; edits made offline are diffed against it later
    return local; // offline: edits keep accumulating as unsynced keys until the server is back
  }

  if (remote?.hasSnapshot) {
    const vault = normalizeRemote(remote);
    setServerShadow(vault); // the server's copy, before any local overlay
    const pending = [...getUnsyncedKeys()].filter((k) => BATCH_KEYS.includes(k));
    setUnsyncedKeys(new Set(pending)); // non-batch keys (sets/notes/…) are command-written now
    const localSide = await loadLocalSideStores();
    const overlay = {};
    for (const k of pending) {
      if (VAULT_KEYS.includes(k)) overlay[k] = local[k];
      else if (k in localSide) overlay[k] = localSide[k];
    }
    Object.assign(vault, Object.fromEntries(Object.entries(overlay).filter(([k]) => VAULT_KEYS.includes(k))));
    _knownRevision = Number(remote.revision) || 0;
    console.info(`[Vault] source: server snapshot (${vault.topics.length} bits, revision ${_knownRevision})` +
      (pending.length ? `; unsynced local edits in [${pending.join(", ")}] kept and re-pushed` : ""));
    if (pending.length) queueVaultBatch(overlay); // diffed against the server copy
    cacheServerVault({ ...remote, ...overlay }, vault).catch((err) => console.warn("[Vault] Cache refresh failed:", err));
    return vault;
  }

  if (localHasData) {
    console.info(`[Vault] source: local (${local.topics.length} bits; server has no snapshot yet) → pushing everything`);
    scheduleSqliteSync({ ...local, ...(await loadLocalSideStores()) }, { delay: 0 }); // one-time seed
    setServerShadow(local);
    return local;
  }

  if (remote) {
    console.warn("[Vault] Server has no synced snapshot and this browser has no local data — showing the server's reconstruction read-only (not mirrored).");
    _mirrorBlocked = true;
    return normalizeRemote(remote);
  }
  return local;
}

/**
 * Get vault metadata
 */
export async function getVaultMetadata() {
  const db = await getDB();
  const store = db.transaction([STORES.metadata], "readonly").objectStore(STORES.metadata);

  return new Promise((resolve, reject) => {
    const request = store.get("vault-state");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || { id: "vault-state", lastSaved: null, stats: {} });
  });
}

/**
 * Clear all data from database
 */
export async function clearDatabase() {
  const db = await getDB();
  const tx = db.transaction(Object.values(STORES), "readwrite");

  for (const storeName of Object.values(STORES)) {
    await new Promise((resolve, reject) => {
      const request = tx.objectStore(storeName).clear();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  }
}

/**
 * Export all data as JSON
 */
export async function exportDatabaseAsJSON() {
  const vaultState = await loadVaultState();
  const metadata = await getVaultMetadata();

  return {
    version: 2,
    exportDate: new Date().toISOString(),
    metadata,
    data: vaultState,
  };
}

/**
 * Import data from JSON
 */
export async function importDatabaseFromJSON(jsonData) {
  if (!jsonData.data) {
    throw new Error("Invalid import format");
  }

  await saveVaultState(jsonData.data);

  // Clear derived embeddings on import — they'll be recomputed
  try {
    const db = await getDB();
    if (db.objectStoreNames.contains("embeddings")) {
      const tx = db.transaction(["embeddings"], "readwrite");
      tx.objectStore("embeddings").clear();
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  } catch (err) {
    console.warn("[DB] Failed to clear embeddings on import:", err.message);
  }

  return true;
}

/**
 * Get database size stats
 */
export async function getDatabaseStats() {
  const db = await getDB();

  const stats = {};
  for (const [key, storeName] of Object.entries(STORES)) {
    const store = db.transaction([storeName], "readonly").objectStore(storeName);
    stats[key] = await new Promise((resolve, reject) => {
      const request = store.count();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || 0);
    });
  }

  return stats;
}

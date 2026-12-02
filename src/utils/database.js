/**
 * Database Service - IndexedDB wrapper for persistent local storage
 * Automatically saves vault data continuously
 */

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
export async function saveNotes(notes) {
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
export async function saveSets(sets) {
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
export async function saveVaultState(vaultData) {
  const db = await getDB();
  const storeNames = [STORES.transcripts, STORES.topics, STORES.matches, STORES.touchstones, STORES.metadata];
  const tx = db.transaction(storeNames, "readwrite");

  const flatTouchstones = flattenTouchstones(vaultData.touchstones || {});

  // Clear-and-rewrite: faster than getAllKeys + diff since we're replacing everything
  const pairs = [
    [tx.objectStore(STORES.transcripts), vaultData.transcripts || []],
    [tx.objectStore(STORES.topics), vaultData.topics || []],
    [tx.objectStore(STORES.matches), vaultData.matches || []],
    [tx.objectStore(STORES.touchstones), flatTouchstones],
  ];

  const ts = Date.now();
  for (const [store, records] of pairs) {
    store.clear();
    for (const record of records) {
      store.put({ ...record, timestamp: ts });
    }
  }

  // Save metadata in same transaction
  tx.objectStore(STORES.metadata).put({
    id: "vault-state",
    lastSaved: Date.now(),
    stats: {
      totalBits: vaultData.topics?.length || 0,
      totalMatches: vaultData.matches?.length || 0,
      totalTouchstones: flatTouchstones.length,
    },
  });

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

  // Mirror asynchronously to SQLite (authoritative v2 store) without blocking UI
  scheduleSqliteSync({
    transcripts: vaultData.transcripts,
    topics: vaultData.topics,
    matches: vaultData.matches,
    touchstones: vaultData.touchstones,
    universalCorrections: vaultData.universalCorrections,
  });
}

let _sqliteSyncTimer = null;
let _pendingSqlitePatch = {};

function scheduleSqliteSync(patch) {
  _pendingSqlitePatch = { ..._pendingSqlitePatch, ...patch };
  if (_sqliteSyncTimer) clearTimeout(_sqliteSyncTimer);
  _sqliteSyncTimer = setTimeout(async () => {
    const payload = _pendingSqlitePatch;
    _pendingSqlitePatch = {};
    _sqliteSyncTimer = null;
    try {
      await fetch("/api/v2/state/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Offline/backend unavailable — local IndexedDB still has the commit
    }
  }, 800);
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

export async function loadVaultState() {
  const local = {
    transcripts: await loadTranscripts(),
    topics: await loadTopics(),
    matches: await loadMatches(),
    touchstones: await loadTouchstones(),
    notes: await loadNotes(),
    sets: await loadSets(),
    universalCorrections: await loadUniversalCorrections(),
  };

  // If browser IndexedDB is empty (e.g., fresh browser or cleared cache), hydrate from SQLite
  if (local.topics.length === 0 && local.transcripts.length === 0) {
    try {
      const res = await fetch("/api/v2/state/load");
      if (res.ok) {
        const remote = await res.json();
        if ((remote.topics?.length || 0) > 0 || (remote.transcripts?.length || 0) > 0) {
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
      }
    } catch {
      // Backend offline — return empty local state
    }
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

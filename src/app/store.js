/**
 * Global app state: everything the tabs share (transcripts, bits/"topics", matches,
 * touchstones, notes, sets, UI status). Mutated only via dispatch({type: SET|UPDATE|MERGE|CLEAR_ALL}).
 */

export const initialState = {
  transcripts: [],
  topics: [],
  matches: [],
  status: "",
  processing: false,
  activeTab: "play",
  selectedTopic: null,
  streamingProgress: null,
  foundBits: [],
  selectedTranscript: null,
  adjustingBit: null,
  validationResult: null,
  editingMode: null,
  touchstones: { confirmed: [], possible: [] },
  dbStats: null,
  lastSave: null,
  selectedModel: "qwen3.5:9b",
  availableModels: [],
  shouldStop: false,
  debugMode: false,
  debugLog: [],
  huntProgress: null,
  embeddingModel: "qwen3-embedding:0.6b",
  embeddingStatus: { cached: 0, total: 0 },
  notes: [],
  sets: [],
  vaultReady: false,
  vaultLoadFailed: false,
  transcriptSortCol: "file",
  transcriptSortDir: "asc",
  tagMergeResult: null,
  tagMergePreview: null, // { proposals: [{from, to, source, score?}], unchanged: number }
  universalCorrections: [],
};


// Preserve _unlinkedPairs when touchstones are replaced
function preserveUnlinkedPairs(state, field, newValue) {
  if (field === 'touchstones' && newValue && !newValue._unlinkedPairs && state.touchstones?._unlinkedPairs) {
    return { ...newValue, _unlinkedPairs: state.touchstones._unlinkedPairs };
  }
  return newValue;
}

function mergeById(list, upserts = [], deletes = []) {
  const del = new Set(deletes);
  const up = new Map(upserts.map((x) => [x.id, x]));
  const out = [];
  for (const x of list || []) {
    if (del.has(x.id)) continue;
    if (up.has(x.id)) {
      out.push(up.get(x.id));
      up.delete(x.id);
    } else out.push(x);
  }
  return [...out, ...up.values()];
}

const TS_CATEGORIES = ["confirmed", "possible", "rejected"];

function mergeTouchstones(ts, upserts = [], deletes = []) {
  const del = new Set(deletes);
  const up = new Map(upserts.map((t) => [t.id, t]));
  const out = { ...ts };
  for (const cat of TS_CATEGORIES) {
    out[cat] = [];
    for (const t of ts?.[cat] || []) {
      if (del.has(t.id)) continue;
      const u = up.get(t.id);
      if (!u) out[cat].push(t);
      else if ((u.category || cat) === cat) { out[cat].push(u); up.delete(t.id); }
      // else: moved to another category — placed below
    }
  }
  for (const u of up.values()) {
    const cat = TS_CATEGORIES.includes(u.category) ? u.category : "possible";
    out[cat] = [...out[cat], u];
  }
  return out;
}

/**
 * Merge a server change-feed delta (GET /api/v2/vault/changes) into state. Collections in
 * `skip` have local edits not yet acknowledged by the server — their pending save will
 * overwrite the server copy, so incoming versions are ignored for them.
 */
export function applyVaultDelta(state, { upserted = {}, deleted = {} }, skip = new Set()) {
  const next = { ...state };
  for (const key of ["transcripts", "topics", "matches", "notes", "sets"]) {
    if (skip.has(key) || (!upserted[key] && !deleted[key])) continue;
    next[key] = mergeById(state[key], upserted[key], deleted[key]);
  }
  if (!skip.has("touchstones")) {
    if (upserted.touchstones || deleted.touchstones) {
      next.touchstones = mergeTouchstones(next.touchstones, upserted.touchstones, deleted.touchstones);
    }
    if (upserted.unlinkedPairs !== undefined) next.touchstones = { ...next.touchstones, _unlinkedPairs: upserted.unlinkedPairs || [] };
  }
  if (upserted.universalCorrections !== undefined && !skip.has("universalCorrections")) {
    next.universalCorrections = upserted.universalCorrections || [];
  }
  return next;
}

export function reducer(state, action) {
  switch (action.type) {
    case 'SET':
      return { ...state, [action.field]: preserveUnlinkedPairs(state, action.field, action.value) };
    case 'UPDATE':
      return { ...state, [action.field]: preserveUnlinkedPairs(state, action.field, action.fn(state[action.field])) };
    case 'MERGE':
      if (action.payload.touchstones) {
        action.payload.touchstones = preserveUnlinkedPairs(state, 'touchstones', action.payload.touchstones);
      }
      return { ...state, ...action.payload };
    case 'CLEAR_ALL':
      return {
        ...initialState,
        availableModels: state.availableModels,
        selectedModel: state.selectedModel,
        embeddingModel: state.embeddingModel,
      };
    default:
      return state;
  }
}

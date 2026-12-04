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

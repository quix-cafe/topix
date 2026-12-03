import { useReducer, useRef, useCallback, useEffect, useState } from "react";
import { uid, getAvailableModels, callOllama } from "./utils/ollama";
import { validateAllBits } from "./utils/textContinuityValidator";
import { TouchstonePanel } from "./components/TouchstonePanel";
import { AnalyticsDashboard } from "./components/AnalyticsDashboard";
import { getDB, saveVaultState, loadVaultState, getDatabaseStats } from "./utils/database";
import { EmbeddingStore, setEmbedPaused, isEmbedPaused } from "./utils/embeddings";
import { OpQueue } from "./utils/opQueue";
import { NetworkGraph } from "./components/NetworkGraph";
import { DebugPanel } from "./components/DebugPanel";
import { StreamingProgressPanel } from "./components/StreamingProgressPanel";
import { PlayTab } from "./components/PlayTab";
import { DatabaseTab } from "./components/DatabaseTab";

import { TranscriptTab } from "./components/TranscriptTab";
import { ValidationTab } from "./components/ValidationTab";
import { DetailPanel } from "./components/DetailPanel";

import { useHashRouter } from "./hooks/useHashRouter";
import { useTouchstoneDetection } from "./hooks/useTouchstoneDetection";
import { useMatchRevalidation } from "./hooks/useMatchRevalidation";
import { useHunting } from "./hooks/useHunting";
import { useBitOperations } from "./hooks/useBitOperations";
import { useBitManagement } from "./hooks/useBitManagement";
import { useCommunion } from "./hooks/useCommunion";
import { useParsing } from "./hooks/useParsing";
import { useTranscriptOps } from "./hooks/useTranscriptOps";
import { useTouchstoneHandlers } from "./hooks/useTouchstoneHandlers";
import { useNotes } from "./hooks/useNotes";
import { useSets } from "./hooks/useSets";
import { useTagMerge } from "./hooks/useTagMerge";
import NotesTab from "./components/NotesTab";
import SetsTab from "./components/SetsTab";
import { SettingsTab } from "./components/SettingsTab";
import { SKINS, applySkin, getStoredSkin } from "./utils/themes";
import { CommandPalette } from "./components/CommandPalette";
import { TriageModal } from "./components/TriageModal";
import { isV2EngineAvailable } from "./utils/v2Engine";

function ClearFiltersButton({ activeTab }) {
  const [hasFilters, setHasFilters] = useState(() => window.location.hash.includes("?"));
  useEffect(() => {
    const check = () => setHasFilters(window.location.hash.includes("?"));
    window.addEventListener("hashchange", check);
    window.addEventListener("popstate", check);
    // Poll briefly since replaceState doesn't fire events
    const id = setInterval(check, 500);
    return () => { window.removeEventListener("hashchange", check); window.removeEventListener("popstate", check); clearInterval(id); };
  }, []);
  return (
    <button
      onClick={() => {
        history.replaceState(null, "", `#/${activeTab || "play"}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
        setHasFilters(false);
      }}
      title="Clear all URL filters and reset to current tab"
      className={`clear-filters-btn ${hasFilters ? "active" : "inactive"}`}
    >
      ↺
    </button>
  );
}

const initialState = {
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

function reducer(state, action) {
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

function ScrollToTop() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 400);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!visible) return null;
  return (
    <button
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      className="scroll-to-top"
      title="Scroll to top"
    >
      ↑
    </button>
  );
}

export default function ComedyParser() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [skin, setSkinState] = useState(() => getStoredSkin());
  const [v2Online, setV2Online] = useState(false);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);

  const handleSelectSkin = useCallback((nextSkin) => {
    setSkinState(applySkin(nextSkin));
  }, []);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleRetranscribeReset = useCallback(async (transcriptFilename, newText, fileHash) => {
    if (!transcriptFilename) return;
    const s = stateRef.current;
    const removedBitIds = new Set(
      s.topics.filter((t) => t.sourceFile === transcriptFilename).map((t) => t.id)
    );

    let updatedTr = null;
    const nextTranscripts = (() => {
      const idx = s.transcripts.findIndex(
        (tr) => tr.name === transcriptFilename || (fileHash && tr.playHash === fileHash)
      );
      if (idx >= 0) {
        const copy = [...s.transcripts];
        updatedTr = { ...copy[idx], text: newText, timestamp: Date.now() };
        copy[idx] = updatedTr;
        return copy;
      }
      updatedTr = { id: uid(), name: transcriptFilename, text: newText, playHash: fileHash || null, timestamp: Date.now() };
      return [updatedTr, ...s.transcripts];
    })();

    const nextTopics = s.topics.filter((t) => !removedBitIds.has(t.id));
    const nextMatches = s.matches.filter(
      (m) => !removedBitIds.has(m.sourceId) && !removedBitIds.has(m.targetId)
    );

    const cleanTsList = (list = []) =>
      list
        .map((ts) => {
          const bitIds = (ts.bitIds || []).filter((id) => !removedBitIds.has(id));
          if (bitIds.length === (ts.bitIds || []).length) return ts;
          const coreBitIds = (ts.coreBitIds || []).filter((id) => !removedBitIds.has(id));
          const instances = (ts.instances || []).filter((inst) => !removedBitIds.has(inst.bitId));
          const sources = new Set(instances.map((i) => i.sourceFile).filter(Boolean));
          return {
            ...ts,
            bitIds,
            coreBitIds,
            instances,
            frequency: bitIds.length,
            sourceCount: sources.size,
            crossTranscript: sources.size > 1,
          };
        })
        .filter((ts) => (ts.bitIds || []).length > 0);

    const nextTouchstones = {
      ...s.touchstones,
      confirmed: cleanTsList(s.touchstones?.confirmed),
      possible: cleanTsList(s.touchstones?.possible),
      rejected: cleanTsList(s.touchstones?.rejected),
    };

    dispatch({
      type: "MERGE",
      payload: {
        transcripts: nextTranscripts,
        topics: nextTopics,
        matches: nextMatches,
        touchstones: nextTouchstones,
        status: `Re-transcribed ${transcriptFilename} — cleared ${removedBitIds.size} stale bit${removedBitIds.size === 1 ? "" : "s"} & classifications.`,
      },
    });

    await saveVaultState({
      transcripts: nextTranscripts,
      topics: nextTopics,
      matches: nextMatches,
      touchstones: nextTouchstones,
      universalCorrections: s.universalCorrections,
    });
    return updatedTr;
  }, []);

  const handleTranscribeDebug = useCallback((entryId, modelLabel, line) => {
    dispatch({
      type: "UPDATE",
      field: "debugLog",
      fn: (prev) => {
        const list = Array.isArray(prev) ? prev : [];
        const idx = list.findIndex((e) => e.id === entryId);
        if (idx >= 0) {
          const copy = [...list];
          copy[idx] = {
            ...copy[idx],
            rawText: `${copy[idx].rawText}\n${line}`,
            timestamp: Date.now(),
          };
          return copy;
        }
        return [
          ...list.slice(-39),
          {
            id: entryId,
            type: "response",
            model: modelLabel || "whisper (timed)",
            rawText: line,
            timestamp: Date.now(),
          },
        ];
      },
    });
  }, []);

  const handleCullWeakMatches = useCallback(async () => {
    const s = stateRef.current;
    if (s.processing || !(s.matches?.length)) return;
    try {
      set('processing', true);
      set('status', `Scoring ${s.matches.length} matches with active-learning calibrator...`);
      const res = await fetch("/api/v2/matches/cull-weak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matches: s.matches, threshold: 0.45 }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.reason || "Cull failed");
      if (data.removedCount === 0) {
        set('status', "No weak bridge matches found — all matches pass calibrator (>=45%).");
      } else {
        set('matches', data.kept);
        set('status', `Culled ${data.removedCount} weak bridge match${data.removedCount === 1 ? "" : "es"} (${data.kept.length} kept). Re-detecting touchstones...`);
        await saveVaultState({
          transcripts: s.transcripts,
          topics: s.topics,
          matches: data.kept,
          touchstones: s.touchstones,
          universalCorrections: s.universalCorrections,
        });
      }
    } catch (err) {
      set('status', `Cull weak matches failed: ${err.message}`);
    } finally {
      set('processing', false);
    }
  }, []);

  const handleRetrainCalibrator = useCallback(async () => {
    try {
      dispatch({ type: "SET", field: "status", value: "Retraining active-learning match calibrator..." });
      const res = await fetch("/api/v2/calibrator/train", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.trained) {
          dispatch({
            type: "SET",
            field: "status",
            value: `Calibrator trained · ROC-AUC ${data.cv_roc_auc} (+${data.auc_gain} vs raw) · ${data.medoidTouchstones} touchstone medoids`,
          });
        } else {
          dispatch({ type: "SET", field: "status", value: `Calibrator: ${data.reason || "not enough data"}` });
        }
      }
    } catch (err) {
      dispatch({ type: "SET", field: "status", value: `Calibrator error: ${err.message}` });
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const poll = () => isV2EngineAvailable().then((ok) => { if (alive) setV2Online(ok); });
    poll();
    const id = setInterval(poll, 20000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;
  const opQueue = useRef(new OpQueue()).current;

  const {
    transcripts, topics, matches, status, processing,
    activeTab, selectedTopic, streamingProgress,
    foundBits, selectedTranscript, adjustingBit, validationResult,
    editingMode, touchstones, dbStats, lastSave,
    selectedModel, availableModels, shouldStop, debugMode,
    debugLog, huntProgress, embeddingModel, embeddingStatus, notes, vaultReady,
    tagMergeResult, tagMergePreview,
  } = state;

  const set = (field, value) => dispatch({ type: 'SET', field, value });
  const update = (field, fn) => dispatch({ type: 'UPDATE', field, fn });

  // Router-aware setters — update state AND push browser history
  // (useHashRouter must be called before any useState that depends on it, and
  //  setTouchstoneInit is defined below — we hoist the declaration here via useRef workaround)
  const touchstoneInitSetter = useRef(null);
  const hashRouter = useHashRouter(dispatch, stateRef, vaultReady, (v) => touchstoneInitSetter.current?.(v));
  const { setActiveTab, setSelectedTopic, setSelectedTranscript } = hashRouter;
  const setAdjustingBit = useCallback((v) => dispatch({ type: 'SET', field: 'adjustingBit', value: v }), []);
  const setEditingMode = useCallback((v) => dispatch({ type: 'SET', field: 'editingMode', value: v }), []);
  const setShouldStop = useCallback((v) => dispatch({ type: 'SET', field: 'shouldStop', value: v }), []);

  const restoreFileInput = useRef(null);
  const abortControllerRef = useRef(null);
  const huntControllerRef = useRef(null);
  const matchBitLiveRef = useRef(null);
  const embeddingStore = useRef(new EmbeddingStore()).current;
  const miniPlayerRef = useRef(null);

  const [mixTranscriptInit, setMixTranscriptInit] = useState(null);
  const [mixBitInit, setMixBitInit] = useState(null);
  const [mixGapInit, setMixGapInit] = useState(null);
  const [touchstoneInit, setTouchstoneInit] = useState(null);
  touchstoneInitSetter.current = setTouchstoneInit;
  const [noteNav, setNoteNav] = useState(null); // {source, tag} for cross-tab note navigation
  const [playInitFile, setPlayInitFile] = useState(null);
  const [nowPlaying, setNowPlaying] = useState(null);
  const [audioIsPlaying, setAudioIsPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [validationFilter, setValidationFilter] = useState("all");
  const [validationBatchFixing, setValidationBatchFixing] = useState(null);
  const [validationBatchProgress, setValidationBatchProgress] = useState(null);
  const validationBatchStopRef = useRef(false);
  const [approvedGaps, setApprovedGaps] = useState(() => {
    try { return JSON.parse(localStorage.getItem("topix-approved-gaps") || "[]"); } catch { return []; }
  });

  const handleApproveGap = useCallback((gapKey) => {
    setApprovedGaps((prev) => {
      const next = prev.includes(gapKey) ? prev.filter(k => k !== gapKey) : [...prev, gapKey];
      try { localStorage.setItem("topix-approved-gaps", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const addDebugEntry = useCallback((entry) => {
    update('debugLog', (prev) => [...prev.slice(-19), { ...entry, id: uid(), timestamp: Date.now() }]);
  }, []);

  // Warn before closing tab
  useEffect(() => {
    const handler = (e) => { e.preventDefault(); };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  // Load saved data from database
  const loadSavedData = useCallback(async () => {
    try {
      const saved = await loadVaultState();
      if (saved.topics && saved.topics.length > 0) {
        let transcripts = saved.transcripts || [];
        let topics = saved.topics;
        const seenNames = new Map();
        const dupeIds = new Set();
        for (const tr of transcripts) {
          const prev = seenNames.get(tr.name);
          if (prev) {
            if (tr.playHash && !prev.playHash) {
              dupeIds.add(prev.id);
              seenNames.set(tr.name, tr);
            } else {
              dupeIds.add(tr.id);
            }
          } else {
            seenNames.set(tr.name, tr);
          }
        }
        if (dupeIds.size > 0) {
          console.log(`[Load] Removing ${dupeIds.size} duplicate transcripts`);
          const keptByName = new Map([...seenNames].map(([name, tr]) => [name, tr]));
          topics = topics.map((t) => {
            if (dupeIds.has(t.transcriptId)) {
              const kept = keptByName.get(t.sourceFile);
              return kept ? { ...t, transcriptId: kept.id } : t;
            }
            return t;
          });
          transcripts = transcripts.filter((t) => !dupeIds.has(t.id));
        }

        dispatch({ type: 'MERGE', payload: {
          topics,
          transcripts,
          matches: saved.matches || [],
          touchstones: (() => {
            const rawTs = saved.touchstones || { confirmed: [], possible: [], rejected: [] };
            const cleanPossible = (rawTs.possible || []).filter((ts) => (ts.bitIds?.length || 0) <= 40);
            const culled = (rawTs.possible || []).length - cleanPossible.length;
            if (culled > 0) console.log(`[Vault] Auto-culled ${culled} bloated possible touchstone(s) (>40 bits)`);
            return { ...rawTs, possible: cleanPossible };
          })(),
          notes: saved.notes || [],
          sets: saved.sets || [],
          universalCorrections: saved.universalCorrections || [],
        }});
      }
      set('vaultReady', true);
    } catch (err) {
      console.error("Error loading saved data:", err);
      set('vaultReady', true);
    }
  }, []);

  // Initialize database and load models on mount
  useEffect(() => {
    getDB().catch((err) => console.error("DB init error:", err));
    loadSavedData();

    getAvailableModels().then((models) => {
      set('availableModels', models);
      if (models.length > 0 && !models.includes("qwen3.5:9b")) {
        set('selectedModel', models[0]);
      }
    }).catch((err) => console.error("Error loading models:", err));

    embeddingStore.loadFromDB().then(() => {
      set('embeddingStatus', { cached: embeddingStore.size, total: 0 });
    }).catch((err) => console.warn("Embedding load error:", err));

    try {
      const interrupted = sessionStorage.getItem("topix-parsing");
      if (interrupted) {
        const info = JSON.parse(interrupted);
        sessionStorage.removeItem("topix-parsing");
        set('status', `⚠️ Parsing "${info.transcript}" was interrupted. Found bits were saved. You can re-parse to continue.`);
      }
    } catch {}
  }, []);

  // Auto-save vault state
  useEffect(() => {
    const timer = setTimeout(() => {
      saveVaultState({ topics, matches, transcripts, touchstones, universalCorrections: state.universalCorrections })
        .then(() => {
          set('lastSave', new Date());
          getDatabaseStats().then(stats => set('dbStats', stats)).catch(console.error);
        })
        .catch((err) => console.error("Auto-save error:", err));
    }, 5000);
    return () => clearTimeout(timer);
  }, [topics, matches, transcripts, touchstones, state.universalCorrections]);

  // Pause background embedding queue while model operations are running
  useEffect(() => {
    setEmbedPaused(processing);
  }, [processing]);

  // Run validation whenever topics change
  useEffect(() => {
    if (topics.length > 0) {
      const result = validateAllBits(topics, transcripts);
      set('validationResult', result);
    }
  }, [topics, transcripts]);

  // ── Hooks ──────────────────────────────────────────────────────

  const { touchstoneNameCache, touchstoneNamingController, runDetection, reasonRefreshQueue, lastReasonBitCount, lastReasonRefreshTime, reasonRefreshFailCount } =
    useTouchstoneDetection({ dispatch, stateRef }, { topics, matches, processing });

  const ctx = {
    dispatch, stateRef, addDebugEntry, setShouldStop,
    embeddingStore, opQueue, abortControllerRef, huntControllerRef,
    touchstoneNamingController, touchstoneNameCache, restoreFileInput, reasonRefreshQueue,
    lastReasonBitCount, lastReasonRefreshTime, reasonRefreshFailCount,
  };

  const { revalidateMatchesRef, debouncedRevalidate } = useMatchRevalidation(ctx);
  const { huntTouchstones, huntTranscript, matchBitLive, absorbAllUnmatched } = useHunting(ctx);
  matchBitLiveRef.current = matchBitLive;

  const bitOps = useBitOperations(ctx, matchBitLiveRef, debouncedRevalidate);
  const bitMgmt = useBitManagement(ctx, matchBitLiveRef, setApprovedGaps, embeddingStore);
  const communion = useCommunion(ctx);
  const parsing = useParsing(ctx, matchBitLiveRef);
  const transcriptOps = useTranscriptOps(ctx, loadSavedData);
  const tsHandlers = useTouchstoneHandlers(ctx);
  const noteOps = useNotes(ctx);
  const setOps = useSets(ctx);

  const removeOrphanTranscripts = useCallback(async () => {
    try {
      const res = await fetch("/api/transcripts");
      if (!res.ok) return;
      const playFiles = await res.json();
      const playNames = new Set(playFiles.filter((e) => e.has_transcript).map((e) => e.transcript_filename));
      const playHashes = new Set(playFiles.map((e) => e.hash));
      const s = stateRef.current;
      const orphans = s.transcripts.filter((tr) => {
        if (tr.playHash && playHashes.has(tr.playHash)) return false;
        if (playNames.has(tr.name)) return false;
        return true;
      });
      if (orphans.length === 0) { dispatch({ type: 'SET', field: 'status', value: 'No orphaned transcripts found.' }); return; }
      if (!window.confirm(`Remove ${orphans.length} orphaned transcript${orphans.length !== 1 ? 's' : ''} not matched to any play file?\n\n${orphans.map((t) => t.name).join('\n')}`)) return;
      const orphanIds = new Set(orphans.map((t) => t.id));
      const orphanNames = new Set(orphans.map((t) => t.name));
      const bitsToRemove = new Set(s.topics.filter((t) => orphanIds.has(t.transcriptId) || orphanNames.has(t.sourceFile)).map((t) => t.id));
      const updatedTopics = s.topics.filter((t) => !bitsToRemove.has(t.id));
      const updatedMatches = s.matches.filter((m) => !bitsToRemove.has(m.sourceId) && !bitsToRemove.has(m.targetId));
      const updatedTranscripts = s.transcripts.filter((t) => !orphanIds.has(t.id));
      dispatch({ type: 'MERGE', payload: { topics: updatedTopics, matches: updatedMatches, transcripts: updatedTranscripts } });
      await saveVaultState({ topics: updatedTopics, matches: updatedMatches, transcripts: updatedTranscripts, touchstones: s.touchstones });
      dispatch({ type: 'SET', field: 'status', value: `Removed ${orphans.length} orphaned transcript${orphans.length !== 1 ? 's' : ''} and ${bitsToRemove.size} bits.` });
    } catch (err) { dispatch({ type: 'SET', field: 'status', value: `Error removing orphans: ${err.message}` }); }
  }, []);

  // Auto-refresh reasons for touchstones with 25%+ content growth
  const reasonRefreshRunning = useRef(false);
  useEffect(() => {
    if (processing || reasonRefreshRunning.current || reasonRefreshQueue.current.length === 0) return;
    const queue = [...new Set(reasonRefreshQueue.current.splice(0))]; // dedupe
    reasonRefreshRunning.current = true;

    const runOne = async (id) => {
      try {
        await tsHandlers.onRefreshReasons(id);
        // Track success: update baseline and timestamp, clear failures
        const s = stateRef.current;
        const allTs = [...(s.touchstones?.confirmed || []), ...(s.touchstones?.possible || []), ...(s.touchstones?.rejected || [])];
        const ts = allTs.find(t => t.id === id);
        if (ts) lastReasonBitCount.current.set(id, ts.bitIds.length);
        lastReasonRefreshTime.current.set(id, Date.now());
        reasonRefreshFailCount.current.delete(id);
      } catch (e) {
        console.warn("[AutoRefreshReasons]", e);
        lastReasonRefreshTime.current.set(id, Date.now());
        reasonRefreshFailCount.current.set(id, (reasonRefreshFailCount.current.get(id) || 0) + 1);
      }
    };

    (async () => {
      for (const id of queue) await runOne(id);
      // Drain any items that accumulated while we were running
      while (reasonRefreshQueue.current.length > 0) {
        const more = [...new Set(reasonRefreshQueue.current.splice(0))];
        for (const id of more) await runOne(id);
      }
      reasonRefreshRunning.current = false;
    })();
  }, [touchstones, processing]);

  // Promote a note into a bit + confirmed touchstone (sainted)
  const handlePromoteNote = useCallback(async (noteId, touchstoneName) => {
    const note = stateRef.current.notes.find(n => n.id === noteId);
    if (!note) return;
    const bitId = uid();
    const bit = {
      id: bitId,
      title: touchstoneName || note.title || note.text.slice(0, 60),
      fullText: note.text,
      summary: note.text.slice(0, 200),
      sourceFile: `note:${note.source}`,
      transcriptId: null,
      tags: note.tags || [],
      textPosition: null,
      editHistory: [],
      timestamp: Date.now(),
      noteSource: note.source,
      noteDate: note.date || null,
      noteGeneration: note.generation || null,
      noteCategory: note.noteCategory || null,
      noteId: note.id,
    };
    const tsId = `touchstone-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const newTouchstone = {
      id: tsId,
      name: touchstoneName || note.title || note.text.slice(0, 60),
      summary: `1 instance — from ${note.source} note`,
      bitIds: [bitId],
      instances: [{ bitId, sourceFile: bit.sourceFile, title: bit.title, instanceNumber: 1, confidence: 1, relationship: "same_bit", communionStatus: "sainted" }],
      firstAppearance: { transcriptId: null, bitId, sourceFile: bit.sourceFile },
      frequency: 1, crossTranscript: false, sourceCount: 1,
      tags: note.tags || [], commonWords: [],
      matchInfo: { totalMatches: 0, sameBitCount: 0, evolvedCount: 0, relatedCount: 0, callbackCount: 0, avgConfidence: 0, avgMatchPercentage: 0, reasons: [] },
      category: "confirmed", manual: true,
    };
    update('topics', prev => [...prev, bit]);
    update('touchstones', prev => ({
      confirmed: [...(prev.confirmed || []), newTouchstone],
      possible: prev.possible || [],
      rejected: prev.rejected || [],
    }));
    await noteOps.updateNote(noteId, { matchedTouchstoneId: tsId });
    const s = stateRef.current;
    saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones }).catch(console.error);
    return tsId;
  }, []);

  const { onMergeTags, onConfirmMergePreview, onCancelMergePreview } = useTagMerge(ctx);

  // ── Helpers ────────────────────────────────────────────────────

  const getMatchesForTopic = (topicId) =>
    matches
      .filter((m) => m.sourceId === topicId || m.targetId === topicId)
      .filter((m) => (m.matchPercentage || (m.confidence || 0) * 100) >= 50)
      .map((m) => {
        const otherId = m.sourceId === topicId ? m.targetId : m.sourceId;
        const other = topics.find((t) => t.id === otherId);
        return { ...m, other };
      })
      .filter((m) => m.other)
      .sort((a, b) => (b.matchPercentage || b.confidence * 100) - (a.matchPercentage || a.confidence * 100));

  return (
    <div className="app-root">

      {/* Header */}
      <div className="app-header">
        {/* Compact Row 1: Title + Clickable KPIs left, Skin + Engine + Actions right */}
        <div className="header-row">
          <div className="header-left">
            <h1 className="app-title">Topix</h1>
            <div className="header-kpis">
              <button className="kpi-pill" onClick={() => setActiveTab("bits")} title="View all bits">
                <strong>{topics.length}</strong> bits
              </button>
              <button className="kpi-pill" onClick={() => setActiveTab("touchstones")} title="View touchstones">
                <strong>{touchstones?.confirmed?.length || 0}</strong> touchstones
                {(touchstones?.possible?.length || 0) > 0 && (
                  <span style={{ color: "var(--warning)" }}>+{touchstones.possible.length}</span>
                )}
              </button>
              <button className="kpi-pill" onClick={() => setActiveTab("transcripts")} title="View transcripts">
                <strong>{transcripts.length}</strong> shows
              </button>
              {topics.length > 0 && (() => {
                const assignedCount = new Set((touchstones?.confirmed || []).flatMap((t) => t.bitIds || [])).size;
                const pct = Math.round((assignedCount / topics.length) * 100);
                return (
                  <button className="kpi-pill" onClick={() => setActiveTab("analytics")} title={`${assignedCount} of ${topics.length} bits assigned to confirmed touchstones`}>
                    <strong>{pct}%</strong> clustered
                  </button>
                );
              })()}
              <span
                className={`kpi-pill ${v2Online ? "v2-on" : "v2-off"}`}
                title={v2Online ? "Topix v2 FastAPI engine active: Leiden clustering, Hybrid qwen3+FTS5 retrieval, Single-pass structured parsing" : "Topix v2 FastAPI engine offline — using local browser fallbacks"}
              >
                <span className={`status-dot ${v2Online ? "green" : ""}`} style={!v2Online ? { background: "var(--text-dim)" } : undefined} />
                {v2Online ? "v2 Engine" : "Local Mode"}
              </span>
            </div>
          </div>

          <div className="header-right">
            {lastSave && (
              <span className="info-bar" title={dbStats ? `DB: ${JSON.stringify(dbStats)}` : undefined}>
                <span className="indicator">
                  <span className="status-dot green" />
                  Saved {lastSave.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </span>
            )}
            {topics.length > 0 && !processing && (
              <button
                onClick={async () => {
                  try {
                    set('status', `Embedding ${topics.length} bits...`);
                    await embeddingStore.ensureEmbeddings(topics, embeddingModel, ({ done, total, status }) => {
                      set('embeddingStatus', { cached: done, total });
                      set('status', status);
                    });
                    set('embeddingStatus', { cached: embeddingStore.size, total: topics.length });
                    set('status', `Embedded ${topics.length} bits.`);
                  } catch (err) {
                    set('status', `Embedding failed: ${err.message}`);
                  }
                }}
                title={`Pre-compute embeddings (${embeddingStatus.cached}/${topics.length} cached)`}
                className="embed-all-btn"
              >
                Embed {embeddingStatus.cached > 0 ? `${embeddingStatus.cached}/${topics.length}` : "All"}
              </button>
            )}
            <button
              onClick={() => setCmdPaletteOpen(true)}
              title="Global hybrid search & actions (Cmd+K / Ctrl+K)"
              className="btn-sm"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px", fontSize: 11 }}
            >
              <span>Search</span>
              <kbd style={{ fontSize: 10, opacity: 0.75, fontFamily: "var(--font-mono)" }}>⌘K</kbd>
            </button>
            {(touchstones.possible?.length || 0) > 0 && (
              <button
                onClick={() => setTriageOpen(true)}
                title="Keyboard-driven Touchstone Triage Queue (A/R/S)"
                className="btn-sm"
                style={{ padding: "4px 10px", fontSize: 11, color: "var(--warning)", borderColor: "var(--warning)" }}
              >
                Triage ({touchstones.possible.length})
              </button>
            )}
            <select
              className="skin-select"
              value={skin}
              onChange={(e) => handleSelectSkin(e.target.value)}
              title="Switch interface skin"
              aria-label="Interface skin"
            >
              {SKINS.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            {processing && (
              <button
                onClick={transcriptOps.handleHardStop}
                title="Abort all active LLM calls and restart Ollama"
                className="stop-btn"
              >
                STOP
              </button>
            )}
            <button
              onClick={() => update('debugMode', (v) => !v)}
              title="Toggle debug mode: shows prompts and raw responses"
              className={`debug-btn ${debugMode ? "on" : "off"}`}
            >
              {debugMode ? "DEBUG ON" : "DEBUG"}
            </button>
            <ClearFiltersButton activeTab={activeTab} />
          </div>
          <input
            ref={restoreFileInput}
            type="file"
            accept=".json"
            className="hidden"
            onChange={transcriptOps.handleRestoreFile}
          />
        </div>

        {/* Row 2: Tabs */}
        <div className="tab-row">
          {["play", "transcripts", "bits", "touchstones", "notes", "sets", "analytics", "graph", "errors", "settings"].map((tab) => (
            <button
              key={tab}
              className={`tab-btn ${activeTab === tab ? "active" : ""}`}
              onClick={() => setActiveTab(tab)}
            >
              {tab === "settings" ? "\u2699" : tab}
            </button>
          ))}
        </div>
      </div>

      {/* Status bar */}
      {status && (
        <div className={`status-bar ${processing ? "busy" : "idle"}`}>
          {processing && <span className="pulse-dot" />}
          {status}
        </div>
      )}

      <div className={`content-area ${activeTab === "play" ? "play" : ""}`} style={{ paddingBottom: activeTab === "play" ? 0 : ((streamingProgress || processing || huntProgress) && debugMode) ? "calc(60vh + 24px)" : (streamingProgress || processing || huntProgress) ? 370 : debugMode ? "calc(40vh + 24px)" : 24 }}>
        {/* PLAY TAB */}
        {activeTab === "play" && (
          <PlayTab
            transcripts={transcripts}
            topics={topics}
            processing={processing}
            selectedModel={selectedModel}
            parseAll={parsing.parseAll}
            parseUnparsed={parsing.parseUnparsed}
            setShouldStop={setShouldStop}
            abortControllerRef={abortControllerRef}
            onGoToMix={(tr) => { setMixTranscriptInit(tr); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
            onSyncApply={transcriptOps.handleSyncApply}
            onSyncJournals={noteOps.syncJournals}
            onRetranscribeReset={handleRetranscribeReset}
            onTranscribeDebug={handleTranscribeDebug}
            playInitFile={playInitFile}
            onConsumePlayInit={() => setPlayInitFile(null)}
            onNowPlaying={setNowPlaying}
            nowPlaying={nowPlaying}
            audioIsPlaying={audioIsPlaying}
            audioCurrentTime={audioCurrentTime}
            vaultReady={vaultReady}
          />
        )}

        {/* BITS TAB */}
        {activeTab === "bits" && (
          <DatabaseTab
            topics={topics}
            setSelectedTopic={setSelectedTopic}
            getMatchesForTopic={getMatchesForTopic}
            touchstones={touchstones}
            onAddToTouchstone={tsHandlers.onAddToTouchstone}
          />
        )}

        {/* ANALYTICS TAB */}
        {activeTab === "analytics" && (
          <div>
            {topics.length === 0 ? (
              <div className="empty-state">Parse some transcripts to see analytics.</div>
            ) : (
              <AnalyticsDashboard
                topics={topics}
                matches={matches}
                touchstones={touchstones}
                transcripts={transcripts}
                onMergeTags={onMergeTags}
                processing={processing}
                tagMergeResult={tagMergeResult}
                onDismissMergeResult={() => set('tagMergeResult', null)}
                tagMergePreview={tagMergePreview}
                onConfirmMergePreview={onConfirmMergePreview}
                onCancelMergePreview={onCancelMergePreview}
              />
            )}
          </div>
        )}

        {/* GRAPH TAB */}
        {activeTab === "graph" && (
          <div>
            {topics.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">🕸️</div>
                Parse some transcripts to see the connection graph.
              </div>
            ) : (
              <>
                <div className="graph-header">
                  <div className="graph-instructions">
                    <p>Scroll to zoom, drag to pan, hover to inspect, click any node to pin focus and filter matches below.</p>
                    {embeddingStatus.cached > 0 && (
                      <span className="graph-embed-count">{embeddingStatus.cached} embeddings</span>
                    )}
                  </div>
                  <div className="header-right">
                    <button
                      onClick={() => {
                        const next = !isEmbedPaused();
                        setEmbedPaused(next);
                        set('status', next ? 'Embedding paused — graph settling' : 'Embedding resumed');
                      }}
                      className={`freeze-btn ${isEmbedPaused() ? "on" : "off"}`}
                    >
                      {isEmbedPaused() ? "Unfreeze" : "Freeze"}
                    </button>
                  </div>
                </div>
                <NetworkGraph topics={topics} matches={matches} touchstones={touchstones} onSelectBit={setSelectedTopic} />
              </>
            )}
          </div>
        )}

        {/* ERRORS TAB */}
        {activeTab === "errors" && (
          <ValidationTab
            topics={topics}
            transcripts={transcripts}
            touchstones={touchstones}
            matches={matches}
            filter={validationFilter}
            onFilterChange={setValidationFilter}
            onUpdateBitPosition={bitOps.handleBoundaryChange}
            onGoToMix={(tr, bitId, gapInfo) => { setMixTranscriptInit(tr); setMixBitInit(bitId || null); setMixGapInit(gapInfo || null); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
            onSelectBit={setSelectedTopic}
            approvedGaps={approvedGaps}
            onApproveGap={handleApproveGap}
            onRevalidateBits={(bitIds) => {
              const s = stateRef.current;
              revalidateMatchesRef.current?.(bitIds, s.topics, s.matches);
            }}
            onJoinBits={bitOps.handleJoinBits}
            onReParseGap={bitMgmt.handleReParseGap}
            onImportGapBits={bitMgmt.handleImportGapBits}
            onDeleteBit={bitMgmt.handleDeleteBit}
            batchFixing={validationBatchFixing}
            setBatchFixing={setValidationBatchFixing}
            batchProgress={validationBatchProgress}
            setBatchProgress={setValidationBatchProgress}
            batchStopRef={validationBatchStopRef}
            universalCorrections={state.universalCorrections || []}
            onUpdateUniversalCorrections={(corrections) => {
              set('universalCorrections', corrections);
              saveVaultState({ topics, matches, transcripts, touchstones, universalCorrections: corrections }).catch(console.error);
            }}
          />
        )}

        {/* TOUCHSTONES TAB */}
        {activeTab === "touchstones" && (
          <div>
            <TouchstonePanel
              touchstones={touchstones}
              bits={topics}
              matches={matches}
              onSelectBit={(bit) => {
                setSelectedTopic(bit);
              }}
              onHunt={huntTouchstones}
              onRectifyOverlaps={transcriptOps.rectifyOverlaps}
              huntProgress={huntProgress}
              processing={processing}
              onGenerateTitle={bitOps.handleGenerateTitle}
              initialTouchstoneId={touchstoneInit}
              onConsumeInitialTouchstone={() => setTouchstoneInit(null)}
              onRenameTouchstone={tsHandlers.onRenameTouchstone}
              onRemoveTouchstone={tsHandlers.onRemoveTouchstone}
              onConfirmTouchstone={tsHandlers.onConfirmTouchstone}
              onRestoreTouchstone={tsHandlers.onRestoreTouchstone}
              onRemoveInstance={tsHandlers.onRemoveInstance}
              onCreateTouchstone={transcriptOps.handleCreateTouchstoneFromBit}
              onUpdateInstanceRelationship={tsHandlers.onUpdateInstanceRelationship}
              onMergeTouchstone={tsHandlers.onMergeTouchstone}
              onRefreshReasons={tsHandlers.onRefreshReasons}
              onUpdateTouchstoneEdits={tsHandlers.onUpdateTouchstoneEdits}
              onGoToMix={(bit) => {
                const tr = transcripts.find((t) => t.id === bit.transcriptId);
                if (tr) {
                  setMixTranscriptInit(tr);
                  setMixBitInit(bit.id);
                  setSelectedTranscript(tr);
                  setActiveTab("transcripts");
                }
              }}
              onCommuneTouchstone={communion.handleCommuneTouchstone}
              onSynthesizeTouchstone={communion.handleSynthesizeTouchstone}
              onMassTouchstoneCommunion={communion.handleMassTouchstoneCommunion}
              onPruneTouchstone={communion.handlePruneTouchstone}
              onMassPrune={communion.handleMassPrune}
              onRecalcScores={communion.handleRecalcScores}
              onCullWeakMatches={handleCullWeakMatches}
              onSaintInstance={tsHandlers.onSaintInstance}
              onToggleCoreBit={tsHandlers.onToggleCoreBit}
              onRelateTouchstone={tsHandlers.onRelateTouchstone}
              onUnrelateTouchstone={tsHandlers.onUnrelateTouchstone}
              onAutoRelateAll={tsHandlers.onAutoRelateAll}
              onRejectCoreless={tsHandlers.onRejectCoreless}
              onRedetect={runDetection}
              onAbsorbUnmatched={absorbAllUnmatched}
              onGenerateTags={tsHandlers.onGenerateTags}
              onGenerateAllTags={tsHandlers.onGenerateAllTags}
              onModernizeTitles={tsHandlers.onModernizeTitles}
              notes={notes}
              onGoToNote={(note) => {
                const tag = (note.tags || [])[0] || null;
                setNoteNav({ source: note.source || "all", tag });
                setActiveTab("notes");
              }}
              universalCorrections={state.universalCorrections}
              selectedModel={selectedModel}
            />
          </div>
        )}

        {/* TRANSCRIPTS TAB */}
        {activeTab === "transcripts" && (
          <TranscriptTab
            transcripts={transcripts}
            topics={topics}
            touchstones={touchstones}
            matches={matches}
            selectedTranscript={selectedTranscript}            selectedTopic={selectedTopic}
            processing={processing}
            selectedModel={selectedModel}
            parseAll={parsing.parseAll}
            parseUnparsed={parsing.parseUnparsed}
            setShouldStop={setShouldStop}
            abortControllerRef={abortControllerRef}
            setSelectedTranscript={setSelectedTranscript}
            setSelectedTopic={setSelectedTopic}
            reParseTranscript={parsing.reParseTranscript}
            onImportParsedJSON={transcriptOps.importParsedJSON}
            purgeTranscriptData={transcriptOps.purgeTranscriptData}
            removeTranscript={transcriptOps.removeTranscript}
            onHuntTranscript={huntTranscript}
            onAbsorbUnmatched={absorbAllUnmatched}
            onJoinBits={bitOps.handleJoinBits}
            onSplitBit={bitOps.handleSplitBit}
            onTakeOverlap={bitOps.handleTakeOverlap}
            onDeleteBit={bitMgmt.handleDeleteBit}
            onScrollBoundary={bitOps.handleScrollBoundary}
            onGenerateTitle={bitOps.handleGenerateTitle}
            onConfirmRename={bitOps.handleConfirmRename}
            onAddPhantomBit={bitMgmt.handleAddPhantomBit}
            onReParseGap={bitMgmt.handleReParseGap}
            onViewBitDetail={setSelectedTopic}
            mixTranscriptInit={mixTranscriptInit}
            mixBitInit={mixBitInit}
            mixGapInit={mixGapInit}
            onConsumeMixInit={() => { setMixTranscriptInit(null); setMixBitInit(null); setMixGapInit(null); }}
            approvedGaps={approvedGaps}
            onApproveGap={handleApproveGap}
            onGoToPlay={(tr) => { setPlayInitFile(tr.playHash || tr.name); setActiveTab("play"); }}
            onCreateSetFromTranscript={async (transcript, trBits, allTs) => {
              // Build set items from transcript bits that belong to touchstones, in bit order
              const seen = new Set();
              const items = [];
              for (const bit of trBits) {
                const ts = allTs.find(t => (t.instances || []).some(inst => inst.bitId === bit.id));
                if (!ts || seen.has(ts.id)) continue;
                seen.add(ts.id);
                items.push({ type: "touchstone", touchstoneId: ts.id, text: "" });
              }
              if (items.length === 0) return;
              const name = transcript.name.replace(/\.\w+$/, "");
              const id = await setOps.createSet(name, items);
              hashRouter.navigateTo("sets");
            }}
            onRemoveOrphans={removeOrphanTranscripts}
            sortCol={state.transcriptSortCol}
            sortDir={state.transcriptSortDir}
            onSortChange={(col, dir) => dispatch({ type: 'MERGE', payload: { transcriptSortCol: col, transcriptSortDir: dir } })}
          />
        )}

        {/* NOTES TAB */}
        {activeTab === "notes" && (
          <NotesTab
            notes={notes}
            touchstones={touchstones}
            topics={topics}
            embeddingStore={embeddingStore}
            embeddingModel={embeddingModel}
            onImportClickUp={noteOps.importClickUp}
            onImportKeep={noteOps.importKeep}
            onSyncJournals={noteOps.syncJournals}
            onClearImports={noteOps.clearImports}
            onRemoveNote={noteOps.removeNote}
            onUpdateSortOrders={noteOps.updateNoteSortOrders}
            onLoadListMeta={noteOps.loadListMeta}
            onUpdateListMeta={noteOps.updateListMeta}
            onUpdateNote={noteOps.updateNote}
            onRenameListTag={noteOps.renameListTag}
            onPromoteNote={handlePromoteNote}
            initialNoteNav={noteNav}
            onConsumeNoteNav={() => setNoteNav(null)}
            onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); }}
          />
        )}

        {/* SETS TAB */}
        {activeTab === "sets" && (
          <SetsTab
            sets={state.sets}
            touchstones={touchstones}
            topics={topics}
            notes={notes}
            onCreateSet={setOps.createSet}
            onDeleteSet={setOps.deleteSet}
            onRenameSet={setOps.renameSet}
            onUpdateSetItems={setOps.updateSetItems}
            onAddItem={setOps.addItem}
            onRemoveItem={setOps.removeItem}
            onUpdateItem={setOps.updateItem}
            onImportFromNote={setOps.importFromNote}
            onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); }}
          />
        )}

        {/* SETTINGS TAB */}
        {activeTab === "settings" && (
          <SettingsTab
            availableModels={availableModels}
            selectedModel={selectedModel}
            onSelectModel={(m) => set('selectedModel', m)}
            embeddingModel={embeddingModel}
            onSelectEmbeddingModel={(newModel) => {
              if (newModel !== stateRef.current.embeddingModel) {
                embeddingStore.clear();
                set('embeddingStatus', { cached: 0, total: 0 });
              }
              set('embeddingModel', newModel);
            }}
            processing={processing}
            matches={matches}
            topics={topics}
            onMassCommunion={communion.handleMassCommunion}
            transcriptOps={transcriptOps}
            skin={skin}
            onSelectSkin={handleSelectSkin}
          />
        )}
      </div>

      {/* Bottom panels — stack when both debug and hunt/streaming are active */}
      {(() => {
        const showProgress = !!(streamingProgress || processing || huntProgress);
        const showDebug = debugMode;
        const bothActive = showProgress && showDebug;

        if (bothActive) {
          return (
            <div className="bottom-panels-stacked">
              <div className="bottom-panel-top">
                <StreamingProgressPanel progress={streamingProgress} foundBits={foundBits} processing={processing} status={status} huntProgress={huntProgress} onDismiss={() => { set('huntProgress', null); set('streamingProgress', null); set('status', ''); }} docked />
              </div>
              <div className="bottom-panel-bottom">
                <DebugPanel log={debugLog} onClear={() => { set('debugLog', []); set('debugMode', false); }} docked />
              </div>
            </div>
          );
        }

        return (
          <>
            {showProgress && !showDebug && <StreamingProgressPanel progress={streamingProgress} foundBits={foundBits} processing={processing} status={status} huntProgress={huntProgress} onDismiss={() => { set('huntProgress', null); set('streamingProgress', null); set('status', ''); }} />}
            {showDebug && !showProgress && <DebugPanel log={debugLog} onClear={() => { set('debugLog', []); set('debugMode', false); }} />}
          </>
        );
      })()}

      {/* Detail Panel */}
      <DetailPanel
        selectedTopic={selectedTopic}
        selectedTranscript={selectedTranscript}
        transcripts={transcripts}
        adjustingBit={adjustingBit}
        editingMode={editingMode}
        touchstones={touchstones}
        topics={topics}
        setSelectedTopic={setSelectedTopic}
        setAdjustingBit={setAdjustingBit}
        setEditingMode={setEditingMode}
        setActiveTab={setActiveTab}
        onGoToMix={(tr, bitId) => { setMixTranscriptInit(tr); setMixBitInit(bitId || null); setSelectedTranscript(tr); setActiveTab("transcripts"); setSelectedTopic(null); }}
        onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); setSelectedTopic(null); }}
        handleBoundaryChange={bitOps.handleBoundaryChange}
        handleSplitBit={bitOps.handleSplitBit}
        handleJoinBits={bitOps.handleJoinBits}
        getMatchesForTopic={getMatchesForTopic}
        onBaptize={bitOps.handleBaptizeBit}
        onRename={bitOps.handleConfirmRename}
        onReparseTags={bitOps.handleReparseTags}
        onCommuneBit={communion.handleCommuneBit}
        onDeleteBit={bitMgmt.handleDeleteBit}
        onApproveGap={handleApproveGap}
        onRemoveFromTouchstone={tsHandlers.onRemoveFromTouchstone}
        onCreateTouchstone={transcriptOps.handleCreateTouchstoneFromBit}
        onAddToTouchstone={tsHandlers.onAddToTouchstone}
        onRecalcBitConnections={communion.handleRecalcBitConnections}
      />

      {/* Mini audio player */}
      <ScrollToTop />
      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        topics={topics}
        touchstones={touchstones}
        transcripts={transcripts}
        notes={notes}
        sets={state.sets}
        onSelectBit={(b) => { setSelectedTopic(b); }}
        onSelectTouchstone={() => { setActiveTab("touchstones"); }}
        onSelectTranscript={(tr) => { setMixTranscriptInit(tr); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
        onNavigateTab={setActiveTab}
        onSelectSkin={handleSelectSkin}
        onOpenTriage={() => setTriageOpen(true)}
        onRetrainCalibrator={handleRetrainCalibrator}
      />
      <TriageModal
        open={triageOpen}
        onClose={() => setTriageOpen(false)}
        possibleTouchstones={touchstones.possible || []}
        topics={topics}
        onConfirm={tsHandlers.onConfirmTouchstone}
        onReject={tsHandlers.onRemoveTouchstone}
        onRename={tsHandlers.onRenameTouchstone}
        onRemoveBit={tsHandlers.onRemoveInstance}
        onToggleCoreBit={tsHandlers.onToggleCoreBit}
        onRetrainCalibrator={handleRetrainCalibrator}
      />
      {nowPlaying && (activeTab === "play" || audioIsPlaying) && (
        <div className={`mini-player ${activeTab === "play" ? "docked" : ""}`}>
          <div className="mini-player-header">
            <span className="mini-player-title">{nowPlaying.title}</span>
            <button
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.currentTime = Math.max(0, miniPlayerRef.current.currentTime - 10); }}
              className="skip-btn"
              title="Rewind 10 seconds"
            >-10s</button>
            <button
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.currentTime = Math.min(miniPlayerRef.current.duration || 0, miniPlayerRef.current.currentTime + 10); }}
              className="skip-btn"
              title="Forward 10 seconds"
            >+10s</button>
            {activeTab !== "play" && (
              <span onClick={() => setActiveTab("play")} className="mini-player-link">open</span>
            )}
            <span
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.pause(); setNowPlaying(null); setAudioIsPlaying(false); setAudioCurrentTime(0); }}
              className="mini-player-close"
              title="Close audio player"
            >
              x
            </span>
          </div>
          <audio
            ref={miniPlayerRef}
            controls
            src={nowPlaying.url}
            onPlay={() => setAudioIsPlaying(true)}
            onPause={() => setAudioIsPlaying(false)}
            onTimeUpdate={(e) => setAudioCurrentTime(e.currentTarget.currentTime || 0)}
            onEnded={() => { setAudioIsPlaying(false); setAudioCurrentTime(0); setNowPlaying(null); }}
          />
        </div>
      )}
    </div>
  );
}

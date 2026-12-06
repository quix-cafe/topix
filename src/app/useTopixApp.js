import { cullWeakMatches, trainCalibrator } from "../api/calibrator";
import { listAudioFiles } from "../api/audioFiles";
import { useReducer, useRef, useCallback, useEffect, useState } from "react";
import { uid, getAvailableModels } from "../llm/ollama";
import { validateAllBits } from "../engine/textContinuityValidator";
import { getDB, saveVaultState, loadVaultState, getDatabaseStats, hasUnsyncedChanges } from "../storage/database";
import { hasCommandsInFlight } from "../api/vault";
import { EmbeddingStore, setEmbedPaused } from "../engine/embeddings";
import { OpQueue } from "../storage/opQueue";
import { useHashRouter } from "./useHashRouter";
import { useTouchstoneDetection } from "../features/touchstones/useTouchstoneDetection";
import { useMatchRevalidation } from "../features/touchstones/useMatchRevalidation";
import { useHunting } from "../features/touchstones/useHunting";
import { useBitOperations } from "../features/bits/useBitOperations";
import { useBitManagement } from "../features/bits/useBitManagement";
import { useCommunion } from "../features/touchstones/useCommunion";
import { useParsing } from "../features/transcripts/useParsing";
import { useTranscriptOps } from "../features/transcripts/useTranscriptOps";
import { useTouchstoneHandlers } from "../features/touchstones/useTouchstoneHandlers";
import { useNotes } from "../features/notes/useNotes";
import { useSets } from "../features/sets/useSets";
import { useTagMerge } from "../features/bits/useTagMerge";
import { applySkin, getStoredSkin } from "../shared/themes";
import { isV2EngineAvailable } from "../api/engine";
import { initialState, reducer } from "./store";
import { pruneDanglingRefs } from "./vaultIntegrity";
import { useVaultLiveSync } from "./useVaultLiveSync";
import { parseHash } from "./useHashRouter";

export function useTopixApp() {
  // Start on the tab the URL names — no flash of the default tab before the router catches up
  const [state, dispatch] = useReducer(reducer, initialState, (init) => ({ ...init, activeTab: parseHash(window.location.hash).tab }));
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

    // Remember which touchstones the old bits belonged to, so they can be re-applied to the new
    // bits once the recording is re-parsed (boundaries shift a little, the jokes don't)
    const prior = [];
    for (const cat of ["confirmed", "possible"]) {
      for (const ts of s.touchstones?.[cat] || []) {
        for (const inst of ts.instances || []) {
          if (!removedBitIds.has(inst.bitId)) continue;
          const bit = s.topics.find((t) => t.id === inst.bitId);
          prior.push({
            touchstoneId: ts.id, touchstoneName: ts.name, keyword: ts.keyword || null,
            bitTitle: bit?.title || "", text: (bit?.fullText || "").slice(0, 2000),
            startChar: bit?.textPosition?.startChar ?? null, endChar: bit?.textPosition?.endChar ?? null,
            relationship: inst.relationship || "same_bit", grade: inst.communionStatus || null,
            userGraded: !!inst.userGraded, core: (ts.userCoreBitIds || []).includes(inst.bitId),
            recordedAt: Date.now(),
          });
        }
      }
    }

    let updatedTr = null;
    const nextTranscripts = (() => {
      const idx = s.transcripts.findIndex(
        (tr) => tr.name === transcriptFilename || (fileHash && tr.playHash === fileHash)
      );
      if (idx >= 0) {
        const copy = [...s.transcripts];
        const keep = (copy[idx].priorTouchstones || []).filter((p) => !prior.some((q) => q.touchstoneId === p.touchstoneId));
        updatedTr = { ...copy[idx], text: newText, timestamp: Date.now(), priorTouchstones: [...keep, ...prior] };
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
      rejected: s.touchstones?.rejected || [],  // rejections are remembered by text: keep them
    };

    dispatch({
      type: "MERGE",
      payload: {
        transcripts: nextTranscripts,
        topics: nextTopics,
        matches: nextMatches,
        touchstones: nextTouchstones,
        status: `Re-transcribed ${transcriptFilename} — cleared ${removedBitIds.size} stale bit${removedBitIds.size === 1 ? "" : "s"}`
          + (prior.length ? `; ${prior.length} touchstone link(s) saved — re-parse, then "Re-apply touchstones".` : "."),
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
      const data = await cullWeakMatches(0.45);
      if (!data.ok) throw new Error(data.reason || "Cull failed");
      set('status', data.removedCount === 0
        ? "No weak bridge matches found — all matches pass calibrator (>=45%)."
        : `Culled ${data.removedCount} weak bridge match${data.removedCount === 1 ? "" : "es"} (${data.keptCount} kept). Re-detecting touchstones...`);
    } catch (err) {
      set('status', `Cull weak matches failed: ${err.message}`);
    } finally {
      set('processing', false);
    }
  }, []);

  const handleRetrainCalibrator = useCallback(async () => {
    try {
      dispatch({ type: "SET", field: "status", value: "Retraining active-learning match calibrator..." });
      {
        const data = await trainCalibrator();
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
  // Autosave bookkeeping (see the auto-save effect): last loaded/saved/merged collections,
  // collections edited locally since, and "the next state change is the load itself".
  const persistedRef = useRef({});
  const localDirtyRef = useRef(new Set());
  const justLoadedRef = useRef(false);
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

  // Status messages clear themselves once nothing is running (failures linger a bit longer)
  useEffect(() => {
    if (!status || processing) return undefined;
    const ms = /fail|error|couldn't|unavailable/i.test(status) ? 15000 : 8000;
    const t = setTimeout(() => { if (stateRef.current.status === status && !stateRef.current.processing) set('status', ''); }, ms);
    return () => clearTimeout(t);
  }, [status, processing]);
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

  // Warn before closing the tab while edits haven't reached the server (not yet saved,
  // queued, or in flight) — nothing is kept in the browser any more.
  useEffect(() => {
    const handler = (e) => {
      if (localDirtyRef.current.size > 0 || hasUnsyncedChanges() || hasCommandsInFlight()) {
        e.preventDefault();
        e.returnValue = ""; // older Chrome / Safari only show the dialog when this is set
      }
    };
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

        // Drop matches / memberships pointing at bits that no longer exist (mirrors on next save)
        const integrity = pruneDanglingRefs({ topics, matches: saved.matches || [], touchstones: saved.touchstones });
        const pruned = integrity.removed.matches || integrity.removed.memberships;
        if (pruned) {
          console.info(`[Vault] Pruned ${integrity.removed.matches} dangling match(es) and ${integrity.removed.memberships} dangling touchstone membership(s)`);
        }
        // The load's own state change needn't be saved back — unless pruning changed the data
        justLoadedRef.current = !pruned && dupeIds.size === 0;

        dispatch({ type: 'MERGE', payload: {
          topics,
          transcripts,
          matches: integrity.matches,
          touchstones: (() => {
            const rawTs = integrity.touchstones;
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
      set('vaultLoadFailed', false);
      set('vaultReady', true);
    } catch (err) {
      console.error("Error loading saved data:", err);
      // Render (so the user sees the error) but never autosave an empty/partial state
      // over the real vault.
      set('vaultLoadFailed', true);
      const why = err?.status >= 500 || err?.name === "TypeError" ? "the backend isn't reachable — is `npm run server` running?" : (err?.message || String(err));
      set('status', `Could not load your vault (${why}) — saving is paused; reload to retry.`);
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

  // Auto-save vault state (only once the vault has loaded successfully — otherwise the
  // initial empty state would be written over the real data). Collections are compared by
  // identity with what was last loaded/saved/merged from the server: unchanged state is not
  // re-sent (an echo save can land after another tab's edit and revert it), and collections
  // that diverged are "locally dirty" so live updates don't merge over unsaved edits.
  useEffect(() => {
    if (!vaultReady || state.vaultLoadFailed) return undefined;
    const current = { topics, matches, transcripts, touchstones, universalCorrections: state.universalCorrections };
    if (justLoadedRef.current) {
      justLoadedRef.current = false;
      persistedRef.current = current;
      localDirtyRef.current.clear();
      return undefined;
    }
    const changed = Object.keys(current).filter((k) => current[k] !== persistedRef.current[k]);
    if (changed.length === 0) return undefined;
    for (const k of changed) localDirtyRef.current.add(k);
    const timer = setTimeout(() => {
      // Only the collections that changed: re-sending unchanged ones from this snapshot
      // could revert newer edits made elsewhere in the meantime.
      saveVaultState(Object.fromEntries(changed.map((k) => [k, current[k]])))
        .then(() => {
          persistedRef.current = { ...persistedRef.current, ...Object.fromEntries(changed.map((k) => [k, current[k]])) };
          for (const k of changed) if (persistedRef.current[k] === stateRef.current[k]) localDirtyRef.current.delete(k);
          set('lastSave', new Date());
          getDatabaseStats().then(stats => set('dbStats', stats)).catch(console.error);
        })
        .catch((err) => console.error("Auto-save error:", err));
    }, 5000);
    return () => clearTimeout(timer);
  }, [topics, matches, transcripts, touchstones, state.universalCorrections, vaultReady, state.vaultLoadFailed]);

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

  const { touchstoneNameCache, touchstoneNamingController, runDetection } =
    useTouchstoneDetection({ dispatch, stateRef }, { topics, matches, processing });

  const ctx = {
    dispatch, stateRef, addDebugEntry, setShouldStop,
    embeddingStore, opQueue, abortControllerRef, huntControllerRef,
    touchstoneNamingController, touchstoneNameCache, restoreFileInput,
  };

  const { revalidateMatchesRef, debouncedRevalidate } = useMatchRevalidation(ctx);
  const { huntTouchstones, huntTranscript, resumeHunt, matchBitLive, absorbAllUnmatched } = useHunting(ctx);
  useEffect(() => { if (state.vaultReady) resumeHunt(); }, [state.vaultReady]);
  matchBitLiveRef.current = matchBitLive;

  const bitOps = useBitOperations(ctx, matchBitLiveRef, debouncedRevalidate);
  const bitMgmt = useBitManagement(ctx, matchBitLiveRef, setApprovedGaps, embeddingStore);
  const communion = useCommunion(ctx);
  const parsing = useParsing(ctx, matchBitLiveRef);
  const transcriptOps = useTranscriptOps(ctx, loadSavedData);
  useVaultLiveSync({
    dispatch, stateRef, vaultReady, vaultLoadFailed: state.vaultLoadFailed, reloadVault: loadSavedData,
    localDirtyKeys: () => localDirtyRef.current,
    markPersisted: (patch) => { persistedRef.current = { ...persistedRef.current, ...patch }; },
  });
  const tsHandlers = useTouchstoneHandlers(ctx);
  const noteOps = useNotes(ctx);
  const setOps = useSets(ctx);

  const removeOrphanTranscripts = useCallback(async () => {
    try {
      const playFiles = await listAudioFiles().catch(() => null);
      if (!playFiles) return;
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

  // The automatic "why matched" refresh (new / 25 %-grown touchstones) runs on the server after
  // each detection — services/reason_refresh.py.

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
      instances: [{ bitId, sourceFile: bit.sourceFile, title: bit.title, instanceNumber: 1, confidence: 1, relationship: "same_bit", communionStatus: "sainted", userGraded: true }],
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

  return {
    abortControllerRef,
    absorbAllUnmatched,
    activeTab,
    adjustingBit,
    approvedGaps,
    audioCurrentTime,
    audioIsPlaying,
    availableModels,
    bitMgmt,
    bitOps,
    cmdPaletteOpen,
    communion,
    dbStats,
    debugLog,
    debugMode,
    dispatch,
    editingMode,
    embeddingModel,
    embeddingStatus,
    embeddingStore,
    foundBits,
    getMatchesForTopic,
    handleApproveGap,
    handleCullWeakMatches,
    handlePromoteNote,
    handleRetrainCalibrator,
    handleRetranscribeReset,
    handleSelectSkin,
    handleTranscribeDebug,
    hashRouter,
    huntProgress,
    huntTouchstones,
    huntTranscript,
    lastSave,
    matches,
    miniPlayerRef,
    mixBitInit,
    mixGapInit,
    mixTranscriptInit,
    noteNav,
    noteOps,
    notes,
    nowPlaying,
    onCancelMergePreview,
    onConfirmMergePreview,
    onMergeTags,
    parsing,
    playInitFile,
    processing,
    removeOrphanTranscripts,
    restoreFileInput,
    revalidateMatchesRef,
    runDetection,
    selectedModel,
    selectedTopic,
    selectedTranscript,
    set,
    setActiveTab,
    setAdjustingBit,
    setAudioCurrentTime,
    setAudioIsPlaying,
    setCmdPaletteOpen,
    setEditingMode,
    setMixBitInit,
    setMixGapInit,
    setMixTranscriptInit,
    setNoteNav,
    setNowPlaying,
    setOps,
    setPlayInitFile,
    setSelectedTopic,
    setSelectedTranscript,
    setShouldStop,
    setTouchstoneInit,
    setTriageOpen,
    setValidationBatchFixing,
    setValidationBatchProgress,
    setValidationFilter,
    skin,
    state,
    stateRef,
    status,
    streamingProgress,
    tagMergePreview,
    tagMergeResult,
    topics,
    touchstoneInit,
    touchstones,
    transcriptOps,
    transcripts,
    triageOpen,
    tsHandlers,
    update,
    v2Online,
    validationBatchFixing,
    validationBatchProgress,
    validationBatchStopRef,
    validationFilter,
    vaultReady,
  };
}


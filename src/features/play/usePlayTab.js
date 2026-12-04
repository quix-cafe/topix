import { useState, useEffect, useCallback, useMemo, useReducer, useRef } from "react";
import { useHashParam } from "../../shared/useHashParam";
import { parseFilenameClient, ratingValue } from "../../shared/filenameUtils";
import {
  audioStreamUrl,
  deleteAudioFile,
  getAudioFile,
  listAudioFiles,
  rateAudioFile,
  renameAudioFile,
  transcribeAudio,
  trimAudioFile,
} from "../../api/audioFiles";
import { analyzeLaughs, getAudioTimeline, getLaughs } from "../../api/audioAnalysis";
import { playReducer } from "./PlayTab.helpers";

export function usePlayTab({
  transcripts,
  topics,
  processing,
  selectedModel,
  parseAll,
  parseUnparsed,
  setShouldStop,
  abortControllerRef,
  onGoToMix,
  onSyncApply,
  playInitFile,
  onConsumePlayInit,
  onNowPlaying,
  nowPlaying,
  audioIsPlaying,
  audioCurrentTime,
  vaultReady,
  onSyncJournals,
  onRetranscribeReset,
  onTranscribeDebug,
}) {
  const [state, dispatch] = useReducer(playReducer, {
    files: [],
    selectedHash: null,
    selectedDetail: null,
    search: "",
    filter: "all",
    saving: false,
    syncDiff: null,
    loading: true,
  });

  const { files, selectedHash, selectedDetail, search, saving, syncDiff, loading } = state;
  const set = (field, value) => dispatch({ type: "SET", field, value });

  // URL-synced state
  const [hashSelectedHash, setHashSelectedHash] = useHashParam("pf", "", { pushHistory: true });
  const [filter, setFilterParam] = useHashParam("pp", "all");

  // Keep a ref to transcripts so computeSyncDiff always uses latest
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;

  // Sort state — separate useState to avoid closure issues
  const [sortBy, setSortBy] = useState("name");
  const [sortAsc, setSortAsc] = useState(false);

  // Editing state for right panel
  const [editRating, setEditRating] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editTrimStart, setEditTrimStart] = useState("00:00");
  const [editTrimEnd, setEditTrimEnd] = useState("");
  const [applying, setApplying] = useState(false);

  // Laugh detection / LPM & fused line/bit timeline state for selected recording
  const [laughData, setLaughData] = useState(null);
  const [analyzingLaughs, setAnalyzingLaughs] = useState(false);
  const [timelineData, setTimelineData] = useState(null);
  const [timelineNonce, setTimelineNonce] = useState(0);
  const [expandedBitId, setExpandedBitId] = useState(null);
  const [activeBitId, setActiveBitId] = useState(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const transcriptBoxRef = useRef(null);
  const bitsBoxRef = useRef(null);
  const lastScrolledLineRef = useRef(null);

  // Track which line & bit are currently playing in the docked audio player
  const isThisRecordingPlaying = Boolean(
    nowPlaying && selectedHash && nowPlaying.hash === selectedHash
  );

  const playingLineIdx = useMemo(() => {
    if (!isThisRecordingPlaying || !timelineData?.lines?.length) return null;
    const t = audioCurrentTime || 0;
    let best = null;
    for (const l of timelineData.lines) {
      if (t >= (l.startSec || 0) && t <= (l.endSec || l.startSec || 0) + 0.5) {
        return l.idx;
      }
      if ((l.startSec || 0) <= t) best = l.idx;
    }
    return best;
  }, [isThisRecordingPlaying, timelineData, audioCurrentTime]);

  const playingBitId = useMemo(() => {
    if (!isThisRecordingPlaying || !timelineData?.bits?.length) return null;
    const t = audioCurrentTime || 0;
    for (const b of timelineData.bits) {
      if (t >= (b.startSec || 0) && t <= (b.endSec || b.startSec || 0) + 0.5) {
        return b.id;
      }
    }
    if (playingLineIdx != null) {
      const l = timelineData.lines?.find((x) => x.idx === playingLineIdx);
      if (l?.bitId) return l.bitId;
    }
    return null;
  }, [isThisRecordingPlaying, timelineData, audioCurrentTime, playingLineIdx]);

  // Auto-scroll transcript to currently playing line
  useEffect(() => {
    if (!autoScroll || !audioIsPlaying || playingLineIdx == null) return;
    if (lastScrolledLineRef.current === playingLineIdx) return;
    lastScrolledLineRef.current = playingLineIdx;
    const el = transcriptBoxRef.current?.querySelector(`[data-line-idx="${playingLineIdx}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [autoScroll, audioIsPlaying, playingLineIdx]);

  // Auto-scroll top bits box to currently playing bit
  useEffect(() => {
    if (!autoScroll || !audioIsPlaying || !playingBitId) return;
    const el = bitsBoxRef.current?.querySelector(`[data-top-bit="${CSS.escape(playingBitId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [autoScroll, audioIsPlaying, playingBitId]);

  const seekAudioTo = useCallback((sec) => {
    const audio = document.querySelector(".mini-player audio");
    if (audio && Number.isFinite(sec)) {
      audio.currentTime = Math.max(0, sec);
      audio.play().catch(() => {});
    }
  }, []);

  const jumpToBit = useCallback((bitMeta) => {
    if (!bitMeta) return;
    setActiveBitId(bitMeta.id);
    if (Number.isFinite(bitMeta.startSec)) {
      seekAudioTo(bitMeta.startSec);
    }
    const container = transcriptBoxRef.current;
    if (!container) return;
    // Try exact bit header anchor first, then nearest line by startSec
    let target = container.querySelector(`[data-bit-anchor="${CSS.escape(bitMeta.id)}"]`);
    if (!target) {
      const lineEls = [...container.querySelectorAll("[data-line-sec]")];
      let best = null;
      let bestDiff = Infinity;
      for (const el of lineEls) {
        const s = parseFloat(el.getAttribute("data-line-sec") || "0");
        const diff = Math.abs(s - (bitMeta.startSec || 0));
        if (diff < bestDiff) { bestDiff = diff; best = el; }
      }
      target = best;
    }
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [seekAudioTo]);

  const fmtTime = (sec) => {
    if (sec == null || !Number.isFinite(sec)) return "0:00";
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  };

  useEffect(() => {
    let cancelled = false;
    setLaughData(null);
    if (!selectedDetail?.audio_filename || !selectedDetail?.has_audio) return;
    getLaughs(selectedDetail.audio_filename)
      .then((data) => {
        if (!cancelled && data?.ok) setLaughData(data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedDetail?.audio_filename, selectedDetail?.has_audio, timelineNonce]);

  useEffect(() => {
    let cancelled = false;
    setTimelineData(null);
    setExpandedBitId(null);
    setActiveBitId(null);
    if (!selectedDetail?.audio_filename) return;
    const fileBits = topics
      .filter((t) => t.sourceFile === selectedDetail.transcript_filename)
      .sort((a, b) => (a.textPosition?.startChar ?? 0) - (b.textPosition?.startChar ?? 0))
      .map((t) => ({ id: t.id, title: t.title, textPosition: t.textPosition }));
    getAudioTimeline({
      audioFilename: selectedDetail.audio_filename,
      transcriptText: selectedDetail.text || "",
      durationSec: selectedDetail.duration_seconds || 0,
      bits: fileBits,
    })
      .then((data) => {
        if (!cancelled && data) setTimelineData(data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedDetail?.audio_filename, selectedDetail?.transcript_filename, selectedDetail?.text, selectedDetail?.duration_seconds, laughData, topics, timelineNonce]);

  const handleAnalyzeLaughs = async (force = false) => {
    if (!selectedDetail?.audio_filename || analyzingLaughs) return;
    setAnalyzingLaughs(true);
    try {
      const data = await analyzeLaughs(selectedDetail.audio_filename, force);
      if (data?.ok) setLaughData(data);
    } catch (err) {
      console.error("Laugh analysis failed:", err);
    } finally {
      setAnalyzingLaughs(false);
    }
  };


  // Fetch file list
  const fetchFiles = useCallback(async () => {
    try {
      const data = await listAudioFiles();
      dispatch({ type: "MERGE", payload: { files: data, loading: false } });
    } catch (err) {
      console.error("Failed to fetch files:", err);
      set("loading", false);
    }
  }, []);

  // Compute sync diff — returns the diff object (or null)
  const computeSyncDiff = useCallback(async (playFiles) => {
    const currentTranscripts = transcriptsRef.current;
    const playByHash = new Map(playFiles.map((e) => [e.hash, e]));
    const topixByHash = new Map();
    for (const tr of currentTranscripts) {
      if (tr.playHash) topixByHash.set(tr.playHash, tr);
    }

    const toAdd = [];
    const toRename = [];
    const toDelete = [];
    const toLink = [];
    let unchanged = 0;

    // Build name-based lookup for ALL transcripts (not just unlinked)
    const topixByName = new Map();
    for (const tr of currentTranscripts) {
      topixByName.set(tr.name, tr);
    }

    for (const [hash, entry] of playByHash) {
      // Skip entries that don't have a transcript yet — they aren't "in Play" for sync purposes
      if (!entry.has_transcript) continue;

      const existing = topixByHash.get(hash);
      if (existing) {
        if (existing.name !== entry.transcript_filename) {
          toRename.push({ entry, existing });
        } else {
          unchanged++;
        }
      } else {
        // Check by name — transcript may exist without playHash (or with a stale hash)
        const byName = topixByName.get(entry.transcript_filename);
        if (byName) {
          if (!byName.playHash) {
            toLink.push({ entry, existing: byName });
          } else {
            unchanged++; // already exists by name, just hash mismatch — don't re-add
          }
        } else {
          toAdd.push(entry);
        }
      }
    }

    const deletedIds = new Set();
    for (const tr of currentTranscripts) {
      if (tr.playHash) {
        const entry = playByHash.get(tr.playHash);
        if (!entry) {
          // Hash missing from registry entirely
          toDelete.push(tr);
          deletedIds.add(tr.id);
        } else if (!entry.has_transcript) {
          // Filesystem record exists but transcript is gone (clean delete or just md gone)
          toDelete.push(tr);
          deletedIds.add(tr.id);
        }
      }
    }

    // Detect orphaned transcripts: no playHash (or stale hash) AND name doesn't
    // match any play file. This catches transcripts left behind after trim/rename.
    const playNames = new Set(playFiles.filter((e) => e.has_transcript).map((e) => e.transcript_filename));
    const playHashes = new Set(playFiles.map((e) => e.hash));
    for (const tr of currentTranscripts) {
      if (deletedIds.has(tr.id)) continue;
      if (tr.playHash && playHashes.has(tr.playHash)) continue; // still linked
      if (playNames.has(tr.name)) continue; // name still matches a play file
      // Orphaned — no play file matches by hash or name
      toDelete.push(tr);
      deletedIds.add(tr.id);
    }

    const hasChanges = toAdd.length > 0 || toRename.length > 0 || toDelete.length > 0 || toLink.length > 0;
    const totalPlayWithTranscripts = playFiles.filter((e) => e.has_transcript).length;
    const diff = hasChanges ? { toAdd, toRename, toDelete, toLink, unchanged, total: totalPlayWithTranscripts } : null;
    set("syncDiff", diff);
    return diff;
  }, []);

  // Auto-apply sync: fetch transcript text for new entries, then call onSyncApply
  const autoSync = useCallback(async (playFiles) => {
    const diff = await computeSyncDiff(playFiles);
    if (!diff) return;
    try {
      const addEntries = [];
      for (const entry of diff.toAdd) {
        const data = await getAudioFile(entry.hash).catch(() => null);
        if (!data) continue;
        addEntries.push({ hash: entry.hash, name: entry.transcript_filename, text: data.text });
      }
      await onSyncApply({
        toAdd: addEntries,
        toRename: diff.toRename,
        toDelete: diff.toDelete,
        toLink: diff.toLink || [],
      });
      set("syncDiff", null);
    } catch (err) {
      console.error("[PlayTab] Auto-sync failed:", err);
    }
  }, [computeSyncDiff, onSyncApply]);

  // On mount: fetch files + compute sync
  useEffect(() => {
    fetchFiles().then(() => {});
  }, [fetchFiles]);

  // After files load, auto-sync — but wait until vault data has loaded from IndexedDB
  const autoSyncRef = useRef(autoSync);
  autoSyncRef.current = autoSync;
  const lastSyncedFilesRef = useRef(null);
  const onSyncJournalsRef = useRef(onSyncJournals);
  onSyncJournalsRef.current = onSyncJournals;
  useEffect(() => {
    if (files.length > 0 && vaultReady && files !== lastSyncedFilesRef.current) {
      lastSyncedFilesRef.current = files;
      autoSyncRef.current(files);
      onSyncJournalsRef.current?.();
    }
  }, [files, vaultReady]);


  // Restore selection from URL after files load
  const restoredFromUrl = useRef(false);
  useEffect(() => {
    if (files.length > 0 && hashSelectedHash && !selectedHash && !restoredFromUrl.current) {
      restoredFromUrl.current = true;
      selectFile(hashSelectedHash);
    }
  }, [files, hashSelectedHash, selectedHash]);

  // Select a file
  const selectFile = useCallback(async (hash) => {
    set("selectedHash", hash);
    setHashSelectedHash(hash || "");
    try {
      const data = await getAudioFile(hash);
      set("selectedDetail", data);

      // Parse filename for editing fields
      const parsed = parseFilenameClient(data.audio_filename);
      setEditRating(parsed?.rating || "_____");
      setEditTitle(parsed?.title || "");
      setEditTrimStart("00:00");
      setEditTrimEnd(data.duration_formatted || "");

      // Set nowPlaying (won't auto-play, just loads the player)
      onNowPlaying?.({
        url: audioStreamUrl(data.audio_filename),
        title: parsed?.title || data.audio_filename,
        hash,
      });
    } catch (err) {
      console.error("Failed to fetch file detail:", err);
    }
  }, [onNowPlaying]);

  // Auto-select file from external navigation (e.g. Transcripts tab)
  useEffect(() => {
    if (!playInitFile || files.length === 0) return;
    // playInitFile may be a hash (preferred) or a transcript filename
    const match = files.find((f) => f.hash === playInitFile || f.transcript_filename === playInitFile);
    if (match) selectFile(match.hash);
    onConsumePlayInit?.();
  }, [playInitFile, files, selectFile, onConsumePlayInit]);

  // Track hashes currently awaiting transcription
  const [transcribingHashes, setTranscribingHashes] = useState(new Set());
  const [transcribeStatus, setTranscribeStatus] = useState(null); // null=hidden, { status, lines[], filesDone, filesTotal }
  const [transcribeRunning, setTranscribeRunning] = useState(false);
  const transcribeRunningRef = useRef(false);

  const startTranscribe = useCallback(async (singleFilename = null) => {
    const targetFile = typeof singleFilename === "string" && singleFilename ? singleFilename : null;
    if (transcribeRunningRef.current) return;
    transcribeRunningRef.current = true;
    const debugEntryId = `transcribe-${Date.now()}`;
    const debugLabel = targetFile ? `whisper · ${targetFile}` : "whisper · batch";
    onTranscribeDebug?.(debugEntryId, debugLabel, targetFile ? `Starting timed transcription for ${targetFile}...` : "Starting batch timed transcription...");
    setTranscribeStatus({
      status: targetFile ? `Timed transcribing ${targetFile}...` : "Starting timed transcription...",
      lines: [],
      filesDone: 0,
      filesTotal: targetFile ? 1 : 0,
    });
    setTranscribeRunning(true);
    try {
      let filesDone = 0;
      let filesTotal = 0;
      let currentStatus = "Starting transcription...";
      await transcribeAudio(targetFile ? { filename: targetFile, force: true } : {}, async (msg) => {
        if (msg.done) {
          transcribeRunningRef.current = false;
          setTranscribeRunning(false);
          setTranscribeStatus((prev) => ({
            ...prev,
            status: msg.code === 0 ? "Timed transcription & laugh analysis complete" : (prev?.status || "Transcription finished with error"),
          }));
          onTranscribeDebug?.(debugEntryId, debugLabel, msg.code === 0 ? "✓ Transcription & laugh analysis complete." : `✕ Exited with code ${msg.code}`);
          fetchFiles();
          if (msg.code === 0 && selectedHash) {
            let updatedTr = null;
            try {
              const fresh = await getAudioFile(selectedHash);
              if (targetFile && fresh.transcript_filename) {
                updatedTr = await onRetranscribeReset?.(fresh.transcript_filename, fresh.text || "", selectedHash);
              }
            } catch {}
            await selectFile(selectedHash);
            setTimelineNonce((n) => n + 1);
            // Automatically parse the freshly transcribed set with qwen3.5:9b
            if (targetFile && updatedTr && parseAll) {
              onTranscribeDebug?.(debugEntryId, debugLabel, `Auto-parsing ${updatedTr.name} with qwen3.5:9b...`);
              parseAll([updatedTr]);
            }
          } else {
            setTimelineNonce((n) => n + 1);
          }
        } else if (msg.error) {
          onTranscribeDebug?.(debugEntryId, debugLabel, `ERROR: ${msg.error}`);
          setTranscribeStatus((prev) => ({ ...prev, status: `Error: ${msg.error}` }));
        } else if (msg.line) {
          const text = msg.line;
          onTranscribeDebug?.(debugEntryId, debugLabel, text);
          currentStatus = text;
          const countMatch = text.match(/\[(\d+)\/(\d+)\]/);
          if (countMatch) {
            filesDone = parseInt(countMatch[1]) - 1;
            filesTotal = parseInt(countMatch[2]);
          }
          setTranscribeStatus((prev) => ({
            ...prev,
            status: currentStatus,
            filesDone,
            filesTotal,
            lines: [...(prev?.lines || []).slice(-2), text],
          }));
        }
      });
    } catch (err) {
      onTranscribeDebug?.(debugEntryId, debugLabel, `ERROR: ${err.message}`);
      setTranscribeStatus((prev) => ({ ...(prev || {}), status: `Error: ${err.message}` }));
      transcribeRunningRef.current = false;
      setTranscribeRunning(false);
    }
  }, [fetchFiles, selectFile, selectedHash, onRetranscribeReset, onTranscribeDebug, parseAll]);
  const pollRef = useRef(null);

  // Poll for transcript arrival on transcribing files
  useEffect(() => {
    if (transcribingHashes.size === 0) {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
      return;
    }
    if (pollRef.current) return; // already polling
    pollRef.current = setInterval(async () => {
      try {
        const data = await listAudioFiles();
        dispatch({ type: "SET", field: "files", value: data });

        // Check which transcribing hashes now have transcripts
        const arrived = new Set();
        for (const hash of transcribingHashes) {
          const f = data.find((e) => e.hash === hash);
          if (f && f.has_transcript) arrived.add(hash);
        }
        if (arrived.size > 0) {
          setTranscribingHashes((prev) => {
            const next = new Set(prev);
            for (const h of arrived) next.delete(h);
            return next;
          });
          // Auto-sync to pick up the new transcript + journals
          await autoSync(data);
          onSyncJournalsRef.current?.();
        }
      } catch (err) {
        // Silently retry
      }
    }, 10000); // poll every 10s
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [transcribingHashes, autoSync]);

  // Save changes (rate, rename, trim)
  const handleSave = useCallback(async () => {
    if (!selectedDetail || saving) return;
    set("saving", true);

    const parsed = parseFilenameClient(selectedDetail.audio_filename);
    const currentRating = parsed?.rating || "_____";
    const currentTitle = parsed?.title || "";
    let currentHash = selectedHash;
    let didTrim = false;

    try {
      // Rate if changed
      if (editRating !== currentRating) {
        await rateAudioFile(currentHash, editRating);
      }

      // Rename if changed
      if (editTitle.trim() && editTitle.trim() !== currentTitle) {
        await renameAudioFile(currentHash, editTitle.trim());
      }

      // Trim if changed from defaults
      const origDur = selectedDetail.duration_formatted || "";
      if (editTrimStart !== "00:00" || (editTrimEnd && editTrimEnd !== origDur)) {
        const trimData = await trimAudioFile(currentHash, editTrimStart, editTrimEnd);
        if (trimData.hash) {
          currentHash = trimData.hash;
          didTrim = true;
        }
      }

      // Refresh file list
      const freshFiles = await listAudioFiles().catch(() => files);
      dispatch({ type: "SET", field: "files", value: freshFiles });

      // Auto-sync: propagate renames/deletes/adds to Topix
      await autoSync(freshFiles);

      // If we trimmed, trigger transcription with live terminal
      if (didTrim) {
        setTranscribingHashes((prev) => new Set([...prev, currentHash]));
        startTranscribe();
      }

      selectFile(currentHash);
    } catch (err) {
      console.error("Save failed:", err);
    } finally {
      set("saving", false);
    }
  }, [selectedDetail, selectedHash, editRating, editTitle, editTrimStart, editTrimEnd, saving, files, autoSync, selectFile, startTranscribe]);

  // Delete file
  const handleDelete = useCallback(async () => {
    if (!selectedHash) return;
    if (!window.confirm("Delete this recording and its transcript? This cannot be undone.")) return;
    try {
      await deleteAudioFile(selectedHash);
      dispatch({ type: "MERGE", payload: { selectedHash: null, selectedDetail: null } });
      fetchFiles();
    } catch (err) {
      console.error("Delete failed:", err);
    }
  }, [selectedHash, fetchFiles]);

  // Apply sync
  const handleApplySync = useCallback(async () => {
    if (!syncDiff) return;
    setApplying(true);
    try {
      const addEntries = [];
      for (const entry of syncDiff.toAdd) {
        const data = await getAudioFile(entry.hash);
        addEntries.push({ hash: entry.hash, name: entry.transcript_filename, text: data.text });
      }
      await onSyncApply({
        toAdd: addEntries,
        toRename: syncDiff.toRename,
        toDelete: syncDiff.toDelete,
        toLink: syncDiff.toLink || [],
      });
      set("syncDiff", null);
    } catch (err) {
      console.error("Sync apply failed:", err);
    } finally {
      setApplying(false);
    }
  }, [syncDiff, onSyncApply]);

  // Enriched + filtered + sorted file list
  const displayFiles = useMemo(() => {
    let list = files.map((f) => {
      // Match by filename or by playHash (filename may have changed after rename/trim)
      const matchedTr = transcripts.find((t) => t.name === f.transcript_filename || t.playHash === f.hash);
      const bitCount = matchedTr
        ? topics.filter((t) => t.sourceFile === matchedTr.name || t.transcriptId === matchedTr.id).length
        : 0;
      const parsed = parseFilenameClient(f.audio_filename);
      const rating = f.rating || parsed?.rating || "_____";
      // Parse duration from formatted string if duration_seconds missing
      let duration_seconds = f.duration_seconds;
      if (!duration_seconds && f.duration_formatted && f.duration_formatted !== "--:--") {
        const [m, s] = f.duration_formatted.split(":").map(Number);
        duration_seconds = (m || 0) * 60 + (s || 0);
      }
      if (!duration_seconds && parsed?.duration) {
        const [m, s] = parsed.duration.split(":").map(Number);
        duration_seconds = (m || 0) * 60 + (s || 0);
      }
      return { ...f, bitCount, rating, duration_seconds: duration_seconds || 0, _parsed: parsed };
    });

    // Search
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((f) => f.audio_filename.toLowerCase().includes(q) || f.transcript_filename.toLowerCase().includes(q));
    }

    // Filter
    switch (filter) {
      case "unrated": list = list.filter((f) => f.rating === "_____"); break;
      case "rated": list = list.filter((f) => f.rating !== "_____"); break;
      case "no-transcript": list = list.filter((f) => !f.has_transcript); break;
      case "parsed": list = list.filter((f) => f.bitCount > 0); break;
      case "unparsed": list = list.filter((f) => f.has_transcript && f.bitCount === 0); break;
    }

    // Sort — name always A-Z, rating always best→worst, duration toggles
    list.sort((a, b) => {
      switch (sortBy) {
        case "name": return (a._parsed?.title || a.audio_filename).localeCompare(b._parsed?.title || b.audio_filename);
        case "rating": return ratingValue(b.rating) - ratingValue(a.rating); // best first
        case "duration": {
          const cmp = (a.duration_seconds || 0) - (b.duration_seconds || 0);
          return sortAsc ? cmp : -cmp;
        }
        default: return 0;
      }
    });

    return list;
  }, [files, topics, search, filter, sortBy, sortAsc]);

  // Live filter counts + total filtered duration for intelligent data display
  const filterCounts = useMemo(() => {
    const bitCountByFile = new Map();
    for (const t of topics) {
      if (t.sourceFile) bitCountByFile.set(t.sourceFile, (bitCountByFile.get(t.sourceFile) || 0) + 1);
    }
    const counts = { all: files.length, unrated: 0, rated: 0, parsed: 0, unparsed: 0 };
    for (const f of files) {
      const parsed = parseFilenameClient(f.audio_filename);
      const rating = parsed?.rating || f.rating || "_____";
      const bc = bitCountByFile.get(f.transcript_filename) || 0;
      if (rating === "_____") counts.unrated++;
      else counts.rated++;
      if (bc > 0) counts.parsed++;
      else if (f.has_transcript) counts.unparsed++;
    }
    return counts;
  }, [files, topics]);

  const totalFilteredDuration = useMemo(() => {
    const totalSec = displayFiles.reduce((acc, f) => acc + (f.duration_seconds || 0), 0);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  }, [displayFiles]);

  // Sync diff summary
  const syncSummary = useMemo(() => {
    if (!syncDiff) return null;
    const parts = [];
    if (syncDiff.toAdd.length) parts.push(`${syncDiff.toAdd.length} new`);
    if (syncDiff.toLink.length) parts.push(`${syncDiff.toLink.length} to link`);
    if (syncDiff.toRename.length) parts.push(`${syncDiff.toRename.length} renamed`);
    if (syncDiff.toDelete.length) parts.push(`${syncDiff.toDelete.length} deleted`);
    return parts.join(", ");
  }, [syncDiff]);

  return {
    activeBitId,
    analyzingLaughs,
    applying,
    autoScroll,
    bitsBoxRef,
    displayFiles,
    editRating,
    editTitle,
    editTrimEnd,
    editTrimStart,
    expandedBitId,
    filter,
    filterCounts,
    fmtTime,
    handleAnalyzeLaughs,
    handleApplySync,
    handleDelete,
    handleSave,
    jumpToBit,
    laughData,
    loading,
    playingBitId,
    playingLineIdx,
    saving,
    search,
    seekAudioTo,
    selectFile,
    selectedDetail,
    selectedHash,
    set,
    setAutoScroll,
    setEditRating,
    setEditTitle,
    setEditTrimEnd,
    setEditTrimStart,
    setExpandedBitId,
    setFilterParam,
    setSortAsc,
    setSortBy,
    setTranscribeStatus,
    sortAsc,
    sortBy,
    startTranscribe,
    syncSummary,
    timelineData,
    totalFilteredDuration,
    transcribeRunning,
    transcribeStatus,
    transcribingHashes,
    transcriptBoxRef,
  };
}

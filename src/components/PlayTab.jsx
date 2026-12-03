import { useState, useEffect, useCallback, useMemo, useReducer, useRef } from "react";
import { useHashParam } from "../hooks/useHashParam";
import { parseFilenameClient, ratingColor, ratingValue, RATING_FONT } from "../utils/filenameUtils";

const SERVER_URL = "";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "unrated", label: "Unrated" },
  { key: "rated", label: "Rated" },
  { key: "parsed", label: "Parsed" },
  { key: "unparsed", label: "Unparsed" },
];

const SORT_OPTIONS = [
  { key: "name", label: "Name" },
  { key: "rating", label: "Rating" },
  { key: "duration", label: "Duration" },
];

const RATING_SCALE = ["xxxxx", "xxxx_", "xxx__", "xx___", "x____", "_____", "+____", "++___", "+++__", "++++_", "+++++"];

function playReducer(state, action) {
  switch (action.type) {
    case "SET":
      return { ...state, [action.field]: action.value };
    case "MERGE":
      return { ...state, ...action.payload };
    default:
      return state;
  }
}

export function PlayTab({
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
    fetch(`/api/v2/audio/laughs?filename=${encodeURIComponent(selectedDetail.audio_filename)}`)
      .then((r) => (r.ok ? r.json() : null))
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
    fetch("/api/v2/audio/timeline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioFilename: selectedDetail.audio_filename,
        transcriptText: selectedDetail.text || "",
        durationSec: selectedDetail.duration_seconds || 0,
        bits: fileBits,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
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
      const res = await fetch("/api/v2/audio/analyze-laughs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: selectedDetail.audio_filename, force }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) setLaughData(data);
      }
    } finally {
      setAnalyzingLaughs(false);
    }
  };


  // Fetch file list
  const fetchFiles = useCallback(async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/transcripts`);
      if (!res.ok) throw new Error(`Server ${res.status}`);
      const data = await res.json();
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
        const res = await fetch(`${SERVER_URL}/api/transcripts/${entry.hash}`);
        if (!res.ok) continue;
        const data = await res.json();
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
      const res = await fetch(`${SERVER_URL}/api/transcripts/${hash}`);
      if (!res.ok) throw new Error(`Server ${res.status}`);
      const data = await res.json();
      set("selectedDetail", data);

      // Parse filename for editing fields
      const parsed = parseFilenameClient(data.audio_filename);
      setEditRating(parsed?.rating || "_____");
      setEditTitle(parsed?.title || "");
      setEditTrimStart("00:00");
      setEditTrimEnd(data.duration_formatted || "");

      // Set nowPlaying (won't auto-play, just loads the player)
      onNowPlaying?.({
        url: `${SERVER_URL}/api/audio/${encodeURIComponent(data.audio_filename)}`,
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
      const res = await fetch(`${SERVER_URL}/api/transcribe`, {
        method: "POST",
        headers: targetFile ? { "Content-Type": "application/json" } : undefined,
        body: targetFile ? JSON.stringify({ filename: targetFile, force: true }) : undefined,
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let filesDone = 0;
      let filesTotal = 0;
      let currentStatus = "Starting transcription...";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop();
        for (const part of parts) {
          const line = part.replace(/^data: /, "");
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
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
                  const detailRes = await fetch(`${SERVER_URL}/api/transcripts/${selectedHash}`);
                  if (detailRes.ok) {
                    const fresh = await detailRes.json();
                    if (targetFile && fresh.transcript_filename) {
                      updatedTr = await onRetranscribeReset?.(fresh.transcript_filename, fresh.text || "", selectedHash);
                    }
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
          } catch {}
        }
      }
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
        const res = await fetch(`${SERVER_URL}/api/transcripts`);
        if (!res.ok) return;
        const data = await res.json();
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
        await fetch(`${SERVER_URL}/api/files/${currentHash}/rate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rating: editRating }),
        });
      }

      // Rename if changed
      if (editTitle.trim() && editTitle.trim() !== currentTitle) {
        await fetch(`${SERVER_URL}/api/files/${currentHash}/rename`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: editTitle.trim() }),
        });
      }

      // Trim if changed from defaults
      const origDur = selectedDetail.duration_formatted || "";
      if (editTrimStart !== "00:00" || (editTrimEnd && editTrimEnd !== origDur)) {
        const trimRes = await fetch(`${SERVER_URL}/api/files/${currentHash}/trim`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ start: editTrimStart, end: editTrimEnd }),
        });
        const trimData = await trimRes.json();
        if (trimData.hash) {
          currentHash = trimData.hash;
          didTrim = true;
        }
      }

      // Refresh file list
      const res = await fetch(`${SERVER_URL}/api/transcripts`);
      const freshFiles = res.ok ? await res.json() : files;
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
      await fetch(`${SERVER_URL}/api/files/${selectedHash}/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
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
        const res = await fetch(`${SERVER_URL}/api/transcripts/${entry.hash}`);
        if (!res.ok) throw new Error(`Failed to fetch ${entry.transcript_filename}`);
        const data = await res.json();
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

  if (loading) {
    return <div className="empty-state">Loading recordings...</div>;
  }

  return (
    <div className={`play-layout ${nowPlaying ? "has-docked-player" : ""}`}>
      {/* Left panel — file list */}
      <div className="play-list-pane">
        <div className="play-toolbar">
          {/* Search */}
          <div className="play-search-wrap">
            <input
              type="text"
              value={search}
              onChange={(e) => set("search", e.target.value)}
              placeholder="Search recordings by title or filename..."
              className="play-search-input"
            />
            {search && (
              <button
                onClick={() => set("search", "")}
                className="play-search-clear"
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>

          {/* Filters with live counts + Transcribe button */}
          <div className="play-filter-row">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => { set("filter", f.key); setFilterParam(f.key); }}
                className={`play-filter-btn ${filter === f.key ? "active" : ""}`}
              >
                <span>{f.label}</span>
                <span className="play-filter-count">{filterCounts[f.key] ?? 0}</span>
              </button>
            ))}
            <button
              disabled={transcribeRunning}
              onClick={startTranscribe}
              className="play-transcribe-btn"
            >
              {transcribeRunning ? "Transcribing..." : "Transcribe"}
            </button>
          </div>

          {/* Sort + Filtered Summary */}
          <div className="play-sort-row">
            <span>Sort:</span>
            {SORT_OPTIONS.map((s) => (
              <button
                key={s.key}
                onClick={() => {
                  if (s.key === "duration" && sortBy === "duration") {
                    setSortAsc((prev) => !prev);
                  } else {
                    setSortBy(s.key);
                    setSortAsc(false);
                  }
                }}
                className={`play-sort-btn ${sortBy === s.key ? "active" : ""}`}
              >
                {s.label} {sortBy === s.key && s.key === "duration" ? (sortAsc ? "\u25B2" : "\u25BC") : ""}
              </button>
            ))}
            <span className="play-summary-meta">
              {displayFiles.length} file{displayFiles.length !== 1 ? "s" : ""} · {totalFilteredDuration}
            </span>
          </div>
        </div>

        {/* Transcribe status */}
        {transcribeStatus !== null && (
          <div className="play-banner">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {transcribeRunning && (
                <span style={{ fontSize: 14, display: "inline-block" }}>🎤</span>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{
                  fontSize: 12.5, fontWeight: 600,
                  color: transcribeStatus.status?.startsWith("Error") ? "var(--danger)" : transcribeRunning ? "var(--success)" : "var(--text-secondary)",
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}>
                  {transcribeStatus.status}
                </div>
                {transcribeStatus.lines?.length > 0 && (
                  <div className="mono" style={{
                    fontSize: 11.5, color: "var(--text-muted)", marginTop: 2,
                    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                  }}>
                    {transcribeStatus.lines[0]}
                  </div>
                )}
              </div>
              {transcribeStatus.filesTotal > 0 && transcribeRunning && (
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {transcribeStatus.filesDone}/{transcribeStatus.filesTotal}
                </span>
              )}
              {!transcribeRunning && (
                <button
                  onClick={() => setTranscribeStatus(null)}
                  className="btn-sm"
                  style={{ padding: "2px 7px" }}
                >✕</button>
              )}
            </div>
            {transcribeRunning && transcribeStatus.progress && (
              <div className="mono" style={{
                marginTop: 6, fontSize: 11.5, color: "var(--text-muted)",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
              }}>
                {transcribeStatus.progress}
              </div>
            )}
          </div>
        )}

        {/* Sync bar */}
        {syncSummary && (
          <div className="play-banner sync">
            <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--info)" }}>{syncSummary}</span>
            <button
              onClick={handleApplySync}
              disabled={applying}
              className="btn-sm btn-green"
            >
              {applying ? "Applying..." : "Apply Sync"}
            </button>
          </div>
        )}

        {/* File list */}
        <div className="play-file-scroll">
          {displayFiles.map((f) => {
            const isSelected = f.hash === selectedHash;
            return (
              <div
                key={f.hash}
                onClick={() => selectFile(f.hash)}
                className={`play-file-row ${isSelected ? "selected" : ""}`}
              >
                {/* Rating badge */}
                <span style={{
                  ...RATING_FONT, fontSize: 11, padding: "2px 6px",
                  borderRadius: 4, flexShrink: 0, letterSpacing: 1,
                  background: ratingColor(f.rating || "_____").bg,
                  color: ratingColor(f.rating || "_____").fg,
                }}>
                  {f.rating || "_____"}
                </span>

                {/* Title */}
                <span className="play-file-title">
                  {f._parsed?.title || f.audio_filename}
                </span>

                {/* Bit count pill or Parse button */}
                {f.bitCount > 0 ? (
                  <span className="play-pill bits" title={`${f.bitCount} bits extracted`}>
                    {f.bitCount} bits
                  </span>
                ) : (() => {
                  if (!f.has_transcript || transcribingHashes.has(f.hash)) {
                    return <span className="play-pill transcribing">transcribing</span>;
                  }
                  const tr = transcripts.find((t) => t.name === f.transcript_filename || t.playHash === f.hash);
                  if (tr) return (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        parseAll([tr]);
                      }}
                      disabled={processing}
                      className="play-pill parse"
                    >
                      parse
                    </button>
                  );
                  return <span className="play-pill sync">sync</span>;
                })()}

                {/* Duration */}
                <span className="play-file-duration">
                  {f.duration_formatted}
                </span>
              </div>
            );
          })}
          {displayFiles.length === 0 && (
            <div className="empty-state">No recordings match this filter.</div>
          )}
        </div>
      </div>

      {/* Right panel — detail */}
      <div className="play-detail-pane">
        {!selectedDetail ? (
          <div className="empty-state" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
            Select a recording to listen, rate, trim, or inspect its transcript
          </div>
        ) : (
          <div className="play-detail-inner">
            {/* Header: title + duration */}
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <div className="play-detail-title">
                {parseFilenameClient(selectedDetail.audio_filename)?.title || selectedDetail.audio_filename}
              </div>
              <span className="mono" style={{ fontSize: 12.5, color: "var(--text-muted)", flexShrink: 0 }}>
                {selectedDetail.duration_formatted}
              </span>
            </div>

            {/* Rating slider */}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{
                ...RATING_FONT, fontSize: 15, fontWeight: 700, letterSpacing: 2,
                color: ratingColor(editRating).fg, background: ratingColor(editRating).bg,
                padding: "3px 8px", borderRadius: 4, flexShrink: 0,
              }}>
                {editRating}
              </span>
              <input
                type="range"
                min={0}
                max={RATING_SCALE.length - 1}
                value={RATING_SCALE.indexOf(editRating) >= 0 ? RATING_SCALE.indexOf(editRating) : 5}
                onChange={(e) => setEditRating(RATING_SCALE[parseInt(e.target.value)])}
                style={{ flex: 1, accentColor: "var(--accent)" }}
              />
            </div>

            {/* Title input */}
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Recording title"
              className="dark-input"
              style={{ width: "100%" }}
            />

            {/* Trim + Save/Delete */}
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="text"
                value={editTrimStart}
                onChange={(e) => setEditTrimStart(e.target.value)}
                placeholder="00:00"
                className="dark-input mono"
                style={{ width: 76, textAlign: "center" }}
              />
              <span style={{ color: "var(--text-muted)", fontSize: 12 }}>to</span>
              <input
                type="text"
                value={editTrimEnd}
                onChange={(e) => setEditTrimEnd(e.target.value)}
                placeholder={selectedDetail.duration_formatted || ""}
                className="dark-input mono"
                style={{ width: 76, textAlign: "center" }}
              />
              <div style={{ flex: 1 }} />
              <button
                onClick={handleSave}
                disabled={saving}
                className="btn btn-primary"
                style={{ padding: "7px 18px", fontSize: 12.5 }}
              >
                {saving ? "Saving..." : "Save"}
              </button>
              <button
                onClick={handleDelete}
                className="btn-sm btn-red"
                style={{ padding: "7px 12px" }}
              >
                Delete
              </button>
            </div>

            {/* Topix status & action */}
            {(() => {
              const bitCount = topics.filter((t) => t.sourceFile === selectedDetail.transcript_filename).length;
              const tr = transcripts.find((t) => t.name === selectedDetail.transcript_filename || t.playHash === selectedDetail.hash);
              if (bitCount > 0) {
                return (
                  <div
                    onClick={() => { if (tr && onGoToMix) onGoToMix(tr); }}
                    className="play-mix-banner"
                  >
                    <span>{bitCount} bits extracted</span>
                    <span>Open in Mix &rarr;</span>
                  </div>
                );
              } else if (selectedDetail.has_transcript !== false) {
                return (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
                    <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>Not parsed yet</span>
                    {tr && (
                      <button
                        onClick={() => parseAll([tr])}
                        disabled={processing}
                        className="play-pill parse"
                        style={{ padding: "4px 12px", fontSize: 12 }}
                      >
                        Parse with {selectedModel}
                      </button>
                    )}
                  </div>
                );
              }
              return null;
            })()}

            {/* Laugh Detection / LPM Heatmap & Timed Breakdown */}
            {selectedDetail.has_audio && (
              <div style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                flexShrink: 0,
              }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                      Laughs &amp; Timing
                    </span>
                    {timelineData && (
                      <span
                        className="pill"
                        style={{
                          fontSize: 10,
                          background: timelineData.exactTiming ? "var(--success-soft)" : "var(--bg-elevated)",
                          color: timelineData.exactTiming ? "var(--success)" : "var(--text-muted)",
                        }}
                        title={timelineData.exactTiming ? "Exact Whisper line-level timestamps" : "Estimated from character offsets — click Timed Transcribe for exact line timing"}
                      >
                        {timelineData.exactTiming ? "Exact Timing" : "Est. Timing"}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      onClick={() => setAutoScroll((v) => !v)}
                      className="btn-sm"
                      style={{
                        padding: "2px 7px",
                        fontSize: 10,
                        color: autoScroll ? "var(--teal)" : "var(--text-muted)",
                        borderColor: autoScroll ? "var(--teal)" : "var(--border-subtle)",
                      }}
                      title="Automatically scroll transcript and highlight the active bit while audio plays"
                    >
                      {autoScroll ? "Auto-scroll ON" : "Auto-scroll OFF"}
                    </button>
                    <button
                      onClick={() => startTranscribe(selectedDetail.audio_filename)}
                      disabled={transcribeRunning}
                      className="btn-sm"
                      style={{ padding: "2px 8px", fontSize: 10, color: "var(--info)", borderColor: "var(--info)" }}
                      title="Transcribe with faster-whisper for exact per-line timestamps + YAMNet laughs (clears existing bits/touchstones for this set)"
                    >
                      {transcribeRunning ? "Transcribing..." : timelineData?.exactTiming ? "Re-transcribe" : "Timed Transcribe"}
                    </button>
                    {laughData ? (
                      <>
                        <span className="pill" style={{ background: "var(--success-soft)", color: "var(--success)", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                          {laughData.lpm} LPM
                        </span>
                        <span style={{ fontSize: 11, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                          {laughData.laughCount} hits · {laughData.laughDensityPct}%
                        </span>
                        <button
                          onClick={() => handleAnalyzeLaughs(true)}
                          disabled={analyzingLaughs}
                          className="btn-sm"
                          style={{ padding: "2px 7px", fontSize: 10 }}
                          title="Re-run YAMNet laugh analysis"
                        >
                          {analyzingLaughs ? "..." : "↻"}
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => handleAnalyzeLaughs(false)}
                        disabled={analyzingLaughs}
                        className="btn-sm"
                        style={{ padding: "3px 10px", fontSize: 11, color: "var(--teal)", borderColor: "var(--teal)" }}
                      >
                        {analyzingLaughs ? "Analyzing audio..." : "Analyze Laughs"}
                      </button>
                    )}
                  </div>
                </div>
                {laughData?.timelineBins && (
                  <div
                    style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 28 }}
                    title="Click any bar to jump audio to that moment"
                  >
                    {laughData.timelineBins.map((val, idx) => {
                      const pct = Math.max(8, Math.round(val * 100));
                      const hot = val >= 0.55;
                      const binSec = ((idx + 0.5) / laughData.timelineBins.length) * (selectedDetail.duration_seconds || laughData.durationSec || 0);
                      return (
                        <div
                          key={idx}
                          onClick={() => seekAudioTo(binSec)}
                          title={`${fmtTime(binSec)} · laugh intensity ${Math.round(val * 100)}%`}
                          style={{
                            flex: 1,
                            height: `${pct}%`,
                            borderRadius: 2,
                            background: hot ? "var(--success)" : val >= 0.30 ? "var(--warning)" : "var(--border-strong)",
                            opacity: hot ? 0.95 : 0.65,
                            cursor: "pointer",
                            transition: "height 0.2s",
                          }}
                        />
                      );
                    })}
                  </div>
                )}
                {/* Per-bit stage timing & laugh breakdown — chronological & expandable */}
                {timelineData?.bits?.length > 0 && (
                  <div ref={bitsBoxRef} style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto", paddingTop: 4, borderTop: "1px solid var(--border-subtle)" }}>
                    {timelineData.bits.map((b, idx) => {
                      const fullBit = topics.find((t) => t.id === b.id);
                      const isExpanded = expandedBitId === b.id;
                      const isPlayingHere = playingBitId === b.id;
                      const isActive = isPlayingHere || activeBitId === b.id;
                      return (
                        <div
                          key={b.id}
                          data-top-bit={b.id}
                          style={{
                            borderRadius: 6,
                            background: isPlayingHere ? "var(--teal-soft)" : isActive ? "var(--bg-elevated)" : "var(--bg-surface)",
                            border: `1px solid ${isPlayingHere ? "var(--teal)" : isActive ? "var(--accent)" : "var(--border-subtle)"}`,
                            overflow: "hidden",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 11.5 }}>
                            <button
                              onClick={() => setExpandedBitId(isExpanded ? null : b.id)}
                              style={{
                                background: "none", border: "none", color: "var(--text-muted)",
                                cursor: "pointer", padding: "0 2px", fontSize: 11, flexShrink: 0,
                              }}
                              title={isExpanded ? "Collapse bit" : "Expand bit text"}
                            >
                              {isExpanded ? "▾" : "▸"}
                            </button>
                            <div
                              onClick={() => jumpToBit(b)}
                              style={{ display: "flex", alignItems: "center", gap: 7, flex: 1, minWidth: 0, cursor: "pointer" }}
                              title={`Scroll transcript & jump audio to ${fmtTime(b.startSec)}`}
                            >
                              <span className="mono" style={{ fontSize: 10, color: isPlayingHere ? "var(--teal)" : "var(--text-muted)", width: 16, textAlign: "right", flexShrink: 0, fontWeight: isPlayingHere ? 700 : 400 }}>
                                {isPlayingHere ? "▶" : `${idx + 1}.`}
                              </span>
                              <span className="mono" style={{ fontSize: 10.5, color: "var(--teal)", flexShrink: 0 }}>{fmtTime(b.startSec)}</span>
                              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600, color: "var(--text-primary)" }}>{b.title}</span>
                              <span className="mono" style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>{Math.round(b.durationSec)}s</span>
                              {b.laughCount > 0 && (
                                <span className="mono" style={{ fontSize: 10, color: "var(--success)", fontWeight: 700, flexShrink: 0 }}>
                                  {b.laughCount} · {b.lpm} LPM
                                </span>
                              )}
                            </div>
                          </div>
                          {isExpanded && fullBit && (
                            <div style={{ padding: "8px 10px 10px 28px", borderTop: "1px solid var(--border-subtle)", background: "var(--bg-input)", fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                              {fullBit.summary && (
                                <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6, fontStyle: "italic" }}>{fullBit.summary}</div>
                              )}
                              <div style={{ whiteSpace: "pre-wrap", maxHeight: 140, overflowY: "auto" }}>{fullBit.fullText}</div>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
                                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                                  {(fullBit.tags || []).slice(0, 6).map((tag) => (
                                    <span key={tag} className="pill" style={{ fontSize: 10, background: "var(--bg-elevated)", color: "var(--text-muted)" }}>#{tag}</span>
                                  ))}
                                </div>
                                <button
                                  onClick={() => jumpToBit(b)}
                                  className="btn-sm"
                                  style={{ padding: "2px 8px", fontSize: 10, color: "var(--teal)", borderColor: "var(--teal)", flexShrink: 0 }}
                                >
                                  Scroll &amp; Play {fmtTime(b.startSec)}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Transcript text — interactive timed lines with laugh volume meters */}
            {timelineData?.lines?.length > 0 ? (
              <div ref={transcriptBoxRef} className="play-transcript-box" style={{ display: "flex", flexDirection: "column", gap: 3, whiteSpace: "normal" }}>
                {(() => {
                  const bitById = new Map((timelineData.bits || []).map((b) => [b.id, b]));
                  let prevBitId = null;
                  return timelineData.lines.map((line) => {
                    const showBitHeader = line.bitId && line.bitId !== prevBitId;
                    prevBitId = line.bitId;
                    const bitMeta = line.bitId ? bitById.get(line.bitId) : null;
                    const isLinePlaying = playingLineIdx === line.idx;
                    const isBitActive = line.bitId && (line.bitId === playingBitId || line.bitId === activeBitId);
                    const laughPct = Math.min(100, Math.round((line.laughIntensity || 0) * 180));
                    return (
                      <div key={line.idx} data-line-idx={line.idx} data-line-sec={line.startSec}>
                        {showBitHeader && bitMeta && (
                          <div
                            data-bit-anchor={bitMeta.id}
                            onClick={() => jumpToBit(bitMeta)}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              marginTop: 8,
                              marginBottom: 4,
                              padding: "5px 8px",
                              borderRadius: 6,
                              background: isBitActive ? "var(--accent-soft)" : "var(--bg-elevated)",
                              borderLeft: `3px solid ${isBitActive ? "var(--teal)" : "var(--accent)"}`,
                              cursor: "pointer",
                              fontSize: 11,
                            }}
                          >
                            <span style={{ fontWeight: 700, color: "var(--text-primary)" }}>{bitMeta.title}</span>
                            <span className="mono" style={{ color: "var(--text-muted)", fontSize: 10 }}>
                              {fmtTime(bitMeta.startSec)}–{fmtTime(bitMeta.endSec)} ({Math.round(bitMeta.durationSec)}s)
                              {bitMeta.laughCount > 0 && (
                                <span style={{ color: "var(--success)", marginLeft: 8, fontWeight: 700 }}>
                                  {bitMeta.laughCount} laughs · {bitMeta.lpm} LPM
                                </span>
                              )}
                            </span>
                          </div>
                        )}
                        <div
                          onClick={() => seekAudioTo(line.startSec)}
                          style={{
                            display: "flex",
                            alignItems: "baseline",
                            gap: 8,
                            padding: "3px 6px",
                            borderRadius: 4,
                            cursor: "pointer",
                            borderLeft: isLinePlaying ? "3px solid var(--teal)" : "3px solid transparent",
                            background: isLinePlaying ? "var(--teal-soft)" : line.laughHit ? "var(--success-soft)" : isBitActive ? "var(--bg-elevated)" : "transparent",
                          }}
                          title={`Jump to ${fmtTime(line.startSec)}${line.laughHit ? ` · laugh intensity ${Math.round(line.laughIntensity * 100)}%` : ""}`}
                        >
                          <span className="mono" style={{ fontSize: 10, color: "var(--teal)", flexShrink: 0, width: 34 }}>
                            {fmtTime(line.startSec)}
                          </span>
                          <span style={{ flex: 1, color: "var(--text-primary)", fontSize: 12.5, lineHeight: 1.5 }}>
                            {line.text}
                          </span>
                          {line.laughHit && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                flexShrink: 0,
                                fontSize: 10,
                                color: "var(--success)",
                                fontWeight: 700,
                              }}
                            >
                              <span
                                style={{
                                  display: "inline-block",
                                  width: Math.max(12, Math.round(laughPct * 0.42)),
                                  height: 6,
                                  borderRadius: 3,
                                  background: "var(--success)",
                                }}
                              />
                              <span className="mono">{Math.round(line.laughIntensity * 100)}%</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            ) : selectedDetail.text ? (
              <div className="play-transcript-box">
                {selectedDetail.text}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

// --- Helpers ---


import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useHashParam } from "../../shared/useHashParam";
import { embedText } from "../../engine/embeddings";
import { searchTouchstones } from "../../shared/touchstoneSearch";

export function useNotesTab({
  notes, touchstones, topics, embeddingStore, embeddingModel,
  onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote,
  onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote,
  initialNoteNav, onConsumeNoteNav, onGoToTouchstone,
}) {
  const [search, setSearch] = useHashParam("ns", "");
  const [genFilter, setGenFilter] = useHashParam("ng", "all");
  const [sourceFilter, setSourceFilter] = useHashParam("nso", "all");
  const [tagFilter, setTagFilter] = useHashParam("ntg", "all");
  const [categoryFilter, setCategoryFilter] = useHashParam("nc", "all");
  const [heartFilter, setHeartFilter] = useHashParam("nh", false);
  const [noHeartFilter, setNoHeartFilter] = useHashParam("nxh", false);
  const [noCategoryFilter, setNoCategoryFilter] = useHashParam("nxc", false);
  const [journalSortDir, setJournalSortDir] = useHashParam("njd", "desc");
  const [page, setPage] = useHashParam("np", 0);
  const [expanded, setExpanded] = useState(null);
  const [status, setStatus] = useState("");
  const [importing, setImporting] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [rearranging, setRearranging] = useState(false);
  const [listMeta, setListMeta] = useState({});
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editText, setEditText] = useState("");
  const [renamingList, setRenamingList] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [matchingNoteId, setMatchingNoteId] = useState(null);
  const [matchSearch, setMatchSearch] = useState("");
  const [showImportBox, setShowImportBox] = useState(false);
  const [dragFromIdx, setDragFromIdx] = useState(null);
  const [dropGapIdx, setDropGapIdx] = useState(null);
  const [settling, setSettling] = useState(false);
  const [listCategoryFilter, setListCategoryFilter] = useHashParam("nlc", "all");
  const cardRefsMap = useRef({}); // noteId -> DOM element
  const prevRectsRef = useRef({}); // noteId -> DOMRect snapshot before reorder
  const renameInputRef = useRef(null);
  const editTextareaRef = useRef(null);

  const PAGE_SIZE = 100;

  useEffect(() => {
    if (onLoadListMeta) onLoadListMeta().then(m => setListMeta(m || {}));
  }, [onLoadListMeta]);

  // Handle cross-tab navigation to a note's list
  useEffect(() => {
    if (!initialNoteNav) return;
    setSourceFilter(initialNoteNav.source || "all");
    setTagFilter(initialNoteNav.tag || "all");
    setPage(0);
    onConsumeNoteNav?.();
  }, [initialNoteNav]);

  // All touchstones flattened for matching
  const allTouchstones = useMemo(() => {
    if (!touchstones) return [];
    return [
      ...(touchstones.confirmed || []).map(t => ({ ...t, _cat: "confirmed" })),
      ...(touchstones.possible || []).map(t => ({ ...t, _cat: "possible" })),
    ];
  }, [touchstones]);

  // Map of noteId -> touchstone for matched notes
  const noteMatchMap = useMemo(() => {
    const map = {};
    for (const n of notes) {
      if (n.matchedTouchstoneId) {
        const ts = allTouchstones.find(t => t.id === n.matchedTouchstoneId);
        if (ts) map[n.id] = ts;
      }
    }
    return map;
  }, [notes, allTouchstones]);

  const counts = useMemo(() => {
    const c = { clickup: 0, keep: 0, journal: 0, g1: 0, g2: 0 };
    for (const n of notes) {
      if (n.source === "clickup") c.clickup++;
      else if (n.source === "keep") c.keep++;
      else if (n.source === "journal") c.journal++;
      if (n.generation === "g1") c.g1++;
      else if (n.generation === "g2") c.g2++;
    }
    return c;
  }, [notes]);

  const tagList = useMemo(() => {
    const map = {};
    for (const n of notes) {
      for (const t of (n.tags || [])) {
        map[t] = (map[t] || 0) + 1;
      }
      if (!n.tags || n.tags.length === 0) {
        map["(unlisted)"] = (map["(unlisted)"] || 0) + 1;
      }
    }
    return Object.entries(map).sort((a, b) => {
      const aMisc = listMeta[a[0]]?.category === "misc" ? 1 : 0;
      const bMisc = listMeta[b[0]]?.category === "misc" ? 1 : 0;
      if (aMisc !== bMisc) return aMisc - bMisc;
      return a[0].localeCompare(b[0]);
    });
  }, [notes, listMeta]);

  // Flat list of all unique tag names for autosuggest
  const allTagNames = useMemo(() => tagList.map(([t]) => t).filter(t => t !== "(unlisted)"), [tagList]);

  // Resolve effective category for a note:
  // - clickup notes: inherit from their list's category in listMeta
  // - keep/journal notes: use their own noteCategory field
  const getNoteCategory = useCallback((note) => {
    let cat = note.noteCategory;
    if (!cat && note.source === "clickup") {
      for (const t of (note.tags || [])) {
        if (listMeta[t]?.category) { cat = listMeta[t].category; break; }
      }
    }
    // Normalize legacy "setlist" → "set"
    if (cat === "setlist") cat = "set";
    return cat || null;
  }, [listMeta]);

  const filtered = useMemo(() => {
    let result = notes;
    if (genFilter !== "all") result = result.filter(n => n.generation === genFilter);
    if (sourceFilter !== "all") result = result.filter(n => n.source === sourceFilter);
    if (tagFilter !== "all") {
      if (tagFilter === "(unlisted)") {
        result = result.filter(n => !n.tags || n.tags.length === 0);
      } else {
        result = result.filter(n => (n.tags || []).includes(tagFilter));
      }
    }
    if (categoryFilter !== "all") {
      result = result.filter(n => getNoteCategory(n) === categoryFilter);
    }
    if (heartFilter) {
      result = result.filter(n => n.hearted);
    }
    if (noHeartFilter) {
      result = result.filter(n => !n.hearted);
    }
    if (noCategoryFilter) {
      result = result.filter(n => !getNoteCategory(n));
    }
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(n =>
        n.text.toLowerCase().includes(q) ||
        n.title.toLowerCase().includes(q) ||
        (n.tags || []).some(t => t.toLowerCase().includes(q))
      );
    }
    // Journal-only view: sort by date; otherwise sort by sortOrder
    const isJournalOnly = sourceFilter === "journal";
    if (isJournalOnly) {
      result = [...result].sort((a, b) => {
        if (!a.date && !b.date) return 0;
        if (!a.date) return 1;
        if (!b.date) return -1;
        return journalSortDir === "desc" ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
      });
    } else {
      result = [...result].sort((a, b) => {
        const oa = a.sortOrder ?? Infinity;
        const ob = b.sortOrder ?? Infinity;
        if (oa !== ob) return oa - ob;
        if (!a.date && !b.date) return 0;
        if (!a.date) return 1;
        if (!b.date) return -1;
        return a.date.localeCompare(b.date);
      });
    }
    return result;
  }, [notes, genFilter, sourceFilter, tagFilter, categoryFilter, heartFilter, noHeartFilter, noCategoryFilter, search, getNoteCategory, journalSortDir]);

  // Count matched notes in current filtered view
  const matchedCount = useMemo(() => {
    return filtered.filter(n => n.matchedTouchstoneId && noteMatchMap[n.id]).length;
  }, [filtered, noteMatchMap]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => {
    if (page >= pageCount) setPage(Math.max(0, pageCount - 1));
  }, [pageCount, page]);

  const pageNotes = rearranging ? filtered : filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // FLIP animation: after reorder renders, animate cards from old position to new
  useEffect(() => {
    if (!settling) return;
    const prev = prevRectsRef.current;
    if (!Object.keys(prev).length) { setSettling(false); return; }

    const animations = [];
    for (const [id, el] of Object.entries(cardRefsMap.current)) {
      if (!el || !prev[id]) continue;
      const newRect = el.getBoundingClientRect();
      const deltaY = prev[id].top - newRect.top;
      if (Math.abs(deltaY) < 1) continue;
      // Invert: place element at old position
      el.style.transform = `translateY(${deltaY}px)`;
      el.style.transition = "none";
      // Play: animate to new position
      requestAnimationFrame(() => {
        el.style.transition = "transform 0.2s ease";
        el.style.transform = "";
        animations.push(el);
      });
    }
    prevRectsRef.current = {};
    const cleanup = setTimeout(() => {
      for (const el of animations) {
        el.style.transition = "";
        el.style.transform = "";
      }
      setSettling(false);
    }, 250);
    return () => clearTimeout(cleanup);
  }, [settling, pageNotes]);

  const doImport = async (type, fn) => {
    setImporting(type);
    setStatus(`Importing ${type}...`);
    try {
      const result = await fn();
      if (type === "journal") {
        setStatus(`Journals: ${result.added} added, ${result.updated} updated (${result.total} total)`);
      } else {
        setStatus(`${type}: ${result.imported} new notes imported (${result.total} total in source)`);
      }
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    }
    setImporting(null);
  };

  const handleRemove = async (e, noteId) => {
    e.stopPropagation();
    await onRemoveNote(noteId);
  };

  // Drag and drop — gap-based indicator
  const handleDragStart = useCallback((e, idx) => {
    setDragFromIdx(idx);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(idx));
  }, []);

  const handleCardDragOver = useCallback((e, idx) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // Determine if cursor is in top or bottom half of the card
    const rect = e.currentTarget.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const gapIdx = e.clientY < midY ? idx : idx + 1;
    setDropGapIdx(gapIdx);
  }, []);

  const handleDragEnd = useCallback(() => {
    setDragFromIdx(null);
    setDropGapIdx(null);
  }, []);

  const handleContainerDrop = useCallback(async (e) => {
    e.preventDefault();
    const fromIdx = dragFromIdx;
    let toGap = dropGapIdx;
    setDragFromIdx(null);
    setDropGapIdx(null);
    if (fromIdx === null || toGap === null) return;
    if (toGap === fromIdx || toGap === fromIdx + 1) return;

    // FLIP step 1: snapshot current positions (First)
    const rects = {};
    for (const [id, el] of Object.entries(cardRefsMap.current)) {
      if (el) rects[id] = el.getBoundingClientRect();
    }
    prevRectsRef.current = rects;
    setSettling(true);

    const reordered = [...filtered];
    const [moved] = reordered.splice(fromIdx, 1);
    const insertIdx = toGap > fromIdx ? toGap - 1 : toGap;
    reordered.splice(insertIdx, 0, moved);
    await onUpdateSortOrders(reordered.map(n => n.id));

    // FLIP steps 2-4 happen in useEffect after render
  }, [filtered, onUpdateSortOrders, dragFromIdx, dropGapIdx]);

  const handleStartRearrange = useCallback(() => {
    const needsInit = filtered.some(n => n.sortOrder == null);
    if (needsInit) onUpdateSortOrders(filtered.map(n => n.id));
    setRearranging(true);
    setPage(0);
  }, [filtered, onUpdateSortOrders]);

  // List category
  const currentListCategory = tagFilter !== "all" && tagFilter !== "(unlisted)" ? ((listMeta[tagFilter]?.category === "setlist" ? "set" : listMeta[tagFilter]?.category) || null) : null;

  const handleSetListCategory = async (category) => {
    if (!tagFilter || tagFilter === "all" || tagFilter === "(unlisted)") return;
    const newCat = currentListCategory === category ? null : category;
    const updated = await onUpdateListMeta(tagFilter, { category: newCat });
    setListMeta(updated);
  };

  // List rename
  const startRename = () => {
    setRenameValue(tagFilter);
    setRenamingList(true);
    setTimeout(() => renameInputRef.current?.select(), 0);
  };

  const commitRename = async () => {
    const newName = renameValue.trim();
    if (!newName || newName === tagFilter) { setRenamingList(false); return; }
    const updatedMeta = await onRenameListTag(tagFilter, newName);
    setListMeta(updatedMeta);
    setTagFilter(newName);
    setRenamingList(false);
  };

  // Note editing
  const startEdit = (e, note) => {
    e.stopPropagation();
    setEditingNoteId(note.id);
    setEditText(note.text);
    setExpanded(note.id);
    setTimeout(() => editTextareaRef.current?.focus(), 0);
  };

  const saveEdit = async (e) => {
    e.stopPropagation();
    if (editingNoteId) {
      await onUpdateNote(editingNoteId, { text: editText });
      setEditingNoteId(null);
    }
  };

  const cancelEdit = (e) => {
    e.stopPropagation();
    setEditingNoteId(null);
  };

  // Generation toggle
  const toggleGeneration = async (e, note) => {
    e.stopPropagation();
    await onUpdateNote(note.id, { generation: note.generation === "g1" ? "g2" : "g1" });
  };

  // Note category — works for all note types
  const [catPickerNoteId, setCatPickerNoteId] = useState(null);

  const setNoteCategory = async (e, noteId, cat) => {
    e.stopPropagation();
    const note = notes.find(n => n.id === noteId);
    const newCat = note?.noteCategory === cat ? null : cat;
    await onUpdateNote(noteId, { noteCategory: newCat });
    setCatPickerNoteId(null);
  };

  const handleCategoryBadgeClick = (e, note) => {
    e.stopPropagation();
    if (note.noteCategory) {
      // Has individual override — clear it to fall back to list category (or none)
      onUpdateNote(note.id, { noteCategory: null });
      setCatPickerNoteId(null);
    } else {
      // Auto-applied from list — open picker to override
      setCatPickerNoteId(catPickerNoteId === note.id ? null : note.id);
    }
  };

  // List picker
  const [listPickerNoteId, setListPickerNoteId] = useState(null);
  const [listPickerValue, setListPickerValue] = useState("");
  const listInputRef = useRef(null);

  const openListPicker = (e, noteId) => {
    e.stopPropagation();
    if (listPickerNoteId === noteId) { setListPickerNoteId(null); return; }
    setListPickerNoteId(noteId);
    setListPickerValue("");
    setTimeout(() => listInputRef.current?.focus(), 0);
  };

  const assignList = async (e, noteId, tagName) => {
    e.stopPropagation();
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const newTags = [tagName];
    await onUpdateNote(noteId, { tags: newTags });
    setListPickerNoteId(null);
  };

  const removeFromList = async (e, noteId, tagName) => {
    e.stopPropagation();
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const newTags = (note.tags || []).filter(t => t !== tagName);
    await onUpdateNote(noteId, { tags: newTags });
  };

  const listSuggestions = useMemo(() => {
    if (!listPickerValue) return allTagNames.slice(0, 15);
    const q = listPickerValue.toLowerCase();
    return allTagNames.filter(t => t.toLowerCase().includes(q)).slice(0, 15);
  }, [allTagNames, listPickerValue]);

  // Promote note to bit + touchstone
  const [promotingNoteId, setPromotingNoteId] = useState(null);
  const [promoteName, setPromoteName] = useState("");
  const promoteInputRef = useRef(null);

  const openPromote = (e, note) => {
    e.stopPropagation();
    if (promotingNoteId === note.id) { setPromotingNoteId(null); return; }
    setPromotingNoteId(note.id);
    setPromoteName(note.title || note.text.slice(0, 60));
    setTimeout(() => promoteInputRef.current?.select(), 0);
  };

  const confirmPromote = async (e) => {
    e.stopPropagation();
    if (!promotingNoteId || !promoteName.trim()) return;
    await onPromoteNote(promotingNoteId, promoteName.trim());
    setPromotingNoteId(null);
  };

  // Touchstone matching
  const startMatching = (e, noteId) => {
    e.stopPropagation();
    setMatchingNoteId(matchingNoteId === noteId ? null : noteId);
    setMatchSearch("");
  };

  const assignTouchstone = async (e, noteId, tsId) => {
    e.stopPropagation();
    await onUpdateNote(noteId, { matchedTouchstoneId: tsId });
    setMatchingNoteId(null);
  };

  const unlinkTouchstone = async (e, noteId) => {
    e.stopPropagation();
    await onUpdateNote(noteId, { matchedTouchstoneId: null });
  };

  const filteredTouchstones = useMemo(() => {
    return searchTouchstones(allTouchstones.filter(t => t.category !== "rejected"), matchSearch).slice(0, 20);
  }, [allTouchstones, matchSearch]);

  // Embedding-based touchstone suggestions
  const [suggestingNoteId, setSuggestingNoteId] = useState(null);
  const [suggestions, setSuggestions] = useState([]); // [{touchstone, score}]
  const [suggestStatus, setSuggestStatus] = useState("");
  const [bulkSuggesting, setBulkSuggesting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(null);

  // Build bitId → touchstone lookup
  const bitToTouchstone = useMemo(() => {
    const map = {};
    for (const ts of allTouchstones) {
      for (const id of (ts.bitIds || [])) {
        map[id] = ts;
      }
    }
    return map;
  }, [allTouchstones]);

  const suggestMatches = useCallback(async (e, noteId) => {
    e?.stopPropagation();
    if (!embeddingStore || !topics?.length) {
      setSuggestStatus("No embeddings available — run a hunt first to embed bits.");
      return;
    }
    setSuggestingNoteId(noteId);
    setSuggestions([]);
    setSuggestStatus("Embedding note...");
    try {
      const note = notes.find(n => n.id === noteId);
      if (!note) return;
      const vec = await embedText(note.text, embeddingModel || "qwen3-embedding:0.6b");
      setSuggestStatus("Finding nearest bits...");
      const nearest = embeddingStore.findNearestByVector(vec, 20, new Set());

      // Map bits → touchstones, keep best score per touchstone
      const tsScores = new Map();
      for (const { bitId, score } of nearest) {
        const ts = bitToTouchstone[bitId];
        if (!ts) continue;
        const existing = tsScores.get(ts.id);
        if (!existing || score > existing.score) {
          tsScores.set(ts.id, { touchstone: ts, score });
        }
      }

      const ranked = [...tsScores.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);
      setSuggestions(ranked);
      setSuggestStatus(ranked.length ? `${ranked.length} suggestions` : "No close matches found.");
    } catch (err) {
      setSuggestStatus(`Error: ${err.message}`);
    }
  }, [notes, embeddingStore, embeddingModel, topics, bitToTouchstone]);

  const suggestMatchesBulk = useCallback(async () => {
    if (!embeddingStore || !topics?.length || bulkSuggesting) return;
    setBulkSuggesting(true);
    const unmatched = filtered.filter(n => !n.matchedTouchstoneId);
    let matched = 0;
    for (let i = 0; i < unmatched.length; i++) {
      const note = unmatched[i];
      setBulkProgress({ done: i, total: unmatched.length, matched });
      try {
        const vec = await embedText(note.text, embeddingModel || "qwen3-embedding:0.6b");
        const nearest = embeddingStore.findNearestByVector(vec, 10, new Set());
        let bestTs = null, bestScore = 0;
        for (const { bitId, score } of nearest) {
          const ts = bitToTouchstone[bitId];
          if (ts && score > bestScore) { bestTs = ts; bestScore = score; }
        }
        if (bestTs && bestScore >= 0.65) {
          await onUpdateNote(note.id, { matchedTouchstoneId: bestTs.id, matchScore: Math.round(bestScore * 100) });
          matched++;
        }
      } catch (err) {
        console.warn(`[NoteSuggest] Failed for note ${note.id}:`, err.message);
      }
    }
    setBulkProgress({ done: unmatched.length, total: unmatched.length, matched });
    setBulkSuggesting(false);
  }, [embeddingStore, embeddingModel, topics, bitToTouchstone, filtered, onUpdateNote, bulkSuggesting]);

  const showSidebar = tagList.length > 0;

  return {
    allTagNames,
    assignList,
    assignTouchstone,
    bulkProgress,
    bulkSuggesting,
    cancelEdit,
    cardRefsMap,
    catPickerNoteId,
    categoryFilter,
    commitRename,
    confirmClear,
    confirmPromote,
    counts,
    currentListCategory,
    doImport,
    dragFromIdx,
    dropGapIdx,
    editText,
    editTextareaRef,
    editingNoteId,
    expanded,
    filtered,
    filteredTouchstones,
    genFilter,
    getNoteCategory,
    handleCardDragOver,
    handleCategoryBadgeClick,
    handleContainerDrop,
    handleDragEnd,
    handleDragStart,
    handleRemove,
    handleSetListCategory,
    handleStartRearrange,
    heartFilter,
    importing,
    journalSortDir,
    listCategoryFilter,
    listInputRef,
    listMeta,
    listPickerNoteId,
    listPickerValue,
    listSuggestions,
    matchSearch,
    matchedCount,
    matchingNoteId,
    noCategoryFilter,
    noHeartFilter,
    noteMatchMap,
    openListPicker,
    openPromote,
    page,
    pageCount,
    pageNotes,
    promoteInputRef,
    promoteName,
    promotingNoteId,
    rearranging,
    removeFromList,
    renameInputRef,
    renameValue,
    renamingList,
    saveEdit,
    search,
    setCatPickerNoteId,
    setCategoryFilter,
    setConfirmClear,
    setEditText,
    setExpanded,
    setGenFilter,
    setHeartFilter,
    setImporting,
    setJournalSortDir,
    setListCategoryFilter,
    setListPickerNoteId,
    setListPickerValue,
    setMatchSearch,
    setMatchingNoteId,
    setNoCategoryFilter,
    setNoHeartFilter,
    setNoteCategory,
    setPage,
    setPromoteName,
    setPromotingNoteId,
    setRearranging,
    setRenameValue,
    setRenamingList,
    setSearch,
    setShowImportBox,
    setSourceFilter,
    setStatus,
    setSuggestingNoteId,
    setTagFilter,
    showImportBox,
    showSidebar,
    sourceFilter,
    startEdit,
    startMatching,
    startRename,
    status,
    suggestMatches,
    suggestMatchesBulk,
    suggestStatus,
    suggestingNoteId,
    suggestions,
    tagFilter,
    tagList,
    toggleGeneration,
    unlinkTouchstone,
  };
}

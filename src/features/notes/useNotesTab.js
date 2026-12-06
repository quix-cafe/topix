import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useHashParam, useHashParamSet } from "../../shared/useHashParam";
import { embedText } from "../../engine/embeddings";
import { classifyNoteGenres, classifyNoteKinds, getGenres, matchNotes, watchJob } from "../../api/jobs";
import { KIND_RANK } from "./noteKinds";
import { loadProviderPref, providerBody, saveProviderPref } from "../../shared/llmProviders";
import { searchTouchstones } from "../../shared/touchstoneSearch";
import { requestVaultSync } from "../../app/useVaultLiveSync";

export function useNotesTab({
  notes, touchstones, topics, embeddingStore, embeddingModel,
  onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote,
  onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote,
  initialNoteNav, onConsumeNoteNav, onGoToTouchstone,
}) {
  const [search, setSearch] = useHashParam("ns", "");
  // Filters: each section of the filter panel is a set of picked values; how they combine is
  // the filter mode (below).
  const [sourceSet, setSourceSet] = useHashParamSet("nsrc");     // clickup | keep | journal
  const [listSetRaw, setListSetRaw] = useHashParamSet("nls");    // list names (URI-encoded) | (unlisted)
  const [purposeSet, setPurposeSet] = useHashParamSet("npu");    // set | category | project | prompts | misc | _none
  const [statusSet, setStatusSet] = useHashParamSet("nst");      // hearted | notHearted | linked | unlinked
  const [kindSet, setKindSet] = useHashParamSet("nkd");          // a kind | unsorted
  const [genreSet, setGenreSet] = useHashParamSet("ngs");        // category id | genre id | _none
  const listSet = useMemo(() => new Set([...listSetRaw].map((x) => { try { return decodeURIComponent(x); } catch { return x; } })), [listSetRaw]);
  const setListSet = useCallback((next) => setListSetRaw(new Set([...next].map(encodeURIComponent))), [setListSetRaw]);
  /** Toggle one value in a filter set. */
  const toggleIn = (setter, cur, v) => { const n = new Set(cur); if (n.has(v)) n.delete(v); else n.add(v); setter(n); };
  // Single-value views of the sets, for the parts that work on one list / one source
  const tagFilter = listSet.size === 1 ? [...listSet][0] : "all";
  const setTagFilter = useCallback((v) => setListSet(v && v !== "all" ? new Set([v]) : new Set()), [setListSet]);
  const sourceFilter = sourceSet.size === 1 ? [...sourceSet][0] : "all";
  const setSourceFilter = useCallback((v) => setSourceSet(v && v !== "all" ? new Set([v]) : new Set()), [setSourceSet]);
  const genFilter = "all";
  const [journalSortDir, setJournalSortDir] = useHashParam("njd", "desc");
  // Note kinds & genres
  const [sortBy, setSortBy] = useHashParam("nsort", "recent");       // recent | kind | length | genre | unsure
  const [aiProvider, setAiProviderRaw] = useState(() => loadProviderPref("topix.noteAiProvider"));
  const setAiProvider = (v) => { setAiProviderRaw(v); saveProviderPref("topix.noteAiProvider", v); };
  const [aiRunning, setAiRunning] = useState(null);
  const [aiResult, setAiResult] = useState(null);
  const [genreCatalog, setGenreCatalog] = useState(null);
  // Infinite scroll: how many chunks of PAGE_SIZE are shown (0 = the first); filters reset it
  const [page, setPage] = useState(0);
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
  const cardRefsMap = useRef({}); // noteId -> DOM element
  const prevRectsRef = useRef({}); // noteId -> DOMRect snapshot before reorder
  const renameInputRef = useRef(null);
  const editTextareaRef = useRef(null);

  const PAGE_SIZE = 100;

  useEffect(() => {
    // Re-read once the vault has loaded (the tab can open before it) and when notes change
    if (onLoadListMeta) onLoadListMeta().then(m => setListMeta(m || {}));
  }, [onLoadListMeta, notes.length > 0]);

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

  /** When a note was last touched: its last edit, or the day it was written, whichever is later. */
  const recency = (n) => Math.max(n.editedAt || 0, (n.date && Date.parse(n.date)) || 0);

  // How picked filters combine: "single" = one pick at a time (a pick replaces the rest);
  // "mixed" = any within a section, all across sections ((a+b)·c); "any" = a note matching any
  // pick shows (a+b+c); "all" = a note must match every pick (a·b·c).
  const [filterMode, setFilterMode] = useHashParam("nfm", "mixed");
  /** The filter sections: which values a note has in each (a pick matches when the note has it). */
  const facets = useMemo(() => {
    const only = (set, keep) => new Set([...set].filter((v) => keep.includes(v)));
    return [
      { key: "source", set: sourceSet, values: (n) => [n.source] },
      { key: "list", set: listSet, values: (n) => ((n.tags || []).length ? n.tags : ["(unlisted)"]) },
      { key: "purpose", set: purposeSet, values: (n) => [getNoteCategory(n) || "_none"] },
      { key: "heart", set: only(statusSet, ["hearted", "notHearted"]), values: (n) => [n.hearted ? "hearted" : "notHearted"] },
      { key: "link", set: only(statusSet, ["linked", "unlinked"]),
        values: (n) => [n.matchedTouchstoneId && noteMatchMap[n.id] ? "linked" : "unlinked"] },
      { key: "kind", set: kindSet, values: (n) => [n.kind || "unsorted"] },
      { key: "genre", set: genreSet, values: (n) => {
        const gs = n.genres || [];
        if (!gs.length) return n.kind === "null" ? [] : ["_none"];
        const out = new Set();
        for (const g of gs) { out.add(g.id); out.add(g.id.split(".")[0]); }
        return [...out];
      } },
    ];
  }, [sourceSet, listSet, purposeSet, statusSet, kindSet, genreSet, getNoteCategory, noteMatchMap]);
  /** Does a note pass the picked filters (optionally ignoring one section)? */
  const passes = useCallback((n, skipKey) => {
    const active = facets.filter((f) => f.set.size && f.key !== skipKey);
    if (!active.length) return true;
    const hit = (f) => { const vs = f.values(n); const picks = [...f.set];
      return filterMode === "all" ? picks.every((v) => vs.includes(v)) : picks.some((v) => vs.includes(v)); };
    return filterMode === "any" ? active.some(hit) : active.every(hit); // "single": one pick, any rule fits
  }, [facets, filterMode]);
  const allSetters = [setSourceSet, setListSet, setPurposeSet, setStatusSet, setKindSet, setGenreSet];
  /** Pick a filter value: toggles it — or, in single mode, makes it the only pick (`toggle: false`
   * keeps it on when it is already picked). */
  const pickFilter = (setter, cur, v, { toggle = true } = {}) => {
    if (filterMode === "single") {
      const only = cur.has(v) && cur.size === 1 && facets.reduce((n, f) => n + f.set.size, 0) === 1;
      for (const st of allSetters) st(new Set());
      if (!(only && toggle)) setter(new Set([v]));
    } else if (!toggle) {
      if (!cur.has(v)) setter(new Set([...cur, v]));
    } else toggleIn(setter, cur, v);
    setPage(0);
  };
  /** Change the filter mode; going to single mode with several picks clears them. */
  const changeFilterMode = (m) => {
    if (m === "single" && facets.reduce((n, f) => n + f.set.size, 0) > 1) for (const st of allSetters) st(new Set());
    setFilterMode(m);
    setPage(0);
  };
  const searched = useMemo(() => {
    if (!search) return notes;
    const q = search.toLowerCase();
    return notes.filter(n =>
      n.text.toLowerCase().includes(q) ||
      n.title.toLowerCase().includes(q) ||
      (n.tags || []).some(t => t.toLowerCase().includes(q))
    );
  }, [notes, search]);

  const filtered = useMemo(() => {
    let result = searched.filter((n) => passes(n));
    // Journal-only view: sort by date; otherwise sort by sortOrder
    const isJournalOnly = sourceFilter === "journal";
    if (sortBy && sortBy !== "recent") {
      // An explicit sort wins over the per-view orders below
      const rank = (n) => (n.kind ? KIND_RANK[n.kind] ?? 6 : 7);
      const cmp = {
        kind: (a, b) => rank(a) - rank(b),
        length: (a, b) => (b.text || "").length - (a.text || "").length,
        genre: (a, b) => ((a.genres || [])[0]?.id || "~").localeCompare((b.genres || [])[0]?.id || "~", undefined, { numeric: true }),
        unsure: (a, b) => (a.kindConfidence ?? (a.kind ? 1 : 2)) - (b.kindConfidence ?? (b.kind ? 1 : 2)),
        date: (a, b) => (b.date || "").localeCompare(a.date || ""),
        "date-asc": (a, b) => (!a.date) - (!b.date) || (a.date || "").localeCompare(b.date || ""),
      }[sortBy];
      if (cmp) result = [...result].sort((a, b) => cmp(a, b) || recency(b) - recency(a));
    } else if (isJournalOnly) {
      result = [...result].sort((a, b) => {
        if (!a.date && !b.date) return 0;
        if (!a.date) return 1;
        if (!b.date) return -1;
        return journalSortDir === "desc" ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
      });
    } else if (tagFilter !== "all" && tagFilter !== "(unlisted)") {
      // Inside one list the order is yours (drag to rearrange — setlists depend on it)
      result = [...result].sort((a, b) => {
        const oa = a.sortOrder ?? Infinity;
        const ob = b.sortOrder ?? Infinity;
        if (oa !== ob) return oa - ob;
        return recency(b) - recency(a);
      });
    } else {
      // Everywhere else: most recently written or edited first
      result = [...result].sort((a, b) => recency(b) - recency(a));
    }
    return result;
  }, [searched, passes, journalSortDir, sortBy, sourceFilter, tagFilter]);

  /** Sidebar counts: how many notes each pick would show, given the other picks. "any": its own
   * notes; "mixed": among notes passing the other sections; "all": among the notes shown. */
  const facetCounts = useMemo(() => {
    const out = {};
    for (const f of facets) {
      const base = filterMode === "any" || filterMode === "single" ? searched
        : filterMode === "all" ? searched.filter((n) => passes(n))
        : searched.filter((n) => passes(n, f.key));
      const c = {};
      for (const n of base) for (const v of f.values(n)) c[v] = (c[v] || 0) + 1;
      out[f.key] = c;
    }
    return out;
  }, [facets, searched, passes, filterMode]);

  useEffect(() => { getGenres().then(setGenreCatalog).catch(() => {}); }, []);

  // Counts for the kind bar (over every note) and the genre menu
  const kindCounts = useMemo(() => {
    const c = { all: notes.length, unsorted: 0 };
    for (const n of notes) { if (n.kind) c[n.kind] = (c[n.kind] || 0) + 1; else c.unsorted++; }
    return c;
  }, [notes]);
  const genreCounts = useMemo(() => {
    const g = {}; let none = 0;
    for (const n of notes) {
      if (!(n.genres || []).length) { if (n.kind && n.kind !== "null") none++; continue; }
      const cats = new Set();
      for (const x of n.genres) { g[x.id] = (g[x.id] || 0) + 1; cats.add(x.id.split(".")[0]); }
      for (const k of cats) g[k] = (g[k] || 0) + 1;
    }
    return { ...g, _none: none };
  }, [notes]);

  /** Run a note job (kinds or genres) and show its progress. */
  const [noteJobId, setNoteJobId] = useState(null); // the note a one-note job is running for
  const runNoteJob = async (kind, body) => {
    setAiResult(null);
    setAiRunning("Starting…");
    try {
      const start = kind === "genres" ? classifyNoteGenres : classifyNoteKinds;
      const job = await start({ ...body, ...providerBody(aiProvider) });
      const final = await watchJob(job, (e) => { if (e.status === "running" && e.message) setAiRunning(e.message); });
      setAiResult(final.status === "completed" ? final.result?.status
        : final.status === "cancelled" ? "Stopped — batches already done are kept." : `Failed: ${final.error || final.status}`);
    } catch (e) {
      setAiResult(`Failed: ${e.message}`);
    } finally {
      setAiRunning(null);
      setNoteJobId(null);
      requestVaultSync(); // show the new kinds/genres now, even if a live event was missed
    }
  };
  /** Joke genres for one note (always redone). */
  const genresForNote = (noteId) => {
    if (aiRunning) return;
    setNoteJobId(noteId);
    runNoteJob("genres", { note_ids: [noteId], only_missing: false });
  };
  const categorizeUnsorted = () => runNoteJob("kinds", { only_missing: true });
  const categorizeShown = () => {
    if (filtered.length > 300 && !window.confirm(`Re-categorize all ${filtered.length} notes shown? Kinds you set yourself are kept.`)) return;
    runNoteJob("kinds", { note_ids: filtered.map((n) => n.id), only_missing: false });
  };
  const genresForShown = (redo = false) => {
    const ids = filtered.filter((n) => n.kind !== "null").map((n) => n.id);
    if (ids.length > 300 && !window.confirm(`Classify genres for ${ids.length} notes?`)) return;
    runNoteJob("genres", { note_ids: ids, only_missing: !redo });
  };
  const setNoteKind = (noteId, kind) => onUpdateNote?.(noteId, kind
    ? { kind, kindBy: "you", kindAt: new Date().toISOString(), kindConfidence: 1, kindWhy: "" }
    : { kind: null, kindBy: null, kindAt: null, kindConfidence: null, kindWhy: null });

  // Count matched notes in current filtered view
  const matchedCount = useMemo(() => {
    return filtered.filter(n => n.matchedTouchstoneId && noteMatchMap[n.id]).length;
  }, [filtered, noteMatchMap]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageNotes = rearranging ? filtered : filtered.slice(0, (page + 1) * PAGE_SIZE);
  const hasMore = !rearranging && pageNotes.length < filtered.length;
  const loadMore = useCallback(() => setPage((p) => p + 1), []);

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
    // A link made by hand; the note becomes a Tag of that joke (unless you gave it another kind yourself)
    const note = notes.find((n) => n.id === noteId);
    const tag = note?.kindBy === "you" ? {} : { kind: "Tag", kindBy: "link", kindAt: new Date().toISOString(), kindConfidence: 1, kindWhy: "Attached to a touchstone" };
    await onUpdateNote(noteId, { matchedTouchstoneId: tsId, matchAuto: false, matchScore: null, ...tag });
    setMatchingNoteId(null);
  };

  const unlinkTouchstone = async (e, noteId) => {
    e.stopPropagation();
    await onUpdateNote(noteId, { matchedTouchstoneId: null, matchAuto: false, matchScore: null });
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

  /** Server job: notes are embedded once (cached by text) and compared with every bit; links made
   *  by hand are never overwritten. Results arrive through the vault change feed. */
  const suggestMatchesBulk = useCallback(async () => {
    if (bulkSuggesting) return;
    setBulkSuggesting(true);
    const ids = filtered.filter(n => !n.matchedTouchstoneId).map(n => n.id);
    setBulkProgress({ done: 0, total: ids.length, matched: 0, message: "Starting…" });
    try {
      const job = await matchNotes({ note_ids: ids });
      const final = await watchJob(job, (e) => {
        if (e.status === "running") setBulkProgress((p) => ({ ...p, message: e.message, done: e.progress_current || 0, total: e.progress_total || p.total }));
      });
      const r = final.result || {};
      setBulkProgress({ done: r.checked || ids.length, total: r.checked || ids.length, matched: r.matched || 0,
        message: final.status === "completed" ? r.status : `Failed: ${final.error || final.status}` });
    } catch (err) {
      setBulkProgress((p) => ({ ...p, message: `Failed: ${err.message}` }));
    } finally {
      setBulkSuggesting(false);
    }
  }, [filtered, bulkSuggesting]);

  const showSidebar = tagList.length > 0;

  return {
    sourceSet, setSourceSet, listSet, setListSet, purposeSet, setPurposeSet, statusSet, setStatusSet,
    kindSet, setKindSet, genreSet, setGenreSet, toggleIn, pickFilter, filterMode, setFilterMode: changeFilterMode, facetCounts, sortBy, setSortBy, aiProvider, setAiProvider,
    aiRunning, aiResult, setAiResult, genreCatalog, kindCounts, genreCounts,
    categorizeUnsorted, categorizeShown, genresForShown, setNoteKind, genresForNote, noteJobId,
    allTagNames,
    assignList,
    assignTouchstone,
    bulkProgress,
    bulkSuggesting,
    cancelEdit,
    cardRefsMap,
    catPickerNoteId,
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
    importing,
    listInputRef,
    listMeta,
    listPickerNoteId,
    listPickerValue,
    listSuggestions,
    matchSearch,
    matchedCount,
    matchingNoteId,
    noteMatchMap,
    openListPicker,
    openPromote,
    page,
    pageCount,
    hasMore,
    loadMore,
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
    setConfirmClear,
    setEditText,
    setExpanded,
    setImporting,
    setListPickerNoteId,
    setListPickerValue,
    setMatchSearch,
    setMatchingNoteId,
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

import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { useHashParam } from "../../shared/useHashParam";
import { searchTouchstones } from "../../shared/touchstoneSearch";
import { loadNoteListMeta } from "../../storage/database";
import { WORDS_PER_MINUTE, textWordDuration } from "./SetsTab.helpers";

export function useSetsTab({
  sets,
  touchstones,
  topics,
  notes,
  onCreateSet,
  onDeleteSet,
  onRenameSet,
  onUpdateSetItems,
  onAddItem,
  onRemoveItem,
  onUpdateItem,
  onImportFromNote,
  onGoToTouchstone,
}) {
  const [selectedSetId, setSelectedSetId] = useHashParam("ss", "", { pushHistory: true });
  const [viewingPendingList, setViewingPendingList] = useHashParam("sp", "", { pushHistory: true });
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [addMode, setAddMode] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [textDraft, setTextDraft] = useState("");
  const [editingItemId, setEditingItemId] = useState(null);
  const [editItemText, setEditItemText] = useState("");
  const [editingGroupField, setEditingGroupField] = useState(null); // { id, field: "title"|"note" }
  const [editGroupValue, setEditGroupValue] = useState("");
  const [addingToGroupId, setAddingToGroupId] = useState(null);
  const [dragItemId, setDragItemId] = useState(null);
  // dropTarget: { kind: "top", idx } | { kind: "groupEnd", groupId } | { kind: "child", groupId, idx }
  const [dropTarget, setDropTarget] = useState(null);
  const draggedItemRef = useRef(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [confirmRemoveItemId, setConfirmRemoveItemId] = useState(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [expandedItemId, setExpandedItemId] = useState(null);
  const [detailView, setDetailView] = useState(false);
  const [viewMode, setViewMode] = useState("edit"); // "edit" | "fulltext" | "setlist"
  const [matchingItemId, setMatchingItemId] = useState(null);
  const [hoveredTimelineIdx, setHoveredTimelineIdx] = useState(null);
  const timelineRef = useRef(null);
  const [matchQuery, setMatchQuery] = useState("");
  const [listMeta, setListMeta] = useState({});
  const renameInputRef = useRef(null);
  const textInputRef = useRef(null);
  // Guard: prevent onBlur from firing during the same tick as mount
  const renameJustOpened = useRef(false);

  useEffect(() => {
    loadNoteListMeta().then(setListMeta);
  }, []);

  const bitById = useMemo(() => {
    const map = {};
    for (const t of topics || []) map[t.id] = t;
    return map;
  }, [topics]);

  const allTouchstones = useMemo(
    () => [...(touchstones.confirmed || []), ...(touchstones.possible || [])],
    [touchstones]
  );

  const getTouchstoneDuration = useCallback((tsId) => {
    const ts = allTouchstones.find((t) => t.id === tsId);
    if (!ts) return 0;
    if (ts.idealText) return textWordDuration(ts.idealText);
    const bitIds = ts.bitIds || [];
    let totalWords = 0;
    let count = 0;
    for (const bid of bitIds) {
      const bit = bitById[bid];
      if (bit?.fullText) {
        totalWords += bit.fullText.trim().split(/\s+/).length;
        count++;
      }
    }
    if (count === 0) return 0;
    return ((totalWords / count) / WORDS_PER_MINUTE) * 60;
  }, [allTouchstones, bitById]);

  const getItemDuration = useCallback((item) => {
    if (item.type === "hr") return 0;
    if (item.type === "group") {
      let total = 0;
      for (const c of item.children || []) {
        if (c.type === "hr") continue;
        if (c.touchstoneId) total += getTouchstoneDuration(c.touchstoneId);
        else if (c.text) total += textWordDuration(c.text);
      }
      return total;
    }
    if (item.touchstoneId) return getTouchstoneDuration(item.touchstoneId);
    if (item.text) return textWordDuration(item.text);
    return 0;
  }, [getTouchstoneDuration]);

  const flattenItems = useCallback((items) => {
    const out = [];
    for (const it of items) {
      if (it.type === "group") {
        for (const c of it.children || []) out.push(c);
      } else {
        out.push(it);
      }
    }
    return out;
  }, []);

  const getListCategory = useCallback((tag) => {
    const cat = listMeta[tag]?.category;
    if (cat === "setlist") return "set";
    return cat || null;
  }, [listMeta]);

  const selectedSet = useMemo(
    () => (selectedSetId ? sets.find((s) => s.id === selectedSetId) : null) || null,
    [sets, selectedSetId]
  );

  const pendingSetLists = useMemo(() => {
    if (!notes) return [];
    const tagMap = {};
    for (const n of notes) {
      for (const t of (n.tags || [])) {
        if (!tagMap[t]) tagMap[t] = [];
        tagMap[t].push(n);
      }
    }
    return Object.entries(tagMap)
      .filter(([tag]) => getListCategory(tag) === "set")
      .map(([tag, tagNotes]) => ({ tag, notes: tagNotes }));
  }, [notes, getListCategory]);

  const getSetDuration = useCallback((items) => {
    let total = 0;
    for (const item of items) total += getItemDuration(item);
    return total;
  }, [getItemDuration]);

  const usedTouchstoneIds = useMemo(() => {
    if (!selectedSet) return new Set();
    return new Set(flattenItems(selectedSet.items).filter((i) => i.touchstoneId).map((i) => i.touchstoneId));
  }, [selectedSet, flattenItems]);

  const relatedTouchstoneIds = useMemo(() => {
    if (!selectedSet) return new Set();
    const related = new Set();
    for (const item of flattenItems(selectedSet.items)) {
      if (item.touchstoneId) {
        const ts = allTouchstones.find((t) => t.id === item.touchstoneId);
        if (ts?.relatedTouchstoneIds) {
          for (const rid of ts.relatedTouchstoneIds) {
            if (!usedTouchstoneIds.has(rid)) related.add(rid);
          }
        }
      }
    }
    return related;
  }, [selectedSet, allTouchstones, usedTouchstoneIds, flattenItems]);

  const relatedTouchstones = useMemo(() => {
    return allTouchstones.filter((t) => relatedTouchstoneIds.has(t.id));
  }, [allTouchstones, relatedTouchstoneIds]);

  const searchResults = useMemo(() => {
    const results = searchTouchstones(allTouchstones, searchQuery);
    const filtered = results.filter((t) => !usedTouchstoneIds.has(t.id)).slice(0, 20);
    if (!searchQuery.trim() && relatedTouchstones.length > 0) {
      const relatedIds = new Set(relatedTouchstones.map((t) => t.id));
      const rest = filtered.filter((t) => !relatedIds.has(t.id));
      return [...relatedTouchstones, ...rest].slice(0, 25);
    }
    return filtered;
  }, [allTouchstones, searchQuery, usedTouchstoneIds, relatedTouchstones]);

  const matchResults = useMemo(() => {
    if (!matchingItemId) return [];
    if (!matchQuery.trim()) {
      const related = [...relatedTouchstones];
      const relIds = new Set(related.map((t) => t.id));
      for (const t of touchstones.confirmed || []) {
        if (related.length >= 20) break;
        if (!relIds.has(t.id)) related.push(t);
      }
      return related;
    }
    const results = searchTouchstones(allTouchstones, matchQuery);
    if (results.length > 0) return results.slice(0, 20);
    return allTouchstones.slice(0, 20);
  }, [allTouchstones, matchQuery, matchingItemId, relatedTouchstones, touchstones.confirmed]);

  const suggestions = useMemo(() => {
    if (!selectedSet || selectedSet.items.length === 0) return allTouchstones.slice(0, 10);
    const flat = flattenItems(selectedSet.items);
    const setTsIds = new Set(flat.filter((i) => i.touchstoneId).map((i) => i.touchstoneId));
    if (setTsIds.size === 0) return allTouchstones.slice(0, 10);
    const setTs = allTouchstones.filter((t) => setTsIds.has(t.id));
    const setSourceFiles = new Set();
    for (const t of setTs) {
      for (const inst of t.instances || []) {
        if (inst.sourceFile) setSourceFiles.add(inst.sourceFile);
      }
    }
    const scored = allTouchstones
      .filter((t) => !setTsIds.has(t.id))
      .map((t) => {
        let score = 0;
        for (const inst of t.instances || []) {
          if (inst.sourceFile && setSourceFiles.has(inst.sourceFile)) score += 1;
        }
        return { ts: t, score };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);
    const result = scored.map((s) => s.ts).slice(0, 15);
    if (result.length < 5) {
      for (const t of touchstones.confirmed || []) {
        if (result.length >= 15) break;
        if (!setTsIds.has(t.id) && !result.includes(t)) result.push(t);
      }
    }
    return result;
  }, [selectedSet, allTouchstones, touchstones.confirmed, flattenItems]);

  const getTouchstone = useCallback(
    (id) => allTouchstones.find((ts) => ts.id === id) || null,
    [allTouchstones]
  );

  const getTouchstoneCategory = useCallback(
    (id) => {
      if ((touchstones.confirmed || []).find((t) => t.id === id)) return "confirmed";
      if ((touchstones.possible || []).find((t) => t.id === id)) return "possible";
      return null;
    },
    [touchstones]
  );

  // --- handlers ---

  const handleDragStart = useCallback((e, item) => {
    e.stopPropagation();
    setDragItemId(item.id);
    draggedItemRef.current = item;
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", item.id); } catch {}
    // Use the parent row as the drag image so user sees what they're moving
    const row = e.currentTarget.closest?.(".set-item");
    if (row && e.dataTransfer.setDragImage) {
      try { e.dataTransfer.setDragImage(row, 10, 10); } catch {}
    }
  }, []);
  const handleTopDragOver = useCallback((e, idx) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    setDropTarget({ kind: "top", idx: e.clientY < midY ? idx : idx + 1 });
  }, []);
  // Outer handler covers group header/note/add-buttons area.
  // When dragging a group, always set top above/below (no nesting).
  // When dragging a non-group, treat header as "into group" — edges only fire above/below within ~8px.
  const handleGroupOuterDragOver = useCallback((e, idx, groupId) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const draggingGroup = draggedItemRef.current?.type === "group";
    if (draggingGroup) {
      const midY = rect.top + rect.height / 2;
      setDropTarget({ kind: "top", idx: e.clientY < midY ? idx : idx + 1 });
      return;
    }
    const edge = 8;
    if (e.clientY < rect.top + edge) {
      setDropTarget({ kind: "top", idx });
    } else {
      setDropTarget({ kind: "groupEnd", groupId });
    }
  }, []);
  // Children-area handler: anywhere over the children container is "into this group" (when not dragging a group).
  const handleGroupBodyDragOver = useCallback((e, groupId) => {
    e.preventDefault();
    if (draggedItemRef.current?.type === "group") return; // let outer handler decide above/below
    e.stopPropagation();
    setDropTarget({ kind: "groupEnd", groupId });
  }, []);
  const handleChildDragOver = useCallback((e, groupId, idx) => {
    e.preventDefault();
    // If dragging a group, don't claim child target — let outer group handler win
    if (draggedItemRef.current?.type === "group") return;
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    setDropTarget({ kind: "child", groupId, idx: e.clientY < midY ? idx : idx + 1 });
  }, []);
  const handleDragEnd = useCallback(() => { setDragItemId(null); setDropTarget(null); draggedItemRef.current = null; }, []);
  const handleDrop = useCallback(async (e) => {
    e.preventDefault();
    if (!dragItemId || !dropTarget || !selectedSet) return;

    // Locate dragged item (top-level or in a group's children)
    let dragged = null;
    let sourceTopIdx = -1;
    let sourceGroupId = null;
    let sourceChildIdx = -1;
    const items = selectedSet.items;
    sourceTopIdx = items.findIndex((i) => i.id === dragItemId);
    if (sourceTopIdx >= 0) {
      dragged = items[sourceTopIdx];
    } else {
      for (const it of items) {
        if (it.type !== "group") continue;
        const ci = (it.children || []).findIndex((c) => c.id === dragItemId);
        if (ci >= 0) {
          dragged = it.children[ci];
          sourceGroupId = it.id;
          sourceChildIdx = ci;
          break;
        }
      }
    }
    if (!dragged) { setDragItemId(null); setDropTarget(null); draggedItemRef.current = null; return; }

    // Disallow dropping a group inside any group
    if (dragged.type === "group" && dropTarget.kind !== "top") {
      setDragItemId(null); setDropTarget(null); draggedItemRef.current = null; return;
    }

    let target = { ...dropTarget };

    // Remove from source
    let newItems;
    if (sourceTopIdx >= 0) {
      newItems = items.filter((_, i) => i !== sourceTopIdx);
      if (target.kind === "top" && target.idx > sourceTopIdx) target.idx -= 1;
    } else {
      newItems = items.map((g) =>
        g.id === sourceGroupId ? { ...g, children: g.children.filter((c) => c.id !== dragItemId) } : g
      );
      if (target.kind === "child" && target.groupId === sourceGroupId && target.idx > sourceChildIdx) {
        target.idx -= 1;
      }
    }

    // Insert at target
    if (target.kind === "top") {
      newItems = [...newItems];
      newItems.splice(target.idx, 0, dragged);
    } else if (target.kind === "groupEnd") {
      newItems = newItems.map((g) =>
        g.id === target.groupId ? { ...g, children: [...(g.children || []), dragged] } : g
      );
    } else if (target.kind === "child") {
      newItems = newItems.map((g) => {
        if (g.id !== target.groupId) return g;
        const children = [...(g.children || [])];
        children.splice(target.idx, 0, dragged);
        return { ...g, children };
      });
    }

    await onUpdateSetItems(selectedSet.id, newItems);
    setDragItemId(null);
    setDropTarget(null);
    draggedItemRef.current = null;
  }, [dragItemId, dropTarget, selectedSet, onUpdateSetItems]);

  const handleCreateNew = async () => {
    const id = await onCreateSet("New Set");
    setSelectedSetId(id);
    setViewingPendingList("");
  };

  const startRename = () => {
    if (!selectedSet) return;
    renameJustOpened.current = true;
    setRenamingId(selectedSet.id);
    setRenameValue(selectedSet.name);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
      renameJustOpened.current = false;
    }, 50);
  };

  const handleConfirmRename = async () => {
    if (renameJustOpened.current) return; // don't close on mount blur
    if (renamingId && renameValue.trim()) {
      await onRenameSet(renamingId, renameValue.trim());
    }
    setRenamingId(null);
  };

  // addAtTop: when true, inserts at index 0 instead of appending
  const addAtTopRef = useRef(false);

  const handleAddTouchstone = async (ts) => {
    if (!selectedSet) return;
    if (addingToGroupId) {
      await onAddItem(selectedSet.id, { type: "touchstone", touchstoneId: ts.id, text: "" }, undefined, addingToGroupId);
    } else {
      await onAddItem(selectedSet.id, { type: "touchstone", touchstoneId: ts.id, text: "" }, addAtTopRef.current ? 0 : undefined);
    }
  };
  const handleAddText = async () => {
    if (!selectedSet || !textDraft.trim()) return;
    if (addingToGroupId) {
      await onAddItem(selectedSet.id, { type: "text", text: textDraft.trim() }, undefined, addingToGroupId);
    } else {
      await onAddItem(selectedSet.id, { type: "text", text: textDraft.trim() }, addAtTopRef.current ? 0 : undefined);
    }
    setTextDraft("");
    textInputRef.current?.focus();
  };
  const handleAddHr = async () => {
    if (!selectedSet) return;
    await onAddItem(selectedSet.id, { type: "hr", text: "" }, addAtTopRef.current ? 0 : undefined);
  };
  const handleAddGroup = async () => {
    if (!selectedSet) return;
    await onAddItem(selectedSet.id, { type: "group", title: "New Group", note: "", children: [] }, addAtTopRef.current ? 0 : undefined);
  };
  const handleSaveGroupField = async () => {
    if (!editingGroupField) return;
    await onUpdateItem(selectedSet.id, editingGroupField.id, { [editingGroupField.field]: editGroupValue });
    setEditingGroupField(null);
  };

  const handleMatchItem = async (itemId, ts) => {
    // Preserve existing text as the note when matching
    const item = selectedSet?.items.find((i) => i.id === itemId);
    const existingText = item?.text || "";
    await onUpdateItem(selectedSet.id, itemId, { type: "touchstone", touchstoneId: ts.id, text: existingText });
    setMatchingItemId(null);
    setMatchQuery("");
  };
  const handleUnmatchItem = async (itemId) => {
    await onUpdateItem(selectedSet.id, itemId, { type: "text", touchstoneId: null });
  };

  const handlePromotePending = async (tag, pendingNotes) => {
    const items = [];
    for (const n of pendingNotes) {
      const lines = (n.text || "").split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
      const matchedTs = n.matchedTouchstoneId ? allTouchstones.find((t) => t.id === n.matchedTouchstoneId) : null;
      if (matchedTs && lines.length <= 1) {
        items.push({ type: "touchstone", touchstoneId: matchedTs.id, text: lines[0] || n.title || "" });
      } else if (matchedTs && lines.length > 1) {
        items.push({ type: "touchstone", touchstoneId: matchedTs.id, text: n.title || lines[0] || "" });
        const startIdx = n.title ? 0 : 1;
        for (let i = startIdx; i < lines.length; i++) {
          const line = lines[i];
          const lower = line.toLowerCase();
          const fuzzy = allTouchstones.find((t) => {
            const name = (t.name || "").toLowerCase();
            return name && name.length > 3 && (lower.includes(name) || name.includes(lower));
          });
          items.push({ type: fuzzy ? "touchstone" : "text", touchstoneId: fuzzy?.id || null, text: line });
        }
      } else {
        for (const line of lines) {
          const lower = line.toLowerCase();
          const fuzzy = allTouchstones.find((t) => {
            const name = (t.name || "").toLowerCase();
            return name && name.length > 3 && (lower.includes(name) || name.includes(lower));
          });
          items.push({ type: fuzzy ? "touchstone" : "text", touchstoneId: fuzzy?.id || null, text: line });
        }
      }
    }
    const id = await onCreateSet(tag, items);
    setSelectedSetId(id);
    setViewingPendingList("");
  };

  const handleItemEditSave = async () => {
    if (!selectedSet || !editingItemId) return;
    await onUpdateItem(selectedSet.id, editingItemId, { text: editItemText });
    setEditingItemId(null);
  };

  // --- render helpers ---

  return {
    addAtTopRef,
    addMode,
    addingToGroupId,
    allTouchstones,
    confirmDeleteId,
    confirmRemoveItemId,
    detailView,
    dragItemId,
    draggedItemRef,
    dropTarget,
    editGroupValue,
    editItemText,
    editingGroupField,
    editingItemId,
    expandedItemId,
    flattenItems,
    getItemDuration,
    getSetDuration,
    getTouchstone,
    getTouchstoneCategory,
    getTouchstoneDuration,
    handleAddGroup,
    handleAddHr,
    handleAddText,
    handleAddTouchstone,
    handleChildDragOver,
    handleConfirmRename,
    handleCreateNew,
    handleDragEnd,
    handleDragStart,
    handleDrop,
    handleGroupBodyDragOver,
    handleGroupOuterDragOver,
    handleItemEditSave,
    handleMatchItem,
    handlePromotePending,
    handleSaveGroupField,
    handleTopDragOver,
    handleUnmatchItem,
    hoveredTimelineIdx,
    matchQuery,
    matchResults,
    matchingItemId,
    pendingSetLists,
    relatedTouchstoneIds,
    relatedTouchstones,
    renameInputRef,
    renameValue,
    renamingId,
    searchQuery,
    searchResults,
    selectedSet,
    selectedSetId,
    setAddMode,
    setAddingToGroupId,
    setConfirmDeleteId,
    setConfirmRemoveItemId,
    setDetailView,
    setDropTarget,
    setEditGroupValue,
    setEditItemText,
    setEditingGroupField,
    setEditingItemId,
    setExpandedItemId,
    setHoveredTimelineIdx,
    setMatchQuery,
    setMatchingItemId,
    setRenameValue,
    setRenamingId,
    setSearchQuery,
    setSelectedSetId,
    setShowSuggestions,
    setTextDraft,
    setViewMode,
    setViewingPendingList,
    showSuggestions,
    startRename,
    suggestions,
    textDraft,
    textInputRef,
    timelineRef,
    usedTouchstoneIds,
    viewMode,
    viewingPendingList,
  };
}

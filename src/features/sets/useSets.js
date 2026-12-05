import { useCallback } from "react";
import { deleteEntity, putEntity } from "../../api/vault";
import { noteRevision, saveSets } from "../../storage/database";

let _counter = 0;
function uid() {
  return `set-${Date.now().toString(36)}-${(++_counter).toString(36)}`;
}
function itemUid() {
  return `si-${Date.now().toString(36)}-${(++_counter).toString(36)}`;
}

export function useSets(ctx) {
  const { dispatch, stateRef } = ctx;
  const set = (field, value) => dispatch({ type: "SET", field, value });

  /**
   * Apply a sets change: update state immediately, refresh the local cache, and send only
   * the affected sets to the server as per-set commands (ordered per set).
   */
  const commit = useCallback(async (sets, { upsert = [], remove = [] }) => {
    dispatch({ type: "MERGE", payload: { sets } });
    saveSets(sets, { mirror: false }).catch((err) => console.warn("[Sets] Cache write failed:", err));
    try {
      const patches = await Promise.all([
        ...upsert.map((s) => putEntity("sets", s)),
        ...remove.map((id) => deleteEntity("sets", id)),
      ]);
      for (const p of patches) noteRevision(p?.revision);
    } catch (err) {
      console.error("[Sets] Save failed:", err);
      set("status", `Couldn't save set changes: ${err.message}`);
    }
  }, [dispatch, stateRef]);

  const normalizeItem = (item) => {
    const base = {
      id: itemUid(),
      type: item.type || "text", // "touchstone" | "text" | "hr" | "group"
      touchstoneId: item.touchstoneId || null,
      text: item.text || "",
    };
    if (item.type === "group") {
      base.title = item.title || "";
      base.note = item.note || "";
      base.children = (item.children || []).map(normalizeItem);
    }
    return base;
  };

  const createSet = useCallback(async (name = "Untitled Set", items = []) => {
    const newSet = {
      id: uid(),
      name,
      items: items.map(normalizeItem),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await commit([...stateRef.current.sets, newSet], { upsert: [newSet] });
    return newSet.id;
  }, [commit, stateRef]);

  const deleteSet = useCallback(async (setId) => {
    await commit(stateRef.current.sets.filter((s) => s.id !== setId), { remove: [setId] });
  }, [commit, stateRef]);

  const renameSet = useCallback(async (setId, name) => {
    const sets = stateRef.current.sets.map((s) =>
      s.id === setId ? { ...s, name, updatedAt: Date.now() } : s
    );
    await commit(sets, { upsert: sets.filter((s) => s.id === setId) });
  }, [commit, stateRef]);

  const updateSetItems = useCallback(async (setId, items) => {
    const sets = stateRef.current.sets.map((s) =>
      s.id === setId ? { ...s, items, updatedAt: Date.now() } : s
    );
    await commit(sets, { upsert: sets.filter((s) => s.id === setId) });
  }, [commit, stateRef]);

  const addItem = useCallback(async (setId, item, atIndex, parentGroupId) => {
    const set = stateRef.current.sets.find((s) => s.id === setId);
    if (!set) return;
    const newItem = normalizeItem(item);
    let items;
    if (parentGroupId) {
      items = set.items.map((i) => {
        if (i.id !== parentGroupId || i.type !== "group") return i;
        const children = [...(i.children || [])];
        if (atIndex !== undefined) children.splice(atIndex, 0, newItem);
        else children.push(newItem);
        return { ...i, children };
      });
    } else {
      items = [...set.items];
      if (atIndex !== undefined) items.splice(atIndex, 0, newItem);
      else items.push(newItem);
    }
    await updateSetItems(setId, items);
    return newItem.id;
  }, [stateRef, updateSetItems]);

  const removeItem = useCallback(async (setId, itemId) => {
    const set = stateRef.current.sets.find((s) => s.id === setId);
    if (!set) return;
    let removed = false;
    let items = set.items.filter((i) => {
      if (i.id === itemId) { removed = true; return false; }
      return true;
    });
    if (!removed) {
      items = set.items.map((i) => {
        if (i.type !== "group" || !i.children) return i;
        const filtered = i.children.filter((c) => c.id !== itemId);
        return filtered.length === i.children.length ? i : { ...i, children: filtered };
      });
    }
    await updateSetItems(setId, items);
  }, [stateRef, updateSetItems]);

  const updateItem = useCallback(async (setId, itemId, changes) => {
    const set = stateRef.current.sets.find((s) => s.id === setId);
    if (!set) return;
    const items = set.items.map((i) => {
      if (i.id === itemId) return { ...i, ...changes };
      if (i.type === "group" && i.children?.some((c) => c.id === itemId)) {
        const children = i.children.map((c) => c.id === itemId ? { ...c, ...changes } : c);
        return { ...i, children };
      }
      return i;
    });
    await updateSetItems(setId, items);
  }, [stateRef, updateSetItems]);

  const importFromNote = useCallback(async (note, touchstones) => {
    // Parse note text into lines, try to match each line to a touchstone
    const lines = note.text.split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
    const allTs = [...(touchstones.confirmed || []), ...(touchstones.possible || [])];
    const items = lines.map((line) => {
      const lower = line.toLowerCase();
      const match = allTs.find((t) => {
        const name = (t.manualName ? t.name : t.name || "").toLowerCase();
        return name && (lower.includes(name) || name.includes(lower));
      });
      if (match) {
        return { type: "touchstone", touchstoneId: match.id, text: line };
      }
      return { type: "text", touchstoneId: null, text: line };
    });
    return createSet(note.title || "Imported Set", items);
  }, [createSet]);

  return {
    createSet,
    deleteSet,
    renameSet,
    updateSetItems,
    addItem,
    removeItem,
    updateItem,
    importFromNote,
  };
}

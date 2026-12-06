import { fetchClickupNotes, fetchJournalNotes, fetchKeepNotes } from "../../api/notes";
import { useCallback, useRef } from "react";
import { saveNoteListMeta, loadNoteListMeta, saveRemovedJournals, loadRemovedJournals, noteRevision } from "../../storage/database";
import { batchEntities, diffById, putSideValue } from "../../api/vault";

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function makeId(source, text, date, title) {
  return `note-${source}-${hashString(text + (date || "") + (title || ""))}`;
}

export function useNotes(ctx) {
  const { dispatch, stateRef } = ctx;

  /**
   * Persist a new notes list: send only the notes that changed (or were removed) relative to
   * `prev` as one batch command. Callers dispatch state themselves.
   */
  const commitNotes = async (next, prev) => {
    const { upsert, delete: del } = diffById(prev, next);
    if (!upsert.length && !del.length) return;
    try {
      const patch = await batchEntities("notes", { upsert, delete: del });
      noteRevision(patch?.revision);
    } catch (err) {
      console.error("[Notes] Save failed:", err);
      dispatch({ type: "SET", field: "status", value: `Couldn't save notes: ${err.message}` });
    }
  };

  const commitSide = async (key, value) => {
    try {
      const patch = await putSideValue(key, value);
      noteRevision(patch?.revision);
    } catch (err) {
      console.error(`[Notes] Saving ${key} failed:`, err);
    }
  };
  const importingRef = useRef(false);

  const importClickUp = useCallback(async () => {
    const prevNotes = stateRef.current.notes;
    if (importingRef.current) return;
    importingRef.current = true;
    try {
      const raw = await fetchClickupNotes();

      const existing = new Set(stateRef.current.notes.map(n => n.id));
      const newNotes = [];
      for (const n of raw) {
        const id = makeId("clickup", n.text, n.date, n.title);
        if (existing.has(id)) continue;
        newNotes.push({
          id,
          text: n.text,
          title: n.title,
          source: "clickup",
          generation: "g1",
          date: n.date,
          tags: n.tags,
          sourceFile: "data.csv",
          importedAt: Date.now(),
          syncHash: hashString(n.text),
        });
      }

      if (newNotes.length > 0) {
        const merged = [...stateRef.current.notes, ...newNotes];
        dispatch({ type: "MERGE", payload: { notes: merged } });
        await commitNotes(merged, prevNotes);
      }

      return { imported: newNotes.length, total: raw.length };
    } finally {
      importingRef.current = false;
    }
  }, []);

  const importKeep = useCallback(async () => {
    const prevNotes = stateRef.current.notes;
    if (importingRef.current) return;
    importingRef.current = true;
    try {
      const raw = await fetchKeepNotes();

      const existing = new Set(stateRef.current.notes.map(n => n.id));
      const newNotes = [];
      for (const n of raw) {
        const id = makeId("keep", n.text, n.date, n.title);
        if (existing.has(id)) continue;
        newNotes.push({
          id,
          text: n.text,
          title: n.title,
          source: "keep",
          generation: "g1",
          date: n.date,
          tags: [],
          sourceFile: n.sourceFile,
          importedAt: Date.now(),
          syncHash: hashString(n.text),
        });
      }

      if (newNotes.length > 0) {
        const merged = [...stateRef.current.notes, ...newNotes];
        dispatch({ type: "MERGE", payload: { notes: merged } });
        await commitNotes(merged, prevNotes);
      }

      return { imported: newNotes.length, total: raw.length };
    } finally {
      importingRef.current = false;
    }
  }, []);

  const syncJournals = useCallback(async () => {
    const prevNotes = stateRef.current.notes;
    if (importingRef.current) return;
    importingRef.current = true;
    try {
      const raw = await fetchJournalNotes();

      const removedSet = await loadRemovedJournals();
      const existingMap = new Map(
        stateRef.current.notes.filter(n => n.source === "journal").map(n => [n.sourceFile, n])
      );

      let added = 0, updated = 0;
      const currentNotes = [...stateRef.current.notes];

      for (const n of raw) {
        if (removedSet.has(n.sourceFile)) continue;
        const id = makeId("journal", n.sourceFile, n.date, n.title);
        const newHash = hashString(n.text);
        const existing = existingMap.get(n.sourceFile);

        if (existing && existing.syncHash === newHash) continue;

        const note = {
          id,
          text: n.text,
          title: n.title,
          source: "journal",
          generation: "g2",
          date: n.date,
          tags: [],
          sourceFile: n.sourceFile,
          importedAt: Date.now(),
          syncHash: newHash,
        };

        if (existing) {
          const idx = currentNotes.findIndex(x => x.id === existing.id);
          if (idx !== -1) currentNotes[idx] = note;
          updated++;
        } else {
          currentNotes.push(note);
          added++;
        }
      }

      if (added > 0 || updated > 0) {
        dispatch({ type: "MERGE", payload: { notes: currentNotes } });
        await commitNotes(currentNotes, prevNotes);
      }

      return { added, updated, total: raw.length };
    } finally {
      importingRef.current = false;
    }
  }, []);

  const clearImports = useCallback(async () => {
    const prevNotes = stateRef.current.notes;
    const current = stateRef.current.notes;
    const journals = current.filter(n => n.source === "journal");
    const removed = current.length - journals.length;
    dispatch({ type: "MERGE", payload: { notes: journals } });
    await commitNotes(journals, prevNotes);
    return { removed, kept: journals.length };
  }, []);

  const removeNote = useCallback(async (noteId) => {
    const prevNotes = stateRef.current.notes;
    const note = stateRef.current.notes.find(n => n.id === noteId);
    const updated = stateRef.current.notes.filter(n => n.id !== noteId);
    dispatch({ type: "MERGE", payload: { notes: updated } });
    await commitNotes(updated, prevNotes);
    // Track removed journals so sync doesn't re-add them
    if (note?.source === "journal" && note.sourceFile) {
      const removed = await loadRemovedJournals();
      removed.add(note.sourceFile);
      await saveRemovedJournals(removed);
      commitSide("removedJournals", [...removed]);
    }
  }, []);

  const updateNoteSortOrders = useCallback(async (orderedIds) => {
    const prevNotes = stateRef.current.notes;
    const current = [...stateRef.current.notes];
    for (let i = 0; i < orderedIds.length; i++) {
      const idx = current.findIndex(n => n.id === orderedIds[i]);
      if (idx !== -1) current[idx] = { ...current[idx], sortOrder: i };
    }
    dispatch({ type: "MERGE", payload: { notes: current } });
    await commitNotes(current, prevNotes);
  }, []);

  const loadListMeta = useCallback(async () => {
    const prevNotes = stateRef.current.notes;
    return await loadNoteListMeta();
  }, []);

  const updateListMeta = useCallback(async (tag, meta) => {
    const prevNotes = stateRef.current.notes;
    const current = await loadNoteListMeta();
    const updated = { ...current, [tag]: { ...(current[tag] || {}), ...meta } };
    await saveNoteListMeta(updated);
    commitSide("noteListMeta", updated);
    return updated;
  }, []);

  const updateNote = useCallback(async (noteId, changes) => {
    const prevNotes = stateRef.current.notes;
    const current = [...stateRef.current.notes];
    const idx = current.findIndex(n => n.id === noteId);
    if (idx === -1) return;
    // Content changes count as an edit (sorts it to the top); touchstone links don't
    const edited = ["text", "title", "tags", "hearted", "category", "listCategory"].some((k) => k in changes);
    current[idx] = { ...current[idx], ...changes, ...(edited ? { editedAt: Date.now() } : {}) };
    dispatch({ type: "MERGE", payload: { notes: current } });
    await commitNotes(current, prevNotes);
  }, []);

  const renameListTag = useCallback(async (oldTag, newTag) => {
    const prevNotes = stateRef.current.notes;
    const current = stateRef.current.notes.map(n => {
      if (!n.tags || !n.tags.includes(oldTag)) return n;
      return { ...n, tags: n.tags.map(t => t === oldTag ? newTag : t) };
    });
    dispatch({ type: "MERGE", payload: { notes: current } });
    await commitNotes(current, prevNotes);
    // Also migrate list meta
    const meta = await loadNoteListMeta();
    if (meta[oldTag]) {
      const updated = { ...meta, [newTag]: meta[oldTag] };
      delete updated[oldTag];
      await saveNoteListMeta(updated);
    commitSide("noteListMeta", updated);
      return updated;
    }
    return meta;
  }, []);

  return { importClickUp, importKeep, syncJournals, clearImports, removeNote, updateNoteSortOrders, loadListMeta, updateListMeta, updateNote, renameListTag };
}

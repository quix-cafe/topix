import { useState } from "react";

export function useTouchstoneIdealText({ touchstone, onUpdateTouchstoneEdits }) {
  const [editingIdealText, setEditingIdealText] = useState(false);
  const [idealTextDraft, setIdealTextDraft] = useState("");
  const [notesDraft, setNotesDraft] = useState("");
  const [versionsOpen, setVersionsOpen] = useState(false);

  return {
    editingIdealText,
    idealTextDraft,
    notesDraft,
    setEditingIdealText,
    setIdealTextDraft,
    setNotesDraft,
    setVersionsOpen,
    versionsOpen,
  };
}

import { useState } from "react";

export function useDetailPanel({
  selectedTopic,
  selectedTranscript,
  transcripts,
  adjustingBit,
  editingMode,
  touchstones,
  topics,
  setSelectedTopic,
  setAdjustingBit,
  setEditingMode,
  setActiveTab,
  onGoToMix,
  onGoToTouchstone,
  handleBoundaryChange,
  handleSplitBit,
  handleJoinBits,
  getMatchesForTopic,
  onAddToTouchstone,
  onRemoveFromTouchstone,
  onBaptize,
  onRename,
  onReparseTags,
  onCommuneBit,
  onDeleteBit,
  onApproveGap,
  onCreateTouchstone,
  onRecalcBitConnections,
}) {
  const [addToTouchstoneOpen, setAddToTouchstoneOpen] = useState(false);
  const [touchstoneSearch, setTouchstoneSearch] = useState("");
  const [addedFeedback, setAddedFeedback] = useState(null);
  const [baptizing, setBaptizing] = useState(false);
  const [communing, setCommuning] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");

  return {
    addToTouchstoneOpen,
    addedFeedback,
    baptizing,
    communing,
    renameValue,
    renaming,
    setAddToTouchstoneOpen,
    setAddedFeedback,
    setBaptizing,
    setCommuning,
    setRenameValue,
    setRenaming,
    setTouchstoneSearch,
    touchstoneSearch,
  };
}

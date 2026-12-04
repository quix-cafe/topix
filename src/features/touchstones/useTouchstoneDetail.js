import { useState, useEffect } from "react";
import { callOllama } from "../../llm/ollama";
import { useTouchstoneLLM } from "./useTouchstoneLLM";

export function useTouchstoneDetail({ touchstone, bits, allTouchstones, onSelectBit, onBack, onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, mergeTargets, processing, autoOpenMerge, onConsumeAutoOpenMerge, autoOpenRelate, onConsumeAutoOpenRelate, onUpdateTouchstoneEdits, onCommuneTouchstone, onPruneTouchstone, onToggleCoreBit, onSynthesizeTouchstone, onSaintInstance, onRelateTouchstone, onUnrelateTouchstone, onNavigateToTouchstone, notes, onGoToNote, universalCorrections, selectedModel, onGenerateTags }) {
  const [renamePending, setRenamePending] = useState(null);
  const [expandedInstances, setExpandedInstances] = useState(new Set((touchstone.instances || []).map((i) => i.bitId)));
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeResult, setMergeResult] = useState(null); // {accepted, rejected}
  const [relateOpen, setRelateOpen] = useState(false);
  const [relateSearch, setRelateSearch] = useState("");
  const [flowNeighborsOpen, setFlowNeighborsOpen] = useState(false);
  const [rejectedReasonsOpen, setRejectedReasonsOpen] = useState(false);
  const [matchedNotesOpen, setMatchedNotesOpen] = useState(false);
  const [correctionsOpen, setCorrectionsOpen] = useState(false);
  const [newCorrFrom, setNewCorrFrom] = useState("");
  const [newCorrTo, setNewCorrTo] = useState("");
  const [newReason, setNewReason] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const [newTagInput, setNewTagInput] = useState("");
  const isConfirmed = touchstone.category === "confirmed";
  const isPossible = touchstone.category === "possible";
  const instances = touchstone.instances || [];
  const avgPct = instances.length >= 2
    ? Math.round(instances.reduce((sum, i) => sum + (i.confidence || 0), 0) / instances.length * 100)
    : touchstone.matchInfo?.avgMatchPercentage || 0;

  const corrections = touchstone.corrections || [];
  const userReasons = touchstone.userReasons || [];
  const rejectedReasons = touchstone.rejectedReasons || [];

  // Apply word corrections to displayed text (touchstone-specific + universal)
  const applyCorrections = (text) => {
    if (!text) return text;
    let result = text;
    // Touchstone-specific corrections first
    for (const c of corrections) {
      result = result.replace(new RegExp(c.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), c.to);
    }
    // Universal corrections (skip those already covered by touchstone corrections)
    const tsFromSet = new Set(corrections.map(c => c.from.toLowerCase()));
    for (const c of universalCorrections || []) {
      if (tsFromSet.has(c.from.toLowerCase())) continue;
      try {
        const pattern = c.pattern ? c.from : c.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        result = result.replace(new RegExp(pattern, 'gi'), c.to);
      } catch {}
    }
    return result;
  };

  const {
    copyPromptOpen, setCopyPromptOpen,
    copyFeedback,
    pasteResponseType, setPasteResponseType,
    pasteText, setPasteText,
    sendingTo,
    llmResponse, setLlmResponse,
    sendPromptType, setSendPromptType,
    buildAndCopyPrompt,
    handlePasteSubmit,
    sendToProvider,
  } = useTouchstoneLLM({ touchstone, bits, instances, userReasons, rejectedReasons, notes, applyCorrections, onUpdateTouchstoneEdits });

  const addCorrection = () => {
    const from = newCorrFrom.trim();
    const to = newCorrTo.trim();
    if (!from || !to || from === to) return;
    onUpdateTouchstoneEdits?.(touchstone.id, { corrections: [...corrections, { from, to }] });
    setNewCorrFrom("");
    setNewCorrTo("");
  };

  const removeCorrection = (idx) => {
    onUpdateTouchstoneEdits?.(touchstone.id, { corrections: corrections.filter((_, i) => i !== idx) });
  };

  const addUserReason = () => {
    const reason = newReason.trim();
    if (!reason) return;
    if (userReasons.length >= 6) return;
    const updatedUserReasons = [...userReasons, reason];
    onUpdateTouchstoneEdits?.(touchstone.id, { userReasons: updatedUserReasons });
    setNewReason("");
  };

  const removeReason = (reason, llmIdx) => {
    const isUser = userReasons.includes(reason);
    if (isUser) {
      // Remove from userReasons only
      onUpdateTouchstoneEdits?.(touchstone.id, { userReasons: userReasons.filter((r) => r !== reason) });
    } else {
      // Remove LLM reason and add to rejectedReasons so it won't come back
      const updatedReasons = (touchstone.matchInfo?.reasons || []).filter((r) => r !== reason);
      onUpdateTouchstoneEdits?.(touchstone.id, { rejectedReasons: [...rejectedReasons, reason], reasons: updatedReasons });
    }
  };

  const unRejectReason = (reason) => {
    onUpdateTouchstoneEdits?.(touchstone.id, {
      rejectedReasons: rejectedReasons.filter((r) => r !== reason),
    });
  };

  useEffect(() => {
    if (autoOpenMerge) {
      setMergeOpen(true);
      onConsumeAutoOpenMerge?.();
    }
  }, [autoOpenMerge]);

  useEffect(() => {
    if (autoOpenRelate) {
      setRelateOpen(true);
      setRelateSearch("");
      onConsumeAutoOpenRelate?.();
    }
  }, [autoOpenRelate]);

  const handleAutoRename = async () => {
    const instanceBits = (touchstone.instances || []).map((i) => bits.find((b) => b.id === i.bitId)).filter(Boolean);
    if (instanceBits.length === 0) return;
    const combinedText = instanceBits.map((b, idx) => `[Instance ${idx + 1} from "${b.sourceFile}"]:\n${b.fullText}`).join("\n\n---\n\n");
    setRenamePending({ loading: true, suggested: null });
    try {
      const systemPrompt = "Name this recurring comedy bit based on these performances of the SAME joke. Provide a descriptive 5-8 word title that captures the core topic or punchline. Reply with ONLY the title text, nothing else. No quotes, no punctuation wrapping. Example: 'The Witness Protection Line at the DMV'";
      const userContent = `${instanceBits.length} performances of the same bit:\n\n${combinedText}`;
      const result = await callOllama(systemPrompt, userContent, null, selectedModel || "qwen3.5:9b", null, null, {
        label: "touchstone-rename",
        priority: "normal",
        ollamaOptions: { num_predict: 64, num_ctx: 4096 },
        rawText: true,
      });
      // callOllama returns parsed JSON; for a plain-text response, it may be a string or throw.
      // Extract the title from whatever we get back.
      let title = (typeof result === "string" ? result : (result?.message?.content || JSON.stringify(result) || ""))
        .replace(/<think>[\s\S]*?<\/think>/g, "")
        .replace(/^["'\s]+|["'\s]+$/g, "")
        .trim();
      setRenamePending({ loading: false, suggested: title || "" });
    } catch (err) {
      console.error("[Touchstone Rename] Error:", err);
      setRenamePending(null);
    }
  };

  const confirmRename = () => {
    const title = renamePending?.suggested?.trim();
    if (title && onRenameTouchstone) onRenameTouchstone(touchstone.id, title);
    setRenamePending(null);
  };

  const toggleExpand = (bitId) => {
    setExpandedInstances((prev) => { const next = new Set(prev); if (next.has(bitId)) next.delete(bitId); else next.add(bitId); return next; });
  };

  return {
    addCorrection,
    addUserReason,
    applyCorrections,
    avgPct,
    buildAndCopyPrompt,
    confirmRename,
    copyFeedback,
    copyPromptOpen,
    corrections,
    correctionsOpen,
    editingTitle,
    expandedInstances,
    flowNeighborsOpen,
    handleAutoRename,
    handlePasteSubmit,
    instances,
    keywordDraft,
    llmResponse,
    matchedNotesOpen,
    mergeOpen,
    mergeResult,
    mergeSearch,
    newCorrFrom,
    newCorrTo,
    newReason,
    newTagInput,
    pasteResponseType,
    pasteText,
    rejectedReasons,
    rejectedReasonsOpen,
    relateOpen,
    relateSearch,
    removeCorrection,
    removeReason,
    renamePending,
    sendPromptType,
    sendToProvider,
    sendingTo,
    setCopyPromptOpen,
    setCorrectionsOpen,
    setEditingTitle,
    setFlowNeighborsOpen,
    setKeywordDraft,
    setLlmResponse,
    setMatchedNotesOpen,
    setMergeOpen,
    setMergeResult,
    setMergeSearch,
    setNewCorrFrom,
    setNewCorrTo,
    setNewReason,
    setNewTagInput,
    setPasteResponseType,
    setPasteText,
    setRejectedReasonsOpen,
    setRelateOpen,
    setRelateSearch,
    setRenamePending,
    setSendPromptType,
    setTitleDraft,
    titleDraft,
    toggleExpand,
    unRejectReason,
    userReasons,
  };
}

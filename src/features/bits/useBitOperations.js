import { useCallback } from "react";
import { OLLAMA_URL } from "../../llm/ollama";
import { flushVaultSaves, saveVaultState } from "../../storage/database";
import { bitMetadata, reparseBitTags } from "../../api/jobs";
import { runServerJob } from "../../app/serverJobs";
import { prepareSplitUpdate, prepareJoinUpdate, applyBoundaryChange, applyTakeOverlap, applyScrollBoundary } from "../../engine/bitOperations";

export function useBitOperations(ctx, matchBitLiveRef, debouncedRevalidate) {
  const { dispatch, stateRef, embeddingStore } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  /** Background re-tag (tags/keywords from the new text) after a boundary edit. */
  const retag = (ids) => {
    const withText = ids.filter((id) => stateRef.current.topics.find((t) => t.id === id)?.fullText?.trim());
    if (!withText.length) return;
    flushVaultSaves().then(() => runServerJob(ctx, (model) => bitMetadata({ bit_ids: withText, model, mode: "retag" }),
      { label: "Re-tag", quiet: true }));
  };

  const handleSplitBit = useCallback(async (bitId, newBits) => {
    const s = stateRef.current;
    const { updatedTopics, updatedMatches, updatedTouchstones, bitsWithIds } = prepareSplitUpdate(bitId, newBits, s.topics, s.matches, s.touchstones);

    embeddingStore.invalidate(bitId);
    dispatch({ type: 'MERGE', payload: { topics: updatedTopics, matches: updatedMatches, touchstones: updatedTouchstones, editingMode: null, selectedTopic: null, lastSplitJoinTime: Date.now() } });

    try {
      await saveVaultState({ topics: updatedTopics, matches: updatedMatches, transcripts: s.transcripts, touchstones: updatedTouchstones });
    } catch (err) { console.error("Error saving split bits:", err); }

    // Name and match the pieces on the server after 60 s (so unwanted pieces can be deleted
    // first) — it keeps going if the tab closes.
    set('status', `Split into ${bitsWithIds.length} bits — they'll be named and matched in 60s (delete unwanted pieces first)`);
    await flushVaultSaves();
    runServerJob(ctx, (model) => bitMetadata({ bit_ids: bitsWithIds.map((b) => b.id), model, mode: "split_baptize", then_match: true, delay_s: 60 }),
      { label: "Split naming" });
  }, []);

  const handleJoinBits = useCallback(async (bitsToJoin, joinedBit) => {
    const s = stateRef.current;
    const { updatedTopics, updatedMatches, updatedTouchstones, completeBit } = prepareJoinUpdate(bitsToJoin, joinedBit, s.topics, s.matches, s.touchstones, s.selectedModel);

    for (const b of bitsToJoin) embeddingStore.invalidate(b.id);
    dispatch({ type: 'MERGE', payload: { topics: updatedTopics, matches: updatedMatches, touchstones: updatedTouchstones, editingMode: null, selectedTopic: null, lastSplitJoinTime: Date.now() } });

    try {
      await saveVaultState({ topics: updatedTopics, matches: updatedMatches, transcripts: s.transcripts, touchstones: updatedTouchstones });
    } catch (err) { console.error("Error saving joined bits:", err); }

    if (completeBit.fullText?.trim()) {
      // Name and match the joined bit on the server
      set('status', `Baptizing joined bit "${completeBit.title}"...`);
      await flushVaultSaves();
      await runServerJob(ctx, (model) => bitMetadata({ bit_ids: [completeBit.id], model, mode: "join_baptize", then_match: true }),
        { label: "Join naming" });
    }
  }, []);

  const handleBoundaryChange = useCallback(async (bitId, newPosition) => {
    const s = stateRef.current;
    const { updatedTopics } = applyBoundaryChange(bitId, newPosition, s.topics, s.transcripts);
    // Clear stale tags/keywords — text changed, old metadata no longer valid
    const clearedTopics = updatedTopics.map((t) => t.id === bitId ? { ...t, tags: [], keywords: [] } : t);
    embeddingStore.invalidate(bitId);
    dispatch({ type: 'MERGE', payload: { topics: clearedTopics, adjustingBit: null } });
    try {
      await saveVaultState({ topics: clearedTopics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones });
    } catch (err) { console.error("Error saving boundary change:", err); }
    debouncedRevalidate([bitId]);
    // Regenerate tags/keywords for the changed bit(s) on the server
    retag([bitId]);
  }, [debouncedRevalidate]);

  const handleTakeOverlap = useCallback(async (takerId, conflictingUpdates) => {
    const s = stateRef.current;
    const { updatedTopics, shrunkIds } = applyTakeOverlap(takerId, conflictingUpdates, s.topics, s.transcripts);
    // Clear stale tags/keywords on all affected bits
    const affectedIds = new Set([takerId, ...shrunkIds]);
    const clearedTopics = updatedTopics.map((t) => affectedIds.has(t.id) ? { ...t, tags: [], keywords: [] } : t);
    dispatch({ type: 'MERGE', payload: { topics: clearedTopics } });
    try {
      await saveVaultState({ topics: clearedTopics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones });
    } catch (err) { console.error("Error saving take overlap:", err); }
    debouncedRevalidate(shrunkIds);
    // Regenerate tags/keywords for the changed bit(s) on the server
    retag([...affectedIds]);
  }, [debouncedRevalidate]);

  const handleScrollBoundary = useCallback(async (bitId, nextBitId, direction) => {
    const s = stateRef.current;
    const result = applyScrollBoundary(bitId, nextBitId, direction, s.topics, s.transcripts);
    if (!result) return;
    const { updatedTopics, changedBitIds } = result;
    // Clear stale tags/keywords on all changed bits
    const changedSet = new Set(changedBitIds);
    const clearedTopics = updatedTopics.map((t) => changedSet.has(t.id) ? { ...t, tags: [], keywords: [] } : t);
    dispatch({ type: 'MERGE', payload: { topics: clearedTopics } });
    try {
      await saveVaultState({ topics: clearedTopics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones });
    } catch (err) { console.error("Error saving boundary scroll:", err); }
    debouncedRevalidate(changedBitIds);
    // Regenerate tags/keywords for the changed bit(s) on the server
    retag(changedBitIds);
  }, [debouncedRevalidate]);

  const handleGenerateTitle = useCallback(async (fullText) => {
    const model = stateRef.current.selectedModel;
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are a comedy writing assistant. Given a comedy bit transcript, generate a short punchy title (3-6 words). Focus on the TOPIC or PUNCHLINE — what is the joke fundamentally about?\n\nRULES:\n- Reply with ONLY the title text on a single line\n- No quotes, no punctuation wrapping, no explanation\n- No prefixes like \"Title:\" or \"Here's\"\n- Do not include any commentary, alternatives, or reasoning\n- Just the raw title words, nothing else" },
          { role: "user", content: fullText },
        ],
        stream: false,
        think: false,
        options: { num_predict: 64, num_ctx: 4096 },
      }),
    });
    if (!res.ok) throw new Error(`Ollama error ${res.status}`);
    const data = await res.json();
    return (data.message?.content || "")
      .replace(/<think>[\s\S]*?<\/think>/g, "")
      .replace(/^["'\s]+|["'\s]+$/g, "")
      .split("\n")[0]
      .replace(/^(title:\s*|here'?s?\s*(a\s*)?|suggested\s*title:\s*)/i, "")
      .replace(/^["'\s*]+|["'\s*]+$/g, "")
      .trim();
  }, []);

  const handleConfirmRename = useCallback(async (bitId, newTitle) => {
    const s = stateRef.current;
    const updatedTopics = s.topics.map((t) =>
      t.id === bitId
        ? { ...t, title: newTitle, editHistory: [...(t.editHistory || []), { timestamp: Date.now(), action: "autorename", details: { from: t.title, to: newTitle } }] }
        : t
    );
    dispatch({ type: 'MERGE', payload: { topics: updatedTopics } });
    await saveVaultState({ topics: updatedTopics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones });
  }, []);

  const handleBaptizeBit = useCallback(async (bitId) => {
    const bit = stateRef.current.topics.find((t) => t.id === bitId);
    if (!bit || !bit.fullText?.trim()) return;
    set('status', `Baptizing "${bit.title}" — parsing...`);
    await flushVaultSaves();
    const res = await runServerJob(ctx, (model) => bitMetadata({ bit_ids: [bitId], model, mode: "baptize", then_match: true }),
      { label: "Baptize" });
    if (res?.bit && stateRef.current.selectedTopic?.id === bitId) set('selectedTopic', res.bit);
  }, []);

  const handleReparseTags = useCallback(async (bitId) => {
    const bit = stateRef.current.topics.find((t) => t.id === bitId);
    if (!bit || !bit.fullText?.trim()) return;
    set('status', `Reparsing tags for "${bit.title}"...`);
    await flushVaultSaves();
    const res = await runServerJob(ctx, (model) => reparseBitTags(bitId, { model }), { label: "Tag reparse" });
    if (res?.tags?.length && stateRef.current.selectedTopic?.id === bitId) {
      set('selectedTopic', { ...stateRef.current.selectedTopic, tags: res.tags });
    }
  }, []);

  return {
    handleSplitBit, handleJoinBits, handleBoundaryChange,
    handleTakeOverlap, handleScrollBoundary,
    handleGenerateTitle, handleConfirmRename, handleBaptizeBit, handleReparseTags,
  };
}

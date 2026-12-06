import { useCallback } from "react";
import { flushVaultSaves, saveVaultState } from "../../storage/database";
import { autofixTouchstone, considerReasonRefresh, mergeTouchstones, modernizeTouchstoneTitles, refreshTouchstoneReasons, touchstoneThemeTags } from "../../api/jobs";
import { watchReasonRefresh } from "./useTouchstoneDetection";
import { runServerJob } from "../../app/serverJobs";
import { autoRelateTouchstones } from "../../engine/flowRelations";


/** What a rejected touchstone remembers about its bits, so detection can recognise the group
 * again after its bits are re-parsed or re-transcribed (they get new ids). */
function rejectionMemory(ts, topics) {
  const ids = [...new Set([...(ts.bitIds || []), ...(ts.instances || []).map((i) => i.bitId)])];
  const prior = ts.rejectedMemory || [];
  const known = new Set(prior.map((m) => m.bitId));
  return [...prior, ...ids.filter((id) => !known.has(id)).map((id) => {
    const b = (topics || []).find((t) => t.id === id);
    return { bitId: id, sourceFile: b?.sourceFile || null, title: b?.title || "", text: (b?.fullText || "").slice(0, 800) };
  })];
}

export function useTouchstoneHandlers(ctx) {
  const { dispatch, stateRef, touchstoneNameCache } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });
  const update = (field, fn) => dispatch({ type: 'UPDATE', field, fn });

  const onRenameTouchstone = useCallback((touchstoneId, newName) => {
    update('touchstones', (prev) => {
      const rename = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        const key = [...t.bitIds].sort().join(",");
        touchstoneNameCache.current.set(key, newName);
        return { ...t, name: newName, manualName: true };
      });
      return { confirmed: rename(prev.confirmed || []), possible: rename(prev.possible || []), rejected: rename(prev.rejected || []) };
    });
  }, []);

  const onRemoveTouchstone = useCallback((touchstoneId) => {
    update('touchstones', (prev) => {
      const fromConfirmedOrPossible = [...(prev.confirmed || []), ...(prev.possible || [])].find((t) => t.id === touchstoneId);
      const alreadyRejected = (prev.rejected || []).find((t) => t.id === touchstoneId);

      if (fromConfirmedOrPossible) {
        // Move to rejected, clear bitIds/instances
        return {
          confirmed: (prev.confirmed || []).filter((t) => t.id !== touchstoneId),
          possible: (prev.possible || []).filter((t) => t.id !== touchstoneId),
          rejected: [...(prev.rejected || []), { ...fromConfirmedOrPossible, category: "rejected", bitIds: [], instances: [],
            rejectedMemory: rejectionMemory(fromConfirmedOrPossible, stateRef.current.topics) }],
        };
      } else if (alreadyRejected) {
        // Already rejected — just clear bitIds/instances
        return {
          ...prev,
          rejected: (prev.rejected || []).map((t) =>
            t.id === touchstoneId ? { ...t, bitIds: [], instances: [] } : t
          ),
        };
      }
      return prev;
    });

    // Remove rejected touchstone from all flow relations
    update('touchstones', (prev) => {
      const stripRelation = (list) => list.map((t) => {
        const related = t.relatedTouchstoneIds || [];
        const manual = t.manualFlowLinks || [];
        const relChanged = related.includes(touchstoneId);
        const manualChanged = manual.includes(touchstoneId);
        if (!relChanged && !manualChanged) return t;
        return { ...t, relatedTouchstoneIds: related.filter((id) => id !== touchstoneId), manualFlowLinks: manual.filter((id) => id !== touchstoneId) };
      });
      return { confirmed: stripRelation(prev.confirmed || []), possible: stripRelation(prev.possible || []), rejected: prev.rejected || [], _unlinkedPairs: prev._unlinkedPairs || [] };
    });

    // Unlink notes that were matched to this touchstone
    update('notes', (prev) =>
      prev.map((n) => n.matchedTouchstoneId === touchstoneId ? { ...n, matchedTouchstoneId: null, matchScore: null } : n)
    );
  }, []);

  const onConfirmTouchstone = useCallback((touchstoneId) => {
    update('touchstones', (prev) => {
      const fromPossible = (prev.possible || []).find((t) => t.id === touchstoneId);
      if (!fromPossible) return prev;
      return {
        confirmed: [...(prev.confirmed || []), { ...fromPossible, category: "confirmed" }],
        possible: (prev.possible || []).filter((t) => t.id !== touchstoneId),
        rejected: prev.rejected || [],
      };
    });
  }, []);

  const onRestoreTouchstone = useCallback((touchstoneId) => {
    update('touchstones', (prev) => {
      const fromRejected = (prev.rejected || []).find((t) => t.id === touchstoneId);
      if (!fromRejected) return prev;
      return {
        confirmed: prev.confirmed || [],
        possible: [...(prev.possible || []), { ...fromRejected, category: "possible" }],
        rejected: (prev.rejected || []).filter((t) => t.id !== touchstoneId),
      };
    });
  }, []);

  const onRemoveInstance = useCallback((touchstoneId, bitId) => {
    update('touchstones', (prev) => {
      const removeFrom = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        const newInstances = t.instances.filter((i) => i.bitId !== bitId);
        const newBitIds = t.bitIds.filter((id) => id !== bitId);
        if (newInstances.length === 0) return null;
        return { ...t, instances: newInstances, bitIds: newBitIds, frequency: newInstances.length };
      }).filter(Boolean);
      return { confirmed: removeFrom(prev.confirmed || []), possible: removeFrom(prev.possible || []), rejected: removeFrom(prev.rejected || []) };
    });
  }, []);

  const onUpdateInstanceRelationship = useCallback((touchstoneId, bitId, newRelationship) => {
    update('touchstones', (prev) => {
      const updateIn = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        return { ...t, instances: t.instances.map((i) => i.bitId === bitId ? { ...i, relationship: newRelationship } : i) };
      });
      return { confirmed: updateIn(prev.confirmed || []), possible: updateIn(prev.possible || []), rejected: updateIn(prev.rejected || []) };
    });
  }, []);

  /** LLM-verified merge on the server: accepted bits join the target, the source is removed. */
  /** `trusted`: an external LLM already called them the same joke — merge without the local check. */
  const onMergeTouchstone = useCallback(async (sourceTouchstoneId, targetTouchstoneId, { trusted = false, by = null } = {}) => {
    const res = await runServerJob(ctx, (model) => mergeTouchstones({ source_id: sourceTouchstoneId, target_id: targetTouchstoneId, model, trusted, by }),
      { exclusive: true, label: "Merge" });
    return res ? { accepted: res.accepted || 0, rejected: res.rejected || 0 } : { accepted: 0, rejected: 0 };
  }, []);

  /** Re-verify a touchstone on the server: new "why matched" reasons, re-scored / dropped candidates. */
  const onRefreshReasons = useCallback(async (touchstoneId) => {
    const res = await runServerJob(ctx, (model) => refreshTouchstoneReasons(touchstoneId, { model }),
      { exclusive: true, label: "Refresh reasons" });
    if (!res) throw new Error("Refresh reasons did not complete");
    return res;
  }, []);

  /** Local autofix: center → judge every performance → overlap check → ideal text → prune. → report */
  const onAutofixTouchstone = useCallback(async (touchstoneId) => {
    const res = await runServerJob(ctx, (model) => autofixTouchstone(touchstoneId, { model }),
      { exclusive: true, label: "Autofix" });
    if (!res) throw new Error("Autofix did not complete");
    return res;
  }, []);

  const onUpdateTouchstoneEdits = useCallback(async (touchstoneId, edits) => {
    update('touchstones', (prev) => {
      const updateIn = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        const updated = { ...t };
        if (edits.corrections !== undefined) updated.corrections = edits.corrections;
        if (edits.userReasons !== undefined) updated.userReasons = edits.userReasons;
        if (edits.rejectedReasons !== undefined) updated.rejectedReasons = edits.rejectedReasons;
        if (edits.instances !== undefined) updated.instances = edits.instances;
        if (edits.matchInfo !== undefined) updated.matchInfo = edits.matchInfo;
        else if (edits.reasons !== undefined) updated.matchInfo = { ...updated.matchInfo, reasons: edits.reasons };
        if (edits.idealText !== undefined) updated.idealText = edits.idealText;
        if (edits.manualIdealText !== undefined) updated.manualIdealText = edits.manualIdealText;
        if (edits.idealTextNotes !== undefined) updated.idealTextNotes = edits.idealTextNotes;
        if (edits.idealTextVersions !== undefined) updated.idealTextVersions = edits.idealTextVersions;
        if (edits.highEndCommunionResults !== undefined) updated.highEndCommunionResults = edits.highEndCommunionResults;
        if (edits.highEndVerifyResults !== undefined) updated.highEndVerifyResults = edits.highEndVerifyResults;
        if (edits.autofixSuggestions !== undefined) updated.autofixSuggestions = edits.autofixSuggestions;
        if (edits.name !== undefined) {
          updated.name = edits.name;
          const key = [...updated.bitIds].sort().join(",");
          touchstoneNameCache.current.set(key, edits.name);
        }
        if (edits.manualName !== undefined) updated.manualName = edits.manualName;
        if (edits.keyword !== undefined) updated.keyword = edits.keyword;
        if (edits.themeTags !== undefined) updated.themeTags = edits.themeTags;
        if (edits.autoNamed !== undefined) updated.autoNamed = edits.autoNamed;
        return updated;
      });
      return { confirmed: updateIn(prev.confirmed || []), possible: updateIn(prev.possible || []), rejected: updateIn(prev.rejected || []) };
    });
    const s = stateRef.current;
    try { await saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones }); } catch {}
  }, []);

  /** 1-3 theme tags for one touchstone (server job). */
  const onGenerateTags = useCallback(async (touchstoneId) => {
    await runServerJob(ctx, (model) => touchstoneThemeTags({ model, touchstone_ids: [touchstoneId] }),
      { exclusive: true, label: "Tag generation" });
  }, []);

  /** Theme tags for every untagged confirmed/possible touchstone; returns how many were tagged. */
  const onGenerateAllTags = useCallback(async () => {
    const res = await runServerJob(ctx, (model) => touchstoneThemeTags({ model }), { exclusive: true, label: "Tag generation" });
    return res?.tagged || 0;
  }, []);

  const onSaintInstance = useCallback((touchstoneId, bitId, newStatus) => {
    const prev = stateRef.current.touchstones;
    const updateIn = (list) => list.map((t) => {
      if (t.id !== touchstoneId) return t;
      // A grade you set by hand is yours: models don't overrule it, and erosion respects it
      const updated = { ...t, instances: t.instances.map((inst) => inst.bitId === bitId ? { ...inst, communionStatus: newStatus, userGraded: true } : inst) };
      // Sainted bits automatically become core bits (yours)
      if (newStatus === 'sainted' && !(t.coreBitIds || []).includes(bitId)) {
        updated.coreBitIds = [...(t.coreBitIds || []), bitId];
        updated.userCoreBitIds = [...new Set([...(t.userCoreBitIds || []), bitId])];
      }
      return updated;
    });
    const updatedTouchstones = { confirmed: updateIn(prev.confirmed || []), possible: updateIn(prev.possible || []), rejected: updateIn(prev.rejected || []) };
    set('touchstones', updatedTouchstones);
    const s2 = stateRef.current;
    saveVaultState({ topics: s2.topics, matches: s2.matches, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);
  }, []);

  const onRemoveFromTouchstone = useCallback(async (bitId, touchstoneId) => {
    update('touchstones', (prev) => {
      const removeFrom = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        const kept = t.bitIds.filter((id) => id !== bitId);
        if (kept.length < 2) return null;
        return {
          ...t, bitIds: kept,
          instances: t.instances.filter((i) => i.bitId !== bitId),
          frequency: kept.length,
          sourceCount: new Set(t.instances.filter((i) => i.bitId !== bitId).map((i) => i.sourceFile)).size,
          removedBitIds: [...new Set([...(t.removedBitIds || []), bitId])],
        };
      }).filter(Boolean);
      return { confirmed: removeFrom(prev.confirmed || []), possible: removeFrom(prev.possible || []), rejected: removeFrom(prev.rejected || []) };
    });
    setTimeout(async () => {
      const s = stateRef.current;
      try { await saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones }); } catch {}
    }, 100);
  }, []);

  const onAddToTouchstone = useCallback(async (bitId, touchstoneId) => {
    const bit = stateRef.current.topics.find((t) => t.id === bitId);
    if (!bit) return;
    update('touchstones', (prev) => {
      const addTo = (list) => list.map((t) => {
        if (t.id !== touchstoneId) return t;
        if (t.bitIds.includes(bitId)) return t;
        return {
          ...t,
          // Added by hand: your call (sainted, yours), and no longer on the removed list
          instances: [...t.instances, { bitId, sourceFile: bit.sourceFile, title: bit.title, instanceNumber: t.instances.length + 1, confidence: 1, relationship: "same_bit", communionStatus: "sainted", userGraded: true }],
          bitIds: [...t.bitIds, bitId],
          removedBitIds: (t.removedBitIds || []).filter((x) => x !== bitId),
          frequency: t.instances.length + 1,
          sourceCount: new Set([...t.instances.map((i) => i.sourceFile), bit.sourceFile]).size,
          autoNamed: t.autoNamed,
        };
      });
      return { confirmed: addTo(prev.confirmed || []), possible: addTo(prev.possible || []), rejected: addTo(prev.rejected || []) };
    });
    setTimeout(async () => {
      const s = stateRef.current;
      try {
        await saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones });
        // Once saved, the server refreshes "why matched" if the touchstone has no reasons yet
        // or has grown ≥ 25 % (services/reason_refresh.py).
        if (await flushVaultSaves()) {
          const { job } = await considerReasonRefresh({ touchstone_ids: [touchstoneId], model: s.selectedModel });
          if (job) watchReasonRefresh(job, (field, value) => dispatch({ type: 'SET', field, value }));
        }
      } catch {}
    }, 100);
  }, []);

  const onRelateTouchstone = useCallback((sourceId, targetId) => {
    update('touchstones', (prev) => {
      const link = (list) => list.map((t) => {
        if (t.id === sourceId) {
          const existing = t.relatedTouchstoneIds || [];
          if (existing.includes(targetId)) return t;
          const manualExisting = t.manualFlowLinks || [];
          return { ...t, relatedTouchstoneIds: [...existing, targetId], manualFlowLinks: manualExisting.includes(targetId) ? manualExisting : [...manualExisting, targetId] };
        }
        if (t.id === targetId) {
          const existing = t.relatedTouchstoneIds || [];
          if (existing.includes(sourceId)) return t;
          const manualExisting = t.manualFlowLinks || [];
          return { ...t, relatedTouchstoneIds: [...existing, sourceId], manualFlowLinks: manualExisting.includes(sourceId) ? manualExisting : [...manualExisting, sourceId] };
        }
        return t;
      });
      return { confirmed: link(prev.confirmed || []), possible: link(prev.possible || []), rejected: link(prev.rejected || []) };
    });
    setTimeout(async () => {
      const s = stateRef.current;
      try { await saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones }); } catch {}
    }, 100);
  }, []);

  const onUnrelateTouchstone = useCallback((sourceId, targetId) => {
    update('touchstones', (prev) => {
      const unlink = (list) => list.map((t) => {
        if (t.id === sourceId) return { ...t, relatedTouchstoneIds: (t.relatedTouchstoneIds || []).filter((id) => id !== targetId), manualFlowLinks: (t.manualFlowLinks || []).filter((id) => id !== targetId) };
        if (t.id === targetId) return { ...t, relatedTouchstoneIds: (t.relatedTouchstoneIds || []).filter((id) => id !== sourceId), manualFlowLinks: (t.manualFlowLinks || []).filter((id) => id !== sourceId) };
        return t;
      });
      // Track as manually unlinked so auto-relate won't re-link
      const pairKey = [sourceId, targetId].sort().join(":");
      const existingUnlinked = prev._unlinkedPairs || [];
      const unlinkedPairs = existingUnlinked.includes(pairKey) ? existingUnlinked : [...existingUnlinked, pairKey];
      return {
        confirmed: unlink(prev.confirmed || []),
        possible: unlink(prev.possible || []),
        rejected: unlink(prev.rejected || []),
        _unlinkedPairs: unlinkedPairs,
      };
    });
    setTimeout(async () => {
      const s = stateRef.current;
      try { await saveVaultState({ topics: s.topics, matches: s.matches, transcripts: s.transcripts, touchstones: s.touchstones }); } catch {}
    }, 100);
  }, []);

  const onAutoRelateAll = useCallback(() => {
    const s = stateRef.current;
    const result = autoRelateTouchstones(s.touchstones, s.topics);
    if (result !== s.touchstones) {
      set('touchstones', result);
      setTimeout(async () => {
        const s2 = stateRef.current;
        try { await saveVaultState({ topics: s2.topics, matches: s2.matches, transcripts: s2.transcripts, touchstones: s2.touchstones }); } catch {}
      }, 100);
    }
    return result !== s.touchstones;
  }, []);

  const onToggleCoreBit = useCallback((touchstoneId, bitId) => {
    const prev = stateRef.current.touchstones;
    const updateIn = (list) => list.map((t) => {
      if (t.id !== touchstoneId) return t;
      const core = new Set(t.coreBitIds || []);
      const mine = new Set(t.userCoreBitIds || []); // stars you set yourself outrank any model's verdict
      if (core.has(bitId)) { core.delete(bitId); mine.delete(bitId); } else { core.add(bitId); mine.add(bitId); }
      return { ...t, coreBitIds: [...core], userCoreBitIds: [...mine] };
    });
    const updatedTouchstones = { confirmed: updateIn(prev.confirmed || []), possible: updateIn(prev.possible || []), rejected: updateIn(prev.rejected || []) };
    set('touchstones', updatedTouchstones);
    const s2 = stateRef.current;
    saveVaultState({ topics: s2.topics, matches: s2.matches, transcripts: s2.transcripts, touchstones: updatedTouchstones }).catch(console.error);
  }, []);

  const onRejectCoreless = useCallback(() => {
    const s = stateRef.current;
    const rejectedIds = [];

    update('touchstones', (prev) => {
      const toReject = [];
      const keepConfirmed = [];
      const keepPossible = [];

      for (const t of (prev.confirmed || [])) {
        const hasCore = (t.coreBitIds || []).length > 0;
        const hasSainted = (t.instances || []).some((i) => i.communionStatus === 'sainted');
        if (!hasCore && !hasSainted) { toReject.push({ ...t, category: 'rejected' }); rejectedIds.push(t.id); }
        else keepConfirmed.push(t);
      }
      for (const t of (prev.possible || [])) {
        const hasCore = (t.coreBitIds || []).length > 0;
        const hasSainted = (t.instances || []).some((i) => i.communionStatus === 'sainted');
        if (!hasCore && !hasSainted) { toReject.push({ ...t, category: 'rejected' }); rejectedIds.push(t.id); }
        else keepPossible.push(t);
      }

      if (toReject.length === 0) return prev;

      // Strip rejected touchstones from flow relations
      const rejSet = new Set(rejectedIds);
      const stripRelation = (list) => list.map((t) => {
        const related = (t.relatedTouchstoneIds || []).filter((id) => !rejSet.has(id));
        const manual = (t.manualFlowLinks || []).filter((id) => !rejSet.has(id));
        const relChanged = related.length !== (t.relatedTouchstoneIds || []).length;
        const manualChanged = manual.length !== (t.manualFlowLinks || []).length;
        if (!relChanged && !manualChanged) return t;
        return { ...t, relatedTouchstoneIds: related, manualFlowLinks: manual };
      });

      return {
        confirmed: stripRelation(keepConfirmed),
        possible: stripRelation(keepPossible),
        rejected: [...(prev.rejected || []), ...toReject],
        _unlinkedPairs: prev._unlinkedPairs || [],
      };
    });

    if (rejectedIds.length > 0) {
      set('status', `Rejected ${rejectedIds.length} touchstone(s) with no core/sainted bits.`);
      setTimeout(async () => {
        const s2 = stateRef.current;
        try { await saveVaultState({ topics: s2.topics, matches: s2.matches, transcripts: s2.transcripts, touchstones: s2.touchstones }); } catch {}
      }, 100);
    }
    return rejectedIds.length;
  }, []);

  // One-time modernize: rename every auto-generated (non-manual) touchstone title via
  // the selected model using ideal text + why-matched reasons. Writes name with
  // manualName:false / autoNamed:true so the "edited" badge stays off.
  /** Retitle every touchstone whose name wasn't set by hand (server job); returns how many. */
  const onModernizeTitles = useCallback(async () => {
    const res = await runServerJob(ctx, (model) => modernizeTouchstoneTitles({ model }), { exclusive: true, label: "Modernize titles" });
    return res?.done || 0;
  }, []);

  return {
    onRenameTouchstone, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone,
    onRemoveInstance, onUpdateInstanceRelationship,
    onMergeTouchstone, onRefreshReasons, onAutofixTouchstone, onUpdateTouchstoneEdits,
    onSaintInstance, onRemoveFromTouchstone, onAddToTouchstone,
    onRelateTouchstone, onUnrelateTouchstone, onAutoRelateAll, onToggleCoreBit, onRejectCoreless,
    onGenerateTags, onGenerateAllTags,
    onModernizeTitles,
  };
}

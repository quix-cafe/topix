import { useState, useMemo, useEffect, useRef } from "react";
import { useHashParam } from "../../shared/useHashParam";

export function useTouchstonePanel({
  touchstones, bits, matches, notes, onSelectBit, onHunt, onRectifyOverlaps, huntProgress, processing,
  onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onCreateTouchstone,
  onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, onUpdateTouchstoneEdits,
  onCommuneTouchstone, onSynthesizeTouchstone, onMassTouchstoneCommunion, onPruneTouchstone, onMassPrune, onRecalcScores, onCullWeakMatches, onSaintInstance, onToggleCoreBit,
  onRelateTouchstone, onUnrelateTouchstone, onAutoRelateAll, onRejectCoreless, onRedetect, onAbsorbUnmatched,
  onGenerateTags, onGenerateAllTags, onModernizeTitles,
  initialTouchstoneId, onConsumeInitialTouchstone, onGoToNote,
  universalCorrections,
  selectedModel,
}) {
  const [selectedTouchstoneId, setSelectedTouchstoneIdRaw] = useHashParam("tsid", "", { pushHistory: true });
  const savedScrollY = useRef(0);
  const prevTouchstoneId = useRef(selectedTouchstoneId);
  const setSelectedTouchstoneId = (id) => {
    if (id) {
      savedScrollY.current = window.scrollY;
      setSelectedTouchstoneIdRaw(id);
      window.scrollTo(0, 0);
    } else {
      setSelectedTouchstoneIdRaw("");
      requestAnimationFrame(() => window.scrollTo(0, savedScrollY.current));
    }
  };

  // Restore scroll when navigating back via browser back button (popstate updates value directly)
  useEffect(() => {
    if (prevTouchstoneId.current && !selectedTouchstoneId) {
      requestAnimationFrame(() => window.scrollTo(0, savedScrollY.current));
    }
    prevTouchstoneId.current = selectedTouchstoneId;
  }, [selectedTouchstoneId]);

  const [autoOpenMerge, setAutoOpenMerge] = useState(false);
  const [autoOpenRelate, setAutoOpenRelate] = useState(false);
  const [creatingFrom, setCreatingFrom] = useState(null); // bit to seed new touchstone
  const [touchstoneFilter, setTouchstoneFilter] = useHashParam("tf", "");
  const [selectedTag, setSelectedTag] = useHashParam("tt", "");
  const [newTouchstoneName, setNewTouchstoneName] = useState("");

  // Navigate to a specific touchstone from external (e.g. DetailPanel)
  useEffect(() => {
    if (!initialTouchstoneId) return;
    setSelectedTouchstoneIdRaw(initialTouchstoneId);
    window.scrollTo(0, 0);
    onConsumeInitialTouchstone?.();
  }, [initialTouchstoneId]);

  const sortByInstances = (list) => [...list].sort((a, b) => (b.instances?.length || 0) - (a.instances?.length || 0));
  const confirmed = useMemo(() => sortByInstances(touchstones?.confirmed || []), [touchstones?.confirmed]);
  const possible = useMemo(() => sortByInstances(touchstones?.possible || []), [touchstones?.possible]);
  const rejected = useMemo(() => touchstones?.rejected || [], [touchstones?.rejected]);
  const allTouchstones = useMemo(() => [...confirmed, ...possible, ...rejected], [confirmed, possible, rejected]);

  // Build tag cloud from confirmed + possible touchstones
  const tagCloud = useMemo(() => {
    const counts = new Map();
    for (const ts of [...confirmed, ...possible]) {
      for (const tag of (ts.themeTags || [])) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()].filter(([, count]) => count > 2).sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  }, [confirmed, possible]);

  // Look up selected touchstone from live data
  const selectedTouchstone = selectedTouchstoneId
    ? allTouchstones.find((t) => t.id === selectedTouchstoneId) || null
    : null;

  return {
    allTouchstones,
    autoOpenMerge,
    autoOpenRelate,
    confirmed,
    creatingFrom,
    newTouchstoneName,
    possible,
    rejected,
    selectedTag,
    selectedTouchstone,
    selectedTouchstoneId,
    setAutoOpenMerge,
    setAutoOpenRelate,
    setCreatingFrom,
    setNewTouchstoneName,
    setSelectedTag,
    setSelectedTouchstoneId,
    setTouchstoneFilter,
    tagCloud,
    touchstoneFilter,
  };
}

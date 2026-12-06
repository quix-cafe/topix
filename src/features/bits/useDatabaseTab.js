import { useState, useMemo, useCallback } from "react";
import { useHashParam, useHashParamSet } from "../../shared/useHashParam";

export function useDatabaseTab({
  topics,
  setSelectedTopic,
  getMatchesForTopic,
  touchstones,
  onAddToTouchstone,
}) {
  const [shuffleKey, setShuffleKey] = useState(0);
  const [search, setSearch] = useHashParam("bs", "");
  const [selectedTags, setSelectedTags] = useHashParamSet("bt");
  const [tagsOpen, setTagsOpen] = useState(() => selectedTags.size > 0);
  const [tagSearch, setTagSearch] = useState("");
  const [showMaybes, setShowMaybes] = useState(false);

  // Map bit IDs to their touchstone names
  const bitToTouchstone = useMemo(() => {
    const map = new Map();
    for (const cat of ["confirmed", "possible"]) {
      for (const ts of touchstones?.[cat] || []) {
        for (const id of ts.bitIds || []) {
          map.set(id, ts.name || ts.manualName || "unnamed");
        }
      }
    }
    return map;
  }, [touchstones]);
  const touchstoneBitIds = useMemo(() => new Set(bitToTouchstone.keys()), [bitToTouchstone]);

  // Touchstone lookup for tag results
  const bitTouchstoneMap = useMemo(() => {
    const map = new Map();
    const allTs = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
    for (const ts of allTs) {
      for (const inst of ts.instances || []) {
        if (!map.has(inst.bitId)) map.set(inst.bitId, []);
        map.get(inst.bitId).push(ts);
      }
    }
    return map;
  }, [touchstones]);

  // Tag counts (> 3 instances)
  const tagCounts = useMemo(() => {
    const counts = {};
    topics.forEach((t) => (t.tags || []).forEach((tag) => {
      const normalized = tag.trim().replace(/\s+/g, "-").toLowerCase();
      if (normalized) counts[normalized] = (counts[normalized] || 0) + 1;
    }));
    return Object.entries(counts)
      .filter(([, count]) => count > 3)
      .sort((a, b) => b[1] - a[1]);
  }, [topics]);

  const filteredTagCounts = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return tagCounts;
    return tagCounts.filter(([tag]) => tag.includes(q));
  }, [tagCounts, tagSearch]);

  // Bits matching selected tags (OR logic)
  const tagFilteredBits = useMemo(() => {
    if (selectedTags.size === 0) return [];
    return topics.filter((t) => {
      const bitTags = new Set((t.tags || []).map((tag) => tag.trim().replace(/\s+/g, "-").toLowerCase()));
      for (const st of selectedTags) {
        if (bitTags.has(st)) return true;
      }
      return false;
    }).sort((a, b) => {
      if (a.sourceFile !== b.sourceFile) return (a.sourceFile || "").localeCompare(b.sourceFile || "");
      return (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0);
    });
  }, [topics, selectedTags]);

  const toggleTag = (tag) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  // Search results — when search is active, show all matching bits
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    let matcher;
    if (q.includes("*")) {
      const pattern = q.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      const re = new RegExp(pattern);
      matcher = (s) => re.test(s);
    } else {
      matcher = (s) => s.includes(q);
    }
    return topics.filter((t) =>
      matcher((t.title || "").toLowerCase()) ||
      matcher((t.summary || "").toLowerCase()) ||
      matcher((t.fullText || "").toLowerCase()) ||
      matcher((t.sourceFile || "").toLowerCase())
    );
  }, [topics, search]);

  // Bits with "maybe" touchstone connections — not in any TS but matched to TS members
  const maybeBits = useMemo(() => {
    const orphans = topics.filter((t) => !touchstoneBitIds.has(t.id));
    const result = [];
    for (const bit of orphans) {
      const topicMatches = getMatchesForTopic(bit.id);
      let bestPct = 0;
      const matchedTs = new Map();
      for (const m of topicMatches) {
        const otherId = m.sourceId === bit.id ? m.targetId : m.sourceId;
        const tsList = bitTouchstoneMap.get(otherId);
        if (tsList) {
          const pct = m.matchPercentage || (m.confidence || 0) * 100;
          if (pct > bestPct) bestPct = pct;
          for (const ts of tsList) {
            if ((ts.removedBitIds || []).includes(bit.id)) continue; // not where it was rejected
            if (!matchedTs.has(ts.id) || matchedTs.get(ts.id).matchPct < pct) {
              matchedTs.set(ts.id, { ...ts, matchPct: pct });
            }
          }
        }
      }
      if (matchedTs.size > 0) result.push({ bit, bestPct, matchedTs: [...matchedTs.values()].sort((a, b) => b.matchPct - a.matchPct) });
    }
    result.sort((a, b) => b.bestPct - a.bestPct);
    return result;
  }, [topics, touchstoneBitIds, getMatchesForTopic, bitTouchstoneMap]);

  // Get bits NOT in any touchstone, then shuffle and take 20
  const displayedBits = useMemo(() => {
    const orphans = topics.filter((t) => !touchstoneBitIds.has(t.id));
    const arr = [...orphans];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr.slice(0, 20);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topics, touchstoneBitIds, shuffleKey]);

  const orphanCount = useMemo(() =>
    topics.filter((t) => !touchstoneBitIds.has(t.id)).length,
    [topics, touchstoneBitIds]
  );

  const reshuffle = useCallback(() => setShuffleKey((k) => k + 1), []);

  return {
    bitToTouchstone,
    bitTouchstoneMap,
    displayedBits,
    filteredTagCounts,
    maybeBits,
    orphanCount,
    reshuffle,
    search,
    searchResults,
    selectedTags,
    setSearch,
    setSelectedTags,
    setShowMaybes,
    setTagSearch,
    setTagsOpen,
    showMaybes,
    tagCounts,
    tagFilteredBits,
    tagSearch,
    tagsOpen,
    toggleTag,
    touchstoneBitIds,
  };
}

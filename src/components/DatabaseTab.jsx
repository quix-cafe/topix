import { useState, useMemo, useCallback } from "react";
import { useHashParam, useHashParamSet } from "../hooks/useHashParam";
import { parseFilenameClient, ratingColor, RATING_FONT } from "../utils/filenameUtils";



export function DatabaseTab({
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

  if (topics.length === 0) {
    return (
      <div className="empty-state">
        No bits parsed yet. Sync transcripts and hit Parse.
      </div>
    );
  }

  // When tags are selected, show tag results instead of normal bit list
  const showingTagResults = tagsOpen && selectedTags.size > 0;
  const showingMaybes = showMaybes && !searchResults && !showingTagResults;
  const bitsToShow = showingTagResults ? tagFilteredBits : (searchResults || (showingMaybes ? maybeBits.map(m => m.bit) : displayedBits));

  return (
    <div>
      {/* Unified Toolbar */}
      <div className="bits-toolbar">
        <div className="bits-search-wrap">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bits by title, summary, text, or source (supports * wildcard)..."
            className="play-search-input"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="play-search-clear"
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <button
            onClick={() => setTagsOpen(!tagsOpen)}
            className={`play-filter-btn ${tagsOpen || selectedTags.size > 0 ? "active" : ""}`}
          >
            Tags
            <span className="play-filter-count">
              {selectedTags.size > 0 ? `${selectedTags.size} active` : tagCounts.length}
            </span>
          </button>

          {!searchResults && maybeBits.length > 0 && (
            <button
              onClick={() => { setShowMaybes(!showMaybes); if (!showMaybes) setTagsOpen(false); }}
              className={`play-filter-btn ${showingMaybes ? "active" : ""}`}
            >
              Maybes
              <span className="play-filter-count">{maybeBits.length}</span>
            </button>
          )}

          {!searchResults && !showingMaybes && !showingTagResults && (
            <button className="btn-sm" onClick={reshuffle} style={{ padding: "5px 12px" }}>
              Reshuffle
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Tag Filter Drawer */}
      {tagsOpen && tagCounts.length > 0 && (
        <div className={`bits-tag-drawer ${selectedTags.size > 0 ? "active" : ""}`}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ position: "relative", flex: 1, minWidth: 220, maxWidth: 360 }}>
              <input
                type="text"
                value={tagSearch}
                onChange={(e) => setTagSearch(e.target.value)}
                placeholder="Filter tags..."
                className="dark-input"
                style={{ width: "100%", paddingRight: 28 }}
              />
              {tagSearch && (
                <button
                  onClick={() => setTagSearch("")}
                  className="play-search-clear"
                  style={{ fontSize: 13 }}
                >
                  ✕
                </button>
              )}
            </div>
            {selectedTags.size > 0 && (
              <>
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  {tagFilteredBits.length} bit{tagFilteredBits.length !== 1 ? "s" : ""} matching{" "}
                  {[...selectedTags].map((t) => `#${t}`).join(" | ")}
                </span>
                <button
                  onClick={() => setSelectedTags(new Set())}
                  className="btn-sm btn-red"
                >
                  Clear Tags
                </button>
              </>
            )}
          </div>

          <div className="bits-tag-cloud">
            {filteredTagCounts.map(([tag, count]) => {
              const active = selectedTags.has(tag);
              return (
                <span
                  key={tag}
                  className={`bits-tag-chip ${active ? "active" : ""}`}
                  onClick={() => toggleTag(tag)}
                >
                  {tag} ({count})
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Results Summary Bar */}
      <div className="bits-results-bar">
        <span>
          {showingTagResults
            ? `${tagFilteredBits.length} bit${tagFilteredBits.length !== 1 ? "s" : ""} matching selected tags`
            : searchResults
              ? `${searchResults.length} result${searchResults.length !== 1 ? "s" : ""} for "${search.trim()}"`
              : showingMaybes
                ? `${maybeBits.length} unassigned bit${maybeBits.length !== 1 ? "s" : ""} with touchstone match candidates`
                : `${orphanCount} unassigned bits — showing 20 random`
          }
        </span>
        <span className="mono" style={{ fontSize: 11.5 }}>
          {topics.length} total bits
        </span>
      </div>

      {/* Responsive Full-Width Bit Grid */}
      <div className="bits-grid">
        {bitsToShow.map((topic) => (
          <div key={topic.id} className="card bits-card" onClick={() => setSelectedTopic(topic)}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0, flexWrap: "wrap" }}>
                <span className="bits-card-title">{topic.title}</span>
                {bitToTouchstone.has(topic.id) && (
                  <span className="bits-ts-badge" title={bitToTouchstone.get(topic.id)}>
                    {bitToTouchstone.get(topic.id)}
                  </span>
                )}
              </div>
              {(() => {
                const p = parseFilenameClient(topic.sourceFile || "");
                const rc = ratingColor(p.rating);
                return (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    {p.rating && (
                      <span style={{ padding: "1px 5px", borderRadius: 4, background: rc.bg, color: rc.fg, fontWeight: 700, fontSize: 10, ...RATING_FONT }}>
                        {p.rating}
                      </span>
                    )}
                    <span className="bits-source-chip">{p.title}</span>
                    {p.duration && <span className="mono" style={{ fontSize: 11, color: "var(--info)" }}>{p.duration}</span>}
                  </span>
                );
              })()}
            </div>

            {topic.summary && (
              <div className="bits-card-summary">{topic.summary}</div>
            )}

            {(topic.tags || []).length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {(topic.tags || []).map((tag, ti) => {
                  const norm = tag.trim().replace(/\s+/g, "-").toLowerCase();
                  const isSelected = showingTagResults && selectedTags.has(norm);
                  return (
                    <span
                      key={`${tag}-${ti}`}
                      className={`bits-inline-tag ${isSelected ? "selected" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setTagsOpen(true);
                        toggleTag(norm);
                      }}
                      title={`Filter by #${norm}`}
                    >
                      #{tag}
                    </span>
                  );
                })}
              </div>
            )}

            {!touchstoneBitIds.has(topic.id) && (() => {
              const matchedTs = new Map();
              const topicMatches = getMatchesForTopic(topic.id);
              for (const m of topicMatches) {
                const otherId = m.sourceId === topic.id ? m.targetId : m.sourceId;
                const tsList = bitTouchstoneMap.get(otherId);
                if (tsList) {
                  for (const ts of tsList) {
                    if (!matchedTs.has(ts.id)) matchedTs.set(ts.id, { ...ts, matchPct: m.matchPercentage || (m.confidence || 0) * 100 });
                  }
                }
              }
              if (matchedTs.size === 0) return null;
              const sorted = [...matchedTs.values()].sort((a, b) => b.matchPct - a.matchPct);
              return (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center", paddingTop: 4, borderTop: "1px solid var(--border-subtle)" }}>
                  <span className="mono" style={{ fontSize: 10, color: "var(--text-muted)" }}>maybe:</span>
                  {sorted.map((ts) => (
                    <span
                      key={ts.id}
                      className={`bits-maybe-pill ${ts.category === "confirmed" ? "confirmed" : "possible"}`}
                    >
                      {ts.keyword ? `${ts.keyword} · ` : ""}{ts.name} ({Math.round(ts.matchPct)}%)
                      {onAddToTouchstone && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onAddToTouchstone(topic.id, ts.id); }}
                          className="btn-sm btn-green"
                          style={{ padding: "0 5px", fontSize: 10, lineHeight: "16px", fontWeight: 700 }}
                          title={`Add to ${ts.name}`}
                        >
                          +
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              );
            })()}

            {showingTagResults && (bitTouchstoneMap.get(topic.id) || []).length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                {(bitTouchstoneMap.get(topic.id) || []).map((ts) => (
                  <span
                    key={ts.id}
                    className={`bits-maybe-pill ${ts.category === "confirmed" ? "confirmed" : "possible"}`}
                  >
                    {ts.keyword ? `${ts.keyword} · ` : ""}{ts.name} ({ts.instances?.length || 0}x)
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

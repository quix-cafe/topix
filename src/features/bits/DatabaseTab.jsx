import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { useDatabaseTab } from "./useDatabaseTab";




export function DatabaseTab({
  topics,
  setSelectedTopic,
  getMatchesForTopic,
  touchstones,
  onAddToTouchstone,
}) {
  const {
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
  } = useDatabaseTab({ topics, setSelectedTopic, getMatchesForTopic, touchstones, onAddToTouchstone });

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

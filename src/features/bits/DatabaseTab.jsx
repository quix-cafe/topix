import { useMemo, useState } from "react";
import { parseFilenameClient, ratingColor, ratingValue, RATING_FONT } from "../../shared/filenameUtils";
import { useDatabaseTab } from "./useDatabaseTab";
import "./DatabaseTab.css";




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
  const [ratingFilter, setRatingFilter] = useState("any"); // any | 5..0 | down | none
  const [ratingSort, setRatingSort] = useState("none"); // none | best | worst
  const unassignedBits = useMemo(() => topics.filter((t) => !touchstoneBitIds.has(t.id)), [topics, touchstoneBitIds]);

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
  const baseBits = showingTagResults ? tagFilteredBits : (searchResults || (showingMaybes ? maybeBits.map(m => m.bit) : null));
  // Rating filter / sort: in the default view they apply to every unassigned bit, not the random 20
  const ratingActive = ratingFilter !== "any" || ratingSort !== "none";
  const ratedPool = baseBits || (ratingActive ? unassignedBits : displayedBits);
  const ratingOf = (b) => ratingValue(parseFilenameClient(b.sourceFile || "").rating);
  let bitsToShow = ratingFilter === "any" ? ratedPool : ratedPool.filter((b) => {
    const v = ratingOf(b);
    if (ratingFilter === "none") return v === -99;
    if (ratingFilter === "down") return v < 0 && v !== -99;
    return v === Number(ratingFilter);
  });
  if (ratingSort !== "none") bitsToShow = [...bitsToShow].sort((a, b) => (ratingSort === "best" ? ratingOf(b) - ratingOf(a) : ratingOf(a) - ratingOf(b)));
  const ratingTotal = bitsToShow.length;
  if (!baseBits && ratingActive) bitsToShow = bitsToShow.slice(0, 100);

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

        <div className="database-tab-45ccca">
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

          <select className="bits-select" value={ratingFilter} onChange={(e) => setRatingFilter(e.target.value)} title="Filter by the transcript's rating">
            <option value="any">Any rating</option>
            {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{"+".repeat(n) + "_".repeat(5 - n)}</option>)}
            <option value="0">_____ (neutral)</option>
            <option value="down">x… (rated down)</option>
            <option value="none">no rating</option>
          </select>
          <select className="bits-select" value={ratingSort} onChange={(e) => setRatingSort(e.target.value)} title="Sort by the transcript's rating">
            <option value="none">{showingTagResults || searchResults || showingMaybes ? "Default order" : "Random"}</option>
            <option value="best">Best rated first</option>
            <option value="worst">Worst rated first</option>
          </select>

          {!searchResults && !showingMaybes && !showingTagResults && !ratingActive && (
            <button className="btn-sm database-tab-9ece07" onClick={reshuffle}>
              Reshuffle
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Tag Filter Drawer */}
      {tagsOpen && tagCounts.length > 0 && (
        <div className={`bits-tag-drawer ${selectedTags.size > 0 ? "active" : ""}`}>
          <div className="database-tab-37dbfd">
            <div className="database-tab-a750f8">
              <input
                type="text"
                value={tagSearch}
                onChange={(e) => setTagSearch(e.target.value)}
                placeholder="Filter tags..."
                className="dark-input database-tab-35c0ac"
              />
              {tagSearch && (
                <button
                  onClick={() => setTagSearch("")}
                  className="play-search-clear database-tab-eefff2"
                >
                  ✕
                </button>
              )}
            </div>
            {selectedTags.size > 0 && (
              <>
                <span className="mono database-tab-3c82d2">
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
                : ratingActive
                  ? `${ratingTotal} unassigned bit${ratingTotal !== 1 ? "s" : ""}${ratingFilter !== "any" ? " with that rating" : ""}${ratingTotal > 100 ? " — showing the first 100" : ""}`
                  : `${orphanCount} unassigned bits — showing 20 random`
          }
        </span>
        <span className="mono database-tab-556be5">
          {topics.length} total bits
        </span>
      </div>

      {/* Responsive Full-Width Bit Grid */}
      <div className="bits-grid">
        {bitsToShow.map((topic) => (
          <div key={topic.id} className="card bits-card" onClick={() => setSelectedTopic(topic)}>
            <div className="database-tab-a29de4">
              <div className="database-tab-467828">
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
                  <span className="database-tab-892b1b">
                    {p.rating && (
                      <span style={{ padding: "1px 5px", borderRadius: 4, background: rc.bg, color: rc.fg, fontWeight: 700, fontSize: 10, ...RATING_FONT }}>
                        {p.rating}
                      </span>
                    )}
                    <span className="bits-source-chip">{p.title}</span>
                    {p.duration && <span className="mono database-tab-3eb03e">{p.duration}</span>}
                  </span>
                );
              })()}
            </div>

            {(topic.fullText || topic.summary) && (
              <div className="bits-card-text">{topic.fullText || topic.summary}</div>
            )}

            {(topic.tags || []).length > 0 && (
              <div className="database-tab-5404ea">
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
                    if ((ts.removedBitIds || []).includes(topic.id)) continue;
                    if (!matchedTs.has(ts.id)) matchedTs.set(ts.id, { ...ts, matchPct: m.matchPercentage || (m.confidence || 0) * 100 });
                  }
                }
              }
              if (matchedTs.size === 0) return null;
              const sorted = [...matchedTs.values()].sort((a, b) => b.matchPct - a.matchPct);
              return (
                <div className="database-tab-5fef0d">
                  <span className="mono database-tab-e2cdc3">maybe:</span>
                  {sorted.map((ts) => (
                    <span
                      key={ts.id}
                      className={`bits-maybe-pill ${ts.category === "confirmed" ? "confirmed" : "possible"}`}
                    >
                      {ts.keyword ? `${ts.keyword} · ` : ""}{ts.name} ({Math.round(ts.matchPct)}%)
                      {onAddToTouchstone && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onAddToTouchstone(topic.id, ts.id); }}
                          className="btn-sm btn-green database-tab-9090ec"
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
              <div className="database-tab-c63b6a">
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

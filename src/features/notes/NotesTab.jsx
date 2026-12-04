import { CATEGORY_COLORS } from "./NotesTab.helpers";
import { useNotesTab } from "./useNotesTab";
import "./NotesTab.css";



const CATEGORIES = [
  { key: "set", label: "Set" },
  { key: "category", label: "Category" },
  { key: "project", label: "Project" },
  { key: "prompts", label: "Prompts" },
  { key: "misc", label: "Misc" },
];

export default function NotesTab({
  notes, touchstones, topics, embeddingStore, embeddingModel,
  onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote,
  onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote,
  initialNoteNav, onConsumeNoteNav, onGoToTouchstone,
}) {
  const {
    allTagNames,
    assignList,
    assignTouchstone,
    bulkProgress,
    bulkSuggesting,
    cancelEdit,
    cardRefsMap,
    catPickerNoteId,
    categoryFilter,
    commitRename,
    confirmClear,
    confirmPromote,
    counts,
    currentListCategory,
    doImport,
    dragFromIdx,
    dropGapIdx,
    editText,
    editTextareaRef,
    editingNoteId,
    expanded,
    filtered,
    filteredTouchstones,
    genFilter,
    getNoteCategory,
    handleCardDragOver,
    handleCategoryBadgeClick,
    handleContainerDrop,
    handleDragEnd,
    handleDragStart,
    handleRemove,
    handleSetListCategory,
    handleStartRearrange,
    heartFilter,
    importing,
    journalSortDir,
    listCategoryFilter,
    listInputRef,
    listMeta,
    listPickerNoteId,
    listPickerValue,
    listSuggestions,
    matchSearch,
    matchedCount,
    matchingNoteId,
    noCategoryFilter,
    noHeartFilter,
    noteMatchMap,
    openListPicker,
    openPromote,
    page,
    pageCount,
    pageNotes,
    promoteInputRef,
    promoteName,
    promotingNoteId,
    rearranging,
    removeFromList,
    renameInputRef,
    renameValue,
    renamingList,
    saveEdit,
    search,
    setCatPickerNoteId,
    setCategoryFilter,
    setConfirmClear,
    setEditText,
    setExpanded,
    setGenFilter,
    setHeartFilter,
    setImporting,
    setJournalSortDir,
    setListCategoryFilter,
    setListPickerNoteId,
    setListPickerValue,
    setMatchSearch,
    setMatchingNoteId,
    setNoCategoryFilter,
    setNoHeartFilter,
    setNoteCategory,
    setPage,
    setPromoteName,
    setPromotingNoteId,
    setRearranging,
    setRenameValue,
    setRenamingList,
    setSearch,
    setShowImportBox,
    setSourceFilter,
    setStatus,
    setSuggestingNoteId,
    setTagFilter,
    showImportBox,
    showSidebar,
    sourceFilter,
    startEdit,
    startMatching,
    startRename,
    status,
    suggestMatches,
    suggestMatchesBulk,
    suggestStatus,
    suggestingNoteId,
    suggestions,
    tagFilter,
    tagList,
    toggleGeneration,
    unlinkTouchstone,
  } = useNotesTab({ notes, touchstones, topics, embeddingStore, embeddingModel, onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote, onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote, initialNoteNav, onConsumeNoteNav, onGoToTouchstone });

  const FilterBtn = ({ label, value, current, onClick, first, last }) => (
    <button
      onClick={() => onClick(value)}
      className={`notes-seg-btn ${current === value ? "active" : ""}`}
      style={{
        borderRadius: first && last ? 6 : first ? "6px 0 0 6px" : last ? "0 6px 6px 0" : 0,
        marginLeft: first ? 0 : -1,
      }}
    >
      {label}
    </button>
  );

  const CategoryBadge = ({ tag }) => {
    let cat = listMeta[tag]?.category;
    if (!cat) return null;
    if (cat === "setlist") cat = "set";
    const c = CATEGORY_COLORS[cat] || CATEGORY_COLORS.misc;
    return (
      <span className="notes-tab-82869a" style={{ borderRadius: 6, background: c.bg, color: c.color, border: `1px solid ${c.border}` }}>
        {cat}
      </span>
    );
  };

  return (
    <div className="notes-root">
      {/* Filters */}
      <div className="notes-toolbar">
        <input
          type="text"
          placeholder="Search notes..."
          value={search}
          onChange={e => { setSearch(e.target.value); setPage(0); }}
          className="dark-input notes-tab-c332a3"
        />
        {/* Source group */}
        <div className="notes-tab-6b82cf">
          <FilterBtn label="All" value="all" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} first />
          <FilterBtn label="ClickUp" value="clickup" current={sourceFilter} onClick={v => { setSourceFilter(v); setPage(0); }} />
          <FilterBtn label="Keep" value="keep" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} />
          <FilterBtn label="Journal" value="journal" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} last />
        </div>
        {/* Gen group */}
        <div className="notes-tab-6b82cf">
          <FilterBtn label="All" value="all" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} first />
          <FilterBtn label="g1" value="g1" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} />
          <FilterBtn label="g2" value="g2" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} last />
        </div>
        {/* Toggle filters group */}
        <div className="notes-tab-6b82cf">
          <button className="notes-tab-87b935"
            onClick={() => { setCategoryFilter(categoryFilter === "prompts" ? "all" : "prompts"); setPage(0); }}
            title="Prompts"
            style={{ borderRadius: "4px 0 0 4px", border: `1px solid ${categoryFilter === "prompts" ? "#0284c7" : "#333"}`, background: categoryFilter === "prompts" ? "#1a2332" : "#0c0c14", color: categoryFilter === "prompts" ? "#7dd3fc" : "#999" }}
          >
            💡
          </button>
          <button className="notes-tab-15abd1"
            onClick={() => { setHeartFilter(h => !h); if (!heartFilter) setNoHeartFilter(false); setPage(0); }}
            style={{ borderRadius: 0, border: `1px solid ${heartFilter ? "#e11d48" : "#333"}`, background: heartFilter ? "#1c0a10" : "#0c0c14", color: heartFilter ? "#fb7185" : "#999" }}
          >
            ❤️
          </button>
          <button className="notes-tab-15abd1"
            onClick={() => { setNoHeartFilter(h => !h); if (!noHeartFilter) setHeartFilter(false); setPage(0); }}
            title="No heart"
            style={{ borderRadius: 0, border: `1px solid ${noHeartFilter ? "#e11d48" : "#333"}`, background: noHeartFilter ? "#1c0a10" : "#0c0c14", color: noHeartFilter ? "#fb7185" : "#999" }}
          >
            🚫❤️
          </button>
          <button className="notes-tab-15abd1"
            onClick={() => { setNoCategoryFilter(h => !h); setPage(0); }}
            title="No category"
            style={{ borderRadius: "0 4px 4px 0", border: `1px solid ${noCategoryFilter ? "#fbbf24" : "#333"}`, background: noCategoryFilter ? "#1a1608" : "#0c0c14", color: noCategoryFilter ? "#fbbf24" : "#999" }}
          >
            🏷️✖️
          </button>
        </div>
        {categoryFilter !== "all" && categoryFilter !== "prompts" && (
          <span className="notes-tab-e9e0e4" style={{ color: CATEGORY_COLORS[categoryFilter]?.color || "#94a3b8" }}>
            [{categoryFilter}]
            <button className="notes-tab-33156f" onClick={() => setCategoryFilter("all")}>&times;</button>
          </span>
        )}
        {sourceFilter === "journal" && (
          <button className="notes-tab-a3090f"
            onClick={() => setJournalSortDir(d => d === "desc" ? "asc" : "desc")}
          >
            Date {journalSortDir === "desc" ? "\u2193" : "\u2191"}
          </button>
        )}
        <div className="notes-tab-ee3d55" />
        {(search || genFilter !== "all" || sourceFilter !== "all" || tagFilter !== "all" || categoryFilter !== "all" || heartFilter || noHeartFilter || noCategoryFilter) && (
          <button className="notes-tab-6d037b"
            onClick={() => { setSearch(""); setGenFilter("all"); setSourceFilter("all"); setTagFilter("all"); setCategoryFilter("all"); setHeartFilter(false); setNoHeartFilter(false); setNoCategoryFilter(false); setListCategoryFilter("all"); setPage(0); }}
            title="Clear all filters"
          >
            🧹
          </button>
        )}
        {!rearranging ? (
          <button className="notes-tab-1893d5"
            onClick={handleStartRearrange}
            title="Rearrange"
          >
            🖐️
          </button>
        ) : (
          <button className="notes-tab-253594"
            onClick={() => setRearranging(false)}
          >
            Done
          </button>
        )}
      </div>

      {/* Results count */}
      <div className="bits-results-bar">
        <span>
          <strong className="notes-tab-29dc4c">{filtered.length}</strong> notes{filtered.length !== notes.length ? ` (filtered from ${notes.length})` : ""}
          {matchedCount > 0 && ` \u2014 ${matchedCount} matched`}
          {!rearranging && pageCount > 1 && ` \u2014 page ${page + 1}/${pageCount}`}
          {rearranging && " \u2014 drag to reorder"}
        </span>
        <div className="notes-tab-eba923">
          {!rearranging && embeddingStore && topics?.length > 0 && (
            <button
              onClick={suggestMatchesBulk}
              disabled={bulkSuggesting}
              className="btn-sm btn-green"
            >
              {bulkSuggesting ? `Suggesting ${bulkProgress?.done || 0}/${bulkProgress?.total || 0}...` : "Suggest All Matches"}
            </button>
          )}
          {bulkProgress && !bulkSuggesting && bulkProgress.matched > 0 && (
            <span className="mono notes-tab-e262ab">
              {bulkProgress.matched} auto-matched
            </span>
          )}
        </div>
      </div>

      {/* Main content: sidebar + cards */}
      <div className="notes-tab-987274">
        {/* ClickUp list sidebar */}
        {showSidebar && tagList.length > 0 && (
          <div className="notes-sidebar">
            {/* Category filter dropdown */}
            <select
              value={listCategoryFilter}
              onChange={e => setListCategoryFilter(e.target.value)}
              className="dark-input notes-tab-48e1fd"
            >
              <option value="all">All categories</option>
              {CATEGORIES.map(({ key, label }) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            {/* Selected list details — always visible to prevent layout jumps */}
            <div className="notes-tab-b577b6">
              {tagFilter !== "all" && tagFilter !== "(unlisted)" ? (
                <>
                  {renamingList ? (
                    <form className="notes-tab-3eaa7b" onSubmit={(e) => { e.preventDefault(); commitRename(); }}>
                      <input
                        ref={renameInputRef}
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={e => { if (e.key === "Escape") setRenamingList(false); }}
                        className="dark-input notes-tab-6a0562"
                      />
                    </form>
                  ) : (
                    <div className="notes-tab-76b436"
                      onClick={startRename}
                      title="Click to rename"
                    >
                      {tagFilter}
                    </div>
                  )}
                  <div className="notes-tab-04b8fe">
                    {CATEGORIES.map(({ key, label }) => {
                      const c = CATEGORY_COLORS[key];
                      const active = currentListCategory === key;
                      return (
                        <button className="notes-tab-d2f284"
                          key={key}
                          onClick={() => handleSetListCategory(key)}
                          style={{ borderRadius: 8, border: `1px solid ${active ? c.border : "transparent"}`, background: active ? c.bg : "transparent", color: active ? c.color : c.color + "66", opacity: active ? 1 : 0.5 }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div>
                  <div className="notes-tab-81e4ac">
                    {tagFilter === "(unlisted)" ? "Unlisted" : "All lists"}
                  </div>
                  <div className="notes-tab-5b16e5" style={{ marginTop: 4, marginBottom: tagFilter === "(unlisted)" ? 6 : 0 }}>
                    {filtered.length} notes &middot; {matchedCount} matched
                  </div>
                  {tagFilter === "(unlisted)" && (
                    <div className="notes-tab-18952c">
                      {CATEGORIES.filter(({ key }) => key === "project" || key === "prompts" || key === "misc").map(({ key, label }) => {
                        const c = CATEGORY_COLORS[key];
                        const active = categoryFilter === key;
                        return (
                          <button className="notes-tab-d2f284"
                            key={key}
                            onClick={() => { setCategoryFilter(active ? "all" : key); setPage(0); }}
                            style={{ borderRadius: 8, border: `1px solid ${active ? c.border : "transparent"}`, background: active ? c.bg : "transparent", color: active ? c.color : c.color + "66", opacity: active ? 1 : 0.5 }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="notes-tab-d2b0d1">Lists</div>
            <div className="notes-tab-eb759e"
              onClick={() => { setTagFilter("all"); setPage(0); setRenamingList(false); }}
              style={{ background: tagFilter === "all" ? "#1e293b" : "transparent", color: tagFilter === "all" ? "#e2e8f0" : "#94a3b8" }}
            >
              All lists
            </div>
            {tagList
              .filter(([tag]) => {
                if (listCategoryFilter === "all") return true;
                if (tag === "(unlisted)") return listCategoryFilter === "all";
                const tc = listMeta[tag]?.category === "setlist" ? "set" : listMeta[tag]?.category;
                return tc === listCategoryFilter;
              })
              .map(([tag, count]) => {
                const isMisc = listMeta[tag]?.category === "misc";
                return (
              <div className="notes-tab-461c1d"
                key={tag}
                onClick={() => { setTagFilter(tag); if (tag === "(unlisted)") setSourceFilter("all"); setPage(0); setRenamingList(false); }}
                style={{ background: tagFilter === tag ? (isMisc ? "#151a22" : "#1e293b") : "transparent", color: tagFilter === tag ? "#e2e8f0" : isMisc ? "#64748b" : "#94a3b8", opacity: isMisc && tagFilter !== tag ? 0.65 : 1 }}
              >
                <span className="notes-tab-c0afa1">
                  {tag}
                  <CategoryBadge tag={tag} />
                </span>
                <span className="notes-tab-0fceea">{count}</span>
              </div>
                );
              })}
          </div>
        )}

        {/* Note cards */}
        <div className="notes-tab-1b0038"
          style={{ gap: rearranging ? 2 : 6 }}
          onDrop={rearranging ? handleContainerDrop : undefined}
          onDragOver={rearranging ? (e) => e.preventDefault() : undefined}
        >
          {pageNotes.map((note, idx) => {
            const isExpanded = !rearranging && expanded === note.id;
            const isEditing = editingNoteId === note.id;
            const preview = note.text.length > 160 ? note.text.slice(0, 160) + "..." : note.text;
            const matchedTs = noteMatchMap[note.id];
            const isMatching = matchingNoteId === note.id;
            const isSuggesting = suggestingNoteId === note.id;
            const isDragging = rearranging && dragFromIdx === idx;
            const showGapBefore = rearranging && dropGapIdx === idx && dragFromIdx !== null && dropGapIdx !== dragFromIdx && dropGapIdx !== dragFromIdx + 1;
            const showGapAfter = rearranging && idx === pageNotes.length - 1 && dropGapIdx === pageNotes.length && dragFromIdx !== null && dropGapIdx !== dragFromIdx + 1;
            return (
              <div className="notes-tab-50666a" key={note.id} ref={el => { if (el) cardRefsMap.current[note.id] = el; }}>
                {showGapBefore && (
                  <div className="notes-tab-5db036" />
                )}
                <div className="notes-tab-a7525e"
                  draggable={rearranging}
                  onDragStart={rearranging ? (e) => handleDragStart(e, idx) : undefined}
                  onDragOver={rearranging ? (e) => handleCardDragOver(e, idx) : undefined}
                  onDragEnd={rearranging ? handleDragEnd : undefined}
                  onClick={rearranging || isEditing ? undefined : () => setExpanded(isExpanded ? null : note.id)}
                  style={{ padding: rearranging ? "6px 10px" : "10px 14px", background: isExpanded ? "#1e293b" : "#0f172a", cursor: rearranging ? "grab" : isEditing ? "default" : "pointer", opacity: isDragging ? 0.3 : 1 }}
                >
                {rearranging && (
                  <span className="notes-tab-ea4505">
                    &#x2630;
                  </span>
                )}
                <div className="notes-tab-1df22e">
                  {/* Note text / editor */}
                  {isEditing && isExpanded ? (
                    <div onClick={e => e.stopPropagation()}>
                      <textarea className="notes-tab-4f6c8b"
                        ref={editTextareaRef}
                        value={editText}
                        onChange={e => setEditText(e.target.value)}
                      />
                      <div className="notes-tab-c65392">
                        <button className="notes-tab-98c1db" onClick={saveEdit}>Save</button>
                        <button className="notes-tab-173db2" onClick={cancelEdit}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="notes-tab-7adda2" style={{ whiteSpace: isExpanded ? "pre-line" : "nowrap", overflow: isExpanded ? "visible" : "hidden", textOverflow: isExpanded ? "unset" : "ellipsis", wordBreak: isExpanded ? "break-word" : undefined }}>
                      {isExpanded ? note.text : preview}
                    </div>
                  )}

                  {/* Matched touchstone badge */}
                  {matchedTs && !rearranging && (
                    <div className="notes-tab-4e7685">
                      <span className="notes-tab-2340af"
                        onClick={onGoToTouchstone ? (e) => { e.stopPropagation(); onGoToTouchstone(matchedTs.id); } : undefined}
                        title={onGoToTouchstone ? "Go to touchstone detail" : undefined}
                        style={{ cursor: onGoToTouchstone ? "pointer" : "default" }}>
                        {matchedTs._cat === "confirmed" ? "\u2713" : "?"} {matchedTs.name}{note.matchScore ? ` (${note.matchScore}%)` : ""}
                      </span>
                      <button className="notes-tab-fa2330"
                        onClick={(e) => unlinkTouchstone(e, note.id)}
                        title="Unlink touchstone"
                      >
                        \u00d7
                      </button>
                    </div>
                  )}

                  {/* Touchstone matching dropdown */}
                  {isMatching && !rearranging && (
                    <div className="notes-tab-65faa8" onClick={e => e.stopPropagation()}>
                      <input className="notes-tab-7e2a74"
                        type="text"
                        placeholder="Search touchstones..."
                        value={matchSearch}
                        onChange={e => setMatchSearch(e.target.value)}
                        autoFocus
                      />
                      <div className="notes-tab-120eaf">
                        {matchedTs && (
                          <div className="notes-tab-aabe42"
                            onClick={(e) => { unlinkTouchstone(e, note.id); setMatchingNoteId(null); }}
                            onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                          >
                            <span className="notes-tab-ccf310">&times;</span>
                            <span>No touchstone</span>
                          </div>
                        )}
                        {filteredTouchstones.length === 0 && <div className="notes-tab-97e8a1">No touchstones found</div>}
                        {filteredTouchstones.map(ts => (
                          <div className="notes-tab-1faab8"
                            key={ts.id}
                            onClick={(e) => assignTouchstone(e, note.id, ts.id)}
                            onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                          >
                            <span className="notes-tab-ccf310" style={{ color: ts._cat === "confirmed" ? "#6ee7b7" : "#fbbf24" }}>
                              {ts._cat === "confirmed" ? "\u2713" : "?"}
                            </span>
                            {ts.keyword && (
                              <span className="notes-tab-43f227">
                                {ts.keyword}
                              </span>
                            )}
                            <span className="notes-tab-6d812f">{ts.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Embedding suggestions dropdown */}
                  {isSuggesting && !rearranging && (
                    <div className="notes-tab-7784ef" onClick={e => e.stopPropagation()}>
                      <div className="notes-tab-dd9326">{suggestStatus}</div>
                      {suggestions.length > 0 && (
                        <div className="notes-tab-c271af">
                          {suggestions.map(({ touchstone: ts, score }) => (
                            <div className="notes-tab-1faab8"
                              key={ts.id}
                              onClick={(e) => assignTouchstone(e, note.id, ts.id)}
                              onMouseEnter={e => e.currentTarget.style.background = "#1e3a2f"}
                              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                            >
                              <span className="notes-tab-ccf310" style={{ color: ts._cat === "confirmed" ? "#6ee7b7" : "#fbbf24" }}>
                                {ts._cat === "confirmed" ? "\u2713" : "?"}
                              </span>
                              <span className="notes-tab-f83985">{ts.name}</span>
                              <span className="notes-tab-ccf310" style={{ color: score >= 0.65 ? "#6ee7b7" : score >= 0.5 ? "#fbbf24" : "#94a3b8" }}>
                                {Math.round(score * 100)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Metadata footer */}
                  {!rearranging && (
                    <div className="notes-tab-373782">
                      {note.date && <span>{note.date}</span>}
                      <span style={{ color: note.source === "clickup" ? "#60a5fa" : note.source === "keep" ? "#a78bfa" : "#34d399" }}>{note.source}</span>
                      <button className="notes-tab-23ea85"
                        onClick={(e) => toggleGeneration(e, note)}
                        style={{ color: note.generation === "g1" ? "#94a3b8" : "#60a5fa" }}
                        title="Click to toggle generation"
                      >
                        {note.generation}
                      </button>
                      {(note.tags || []).map((t, i) => (
                        <span className="notes-tab-e68fcd" key={`${t}-${i}`}>{t}</span>
                      ))}
                      {(() => {
                        const effCat = getNoteCategory(note);
                        const showPicker = catPickerNoteId === note.id;
                        const isAutoApplied = effCat && !note.noteCategory && note.source === "clickup";
                        const isUnlisted = !note.tags || note.tags.length === 0;
                        const availCats = isUnlisted
                          ? CATEGORIES.filter(({ key }) => key !== "set" && key !== "category")
                          : CATEGORIES;
                        // Show inline buttons if: picker is open, or no category set
                        if (showPicker || !effCat) {
                          return (
                            <span className="notes-tab-9a94f8" onClick={e => e.stopPropagation()}>
                              {availCats.map(({ key, label }) => {
                                const cc = CATEGORY_COLORS[key];
                                const active = effCat === key;
                                return (
                                  <button className="notes-tab-f6e746"
                                    key={key}
                                    onClick={(e) => setNoteCategory(e, note.id, key)}
                                    style={{ borderRadius: 8, border: `1px solid ${active ? cc.border : "transparent"}`, background: active ? cc.bg : "transparent", color: active ? cc.color : cc.color + "66", opacity: active ? 1 : 0.5 }}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                              {showPicker && (
                                <button className="notes-tab-17aa5e"
                                  onClick={(e) => { e.stopPropagation(); setCatPickerNoteId(null); }}
                                >&times;</button>
                              )}
                            </span>
                          );
                        }
                        // Has a category — show badge
                        const cc = CATEGORY_COLORS[effCat] || CATEGORY_COLORS.misc;
                        return (
                          <span className="notes-tab-3a5e07"
                            style={{ borderRadius: 8, background: cc.bg, color: cc.color, border: `1px solid ${cc.border}` }}
                            onClick={(e) => handleCategoryBadgeClick(e, note)}
                            title={isAutoApplied ? "Click to override list category" : "Click to remove"}
                          >
                            {effCat}
                          </span>
                        );
                      })()}
                      <span className="notes-tab-a8c1a4">
                        <button className="notes-tab-7127b7"
                          onClick={(e) => { e.stopPropagation(); onUpdateNote(note.id, { hearted: !note.hearted }); }}
                          style={{ opacity: note.hearted ? 1 : 0.3 }}
                          title={note.hearted ? "Remove heart" : "Heart this note"}
                        >
                          {note.hearted ? "❤️" : "🩶"}
                        </button>
                        <button className="notes-tab-9b24c6"
                          onClick={(e) => openListPicker(e, note.id)}
                          style={{ background: listPickerNoteId === note.id ? "#1e293b" : "transparent", color: listPickerNoteId === note.id ? "#e2e8f0" : "#a78bfa" }}
                          title="Add to list"
                        >
                          List
                        </button>
                        <button className="notes-tab-9b24c6"
                          onClick={(e) => startMatching(e, note.id)}
                          style={{ background: isMatching ? "#312e81" : "transparent", color: isMatching ? "#a5b4fc" : "#60a5fa" }}
                          title="Search touchstones manually"
                        >
                          Match
                        </button>
                        <button className="notes-tab-c049d7"
                          onClick={embeddingStore && topics?.length > 0 ? (e) => { e.stopPropagation(); if (isSuggesting) { setSuggestingNoteId(null); } else { suggestMatches(e, note.id); } } : undefined}
                          style={{ background: isSuggesting ? "#1e3a2f" : "transparent", cursor: embeddingStore && topics?.length > 0 ? "pointer" : "default", opacity: embeddingStore && topics?.length > 0 ? 1 : 0.3 }}
                          title="Find touchstone matches via embeddings"
                        >
                          Suggest
                        </button>
                        <button className="notes-tab-33063f"
                          onClick={isEditing ? undefined : (e) => startEdit(e, note)}
                          style={{ cursor: isEditing ? "default" : "pointer", opacity: isEditing ? 0.3 : 1 }}
                        >
                          Edit
                        </button>
                        <button className="notes-tab-ca7567"
                          onClick={matchedTs ? undefined : (e) => openPromote(e, note)}
                          style={{ background: promotingNoteId === note.id ? "#422006" : "transparent", cursor: matchedTs ? "default" : "pointer", opacity: matchedTs ? 0.3 : 1 }}
                          title="Create bit + touchstone from this note"
                        >
                          Promote
                        </button>
                        <button className="notes-tab-66bda8"
                          onClick={(e) => handleRemove(e, note.id)}
                        >
                          Remove
                        </button>
                      </span>
                    </div>
                  )}

                  {/* Promote to touchstone */}
                  {promotingNoteId === note.id && !rearranging && (
                    <div className="notes-tab-74dff0" onClick={e => e.stopPropagation()}>
                      <div className="notes-tab-228126">Name this touchstone:</div>
                      <form className="notes-tab-a60257" onSubmit={(e) => { e.preventDefault(); confirmPromote(e); }}>
                        <input className="notes-tab-e5ebf8"
                          ref={promoteInputRef}
                          value={promoteName}
                          onChange={e => setPromoteName(e.target.value)}
                          onKeyDown={e => { if (e.key === "Escape") setPromotingNoteId(null); }}
                        />
                        <button className="notes-tab-4b8d6e" type="submit">
                          Create
                        </button>
                        <button className="notes-tab-f823a0" type="button" onClick={() => setPromotingNoteId(null)}>
                          Cancel
                        </button>
                      </form>
                    </div>
                  )}

                  {/* List picker */}
                  {listPickerNoteId === note.id && !rearranging && (
                    <div className="notes-tab-65faa8" onClick={e => e.stopPropagation()}>
                      {/* Current tags */}
                      {(note.tags || []).length > 0 && (
                        <div className="notes-tab-c22735">
                          {(note.tags || []).map((t, i) => (
                            <span className="notes-tab-4d87e7" key={`${t}-${i}`}>
                              {t}
                              <button className="notes-tab-166f55"
                                onClick={(e) => removeFromList(e, note.id, t)}
                              >&times;</button>
                            </span>
                          ))}
                        </div>
                      )}
                      <input className="notes-tab-810718"
                        ref={listInputRef}
                        type="text"
                        placeholder="Type to search or create list..."
                        value={listPickerValue}
                        onChange={e => setListPickerValue(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === "Enter" && listPickerValue.trim()) {
                            assignList(e, note.id, listPickerValue.trim());
                          } else if (e.key === "Escape") {
                            setListPickerNoteId(null);
                          }
                        }}
                        style={{ marginBottom: listSuggestions.length ? 4 : 0 }}
                      />
                      {listSuggestions.length > 0 && (
                        <div className="notes-tab-e86ee1">
                          {listPickerValue.trim() && !allTagNames.includes(listPickerValue.trim()) && (
                            <div className="notes-tab-bbb541"
                              onClick={(e) => assignList(e, note.id, listPickerValue.trim())}
                              onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                            >
                              + Create "{listPickerValue.trim()}"
                            </div>
                          )}
                          {listSuggestions.map(tag => {
                            const already = (note.tags || []).includes(tag);
                            return (
                              <div className="notes-tab-04939d"
                                key={tag}
                                onClick={already ? undefined : (e) => assignList(e, note.id, tag)}
                                style={{ cursor: already ? "default" : "pointer", color: already ? "#475569" : "#e2e8f0" }}
                                onMouseEnter={e => { if (!already) e.currentTarget.style.background = "#334155"; }}
                                onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                              >
                                <span>{tag}</span>
                                {already && <span className="notes-tab-ba4338">current</span>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {showGapAfter && (
                <div className="notes-tab-78fbf8" />
              )}
            </div>
            );
          })}
        </div>
      </div>

      {/* Pagination */}
      {!rearranging && pageCount > 1 && (
        <div className="notes-tab-a7f0fb">
          <button className="notes-tab-63f7cc" disabled={page === 0} onClick={() => setPage(p => p - 1)} style={{ cursor: page === 0 ? "default" : "pointer" }}>Prev</button>
          <span className="notes-tab-6fd35c">{page + 1} / {pageCount}</span>
          <button className="notes-tab-63f7cc" disabled={page >= pageCount - 1} onClick={() => setPage(p => p + 1)} style={{ cursor: page >= pageCount - 1 ? "default" : "pointer" }}>Next</button>
        </div>
      )}

      {notes.length === 0 && !showImportBox && (
        <div className="notes-tab-6ef69a">
          No notes imported yet. Open the import section below to get started.
        </div>
      )}

      {/* Import / Clear - collapsed box at bottom */}
      <div className="notes-tab-dd714f">
        <button className="notes-tab-9e0142"
          onClick={() => setShowImportBox(v => !v)}
        >
          <span className="notes-tab-cdc34a">{showImportBox ? "\u25BC" : "\u25B6"}</span>
          Import &amp; Manage
        </button>
        {showImportBox && (
          <div className="notes-tab-fc4650">
            <button className="notes-tab-9398fa"
              onClick={() => doImport("clickup", onImportClickUp)}
              disabled={!!importing}
              style={{ cursor: importing ? "wait" : "pointer" }}
            >
              Import ClickUp
            </button>
            <button className="notes-tab-9398fa"
              onClick={() => doImport("keep", onImportKeep)}
              disabled={!!importing}
              style={{ cursor: importing ? "wait" : "pointer" }}
            >
              Import Keep
            </button>
            <button className="notes-tab-9398fa"
              onClick={() => doImport("journal", onSyncJournals)}
              disabled={!!importing}
              style={{ cursor: importing ? "wait" : "pointer" }}
            >
              Sync Journals
            </button>
            {!confirmClear ? (
              <button className="notes-tab-73b3d8"
                onClick={() => setConfirmClear(true)}
                disabled={!!importing || counts.clickup + counts.keep === 0}
                style={{ cursor: importing || counts.clickup + counts.keep === 0 ? "default" : "pointer" }}
              >
                Clear Imports
              </button>
            ) : (
              <span className="notes-tab-4f329d">
                <span className="notes-tab-638f45">Clear {counts.clickup + counts.keep} notes?</span>
                <button className="notes-tab-5063eb"
                  onClick={async () => {
                    setConfirmClear(false);
                    setImporting("clear");
                    setStatus("Clearing ClickUp + Keep notes...");
                    try {
                      const result = await onClearImports();
                      setStatus(`Cleared ${result.removed} imported notes (${result.kept} journals kept)`);
                      setTagFilter("all");
                    } catch (err) {
                      setStatus(`Error: ${err.message}`);
                    }
                    setImporting(null);
                  }}
                >
                  Yes, clear
                </button>
                <button className="notes-tab-01dcf6"
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </button>
              </span>
            )}
            {status && <span className="notes-tab-6f8897">{status}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

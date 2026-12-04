import { CATEGORY_COLORS } from "./NotesTab.helpers";
import { useNotesTab } from "./useNotesTab";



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
      <span style={{ fontSize: 9.5, padding: "1px 6px", borderRadius: 6, background: c.bg, color: c.color, border: `1px solid ${c.border}`, marginLeft: 4 }}>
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
          className="dark-input"
          style={{ width: 220, padding: "6px 10px" }}
        />
        {/* Source group */}
        <div style={{ display: "flex" }}>
          <FilterBtn label="All" value="all" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} first />
          <FilterBtn label="ClickUp" value="clickup" current={sourceFilter} onClick={v => { setSourceFilter(v); setPage(0); }} />
          <FilterBtn label="Keep" value="keep" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} />
          <FilterBtn label="Journal" value="journal" current={sourceFilter} onClick={v => { setSourceFilter(v); setTagFilter("all"); setPage(0); }} last />
        </div>
        {/* Gen group */}
        <div style={{ display: "flex" }}>
          <FilterBtn label="All" value="all" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} first />
          <FilterBtn label="g1" value="g1" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} />
          <FilterBtn label="g2" value="g2" current={genFilter} onClick={v => { setGenFilter(v); setPage(0); }} last />
        </div>
        {/* Toggle filters group */}
        <div style={{ display: "flex" }}>
          <button
            onClick={() => { setCategoryFilter(categoryFilter === "prompts" ? "all" : "prompts"); setPage(0); }}
            title="Prompts"
            style={{
              padding: "3px 8px", fontSize: 11, cursor: "pointer", borderRadius: "4px 0 0 4px",
              border: `1px solid ${categoryFilter === "prompts" ? "#0284c7" : "#333"}`,
              background: categoryFilter === "prompts" ? "#1a2332" : "#0c0c14",
              color: categoryFilter === "prompts" ? "#7dd3fc" : "#999",
            }}
          >
            💡
          </button>
          <button
            onClick={() => { setHeartFilter(h => !h); if (!heartFilter) setNoHeartFilter(false); setPage(0); }}
            style={{
              padding: "3px 8px", fontSize: 11, cursor: "pointer", borderRadius: 0, marginLeft: -1,
              border: `1px solid ${heartFilter ? "#e11d48" : "#333"}`,
              background: heartFilter ? "#1c0a10" : "#0c0c14",
              color: heartFilter ? "#fb7185" : "#999",
            }}
          >
            ❤️
          </button>
          <button
            onClick={() => { setNoHeartFilter(h => !h); if (!noHeartFilter) setHeartFilter(false); setPage(0); }}
            title="No heart"
            style={{
              padding: "3px 8px", fontSize: 11, cursor: "pointer", borderRadius: 0, marginLeft: -1,
              border: `1px solid ${noHeartFilter ? "#e11d48" : "#333"}`,
              background: noHeartFilter ? "#1c0a10" : "#0c0c14",
              color: noHeartFilter ? "#fb7185" : "#999",
            }}
          >
            🚫❤️
          </button>
          <button
            onClick={() => { setNoCategoryFilter(h => !h); setPage(0); }}
            title="No category"
            style={{
              padding: "3px 8px", fontSize: 11, cursor: "pointer", borderRadius: "0 4px 4px 0", marginLeft: -1,
              border: `1px solid ${noCategoryFilter ? "#fbbf24" : "#333"}`,
              background: noCategoryFilter ? "#1a1608" : "#0c0c14",
              color: noCategoryFilter ? "#fbbf24" : "#999",
            }}
          >
            🏷️✖️
          </button>
        </div>
        {categoryFilter !== "all" && categoryFilter !== "prompts" && (
          <span style={{ fontSize: 11, color: CATEGORY_COLORS[categoryFilter]?.color || "#94a3b8" }}>
            [{categoryFilter}]
            <button onClick={() => setCategoryFilter("all")} style={{ border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: 11, padding: "0 4px" }}>&times;</button>
          </span>
        )}
        {sourceFilter === "journal" && (
          <button
            onClick={() => setJournalSortDir(d => d === "desc" ? "asc" : "desc")}
            style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #333", background: "#0c0c14", color: "#999", cursor: "pointer", fontSize: 11 }}
          >
            Date {journalSortDir === "desc" ? "\u2193" : "\u2191"}
          </button>
        )}
        <div style={{ flex: 1 }} />
        {(search || genFilter !== "all" || sourceFilter !== "all" || tagFilter !== "all" || categoryFilter !== "all" || heartFilter || noHeartFilter || noCategoryFilter) && (
          <button
            onClick={() => { setSearch(""); setGenFilter("all"); setSourceFilter("all"); setTagFilter("all"); setCategoryFilter("all"); setHeartFilter(false); setNoHeartFilter(false); setNoCategoryFilter(false); setListCategoryFilter("all"); setPage(0); }}
            title="Clear all filters"
            style={{ padding: "3px 8px", borderRadius: 4, fontSize: 11, cursor: "pointer", border: "1px solid #ff6b6b33", background: "#1a0a0a", color: "#ff6b6b" }}
          >
            🧹
          </button>
        )}
        {!rearranging ? (
          <button
            onClick={handleStartRearrange}
            title="Rearrange"
            style={{ padding: "3px 8px", borderRadius: 4, border: "1px solid #333", background: "#0c0c14", color: "#a78bfa", cursor: "pointer", fontSize: 11 }}
          >
            🖐️
          </button>
        ) : (
          <button
            onClick={() => setRearranging(false)}
            style={{ padding: "3px 10px", borderRadius: 4, border: "1px solid #a78bfa", background: "#312e81", color: "#c4b5fd", cursor: "pointer", fontSize: 11 }}
          >
            Done
          </button>
        )}
      </div>

      {/* Results count */}
      <div className="bits-results-bar">
        <span>
          <strong style={{ color: "var(--text-primary)" }}>{filtered.length}</strong> notes{filtered.length !== notes.length ? ` (filtered from ${notes.length})` : ""}
          {matchedCount > 0 && ` \u2014 ${matchedCount} matched`}
          {!rearranging && pageCount > 1 && ` \u2014 page ${page + 1}/${pageCount}`}
          {rearranging && " \u2014 drag to reorder"}
        </span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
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
            <span className="mono" style={{ color: "var(--success)", fontSize: 11.5, fontWeight: 600 }}>
              {bulkProgress.matched} auto-matched
            </span>
          )}
        </div>
      </div>

      {/* Main content: sidebar + cards */}
      <div style={{ display: "flex", gap: 18 }}>
        {/* ClickUp list sidebar */}
        {showSidebar && tagList.length > 0 && (
          <div className="notes-sidebar">
            {/* Category filter dropdown */}
            <select
              value={listCategoryFilter}
              onChange={e => setListCategoryFilter(e.target.value)}
              className="dark-input"
              style={{ width: "100%", padding: "5px 8px", fontSize: 12, marginBottom: 10 }}
            >
              <option value="all">All categories</option>
              {CATEGORIES.map(({ key, label }) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            {/* Selected list details — always visible to prevent layout jumps */}
            <div style={{ marginBottom: 10, paddingBottom: 8, borderBottom: "1px solid var(--border-subtle)", minHeight: 44 }}>
              {tagFilter !== "all" && tagFilter !== "(unlisted)" ? (
                <>
                  {renamingList ? (
                    <form onSubmit={(e) => { e.preventDefault(); commitRename(); }} style={{ marginBottom: 4 }}>
                      <input
                        ref={renameInputRef}
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={e => { if (e.key === "Escape") setRenamingList(false); }}
                        className="dark-input"
                        style={{ padding: "3px 6px", fontSize: 12, fontWeight: 600, width: "100%" }}
                      />
                    </form>
                  ) : (
                    <div
                      onClick={startRename}
                      style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-primary)", cursor: "pointer", borderBottom: "1px dashed var(--border-strong)", marginBottom: 4, display: "inline-block" }}
                      title="Click to rename"
                    >
                      {tagFilter}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 2, flexWrap: "wrap", marginTop: 2 }}>
                    {CATEGORIES.map(({ key, label }) => {
                      const c = CATEGORY_COLORS[key];
                      const active = currentListCategory === key;
                      return (
                        <button
                          key={key}
                          onClick={() => handleSetListCategory(key)}
                          style={{
                            padding: "1px 5px", borderRadius: 8, fontSize: 9, cursor: "pointer",
                            border: `1px solid ${active ? c.border : "transparent"}`,
                            background: active ? c.bg : "transparent",
                            color: active ? c.color : c.color + "66",
                            opacity: active ? 1 : 0.5,
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#94a3b8" }}>
                    {tagFilter === "(unlisted)" ? "Unlisted" : "All lists"}
                  </div>
                  <div style={{ fontSize: 10, color: "#64748b", marginTop: 4, marginBottom: tagFilter === "(unlisted)" ? 6 : 0 }}>
                    {filtered.length} notes &middot; {matchedCount} matched
                  </div>
                  {tagFilter === "(unlisted)" && (
                    <div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                      {CATEGORIES.filter(({ key }) => key === "project" || key === "prompts" || key === "misc").map(({ key, label }) => {
                        const c = CATEGORY_COLORS[key];
                        const active = categoryFilter === key;
                        return (
                          <button
                            key={key}
                            onClick={() => { setCategoryFilter(active ? "all" : key); setPage(0); }}
                            style={{
                              padding: "1px 5px", borderRadius: 8, fontSize: 9, cursor: "pointer",
                              border: `1px solid ${active ? c.border : "transparent"}`,
                              background: active ? c.bg : "transparent",
                              color: active ? c.color : c.color + "66",
                              opacity: active ? 1 : 0.5,
                            }}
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
            <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>Lists</div>
            <div
              onClick={() => { setTagFilter("all"); setPage(0); setRenamingList(false); }}
              style={{
                padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12, marginBottom: 2,
                background: tagFilter === "all" ? "#1e293b" : "transparent",
                color: tagFilter === "all" ? "#e2e8f0" : "#94a3b8",
              }}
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
              <div
                key={tag}
                onClick={() => { setTagFilter(tag); if (tag === "(unlisted)") setSourceFilter("all"); setPage(0); setRenamingList(false); }}
                style={{
                  padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12, marginBottom: 1,
                  background: tagFilter === tag ? (isMisc ? "#151a22" : "#1e293b") : "transparent",
                  color: tagFilter === tag ? "#e2e8f0" : isMisc ? "#64748b" : "#94a3b8",
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                  opacity: isMisc && tagFilter !== tag ? 0.65 : 1,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "flex", alignItems: "center" }}>
                  {tag}
                  <CategoryBadge tag={tag} />
                </span>
                <span style={{ color: "#475569", fontSize: 11, marginLeft: 4, flexShrink: 0 }}>{count}</span>
              </div>
                );
              })}
          </div>
        )}

        {/* Note cards */}
        <div
          style={{ display: "flex", flexDirection: "column", gap: rearranging ? 2 : 6, flex: 1, minWidth: 0 }}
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
              <div key={note.id} ref={el => { if (el) cardRefsMap.current[note.id] = el; }} style={{
                position: "relative",
              }}>
                {showGapBefore && (
                  <div style={{ height: 3, background: "#6366f1", borderRadius: 2, marginBottom: 2, transition: "height 0.15s ease" }} />
                )}
                <div
                  draggable={rearranging}
                  onDragStart={rearranging ? (e) => handleDragStart(e, idx) : undefined}
                  onDragOver={rearranging ? (e) => handleCardDragOver(e, idx) : undefined}
                  onDragEnd={rearranging ? handleDragEnd : undefined}
                  onClick={rearranging || isEditing ? undefined : () => setExpanded(isExpanded ? null : note.id)}
                  style={{
                    padding: rearranging ? "6px 10px" : "10px 14px",
                    borderRadius: 8,
                    border: "1px solid #334155",
                    background: isExpanded ? "#1e293b" : "#0f172a",
                    cursor: rearranging ? "grab" : isEditing ? "default" : "pointer",
                    transition: "background 0.15s, opacity 0.15s",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    opacity: isDragging ? 0.3 : 1,
                  }}
                >
                {rearranging && (
                  <span style={{ color: "#64748b", fontSize: 16, lineHeight: "20px", cursor: "grab", userSelect: "none", flexShrink: 0, paddingTop: 1 }}>
                    &#x2630;
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0, width: 0 }}>
                  {/* Note text / editor */}
                  {isEditing && isExpanded ? (
                    <div onClick={e => e.stopPropagation()}>
                      <textarea
                        ref={editTextareaRef}
                        value={editText}
                        onChange={e => setEditText(e.target.value)}
                        style={{
                          width: "100%", minHeight: 120, padding: 8, borderRadius: 6,
                          border: "1px solid #6366f1", background: "#0f172a", color: "#e2e8f0",
                          fontSize: 13, fontFamily: "inherit", resize: "vertical",
                        }}
                      />
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <button onClick={saveEdit} style={{ padding: "2px 10px", borderRadius: 4, border: "1px solid #6366f1", background: "#312e81", color: "#a5b4fc", cursor: "pointer", fontSize: 11 }}>Save</button>
                        <button onClick={cancelEdit} style={{ padding: "2px 10px", borderRadius: 4, border: "1px solid #555", background: "transparent", color: "#ccc", cursor: "pointer", fontSize: 11 }}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 13, color: "#e2e8f0", whiteSpace: isExpanded ? "pre-line" : "nowrap", overflow: isExpanded ? "visible" : "hidden", textOverflow: isExpanded ? "unset" : "ellipsis", wordBreak: isExpanded ? "break-word" : undefined }}>
                      {isExpanded ? note.text : preview}
                    </div>
                  )}

                  {/* Matched touchstone badge */}
                  {matchedTs && !rearranging && (
                    <div style={{ fontSize: 11, marginTop: 4, display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        onClick={onGoToTouchstone ? (e) => { e.stopPropagation(); onGoToTouchstone(matchedTs.id); } : undefined}
                        title={onGoToTouchstone ? "Go to touchstone detail" : undefined}
                        style={{ background: "#1e3a2f", color: "#6ee7b7", border: "1px solid #059669", padding: "1px 6px", borderRadius: 8, fontSize: 10, cursor: onGoToTouchstone ? "pointer" : "default" }}>
                        {matchedTs._cat === "confirmed" ? "\u2713" : "?"} {matchedTs.name}{note.matchScore ? ` (${note.matchScore}%)` : ""}
                      </span>
                      <button
                        onClick={(e) => unlinkTouchstone(e, note.id)}
                        style={{ padding: "0 4px", border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: 11 }}
                        title="Unlink touchstone"
                      >
                        \u00d7
                      </button>
                    </div>
                  )}

                  {/* Touchstone matching dropdown */}
                  {isMatching && !rearranging && (
                    <div onClick={e => e.stopPropagation()} style={{ marginTop: 6, padding: 8, borderRadius: 6, background: "#1e293b", border: "1px solid #334155" }}>
                      <input
                        type="text"
                        placeholder="Search touchstones..."
                        value={matchSearch}
                        onChange={e => setMatchSearch(e.target.value)}
                        autoFocus
                        style={{ width: "100%", padding: "4px 8px", borderRadius: 4, border: "1px solid #555", background: "#0f172a", color: "#e2e8f0", fontSize: 12, marginBottom: 6 }}
                      />
                      <div style={{ maxHeight: 180, overflowY: "auto" }}>
                        {matchedTs && (
                          <div
                            onClick={(e) => { unlinkTouchstone(e, note.id); setMatchingNoteId(null); }}
                            style={{ padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12, color: "#f87171", display: "flex", gap: 6, alignItems: "center", marginBottom: 2 }}
                            onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                          >
                            <span style={{ fontSize: 10, flexShrink: 0 }}>&times;</span>
                            <span>No touchstone</span>
                          </div>
                        )}
                        {filteredTouchstones.length === 0 && <div style={{ fontSize: 11, color: "#64748b", padding: 4 }}>No touchstones found</div>}
                        {filteredTouchstones.map(ts => (
                          <div
                            key={ts.id}
                            onClick={(e) => assignTouchstone(e, note.id, ts.id)}
                            style={{
                              padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12,
                              color: "#e2e8f0", display: "flex", gap: 6, alignItems: "center",
                            }}
                            onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                          >
                            <span style={{ color: ts._cat === "confirmed" ? "#6ee7b7" : "#fbbf24", fontSize: 10, flexShrink: 0 }}>
                              {ts._cat === "confirmed" ? "\u2713" : "?"}
                            </span>
                            {ts.keyword && (
                              <span style={{ fontSize: 8, fontWeight: 700, color: "#4ecdc4", background: "#4ecdc418", padding: "0 3px", borderRadius: 2, textTransform: "uppercase", flexShrink: 0 }}>
                                {ts.keyword}
                              </span>
                            )}
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ts.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Embedding suggestions dropdown */}
                  {isSuggesting && !rearranging && (
                    <div onClick={e => e.stopPropagation()} style={{ marginTop: 6, padding: 8, borderRadius: 6, background: "#0f2318", border: "1px solid #064e3b" }}>
                      <div style={{ fontSize: 11, color: "#6ee7b7", marginBottom: 4 }}>{suggestStatus}</div>
                      {suggestions.length > 0 && (
                        <div style={{ maxHeight: 200, overflowY: "auto" }}>
                          {suggestions.map(({ touchstone: ts, score }) => (
                            <div
                              key={ts.id}
                              onClick={(e) => assignTouchstone(e, note.id, ts.id)}
                              style={{
                                padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12,
                                color: "#e2e8f0", display: "flex", gap: 6, alignItems: "center",
                              }}
                              onMouseEnter={e => e.currentTarget.style.background = "#1e3a2f"}
                              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                            >
                              <span style={{ color: ts._cat === "confirmed" ? "#6ee7b7" : "#fbbf24", fontSize: 10, flexShrink: 0 }}>
                                {ts._cat === "confirmed" ? "\u2713" : "?"}
                              </span>
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{ts.name}</span>
                              <span style={{ color: score >= 0.65 ? "#6ee7b7" : score >= 0.5 ? "#fbbf24" : "#94a3b8", fontSize: 10, flexShrink: 0 }}>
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
                    <div style={{ fontSize: 11, color: "#64748b", marginTop: 4, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      {note.date && <span>{note.date}</span>}
                      <span style={{ color: note.source === "clickup" ? "#60a5fa" : note.source === "keep" ? "#a78bfa" : "#34d399" }}>{note.source}</span>
                      <button
                        onClick={(e) => toggleGeneration(e, note)}
                        style={{
                          padding: "0 4px", border: "1px solid #555", borderRadius: 4, background: "transparent",
                          color: note.generation === "g1" ? "#94a3b8" : "#60a5fa", cursor: "pointer", fontSize: 11,
                        }}
                        title="Click to toggle generation"
                      >
                        {note.generation}
                      </button>
                      {(note.tags || []).map((t, i) => (
                        <span key={`${t}-${i}`} style={{ background: "#334155", padding: "1px 6px", borderRadius: 8, fontSize: 10 }}>{t}</span>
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
                            <span onClick={e => e.stopPropagation()} style={{ display: "inline-flex", gap: 2, alignItems: "center" }}>
                              {availCats.map(({ key, label }) => {
                                const cc = CATEGORY_COLORS[key];
                                const active = effCat === key;
                                return (
                                  <button
                                    key={key}
                                    onClick={(e) => setNoteCategory(e, note.id, key)}
                                    style={{
                                      padding: "0px 5px", borderRadius: 8, fontSize: 9, cursor: "pointer",
                                      border: `1px solid ${active ? cc.border : "transparent"}`,
                                      background: active ? cc.bg : "transparent",
                                      color: active ? cc.color : cc.color + "66",
                                      opacity: active ? 1 : 0.5,
                                    }}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                              {showPicker && (
                                <button
                                  onClick={(e) => { e.stopPropagation(); setCatPickerNoteId(null); }}
                                  style={{ border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: 10, padding: "0 2px" }}
                                >&times;</button>
                              )}
                            </span>
                          );
                        }
                        // Has a category — show badge
                        const cc = CATEGORY_COLORS[effCat] || CATEGORY_COLORS.misc;
                        return (
                          <span
                            style={{ fontSize: 10, padding: "1px 6px", borderRadius: 8, background: cc.bg, color: cc.color, border: `1px solid ${cc.border}`, cursor: "pointer" }}
                            onClick={(e) => handleCategoryBadgeClick(e, note)}
                            title={isAutoApplied ? "Click to override list category" : "Click to remove"}
                          >
                            {effCat}
                          </span>
                        );
                      })()}
                      <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                        <button
                          onClick={(e) => { e.stopPropagation(); onUpdateNote(note.id, { hearted: !note.hearted }); }}
                          style={{ padding: "1px 4px", borderRadius: 4, border: "1px solid transparent", background: "transparent", cursor: "pointer", fontSize: 11, opacity: note.hearted ? 1 : 0.3 }}
                          title={note.hearted ? "Remove heart" : "Heart this note"}
                        >
                          {note.hearted ? "❤️" : "🩶"}
                        </button>
                        <button
                          onClick={(e) => openListPicker(e, note.id)}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: listPickerNoteId === note.id ? "#1e293b" : "transparent", color: listPickerNoteId === note.id ? "#e2e8f0" : "#a78bfa", cursor: "pointer", fontSize: 11 }}
                          title="Add to list"
                        >
                          List
                        </button>
                        <button
                          onClick={(e) => startMatching(e, note.id)}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: isMatching ? "#312e81" : "transparent", color: isMatching ? "#a5b4fc" : "#60a5fa", cursor: "pointer", fontSize: 11 }}
                          title="Search touchstones manually"
                        >
                          Match
                        </button>
                        <button
                          onClick={embeddingStore && topics?.length > 0 ? (e) => { e.stopPropagation(); if (isSuggesting) { setSuggestingNoteId(null); } else { suggestMatches(e, note.id); } } : undefined}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: isSuggesting ? "#1e3a2f" : "transparent", color: "#6ee7b7", cursor: embeddingStore && topics?.length > 0 ? "pointer" : "default", fontSize: 11, opacity: embeddingStore && topics?.length > 0 ? 1 : 0.3 }}
                          title="Find touchstone matches via embeddings"
                        >
                          Suggest
                        </button>
                        <button
                          onClick={isEditing ? undefined : (e) => startEdit(e, note)}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: "transparent", color: "#38bdf8", cursor: isEditing ? "default" : "pointer", fontSize: 11, opacity: isEditing ? 0.3 : 1 }}
                        >
                          Edit
                        </button>
                        <button
                          onClick={matchedTs ? undefined : (e) => openPromote(e, note)}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: promotingNoteId === note.id ? "#422006" : "transparent", color: "#fbbf24", cursor: matchedTs ? "default" : "pointer", fontSize: 11, opacity: matchedTs ? 0.3 : 1 }}
                          title="Create bit + touchstone from this note"
                        >
                          Promote
                        </button>
                        <button
                          onClick={(e) => handleRemove(e, note.id)}
                          style={{ padding: "1px 6px", borderRadius: 4, border: "1px solid transparent", background: "transparent", color: "#f87171", cursor: "pointer", fontSize: 11 }}
                        >
                          Remove
                        </button>
                      </span>
                    </div>
                  )}

                  {/* Promote to touchstone */}
                  {promotingNoteId === note.id && !rearranging && (
                    <div onClick={e => e.stopPropagation()} style={{ marginTop: 6, padding: 8, borderRadius: 6, background: "#1a1206", border: "1px solid #854d0e" }}>
                      <div style={{ fontSize: 11, color: "#fbbf24", marginBottom: 4 }}>Name this touchstone:</div>
                      <form onSubmit={(e) => { e.preventDefault(); confirmPromote(e); }} style={{ display: "flex", gap: 6 }}>
                        <input
                          ref={promoteInputRef}
                          value={promoteName}
                          onChange={e => setPromoteName(e.target.value)}
                          onKeyDown={e => { if (e.key === "Escape") setPromotingNoteId(null); }}
                          style={{ flex: 1, padding: "4px 8px", borderRadius: 4, border: "1px solid #854d0e", background: "#0f172a", color: "#e2e8f0", fontSize: 12 }}
                        />
                        <button type="submit" style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #854d0e", background: "#422006", color: "#fbbf24", cursor: "pointer", fontSize: 11 }}>
                          Create
                        </button>
                        <button type="button" onClick={() => setPromotingNoteId(null)} style={{ padding: "4px 8px", borderRadius: 4, border: "1px solid #555", background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 11 }}>
                          Cancel
                        </button>
                      </form>
                    </div>
                  )}

                  {/* List picker */}
                  {listPickerNoteId === note.id && !rearranging && (
                    <div onClick={e => e.stopPropagation()} style={{ marginTop: 6, padding: 8, borderRadius: 6, background: "#1e293b", border: "1px solid #334155" }}>
                      {/* Current tags */}
                      {(note.tags || []).length > 0 && (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
                          {(note.tags || []).map((t, i) => (
                            <span key={`${t}-${i}`} style={{ fontSize: 11, padding: "2px 8px", borderRadius: 8, background: "#334155", color: "#e2e8f0", display: "flex", alignItems: "center", gap: 4 }}>
                              {t}
                              <button
                                onClick={(e) => removeFromList(e, note.id, t)}
                                style={{ border: "none", background: "transparent", color: "#f87171", cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}
                              >&times;</button>
                            </span>
                          ))}
                        </div>
                      )}
                      <input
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
                        style={{ width: "100%", padding: "4px 8px", borderRadius: 4, border: "1px solid #555", background: "#0f172a", color: "#e2e8f0", fontSize: 12, marginBottom: listSuggestions.length ? 4 : 0 }}
                      />
                      {listSuggestions.length > 0 && (
                        <div style={{ maxHeight: 150, overflowY: "auto" }}>
                          {listPickerValue.trim() && !allTagNames.includes(listPickerValue.trim()) && (
                            <div
                              onClick={(e) => assignList(e, note.id, listPickerValue.trim())}
                              style={{ padding: "4px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12, color: "#6ee7b7", display: "flex", alignItems: "center", gap: 4 }}
                              onMouseEnter={e => e.currentTarget.style.background = "#334155"}
                              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                            >
                              + Create "{listPickerValue.trim()}"
                            </div>
                          )}
                          {listSuggestions.map(tag => {
                            const already = (note.tags || []).includes(tag);
                            return (
                              <div
                                key={tag}
                                onClick={already ? undefined : (e) => assignList(e, note.id, tag)}
                                style={{
                                  padding: "4px 8px", borderRadius: 4, fontSize: 12,
                                  cursor: already ? "default" : "pointer",
                                  color: already ? "#475569" : "#e2e8f0",
                                  display: "flex", justifyContent: "space-between", alignItems: "center",
                                }}
                                onMouseEnter={e => { if (!already) e.currentTarget.style.background = "#334155"; }}
                                onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                              >
                                <span>{tag}</span>
                                {already && <span style={{ fontSize: 10, color: "#475569" }}>current</span>}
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
                <div style={{ height: 3, background: "#6366f1", borderRadius: 2, marginTop: 2 }} />
              )}
            </div>
            );
          })}
        </div>
      </div>

      {/* Pagination */}
      {!rearranging && pageCount > 1 && (
        <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 12 }}>
          <button disabled={page === 0} onClick={() => setPage(p => p - 1)} style={{ padding: "4px 12px", borderRadius: 6, border: "1px solid #555", background: "transparent", color: "#ccc", cursor: page === 0 ? "default" : "pointer" }}>Prev</button>
          <span style={{ color: "#94a3b8", fontSize: 13, lineHeight: "28px" }}>{page + 1} / {pageCount}</span>
          <button disabled={page >= pageCount - 1} onClick={() => setPage(p => p + 1)} style={{ padding: "4px 12px", borderRadius: 6, border: "1px solid #555", background: "transparent", color: "#ccc", cursor: page >= pageCount - 1 ? "default" : "pointer" }}>Next</button>
        </div>
      )}

      {notes.length === 0 && !showImportBox && (
        <div style={{ textAlign: "center", color: "#64748b", marginTop: 40, fontSize: 14 }}>
          No notes imported yet. Open the import section below to get started.
        </div>
      )}

      {/* Import / Clear - collapsed box at bottom */}
      <div style={{ marginTop: 24, borderTop: "1px solid #334155", paddingTop: 12 }}>
        <button
          onClick={() => setShowImportBox(v => !v)}
          style={{ padding: "4px 12px", borderRadius: 6, border: "1px solid #555", background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}
        >
          <span style={{ fontSize: 10 }}>{showImportBox ? "\u25BC" : "\u25B6"}</span>
          Import &amp; Manage
        </button>
        {showImportBox && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
            <button
              onClick={() => doImport("clickup", onImportClickUp)}
              disabled={!!importing}
              style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #555", background: "#1e293b", color: "#e2e8f0", cursor: importing ? "wait" : "pointer" }}
            >
              Import ClickUp
            </button>
            <button
              onClick={() => doImport("keep", onImportKeep)}
              disabled={!!importing}
              style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #555", background: "#1e293b", color: "#e2e8f0", cursor: importing ? "wait" : "pointer" }}
            >
              Import Keep
            </button>
            <button
              onClick={() => doImport("journal", onSyncJournals)}
              disabled={!!importing}
              style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #555", background: "#1e293b", color: "#e2e8f0", cursor: importing ? "wait" : "pointer" }}
            >
              Sync Journals
            </button>
            {!confirmClear ? (
              <button
                onClick={() => setConfirmClear(true)}
                disabled={!!importing || counts.clickup + counts.keep === 0}
                style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid #555", background: "#1e293b", color: "#f87171", cursor: importing || counts.clickup + counts.keep === 0 ? "default" : "pointer", marginLeft: "auto" }}
              >
                Clear Imports
              </button>
            ) : (
              <span style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
                <span style={{ fontSize: 12, color: "#f87171" }}>Clear {counts.clickup + counts.keep} notes?</span>
                <button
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
                  style={{ padding: "4px 12px", borderRadius: 6, border: "1px solid #f87171", background: "#7f1d1d", color: "#fca5a5", cursor: "pointer", fontSize: 12 }}
                >
                  Yes, clear
                </button>
                <button
                  onClick={() => setConfirmClear(false)}
                  style={{ padding: "4px 12px", borderRadius: 6, border: "1px solid #555", background: "transparent", color: "#ccc", cursor: "pointer", fontSize: 12 }}
                >
                  Cancel
                </button>
              </span>
            )}
            {status && <span style={{ fontSize: 12, color: "#94a3b8", flexBasis: "100%" }}>{status}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

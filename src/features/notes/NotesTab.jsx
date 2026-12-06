import { useEffect, useRef } from "react";
import { CATEGORY_COLORS } from "./NotesTab.helpers";
import { useNotesTab } from "./useNotesTab";
import "./NotesTab.css";
import { NoteKindPill, NoteGenrePills } from "./NotesKindBar";
import { NotesFacetPanel, NotesTopBar } from "./NotesFacets";



const CATEGORIES = [
  { key: "set", label: "Set" },
  { key: "category", label: "Category" },
  { key: "project", label: "Project" },
  { key: "prompts", label: "Prompts" },
  { key: "misc", label: "Misc" },
];

/** Infinite scroll: loads the next chunk of notes as this comes near the viewport. */
function LoadMore({ onLoad, remaining }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return undefined;
    // re-observed after each load (remaining changes): fires again if still in view
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) onLoad(); }, { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [onLoad, remaining]);
  return <button ref={ref} className="nt-more" onClick={onLoad}>{remaining} more…</button>;
}

export default function NotesTab({
  notes, touchstones, topics, embeddingStore, embeddingModel,
  onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote,
  onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote,
  initialNoteNav, onConsumeNoteNav, onGoToTouchstone,
}) {
  const h = useNotesTab({ notes, touchstones, topics, embeddingStore, embeddingModel, onImportClickUp, onImportKeep, onSyncJournals, onClearImports, onRemoveNote, onUpdateSortOrders, onLoadListMeta, onUpdateListMeta, onUpdateNote, onRenameListTag, onPromoteNote, initialNoteNav, onConsumeNoteNav, onGoToTouchstone });
  const {
    allTagNames,
    assignList,
    assignTouchstone,
    bulkProgress,
    bulkSuggesting,
    cancelEdit,
    cardRefsMap,
    catPickerNoteId,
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
    handleCardDragOver,
    handleCategoryBadgeClick,
    handleContainerDrop,
    handleDragEnd,
    handleDragStart,
    handleRemove,
    handleSetListCategory,
    handleStartRearrange,
    importing,
    listInputRef,
    listMeta,
    listPickerNoteId,
    listPickerValue,
    listSuggestions,
    matchSearch,
    matchedCount,
    matchingNoteId,
    noteMatchMap,
    openListPicker,
    openPromote,
    page,
    hasMore,
    loadMore,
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
    setConfirmClear,
    setEditText,
    setExpanded,
    setImporting,
    setListPickerNoteId,
    setListPickerValue,
    setMatchSearch,
    setMatchingNoteId,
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
  } = h;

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
      <NotesTopBar h={h} notesTotal={notes.length}
        onShowImport={() => { setShowImportBox(true); setTimeout(() => document.querySelector(".notes-tab-dd714f")?.scrollIntoView({ behavior: "smooth" }), 50); }} />

      {/* Main content: sidebar + cards */}
      <div className="notes-tab-987274">
        <NotesFacetPanel h={h} listsSection={tagList.length > 0 ? (
          <div className="nf-lists">
            {/* One list picked: rename it, set its purpose */}
            {tagFilter !== "all" && tagFilter !== "(unlisted)" && (
              <div className="nf-list-detail">
                {renamingList ? (
                  <form onSubmit={(e) => { e.preventDefault(); commitRename(); }}>
                    <input ref={renameInputRef} value={renameValue} onChange={e => setRenameValue(e.target.value)} onBlur={commitRename}
                      onKeyDown={e => { if (e.key === "Escape") setRenamingList(false); }} className="dark-input notes-tab-6a0562" />
                  </form>
                ) : (
                  <div className="nf-list-name" onClick={startRename} title="Click to rename">{tagFilter} <span>✎</span></div>
                )}
                <div className="nf-list-purpose">
                  <span>this list is:</span>
                  {CATEGORIES.map(({ key, label }) => {
                    const c = CATEGORY_COLORS[key];
                    const active = currentListCategory === key;
                    return (
                      <button key={key} className={`nf-purpose-btn ${active ? "on" : ""}`} style={{ "--fc": c.color }}
                        onClick={() => handleSetListCategory(key)} title={active ? "Click to clear" : `Mark this list as ${label}`}>{label}</button>
                    );
                  })}
                </div>
              </div>
            )}
            {tagList
              .filter(([tag]) => {
                // Purpose picks narrow the lists too (and a picked list always stays visible)
                if (!h.purposeSet.size || h.listSet.has(tag)) return true;
                if (tag === "(unlisted)") return h.purposeSet.has("_none");
                const tc = listMeta[tag]?.category === "setlist" ? "set" : listMeta[tag]?.category;
                return tc ? h.purposeSet.has(tc) : h.purposeSet.has("_none");
              })
              .map(([tag]) => {
                const on = h.listSet.has(tag);
                const isMisc = listMeta[tag]?.category === "misc";
                return (
                  <button key={tag} className={`nf-row ${on ? "on" : ""} ${isMisc || tag === "(unlisted)" ? "dim" : ""}`}
                    onClick={() => { h.pickFilter(h.setListSet, h.listSet, tag); setRenamingList(false); }}>
                    <span className="nf-label">{tag}<CategoryBadge tag={tag} /></span>
                    <span className="nf-count">{h.facetCounts.list[tag] || 0}</span>
                  </button>
                );
              })}
          </div>
        ) : <div className="nf-empty">No lists yet</div>} />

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

                  {/* One tag line: kind · genres · touchstone · lists … heart · gen · date */}
                  {!rearranging && (
                    <div className="nk-card-row">
                      <NoteKindPill note={note} onSet={h.setNoteKind} />
                      <NoteGenrePills note={note} catalog={h.genreCatalog} onFilter={(id) => h.pickFilter(h.setGenreSet, h.genreSet, id, { toggle: false })} />
                      {h.noteJobId === note.id && <span className="nk-working"><span className="pulse-dot" /> genres…</span>}
                      {matchedTs && (
                        <span className="nk-ts">
                          {matchedTs.keyword && (
                            <span className="note-ts-keyword"
                              onClick={onGoToTouchstone ? (e) => { e.stopPropagation(); onGoToTouchstone(matchedTs.id); } : undefined}
                              title={matchedTs.name}>{matchedTs.keyword}</span>
                          )}
                          <span className="nk-ts-name"
                            onClick={onGoToTouchstone ? (e) => { e.stopPropagation(); onGoToTouchstone(matchedTs.id); } : undefined}
                            title={onGoToTouchstone ? "Go to touchstone detail" : undefined}>
                            {matchedTs._cat === "confirmed" ? "\u2713" : "?"} {matchedTs.name}{note.matchScore ? ` (${note.matchScore}%)` : ""}
                          </span>
                          <button className="nk-ts-x" onClick={(e) => unlinkTouchstone(e, note.id)} title="Unlink touchstone">×</button>
                        </span>
                      )}
                      {(note.tags || []).map((t, i) => (
                        <button className="nk-list" key={`${t}-${i}`} title="Show this list"
                          onClick={(e) => { e.stopPropagation(); if (h.filterMode === "single") h.pickFilter(h.setListSet, h.listSet, t, { toggle: false }); else { setTagFilter(t); setPage(0); } }}>{t}</button>
                      ))}
                      <span className="nk-meta">
                        <button className={`nk-heart ${note.hearted ? "on" : ""}`}
                          onClick={(e) => { e.stopPropagation(); onUpdateNote(note.id, { hearted: !note.hearted }); }}
                          title={note.hearted ? "Remove heart" : "Heart this note"} aria-label="Heart">♥</button>
                        <button className="nk-gen" onClick={(e) => toggleGeneration(e, note)} title="Click to toggle generation">{note.generation}</button>
                        {note.date && <span>{note.date}</span>}
                      </span>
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

                  {/* Actions: shown when the card is hovered or open */}
                  {!rearranging && (
                    <div className={`nk-actions ${isExpanded || isMatching || isSuggesting || listPickerNoteId === note.id || promotingNoteId === note.id ? "show" : ""}`}>
                        <button className={`note-act ${listPickerNoteId === note.id ? "on" : ""}`}
                          onClick={(e) => openListPicker(e, note.id)}
                          title="Add to list"
                        >
                          List
                        </button>
                        <button className={`note-act ${isMatching ? "on" : ""}`}
                          onClick={(e) => startMatching(e, note.id)}
                          title="Search touchstones manually"
                        >
                          Match
                        </button>
                        <button className={`note-act ${isSuggesting ? "on" : ""}`}
                          disabled={!(embeddingStore && topics?.length > 0)}
                          onClick={(e) => { e.stopPropagation(); if (isSuggesting) { setSuggestingNoteId(null); } else { suggestMatches(e, note.id); } }}
                          title="Find touchstone matches via embeddings"
                        >
                          Suggest
                        </button>
                        <button className="note-act" disabled={!!h.aiRunning || note.kind === "null" || !(note.text || "").trim()}
                          onClick={(e) => { e.stopPropagation(); h.genresForNote(note.id); }}
                          title={note.kind === "null" ? "Not a comedy note" : (note.genres || []).length ? "Classify its joke genres again" : "Classify its joke genres"}
                        >
                          Genres
                        </button>
                        <button className="note-act" disabled={isEditing}
                          onClick={(e) => startEdit(e, note)}
                        >
                          Edit
                        </button>
                        <button className={`note-act ${promotingNoteId === note.id ? "on" : ""}`} disabled={!!matchedTs}
                          onClick={(e) => openPromote(e, note)}
                          title="Create bit + touchstone from this note"
                        >
                          Promote
                        </button>
                        <button className="note-act danger"
                          onClick={(e) => handleRemove(e, note.id)}
                        >
                          Remove
                        </button>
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
          {hasMore && <LoadMore onLoad={loadMore} remaining={h.filtered.length - pageNotes.length} />}
        </div>
      </div>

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

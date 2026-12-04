import { useSetsTab } from "./useSetsTab";


const TOUCHSTONE_PALETTE = [
  // Primary Distinct Set (High contrast sequence)
  "#ff8787", "#339af0", "#51cf66", "#fcc419", // Red, Blue, Green, Yellow
  "#f06595", "#22b8cf", "#94d82d", "#ff922b", // Pink, Cyan, Lime, Orange
  "#cc5de8", "#20c997", "#f08c00", "#5c7cfa", // Purple, Teal, Dark Orange, Indigo
  
  // Secondary High-Luminance Set
  "#845ef7", "#38d9a9", "#ffd43b", "#ff6b6b", // Violet, Mint, Bright Yellow, Soft Red
  "#4dabf7", "#69db7c", "#ffa94d", "#da77f2", // Light Blue, Light Green, Peach, Lavender
  "#15aabf", "#a9e34b", "#fd7e14", "#e64980", // Ocean, Chartreuse, Burnt Orange, Rose
  
  // Tertiary Differentiation Set
  "#74c0fc", "#63e6be", "#fcc419", "#ffc9c9", // Sky, Seafoam, Gold, Pale Red
  "#be4bdb", "#3bc9db", "#82c91e", "#fab005", // Grape, Electric Blue, Olive-Lime, Amber
  "#748ffc", "#96f2d7", "#f783ac", "#4ecdc4"  // Periwinkle, Aquamarine, Flamingo, Turquoise
];
function hashStr(str) { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) & 0xffffffff; return Math.abs(h); }
function tsColor(tsId) { return TOUCHSTONE_PALETTE[hashStr(tsId) % TOUCHSTONE_PALETTE.length]; }

function KeywordBadge({ keyword }) {
  if (!keyword) return null;
  return (
    <span style={{ fontSize: 10, fontWeight: 700, color: "#4ecdc4", background: "#4ecdc418", padding: "1px 6px", borderRadius: 3, border: "1px solid #4ecdc433", marginRight: 6, letterSpacing: 0.3, textTransform: "uppercase", whiteSpace: "nowrap" }}>
      {keyword}
    </span>
  );
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m === 0) return `${s}s`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function SetsTab({
  sets,
  touchstones,
  topics,
  notes,
  onCreateSet,
  onDeleteSet,
  onRenameSet,
  onUpdateSetItems,
  onAddItem,
  onRemoveItem,
  onUpdateItem,
  onImportFromNote,
  onGoToTouchstone,
}) {
  const {
    addAtTopRef,
    addMode,
    addingToGroupId,
    allTouchstones,
    confirmDeleteId,
    confirmRemoveItemId,
    detailView,
    dragItemId,
    draggedItemRef,
    dropTarget,
    editGroupValue,
    editItemText,
    editingGroupField,
    editingItemId,
    expandedItemId,
    flattenItems,
    getItemDuration,
    getSetDuration,
    getTouchstone,
    getTouchstoneCategory,
    getTouchstoneDuration,
    handleAddGroup,
    handleAddHr,
    handleAddText,
    handleAddTouchstone,
    handleChildDragOver,
    handleConfirmRename,
    handleCreateNew,
    handleDragEnd,
    handleDragStart,
    handleDrop,
    handleGroupBodyDragOver,
    handleGroupOuterDragOver,
    handleItemEditSave,
    handleMatchItem,
    handlePromotePending,
    handleSaveGroupField,
    handleTopDragOver,
    handleUnmatchItem,
    hoveredTimelineIdx,
    matchQuery,
    matchResults,
    matchingItemId,
    pendingSetLists,
    relatedTouchstoneIds,
    relatedTouchstones,
    renameInputRef,
    renameValue,
    renamingId,
    searchQuery,
    searchResults,
    selectedSet,
    selectedSetId,
    setAddMode,
    setAddingToGroupId,
    setConfirmDeleteId,
    setConfirmRemoveItemId,
    setDetailView,
    setDropTarget,
    setEditGroupValue,
    setEditItemText,
    setEditingGroupField,
    setEditingItemId,
    setExpandedItemId,
    setHoveredTimelineIdx,
    setMatchQuery,
    setMatchingItemId,
    setRenameValue,
    setRenamingId,
    setSearchQuery,
    setSelectedSetId,
    setShowSuggestions,
    setTextDraft,
    setViewMode,
    setViewingPendingList,
    showSuggestions,
    startRename,
    suggestions,
    textDraft,
    textInputRef,
    timelineRef,
    usedTouchstoneIds,
    viewMode,
    viewingPendingList,
  } = useSetsTab({ sets, touchstones, topics, notes, onCreateSet, onDeleteSet, onRenameSet, onUpdateSetItems, onAddItem, onRemoveItem, onUpdateItem, onImportFromNote, onGoToTouchstone });

  const renderTsRow = (ts, onClick, opts = {}) => {
    const dur = getTouchstoneDuration(ts.id);
    return (
      <div key={ts.id} className="set-ts-result" onClick={onClick}>
        <span className={`ts-dot ${getTouchstoneCategory(ts.id)}`} />
        <KeywordBadge keyword={ts.keyword} />
        <span>{ts.name}</span>
        {opts.isRelated && <span style={{ fontSize: 9, color: "#e599f7", marginLeft: 4 }}>related</span>}
        <span style={{ color: "#555", fontSize: 11, marginLeft: "auto", display: "flex", gap: 8 }}>
          {formatDuration(dur) && <span style={{ color: "#74c0fc" }}>{formatDuration(dur)}</span>}
          {(ts.instances || []).length} inst
        </span>
      </div>
    );
  };

  const renderAddButtons = (top) => (
    <div style={{ display: "flex", gap: 6 }}>
      <button className={`btn-sm ${addMode === "touchstone" && !addingToGroupId ? "btn-green" : ""}`}
        onClick={() => { addAtTopRef.current = top; setAddingToGroupId(null); setAddMode(addMode === "touchstone" && !addingToGroupId ? null : "touchstone"); setSearchQuery(""); }}>+ touchstone</button>
      <button className={`btn-sm ${addMode === "text" && !addingToGroupId ? "btn-green" : ""}`}
        onClick={() => { addAtTopRef.current = top; setAddingToGroupId(null); setAddMode(addMode === "text" && !addingToGroupId ? null : "text"); }}>+ text</button>
      <button className="btn-sm" onClick={() => { addAtTopRef.current = top; setAddingToGroupId(null); handleAddHr(); }} title="Insert divider">+ hr</button>
      <button className="btn-sm" onClick={() => { addAtTopRef.current = top; setAddingToGroupId(null); handleAddGroup(); }} title="Insert group">+ group</button>
    </div>
  );

  const addPanel = (
    <>
      {addMode === "touchstone" && (
        <div className="set-add-panel">
          <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search touchstones..." className="dark-input" style={{ width: "100%", marginBottom: 8 }} autoFocus />
          {!searchQuery.trim() && relatedTouchstones.length > 0 && (
            <div style={{ fontSize: 10, color: "#e599f7", marginBottom: 4, fontWeight: 600 }}>Related to set</div>
          )}
          <div className="set-ts-results">
            {searchResults.map((ts) =>
              renderTsRow(ts, () => handleAddTouchstone(ts), { isRelated: !searchQuery.trim() && relatedTouchstoneIds.has(ts.id) })
            )}
            {searchResults.length === 0 && <div style={{ color: "#666", fontSize: 12, padding: 8 }}>No results</div>}
          </div>
        </div>
      )}
      {addMode === "text" && (
        <form onSubmit={(e) => { e.preventDefault(); handleAddText(); }} className="set-add-panel">
          <div style={{ display: "flex", gap: 6 }}>
            <input ref={textInputRef} value={textDraft} onChange={(e) => setTextDraft(e.target.value)}
              placeholder="Type a bit name, note, transition..." className="dark-input" style={{ flex: 1 }} autoFocus />
            <button type="submit" className="btn-sm btn-green" disabled={!textDraft.trim()}>add</button>
          </div>
        </form>
      )}
    </>
  );

  // --- sidebar ---

  const renderSetList = () => (
    <div className="sets-sidebar">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <h2 className="section-heading" style={{ margin: 0 }}>Sets</h2>
        <button onClick={handleCreateNew} className="btn-sm btn-green">+ New Set</button>
      </div>

      {sets.length === 0 && pendingSetLists.length === 0 && (
        <div style={{ color: "#666", fontSize: 13, padding: "16px 0" }}>No sets yet. Create one or categorize notes as "set" to get started.</div>
      )}

      {sets.map((s) => {
        const dur = getSetDuration(s.items);
        const bitCount = flattenItems(s.items).filter((i) => i.type !== "hr").length;
        return (
          <div key={s.id}
            className={`card card-static ${selectedSetId === s.id && !viewingPendingList ? "set-selected" : ""}`}
            onClick={() => { setSelectedSetId(s.id); setViewingPendingList(""); setDetailView(false); setViewMode("edit"); }}
            style={{ cursor: "pointer", padding: "10px 14px", marginBottom: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 500, fontSize: 14 }}>{s.name}</span>
              <span style={{ color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                {bitCount} bit{bitCount !== 1 ? "s" : ""}
                {dur > 0 && <span style={{ color: "#74c0fc", marginLeft: 6 }}>{formatDuration(dur)}</span>}
              </span>
            </div>
          </div>
        );
      })}

      {pendingSetLists.length > 0 && (
        <>
          <h3 style={{ color: "#6ee7b7", fontSize: 13, fontWeight: 600, marginTop: 20, marginBottom: 8 }}>Pending Setlists</h3>
          <div style={{ fontSize: 12, color: "#888", marginBottom: 8 }}>Note lists categorized as "set"</div>
          {pendingSetLists.map(({ tag, notes: listNotes }) => (
            <div key={tag}
              className={`card card-static ${viewingPendingList === tag ? "set-selected" : ""}`}
              style={{ cursor: "pointer", padding: "8px 12px", marginBottom: 4, borderColor: "#059669", borderStyle: "dashed" }}
              onClick={() => { setViewingPendingList(tag); setSelectedSetId(""); }}>
              <div style={{ fontWeight: 500, fontSize: 13, color: "#6ee7b7" }}>{tag}</div>
              <div style={{ color: "#888", fontSize: 11, marginTop: 2 }}>{listNotes.length} note{listNotes.length !== 1 ? "s" : ""}</div>
            </div>
          ))}
        </>
      )}
    </div>
  );

  // --- pending viewer ---

  const renderPendingViewer = () => {
    const list = pendingSetLists.find((l) => l.tag === viewingPendingList);
    if (!list) return null;
    return (
      <div className="sets-editor">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <h2 className="section-heading" style={{ margin: 0, flex: 1, color: "#6ee7b7" }}>{viewingPendingList}</h2>
          <button className="btn-sm btn-green" onClick={() => handlePromotePending(viewingPendingList, list.notes)}>Create Set from This</button>
        </div>
        <div style={{ fontSize: 12, color: "#888", marginBottom: 12 }}>Preview of notes in this list. Click "Create Set from This" to promote to a real set.</div>
        {list.notes.map((n) => {
          const matchedTs = n.matchedTouchstoneId ? allTouchstones.find((t) => t.id === n.matchedTouchstoneId) : null;
          return (
            <div key={n.id} className="card card-static" style={{ padding: "10px 14px", marginBottom: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                {n.title && <span style={{ fontWeight: 600, fontSize: 13, color: "#ddd" }}>{n.title}</span>}
                {matchedTs && (
                  <span style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ color: "#555" }}>&rarr;</span>
                    <span className={`ts-dot ${getTouchstoneCategory(matchedTs.id)}`} />
                    <KeywordBadge keyword={matchedTs.keyword} />
                    <span style={{ color: "#aaa" }}>{matchedTs.name}</span>
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12, color: "#aaa", whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                {(n.text || "").slice(0, 500)}{(n.text || "").length > 500 ? "..." : ""}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  // --- set item ---

  const renderGroup = (item, idx) => {
    const dur = getItemDuration(item);
    const childCount = (item.children || []).filter((c) => c.type !== "hr").length;
    const isEditingTitle = editingGroupField?.id === item.id && editingGroupField.field === "title";
    const isEditingNote = editingGroupField?.id === item.id && editingGroupField.field === "note";
    const isAddingHere = addingToGroupId === item.id;

    const isDropTargetEnd = dropTarget?.kind === "groupEnd" && dropTarget.groupId === item.id && dragItemId !== item.id;
    return (
      <div key={item.id}>
        {dropTarget?.kind === "top" && dropTarget.idx === idx && dragItemId !== item.id && (
          <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
        )}
        <div
          className={`set-item group ${dragItemId === item.id ? "dragging" : ""}`}
          onDragOver={(e) => handleGroupOuterDragOver(e, idx, item.id)} onDragEnd={handleDragEnd}
          style={{
            flexDirection: "column", alignItems: "stretch", gap: 8,
            borderLeft: "3px solid #845ef7", paddingLeft: 10,
            background: "#16121f", borderRadius: 5,
            boxShadow: isDropTargetEnd ? "inset 0 0 0 2px #845ef7" : undefined,
          }}
        >
          {/* Header row */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="set-item-handle"
              draggable
              onDragStart={(e) => handleDragStart(e, item)}
              style={{ cursor: "grab" }}
              title="Drag group">&#x2807;</span>
            <span className="set-item-num">{idx + 1}</span>
            <span style={{ fontSize: 9, fontWeight: 700, color: "#b197fc", background: "#845ef722", padding: "1px 6px", borderRadius: 3, border: "1px solid #845ef755", letterSpacing: 0.4, textTransform: "uppercase" }}>group</span>
            {isEditingTitle ? (
              <form onSubmit={(e) => { e.preventDefault(); handleSaveGroupField(); }} style={{ flex: 1 }}>
                <input value={editGroupValue} onChange={(e) => setEditGroupValue(e.target.value)}
                  onBlur={handleSaveGroupField}
                  onKeyDown={(e) => { if (e.key === "Escape") setEditingGroupField(null); }}
                  className="dark-input" style={{ width: "100%", fontSize: 14, fontWeight: 600 }} autoFocus />
              </form>
            ) : (
              <span style={{ flex: 1, fontWeight: 600, fontSize: 14, color: "#ddd", cursor: "pointer" }}
                onClick={() => { setEditingGroupField({ id: item.id, field: "title" }); setEditGroupValue(item.title || ""); }}
                title="Click to rename group">
                {item.title || <span style={{ color: "#555" }}>(untitled group)</span>}
              </span>
            )}
            <span style={{ color: "#888", fontSize: 11, whiteSpace: "nowrap" }}>
              {childCount} bit{childCount !== 1 ? "s" : ""}
              {dur > 0 && <span style={{ color: "#74c0fc", marginLeft: 6 }}>{formatDuration(dur)}</span>}
            </span>
            <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }}
              onClick={() => {
                setEditingGroupField({ id: item.id, field: "note" });
                setEditGroupValue(item.note || "");
              }}
              title={item.note ? "Edit note" : "Add note"}>{item.note ? "edit note" : "+ note"}</button>
            {confirmRemoveItemId === item.id ? (
              <>
                <button className="btn-sm btn-red" style={{ padding: "1px 6px", fontSize: 10 }}
                  onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }}
                  onClick={() => setConfirmRemoveItemId(null)}>cancel</button>
              </>
            ) : (
              <button className="set-item-remove" onClick={() => setConfirmRemoveItemId(item.id)} title="Remove group (and its bits)">&times;</button>
            )}
          </div>

          {/* Note */}
          {isEditingNote ? (
            <form onSubmit={(e) => { e.preventDefault(); handleSaveGroupField(); }}>
              <input value={editGroupValue} onChange={(e) => setEditGroupValue(e.target.value)}
                onBlur={handleSaveGroupField}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingGroupField(null); }}
                placeholder="Optional group note..." className="dark-input" style={{ width: "100%", fontSize: 12 }} autoFocus />
            </form>
          ) : item.note ? (
            <div style={{ fontSize: 12, color: "#aaa", fontStyle: "italic", paddingLeft: 4 }}>{item.note}</div>
          ) : null}

          {/* Children */}
          {(() => {
            const children = item.children || [];
            const isActiveTarget = dropTarget?.kind === "groupEnd" && dropTarget.groupId === item.id && dragItemId !== item.id;
            const showDropHint = dragItemId && draggedItemRef.current?.type !== "group" && dragItemId !== item.id;
            return (
              <div
                style={{
                  display: "flex", flexDirection: "column", gap: 4, paddingLeft: 8,
                  minHeight: showDropHint ? 60 : 24,
                  border: showDropHint ? `2px dashed ${isActiveTarget ? "#b197fc" : "#3a2a55"}` : "none",
                  borderRadius: 4,
                  background: isActiveTarget ? "#1f1830" : "transparent",
                  padding: showDropHint ? 8 : undefined,
                  transition: "background 0.1s, border-color 0.1s",
                }}
                onDragOver={(e) => handleGroupBodyDragOver(e, item.id)}
              >
                {children.length === 0 && (
                  <div style={{ color: showDropHint ? "#b197fc" : "#555", fontSize: 11, padding: "4px 0", textAlign: showDropHint ? "center" : "left", fontWeight: showDropHint ? 600 : 400 }}>
                    {showDropHint ? "↓ Drop here to add to group ↓" : "Empty group. Add bits below or drag in."}
                  </div>
                )}
                {children.map((child, ci) => (
                  <div key={child.id}>
                    {dropTarget?.kind === "child" && dropTarget.groupId === item.id && dropTarget.idx === ci && dragItemId !== child.id && (
                      <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
                    )}
                    {renderItem(child, ci, { inGroup: true, groupId: item.id, childIdx: ci })}
                  </div>
                ))}
                {dropTarget?.kind === "child" && dropTarget.groupId === item.id && dropTarget.idx === children.length && (
                  <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
                )}
                {showDropHint && children.length > 0 && (
                  <div style={{ color: isActiveTarget ? "#b197fc" : "#555", fontSize: 10, padding: "4px 0", textAlign: "center", fontStyle: "italic" }}>
                    drop to add to group
                  </div>
                )}
              </div>
            );
          })()}

          {/* Add to group buttons */}
          <div style={{ display: "flex", gap: 6, paddingLeft: 8 }}>
            <button className={`btn-sm ${isAddingHere && addMode === "touchstone" ? "btn-green" : ""}`}
              style={{ fontSize: 10 }}
              onClick={() => {
                setAddingToGroupId(item.id);
                setAddMode(isAddingHere && addMode === "touchstone" ? null : "touchstone");
                setSearchQuery("");
              }}>+ touchstone</button>
            <button className={`btn-sm ${isAddingHere && addMode === "text" ? "btn-green" : ""}`}
              style={{ fontSize: 10 }}
              onClick={() => {
                setAddingToGroupId(item.id);
                setAddMode(isAddingHere && addMode === "text" ? null : "text");
              }}>+ text</button>
          </div>

          {isAddingHere && addMode && (
            <div style={{ paddingLeft: 8 }}>{addPanel}</div>
          )}
        </div>
      </div>
    );
  };

  const renderItem = (item, idx, opts = {}) => {
    const inGroup = !!opts.inGroup;

    if (item.type === "group" && !inGroup) {
      return renderGroup(item, idx);
    }

    const ts = item.touchstoneId ? getTouchstone(item.touchstoneId) : null;
    const dur = getItemDuration(item);
    const isExpanded = detailView || expandedItemId === item.id;
    const idealText = ts?.idealText;
    const isMatching = matchingItemId === item.id;
    const isEditingNote = editingItemId === item.id;

    if (item.type === "hr") {
      return (
        <div key={item.id}>
          {!inGroup && dropTarget?.kind === "top" && dropTarget.idx === idx && dragItemId !== item.id && (
            <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
          )}
          <div
            className={`set-item hr ${dragItemId === item.id ? "dragging" : ""}`}
            onDragOver={!inGroup ? (e) => handleTopDragOver(e, idx) : (e) => handleChildDragOver(e, opts.groupId, idx)}
            onDragEnd={handleDragEnd}
          >
            <span className="set-item-handle"
              draggable
              onDragStart={(e) => handleDragStart(e, item)}
              style={{ cursor: "grab" }}
              title="Drag">&#x2807;</span>
            <hr style={{ flex: 1, border: "none", borderTop: "1px solid #333", margin: "0 8px" }} />
            {confirmRemoveItemId === item.id ? (
              <span style={{ display: "flex", gap: 2, flexShrink: 0 }}>
                <button className="btn-sm btn-red" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => setConfirmRemoveItemId(null)}>cancel</button>
              </span>
            ) : (
              <button className="set-item-remove" onClick={() => setConfirmRemoveItemId(item.id)} title="Remove">&times;</button>
            )}
          </div>
        </div>
      );
    }

    return (
      <div key={item.id}>
        {!inGroup && dropTarget?.kind === "top" && dropTarget.idx === idx && dragItemId !== item.id && (
          <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
        )}
        <div
          className={`set-item ${ts ? "touchstone" : "text"} ${dragItemId === item.id ? "dragging" : ""}`}
          onDragOver={!inGroup ? (e) => handleTopDragOver(e, idx) : (e) => handleChildDragOver(e, opts.groupId, idx)}
          onDragEnd={handleDragEnd}
          style={{ flexWrap: "wrap" }}
        >
          <span className="set-item-handle"
            draggable
            onDragStart={(e) => handleDragStart(e, item)}
            style={{ cursor: "grab" }}
            title="Drag">&#x2807;</span>
          {!inGroup && <span className="set-item-num">{idx + 1}</span>}

          {ts ? (
            <span className="set-item-label" style={{ flexDirection: "column", alignItems: "flex-start", gap: 2 }}
              onClick={() => !detailView && setExpandedItemId(isExpanded ? null : item.id)}
              title={!detailView ? "Click to expand" : undefined}>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span className={`ts-dot ${getTouchstoneCategory(item.touchstoneId)}`} />
                {onGoToTouchstone ? (
                  <span onClick={(e) => { e.stopPropagation(); onGoToTouchstone(ts.id); }} style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }} title="Go to touchstone detail">
                    <KeywordBadge keyword={ts.keyword} />
                    <span style={{ color: "#ddd" }}>{ts.name}</span>
                  </span>
                ) : (
                  <>
                    <KeywordBadge keyword={ts.keyword} />
                    <span style={{ color: "#ddd" }}>{ts.name}</span>
                  </>
                )}
              </span>
              {item.text && <span style={{ fontSize: 11, color: "#888", fontStyle: "italic" }}>{item.text}</span>}
            </span>
          ) : isEditingNote ? (
            <form onSubmit={(e) => { e.preventDefault(); handleItemEditSave(); }} style={{ flex: 1 }}>
              <input value={editItemText} onChange={(e) => setEditItemText(e.target.value)}
                onBlur={handleItemEditSave}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingItemId(null); }}
                className="dark-input" style={{ width: "100%", fontSize: 13 }} autoFocus />
            </form>
          ) : (
            <span className="set-item-label"
              onClick={() => { setEditingItemId(item.id); setEditItemText(item.text || ""); }}
              title="Click to edit">
              {item.text || <span style={{ color: "#555" }}>(empty)</span>}
            </span>
          )}

          {dur > 0 && <span style={{ color: "#74c0fc", fontSize: 11, whiteSpace: "nowrap" }}>{formatDuration(dur)}</span>}

          <span style={{ display: "flex", gap: 2, flexShrink: 0, alignItems: "center" }}>
            {ts && (
              <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }}
                onClick={(e) => { e.stopPropagation(); setEditingItemId(item.id); setEditItemText(item.text || ""); }}
                title={item.text ? "Edit note" : "Add note"}>{item.text ? "edit note" : "+ note"}</button>
            )}
            {!ts && !isMatching && (
              <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }}
                onClick={() => { setMatchingItemId(item.id); setMatchQuery(""); }}
                title="Match to touchstone">match</button>
            )}
            {ts && (
              <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10, color: "#666" }}
                onClick={() => handleUnmatchItem(item.id)} title="Remove touchstone match">unmatch</button>
            )}
            {confirmRemoveItemId === item.id ? (
              <>
                <button className="btn-sm btn-red" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => setConfirmRemoveItemId(null)}>cancel</button>
              </>
            ) : (
              <button className="set-item-remove" onClick={() => setConfirmRemoveItemId(item.id)} title="Remove from set">&times;</button>
            )}
          </span>

          {ts && isEditingNote && (
            <form onSubmit={(e) => { e.preventDefault(); handleItemEditSave(); }} style={{ width: "100%", marginTop: 6 }}>
              <input value={editItemText} onChange={(e) => setEditItemText(e.target.value)}
                onBlur={handleItemEditSave}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingItemId(null); }}
                placeholder="Add a note..." className="dark-input" style={{ width: "100%", fontSize: 12 }} autoFocus />
            </form>
          )}

          {isExpanded && idealText && (
            <div style={{ width: "100%", marginTop: 6, padding: "8px 10px", background: "var(--bg-input)", borderRadius: 6, border: "1px solid var(--border-subtle)", fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
              {idealText}
            </div>
          )}

          {isMatching && (
            <div style={{ width: "100%", marginTop: 6 }} className="set-add-panel">
              <input value={matchQuery} onChange={(e) => setMatchQuery(e.target.value)}
                placeholder="Search touchstones to match..." className="dark-input"
                style={{ width: "100%", marginBottom: 6 }} autoFocus
                onKeyDown={(e) => { if (e.key === "Escape") { setMatchingItemId(null); setMatchQuery(""); } }} />
              <div className="set-ts-results" style={{ maxHeight: 180 }}>
                {matchResults.map((mts) => renderTsRow(mts, () => handleMatchItem(item.id, mts)))}
                {matchResults.length === 0 && <div style={{ color: "#666", fontSize: 12, padding: 8 }}>No touchstones found</div>}
              </div>
              <button className="btn-sm" style={{ marginTop: 4, fontSize: 10 }} onClick={() => { setMatchingItemId(null); setMatchQuery(""); }}>cancel</button>
            </div>
          )}
        </div>
      </div>
    );
  };

  // --- editor ---

  const renderSetEditor = () => {
    if (viewingPendingList) return renderPendingViewer();

    if (!selectedSet) {
      return (
        <div className="sets-editor" style={{ display: "flex", alignItems: "center", justifyContent: "center", color: "#666" }}>
          Select a set or create a new one
        </div>
      );
    }

    const totalDur = getSetDuration(selectedSet.items);

    return (
      <div className="sets-editor">
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          {renamingId === selectedSet.id ? (
            <form onSubmit={(e) => { e.preventDefault(); handleConfirmRename(); }} style={{ flex: 1 }}
              onClick={(e) => e.stopPropagation()}>
              <input
                ref={renameInputRef}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={handleConfirmRename}
                onKeyDown={(e) => { if (e.key === "Escape") setRenamingId(null); }}
                className="dark-input"
                style={{ width: "100%", fontSize: 18, fontWeight: 600 }}
              />
            </form>
          ) : (
            <h2 className="section-heading" style={{ margin: 0, flex: 1, cursor: "pointer" }}
              onClick={startRename} title="Click to rename">
              {selectedSet.name}
            </h2>
          )}
          {totalDur > 0 && <span style={{ color: "#74c0fc", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{formatDuration(totalDur)}</span>}
          <button onClick={() => setViewMode(viewMode === "fulltext" ? "edit" : "fulltext")}
            className={`btn-sm ${viewMode === "fulltext" ? "btn-green" : ""}`} title="Show all ideal text consecutively">
            full text
          </button>
          <button onClick={() => setViewMode(viewMode === "setlist" ? "edit" : "setlist")}
            className={`btn-sm ${viewMode === "setlist" ? "btn-green" : ""}`} title="Stage setlist with keywords and breaks">
            setlist
          </button>
          <button onClick={() => { setDetailView((v) => !v); setViewMode("edit"); }}
            className={`btn-sm ${detailView && viewMode === "edit" ? "btn-green" : ""}`} title="Detail view — expand all">
            detail
          </button>
          <button onClick={() => setShowSuggestions((v) => !v)}
            className={`btn-sm ${showSuggestions ? "btn-green" : ""}`} title="Show suggested touchstones">
            suggestions
          </button>
          {confirmDeleteId === selectedSet.id ? (
            <span style={{ display: "flex", gap: 4 }}>
              <button className="btn-sm btn-red" onClick={async () => { await onDeleteSet(selectedSet.id); setSelectedSetId(""); setConfirmDeleteId(null); }}>confirm</button>
              <button className="btn-sm" onClick={() => setConfirmDeleteId(null)}>cancel</button>
            </span>
          ) : (
            <button className="btn-sm btn-red" onClick={() => setConfirmDeleteId(selectedSet.id)}>delete</button>
          )}
        </div>

        {/* Timeline bar — 100% width = 15 min, wraps if longer, scales if shorter */}
        {flattenItems(selectedSet.items).filter(i => i.type !== "hr").length > 0 && (() => {
          const ROW_DURATION = 900; // 15 min in seconds
          const timelineItems = flattenItems(selectedSet.items).filter(i => i.type !== "hr");
          const durations = timelineItems.map(i => Math.max(getItemDuration(i), 1));
          const hoveredItem = hoveredTimelineIdx !== null ? timelineItems[hoveredTimelineIdx] : null;
          const hoveredTs = hoveredItem?.touchstoneId ? allTouchstones.find(t => t.id === hoveredItem.touchstoneId) : null;
          const hoveredLabel = hoveredItem ? (hoveredTs ? `${hoveredTs.keyword ? `[${hoveredTs.keyword}] ` : ""}${hoveredTs.name}${durations[hoveredTimelineIdx] > 1 ? ` (${formatDuration(durations[hoveredTimelineIdx])})` : ""}` : hoveredItem.text || "Text") : null;
          return (
            <div style={{ marginBottom: 12, padding: "10px 12px", background: "var(--bg-surface)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.5px" }}>Set Timeline</span>
                {hoveredLabel && <span style={{ fontSize: 12, color: "var(--text-primary)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "70%" }}>{hoveredLabel}</span>}
              </div>
              <div ref={timelineRef} style={{ display: "flex", flexWrap: "wrap", width: "100%", borderRadius: 4, overflow: "hidden", gap: "2px 0" }}
                onMouseLeave={() => setHoveredTimelineIdx(null)}>
                {timelineItems.map((item, idx) => {
                  const pct = (durations[idx] / ROW_DURATION) * 100;
                  const ts = item.touchstoneId ? allTouchstones.find(t => t.id === item.touchstoneId) : null;
                  const bg = ts ? tsColor(ts.id) : "var(--bg-elevated)";
                  const border = ts ? "none" : "1px solid var(--border-strong)";
                  const keyword = ts?.keyword;
                  return (
                    <div key={item.id} style={{
                      width: `${pct}%`,
                      height: 20,
                      minWidth: 2,
                      background: bg,
                      border,
                      borderRadius: 2,
                      opacity: hoveredTimelineIdx !== null && hoveredTimelineIdx !== idx ? 0.4 : 0.85,
                      boxSizing: "border-box",
                      overflow: "hidden",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      transition: "opacity 0.1s",
                      cursor: "default",
                    }}
                      onMouseEnter={() => setHoveredTimelineIdx(idx)}
                    >
                      {keyword && pct > 3 && (
                        <span style={{ fontSize: 7, fontWeight: 700, color: "#000", opacity: 0.7, textTransform: "uppercase", letterSpacing: 0.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", padding: "0 2px" }}>
                          {keyword}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* Suggestions at top when active */}
        {showSuggestions && viewMode === "edit" && (
          <div style={{ marginBottom: 12 }}>
            <h3 style={{ color: "#6ee7b7", fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Suggested Touchstones</h3>
            <div style={{ fontSize: 11, color: "#888", marginBottom: 8 }}>Based on shared performances with touchstones already in this set</div>
            <div className="set-ts-results">
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).map((ts) => renderTsRow(ts, () => handleAddTouchstone(ts)))}
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).length === 0 && (
                <div style={{ color: "#666", fontSize: 12, padding: 8 }}>No suggestions — add some touchstones first</div>
              )}
            </div>
          </div>
        )}

        {viewMode === "fulltext" && (() => {
          const textBlocks = [];
          const pushItem = (item) => {
            if (item.type === "hr") { textBlocks.push({ type: "hr" }); return; }
            const ts = item.touchstoneId ? getTouchstone(item.touchstoneId) : null;
            const text = ts?.idealText || item.text || "";
            if (text) textBlocks.push({ type: "text", text, name: ts?.name || item.text, keyword: ts?.keyword });
          };
          for (const item of selectedSet.items) {
            if (item.type === "group") {
              textBlocks.push({ type: "groupHeader", title: item.title, note: item.note });
              for (const c of item.children || []) pushItem(c);
            } else {
              pushItem(item);
            }
          }
          return (
            <div style={{ padding: "12px 0", lineHeight: 1.7, fontSize: 14, color: "#ccc" }}>
              {textBlocks.map((block, i) => {
                if (block.type === "hr") return <hr key={i} style={{ border: "none", borderTop: "1px solid #333", margin: "16px 0" }} />;
                if (block.type === "groupHeader") return (
                  <div key={i} style={{ marginTop: 16, marginBottom: 8, paddingLeft: 8, borderLeft: "3px solid #845ef7" }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: "#b197fc", textTransform: "uppercase", letterSpacing: 0.5 }}>{block.title || "Group"}</div>
                    {block.note && <div style={{ fontSize: 12, color: "#888", fontStyle: "italic" }}>{block.note}</div>}
                  </div>
                );
                return (
                  <div key={i} style={{ marginBottom: 12 }}>
                    {block.keyword && <span style={{ fontSize: 10, fontWeight: 700, color: "#4ecdc4", textTransform: "uppercase", letterSpacing: 0.5 }}>{block.keyword}</span>}
                    <div style={{ whiteSpace: "pre-wrap" }}>{block.text}</div>
                  </div>
                );
              })}
              {textBlocks.length === 0 && <div style={{ color: "#666" }}>No text content in this set.</div>}
            </div>
          );
        })()}

        {viewMode === "setlist" && (() => {
          let counter = 0;
          const renderRow = (item, indent = false) => {
            if (item.type === "hr") return <hr key={item.id} style={{ border: "none", borderTop: "2px solid #555", margin: "12px 0" }} />;
            const ts = item.touchstoneId ? getTouchstone(item.touchstoneId) : null;
            const dur = getItemDuration(item);
            const label = ts?.keyword || ts?.name || item.text || "(untitled)";
            const clickable = ts && onGoToTouchstone;
            counter++;
            return (
              <div key={item.id}
                onClick={clickable ? () => onGoToTouchstone(ts.id) : undefined}
                style={{ padding: "6px 0", display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid #1a1a2a", cursor: clickable ? "pointer" : "default", paddingLeft: indent ? 24 : 0 }}
                title={clickable ? "Go to touchstone detail" : undefined}>
                <span style={{ color: "#555", fontSize: 11, minWidth: 20, textAlign: "right" }}>{counter}</span>
                {ts && <span className={`ts-dot ${getTouchstoneCategory(item.touchstoneId)}`} />}
                <span style={{ fontSize: 15, fontWeight: ts ? 600 : 400, color: ts ? "#ddd" : "#999", flex: 1 }}>{label}</span>
                {dur > 0 && <span style={{ color: "#74c0fc", fontSize: 12 }}>{formatDuration(dur)}</span>}
              </div>
            );
          };
          return (
            <div style={{ padding: "12px 0" }}>
              {selectedSet.items.map((item) => {
                if (item.type === "group") {
                  const dur = getItemDuration(item);
                  return (
                    <div key={item.id} style={{ borderLeft: "3px solid #845ef7", paddingLeft: 10, marginTop: 12, marginBottom: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0" }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "#b197fc", textTransform: "uppercase", letterSpacing: 0.5, flex: 1 }}>{item.title || "Group"}</span>
                        {dur > 0 && <span style={{ color: "#74c0fc", fontSize: 12 }}>{formatDuration(dur)}</span>}
                      </div>
                      {item.note && <div style={{ fontSize: 12, color: "#888", fontStyle: "italic", marginBottom: 4 }}>{item.note}</div>}
                      {(item.children || []).map((c) => renderRow(c, true))}
                    </div>
                  );
                }
                return renderRow(item, false);
              })}
              {selectedSet.items.length === 0 && <div style={{ color: "#666", fontSize: 13, padding: "24px 0", textAlign: "center" }}>Empty set.</div>}
            </div>
          );
        })()}

        {viewMode === "edit" && (
          <>
            {/* Top add buttons */}
            <div style={{ marginBottom: 8 }}>
              {renderAddButtons(true)}
              {addMode && addAtTopRef.current && <div style={{ marginTop: 8 }}>{addPanel}</div>}
            </div>

            {/* Items */}
            <div className="set-items-container" onDrop={handleDrop} onDragOver={(e) => e.preventDefault()}>
              {selectedSet.items.length === 0 && (
                <div style={{ color: "#666", fontSize: 13, padding: "24px 0", textAlign: "center" }}>Empty set. Add touchstones or text above.</div>
              )}
              {selectedSet.items.map((item, idx) => renderItem(item, idx))}
              {dropTarget?.kind === "top" && dropTarget.idx === selectedSet.items.length && dragItemId && (
                <div style={{ height: 2, background: "#3b82f6", borderRadius: 1, margin: "2px 0" }} />
              )}
              {dragItemId && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTarget({ kind: "top", idx: selectedSet.items.length });
                  }}
                  style={{ height: 32 }}
                />
              )}
            </div>

            {/* Bottom add controls */}
            <div className="set-add-controls">
              {renderAddButtons(false)}
              {addMode && !addAtTopRef.current && <div style={{ marginTop: 8 }}>{addPanel}</div>}
            </div>
          </>
        )}

        {/* Suggestions at bottom when active */}
        {showSuggestions && (
          <div style={{ marginTop: 16 }}>
            <h3 style={{ color: "#6ee7b7", fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Suggested Touchstones</h3>
            <div style={{ fontSize: 11, color: "#888", marginBottom: 8 }}>Based on shared performances with touchstones already in this set</div>
            <div className="set-ts-results">
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).map((ts) => renderTsRow(ts, () => handleAddTouchstone(ts)))}
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).length === 0 && (
                <div style={{ color: "#666", fontSize: 12, padding: 8 }}>No suggestions — add some touchstones first</div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="sets-tab">
      {renderSetList()}
      {renderSetEditor()}
    </div>
  );
}

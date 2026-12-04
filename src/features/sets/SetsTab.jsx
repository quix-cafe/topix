import { useSetsTab } from "./useSetsTab";
import "./SetsTab.css";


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
    <span className="sets-tab-747a84">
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
        {opts.isRelated && <span className="sets-tab-6b9b35">related</span>}
        <span className="sets-tab-5c122b">
          {formatDuration(dur) && <span className="sets-tab-032fe1">{formatDuration(dur)}</span>}
          {(ts.instances || []).length} inst
        </span>
      </div>
    );
  };

  const renderAddButtons = (top) => (
    <div className="sets-tab-a60257">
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
            placeholder="Search touchstones..." className="dark-input sets-tab-761a94" autoFocus />
          {!searchQuery.trim() && relatedTouchstones.length > 0 && (
            <div className="sets-tab-50238d">Related to set</div>
          )}
          <div className="set-ts-results">
            {searchResults.map((ts) =>
              renderTsRow(ts, () => handleAddTouchstone(ts), { isRelated: !searchQuery.trim() && relatedTouchstoneIds.has(ts.id) })
            )}
            {searchResults.length === 0 && <div className="sets-tab-71a3e5">No results</div>}
          </div>
        </div>
      )}
      {addMode === "text" && (
        <form onSubmit={(e) => { e.preventDefault(); handleAddText(); }} className="set-add-panel">
          <div className="sets-tab-a60257">
            <input ref={textInputRef} value={textDraft} onChange={(e) => setTextDraft(e.target.value)}
              placeholder="Type a bit name, note, transition..." className="dark-input sets-tab-ee3d55" autoFocus />
            <button type="submit" className="btn-sm btn-green" disabled={!textDraft.trim()}>add</button>
          </div>
        </form>
      )}
    </>
  );

  // --- sidebar ---

  const renderSetList = () => (
    <div className="sets-sidebar">
      <div className="sets-tab-725c2a">
        <h2 className="section-heading sets-tab-ff227d">Sets</h2>
        <button onClick={handleCreateNew} className="btn-sm btn-green">+ New Set</button>
      </div>

      {sets.length === 0 && pendingSetLists.length === 0 && (
        <div className="sets-tab-50eed6">No sets yet. Create one or categorize notes as "set" to get started.</div>
      )}

      {sets.map((s) => {
        const dur = getSetDuration(s.items);
        const bitCount = flattenItems(s.items).filter((i) => i.type !== "hr").length;
        return (
          <div key={s.id}
            className={`${`card card-static ${selectedSetId === s.id && !viewingPendingList ? "set-selected" : ""}`} sets-tab-5b1db9`}
            onClick={() => { setSelectedSetId(s.id); setViewingPendingList(""); setDetailView(false); setViewMode("edit"); }}>
            <div className="sets-tab-c2bcea">
              <span className="sets-tab-03c364">{s.name}</span>
              <span className="sets-tab-745e35">
                {bitCount} bit{bitCount !== 1 ? "s" : ""}
                {dur > 0 && <span className="sets-tab-9f58a2">{formatDuration(dur)}</span>}
              </span>
            </div>
          </div>
        );
      })}

      {pendingSetLists.length > 0 && (
        <>
          <h3 className="sets-tab-a96331">Pending Setlists</h3>
          <div className="sets-tab-22af80">Note lists categorized as "set"</div>
          {pendingSetLists.map(({ tag, notes: listNotes }) => (
            <div key={tag}
              className={`${`card card-static ${viewingPendingList === tag ? "set-selected" : ""}`} sets-tab-32f1a3`}
              onClick={() => { setViewingPendingList(tag); setSelectedSetId(""); }}>
              <div className="sets-tab-837727">{tag}</div>
              <div className="sets-tab-ffc210">{listNotes.length} note{listNotes.length !== 1 ? "s" : ""}</div>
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
        <div className="sets-tab-697eab">
          <h2 className="section-heading sets-tab-dab644">{viewingPendingList}</h2>
          <button className="btn-sm btn-green" onClick={() => handlePromotePending(viewingPendingList, list.notes)}>Create Set from This</button>
        </div>
        <div className="sets-tab-9826c5">Preview of notes in this list. Click "Create Set from This" to promote to a real set.</div>
        {list.notes.map((n) => {
          const matchedTs = n.matchedTouchstoneId ? allTouchstones.find((t) => t.id === n.matchedTouchstoneId) : null;
          return (
            <div key={n.id} className="card card-static sets-tab-340d40">
              <div className="sets-tab-8e7fee">
                {n.title && <span className="sets-tab-560376">{n.title}</span>}
                {matchedTs && (
                  <span className="sets-tab-859c48">
                    <span className="sets-tab-f14e35">&rarr;</span>
                    <span className={`ts-dot ${getTouchstoneCategory(matchedTs.id)}`} />
                    <KeywordBadge keyword={matchedTs.keyword} />
                    <span className="sets-tab-677f62">{matchedTs.name}</span>
                  </span>
                )}
              </div>
              <div className="sets-tab-120f13">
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
          <div className="sets-tab-a518a7" />
        )}
        <div
          className={`${`set-item group ${dragItemId === item.id ? "dragging" : ""}`} sets-tab-d7a974`}
          onDragOver={(e) => handleGroupOuterDragOver(e, idx, item.id)} onDragEnd={handleDragEnd}
          style={{ boxShadow: isDropTargetEnd ? "inset 0 0 0 2px #845ef7" : undefined }}
        >
          {/* Header row */}
          <div className="sets-tab-79731f">
            <span className="set-item-handle sets-tab-afa7d1"
              draggable
              onDragStart={(e) => handleDragStart(e, item)}
              title="Drag group">&#x2807;</span>
            <span className="set-item-num">{idx + 1}</span>
            <span className="sets-tab-9d3a2b">group</span>
            {isEditingTitle ? (
              <form className="sets-tab-ee3d55" onSubmit={(e) => { e.preventDefault(); handleSaveGroupField(); }}>
                <input value={editGroupValue} onChange={(e) => setEditGroupValue(e.target.value)}
                  onBlur={handleSaveGroupField}
                  onKeyDown={(e) => { if (e.key === "Escape") setEditingGroupField(null); }}
                  className="dark-input sets-tab-1e89e6" autoFocus />
              </form>
            ) : (
              <span className="sets-tab-469099"
                onClick={() => { setEditingGroupField({ id: item.id, field: "title" }); setEditGroupValue(item.title || ""); }}
                title="Click to rename group">
                {item.title || <span className="sets-tab-f14e35">(untitled group)</span>}
              </span>
            )}
            <span className="sets-tab-a4b16a">
              {childCount} bit{childCount !== 1 ? "s" : ""}
              {dur > 0 && <span className="sets-tab-9f58a2">{formatDuration(dur)}</span>}
            </span>
            <button className="btn-sm sets-tab-0c50ca"
              onClick={() => {
                setEditingGroupField({ id: item.id, field: "note" });
                setEditGroupValue(item.note || "");
              }}
              title={item.note ? "Edit note" : "Add note"}>{item.note ? "edit note" : "+ note"}</button>
            {confirmRemoveItemId === item.id ? (
              <>
                <button className="btn-sm btn-red sets-tab-0c50ca"
                  onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm sets-tab-0c50ca"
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
                placeholder="Optional group note..." className="dark-input sets-tab-d0231b" autoFocus />
            </form>
          ) : item.note ? (
            <div className="sets-tab-30d34b">{item.note}</div>
          ) : null}

          {/* Children */}
          {(() => {
            const children = item.children || [];
            const isActiveTarget = dropTarget?.kind === "groupEnd" && dropTarget.groupId === item.id && dragItemId !== item.id;
            const showDropHint = dragItemId && draggedItemRef.current?.type !== "group" && dragItemId !== item.id;
            return (
              <div className="sets-tab-304294"
                style={{ paddingLeft: 8, minHeight: showDropHint ? 60 : 24, border: showDropHint ? `2px dashed ${isActiveTarget ? "#b197fc" : "#3a2a55"}` : "none", borderRadius: 4, background: isActiveTarget ? "#1f1830" : "transparent", padding: showDropHint ? 8 : undefined }}
                onDragOver={(e) => handleGroupBodyDragOver(e, item.id)}
              >
                {children.length === 0 && (
                  <div className="sets-tab-f83935" style={{ color: showDropHint ? "#b197fc" : "#555", fontSize: 11, textAlign: showDropHint ? "center" : "left", fontWeight: showDropHint ? 600 : 400 }}>
                    {showDropHint ? "↓ Drop here to add to group ↓" : "Empty group. Add bits below or drag in."}
                  </div>
                )}
                {children.map((child, ci) => (
                  <div key={child.id}>
                    {dropTarget?.kind === "child" && dropTarget.groupId === item.id && dropTarget.idx === ci && dragItemId !== child.id && (
                      <div className="sets-tab-a518a7" />
                    )}
                    {renderItem(child, ci, { inGroup: true, groupId: item.id, childIdx: ci })}
                  </div>
                ))}
                {dropTarget?.kind === "child" && dropTarget.groupId === item.id && dropTarget.idx === children.length && (
                  <div className="sets-tab-a518a7" />
                )}
                {showDropHint && children.length > 0 && (
                  <div className="sets-tab-db7995" style={{ color: isActiveTarget ? "#b197fc" : "#555" }}>
                    drop to add to group
                  </div>
                )}
              </div>
            );
          })()}

          {/* Add to group buttons */}
          <div className="sets-tab-da9c8a">
            <button className={`${`btn-sm ${isAddingHere && addMode === "touchstone" ? "btn-green" : ""}`} sets-tab-cdc34a`}
              onClick={() => {
                setAddingToGroupId(item.id);
                setAddMode(isAddingHere && addMode === "touchstone" ? null : "touchstone");
                setSearchQuery("");
              }}>+ touchstone</button>
            <button className={`${`btn-sm ${isAddingHere && addMode === "text" ? "btn-green" : ""}`} sets-tab-cdc34a`}
              onClick={() => {
                setAddingToGroupId(item.id);
                setAddMode(isAddingHere && addMode === "text" ? null : "text");
              }}>+ text</button>
          </div>

          {isAddingHere && addMode && (
            <div className="sets-tab-6a57db">{addPanel}</div>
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
            <div className="sets-tab-a518a7" />
          )}
          <div
            className={`set-item hr ${dragItemId === item.id ? "dragging" : ""}`}
            onDragOver={!inGroup ? (e) => handleTopDragOver(e, idx) : (e) => handleChildDragOver(e, opts.groupId, idx)}
            onDragEnd={handleDragEnd}
          >
            <span className="set-item-handle sets-tab-afa7d1"
              draggable
              onDragStart={(e) => handleDragStart(e, item)}
              title="Drag">&#x2807;</span>
            <hr className="sets-tab-af89ae" />
            {confirmRemoveItemId === item.id ? (
              <span className="sets-tab-17be62">
                <button className="btn-sm btn-red sets-tab-0c50ca" onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm sets-tab-0c50ca" onClick={() => setConfirmRemoveItemId(null)}>cancel</button>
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
          <div className="sets-tab-a518a7" />
        )}
        <div
          className={`${`set-item ${ts ? "touchstone" : "text"} ${dragItemId === item.id ? "dragging" : ""}`} sets-tab-696b8a`}
          onDragOver={!inGroup ? (e) => handleTopDragOver(e, idx) : (e) => handleChildDragOver(e, opts.groupId, idx)}
          onDragEnd={handleDragEnd}
        >
          <span className="set-item-handle sets-tab-afa7d1"
            draggable
            onDragStart={(e) => handleDragStart(e, item)}
            title="Drag">&#x2807;</span>
          {!inGroup && <span className="set-item-num">{idx + 1}</span>}

          {ts ? (
            <span className="set-item-label sets-tab-5abf9f"
              onClick={() => !detailView && setExpandedItemId(isExpanded ? null : item.id)}
              title={!detailView ? "Click to expand" : undefined}>
              <span className="sets-tab-df7e07">
                <span className={`ts-dot ${getTouchstoneCategory(item.touchstoneId)}`} />
                {onGoToTouchstone ? (
                  <span className="sets-tab-77be15" onClick={(e) => { e.stopPropagation(); onGoToTouchstone(ts.id); }} title="Go to touchstone detail">
                    <KeywordBadge keyword={ts.keyword} />
                    <span className="sets-tab-3d90e3">{ts.name}</span>
                  </span>
                ) : (
                  <>
                    <KeywordBadge keyword={ts.keyword} />
                    <span className="sets-tab-3d90e3">{ts.name}</span>
                  </>
                )}
              </span>
              {item.text && <span className="sets-tab-09b84b">{item.text}</span>}
            </span>
          ) : isEditingNote ? (
            <form className="sets-tab-ee3d55" onSubmit={(e) => { e.preventDefault(); handleItemEditSave(); }}>
              <input value={editItemText} onChange={(e) => setEditItemText(e.target.value)}
                onBlur={handleItemEditSave}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingItemId(null); }}
                className="dark-input sets-tab-26bae2" autoFocus />
            </form>
          ) : (
            <span className="set-item-label"
              onClick={() => { setEditingItemId(item.id); setEditItemText(item.text || ""); }}
              title="Click to edit">
              {item.text || <span className="sets-tab-f14e35">(empty)</span>}
            </span>
          )}

          {dur > 0 && <span className="sets-tab-b8b0f0">{formatDuration(dur)}</span>}

          <span className="sets-tab-11f519">
            {ts && (
              <button className="btn-sm sets-tab-0c50ca"
                onClick={(e) => { e.stopPropagation(); setEditingItemId(item.id); setEditItemText(item.text || ""); }}
                title={item.text ? "Edit note" : "Add note"}>{item.text ? "edit note" : "+ note"}</button>
            )}
            {!ts && !isMatching && (
              <button className="btn-sm sets-tab-0c50ca"
                onClick={() => { setMatchingItemId(item.id); setMatchQuery(""); }}
                title="Match to touchstone">match</button>
            )}
            {ts && (
              <button className="btn-sm sets-tab-c6a52c"
                onClick={() => handleUnmatchItem(item.id)} title="Remove touchstone match">unmatch</button>
            )}
            {confirmRemoveItemId === item.id ? (
              <>
                <button className="btn-sm btn-red sets-tab-0c50ca" onClick={() => { onRemoveItem(selectedSet.id, item.id); setConfirmRemoveItemId(null); }}>remove</button>
                <button className="btn-sm sets-tab-0c50ca" onClick={() => setConfirmRemoveItemId(null)}>cancel</button>
              </>
            ) : (
              <button className="set-item-remove" onClick={() => setConfirmRemoveItemId(item.id)} title="Remove from set">&times;</button>
            )}
          </span>

          {ts && isEditingNote && (
            <form className="sets-tab-033326" onSubmit={(e) => { e.preventDefault(); handleItemEditSave(); }}>
              <input value={editItemText} onChange={(e) => setEditItemText(e.target.value)}
                onBlur={handleItemEditSave}
                onKeyDown={(e) => { if (e.key === "Escape") setEditingItemId(null); }}
                placeholder="Add a note..." className="dark-input sets-tab-d0231b" autoFocus />
            </form>
          )}

          {isExpanded && idealText && (
            <div className="sets-tab-bf1ac1">
              {idealText}
            </div>
          )}

          {isMatching && (
            <div className="set-add-panel sets-tab-033326">
              <input value={matchQuery} onChange={(e) => setMatchQuery(e.target.value)}
                placeholder="Search touchstones to match..." className="dark-input sets-tab-ba905f" autoFocus
                onKeyDown={(e) => { if (e.key === "Escape") { setMatchingItemId(null); setMatchQuery(""); } }} />
              <div className="set-ts-results sets-tab-e36a56">
                {matchResults.map((mts) => renderTsRow(mts, () => handleMatchItem(item.id, mts)))}
                {matchResults.length === 0 && <div className="sets-tab-71a3e5">No touchstones found</div>}
              </div>
              <button className="btn-sm sets-tab-e8cfa9" onClick={() => { setMatchingItemId(null); setMatchQuery(""); }}>cancel</button>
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
        <div className="sets-editor sets-tab-23f847">
          Select a set or create a new one
        </div>
      );
    }

    const totalDur = getSetDuration(selectedSet.items);

    return (
      <div className="sets-editor">
        {/* Header */}
        <div className="sets-tab-9911ba">
          {renamingId === selectedSet.id ? (
            <form className="sets-tab-ee3d55" onSubmit={(e) => { e.preventDefault(); handleConfirmRename(); }}
              onClick={(e) => e.stopPropagation()}>
              <input
                ref={renameInputRef}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={handleConfirmRename}
                onKeyDown={(e) => { if (e.key === "Escape") setRenamingId(null); }}
                className="dark-input sets-tab-ee16e6"
              />
            </form>
          ) : (
            <h2 className="section-heading sets-tab-5f6648"
              onClick={startRename} title="Click to rename">
              {selectedSet.name}
            </h2>
          )}
          {totalDur > 0 && <span className="sets-tab-44f744">{formatDuration(totalDur)}</span>}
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
            <span className="sets-tab-d2f87c">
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
            <div className="sets-tab-fcff65">
              <div className="sets-tab-2898cf">
                <span className="sets-tab-c15b5a">Set Timeline</span>
                {hoveredLabel && <span className="sets-tab-2365c2">{hoveredLabel}</span>}
              </div>
              <div className="sets-tab-31c3c6" ref={timelineRef}
                onMouseLeave={() => setHoveredTimelineIdx(null)}>
                {timelineItems.map((item, idx) => {
                  const pct = (durations[idx] / ROW_DURATION) * 100;
                  const ts = item.touchstoneId ? allTouchstones.find(t => t.id === item.touchstoneId) : null;
                  const bg = ts ? tsColor(ts.id) : "var(--bg-elevated)";
                  const border = ts ? "none" : "1px solid var(--border-strong)";
                  const keyword = ts?.keyword;
                  return (
                    <div className="sets-tab-26b871" key={item.id} style={{ width: `${pct}%`, background: bg, border, borderRadius: 2, opacity: hoveredTimelineIdx !== null && hoveredTimelineIdx !== idx ? 0.4 : 0.85 }}
                      onMouseEnter={() => setHoveredTimelineIdx(idx)}
                    >
                      {keyword && pct > 3 && (
                        <span className="sets-tab-377ea3">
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
          <div className="sets-tab-72d6c3">
            <h3 className="sets-tab-b62529">Suggested Touchstones</h3>
            <div className="sets-tab-75ff2d">Based on shared performances with touchstones already in this set</div>
            <div className="set-ts-results">
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).map((ts) => renderTsRow(ts, () => handleAddTouchstone(ts)))}
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).length === 0 && (
                <div className="sets-tab-71a3e5">No suggestions — add some touchstones first</div>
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
            <div className="sets-tab-466459">
              {textBlocks.map((block, i) => {
                if (block.type === "hr") return <hr className="sets-tab-1dc9f1" key={i} />;
                if (block.type === "groupHeader") return (
                  <div className="sets-tab-adc4a7" key={i}>
                    <div className="sets-tab-e5afa5">{block.title || "Group"}</div>
                    {block.note && <div className="sets-tab-04c35d">{block.note}</div>}
                  </div>
                );
                return (
                  <div className="sets-tab-72d6c3" key={i}>
                    {block.keyword && <span className="sets-tab-03c781">{block.keyword}</span>}
                    <div className="sets-tab-17d8c5">{block.text}</div>
                  </div>
                );
              })}
              {textBlocks.length === 0 && <div className="sets-tab-e5e678">No text content in this set.</div>}
            </div>
          );
        })()}

        {viewMode === "setlist" && (() => {
          let counter = 0;
          const renderRow = (item, indent = false) => {
            if (item.type === "hr") return <hr className="sets-tab-0bfcad" key={item.id} />;
            const ts = item.touchstoneId ? getTouchstone(item.touchstoneId) : null;
            const dur = getItemDuration(item);
            const label = ts?.keyword || ts?.name || item.text || "(untitled)";
            const clickable = ts && onGoToTouchstone;
            counter++;
            return (
              <div className="sets-tab-ae91d4" key={item.id}
                onClick={clickable ? () => onGoToTouchstone(ts.id) : undefined}
                style={{ padding: "6px 0", cursor: clickable ? "pointer" : "default", paddingLeft: indent ? 24 : 0 }}
                title={clickable ? "Go to touchstone detail" : undefined}>
                <span className="sets-tab-9816ec">{counter}</span>
                {ts && <span className={`ts-dot ${getTouchstoneCategory(item.touchstoneId)}`} />}
                <span className="sets-tab-ee3d55" style={{ fontSize: 15, fontWeight: ts ? 600 : 400, color: ts ? "#ddd" : "#999" }}>{label}</span>
                {dur > 0 && <span className="sets-tab-e0aff0">{formatDuration(dur)}</span>}
              </div>
            );
          };
          return (
            <div className="sets-tab-9cd3ba">
              {selectedSet.items.map((item) => {
                if (item.type === "group") {
                  const dur = getItemDuration(item);
                  return (
                    <div className="sets-tab-f53a64" key={item.id}>
                      <div className="sets-tab-db4a1b">
                        <span className="sets-tab-3b0c10">{item.title || "Group"}</span>
                        {dur > 0 && <span className="sets-tab-e0aff0">{formatDuration(dur)}</span>}
                      </div>
                      {item.note && <div className="sets-tab-1da824">{item.note}</div>}
                      {(item.children || []).map((c) => renderRow(c, true))}
                    </div>
                  );
                }
                return renderRow(item, false);
              })}
              {selectedSet.items.length === 0 && <div className="sets-tab-0c4605">Empty set.</div>}
            </div>
          );
        })()}

        {viewMode === "edit" && (
          <>
            {/* Top add buttons */}
            <div className="sets-tab-7f3cba">
              {renderAddButtons(true)}
              {addMode && addAtTopRef.current && <div className="sets-tab-36ca0a">{addPanel}</div>}
            </div>

            {/* Items */}
            <div className="set-items-container" onDrop={handleDrop} onDragOver={(e) => e.preventDefault()}>
              {selectedSet.items.length === 0 && (
                <div className="sets-tab-0c4605">Empty set. Add touchstones or text above.</div>
              )}
              {selectedSet.items.map((item, idx) => renderItem(item, idx))}
              {dropTarget?.kind === "top" && dropTarget.idx === selectedSet.items.length && dragItemId && (
                <div className="sets-tab-a518a7" />
              )}
              {dragItemId && (
                <div className="sets-tab-8bbf09"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTarget({ kind: "top", idx: selectedSet.items.length });
                  }}
                />
              )}
            </div>

            {/* Bottom add controls */}
            <div className="set-add-controls">
              {renderAddButtons(false)}
              {addMode && !addAtTopRef.current && <div className="sets-tab-36ca0a">{addPanel}</div>}
            </div>
          </>
        )}

        {/* Suggestions at bottom when active */}
        {showSuggestions && (
          <div className="sets-tab-d265a6">
            <h3 className="sets-tab-b62529">Suggested Touchstones</h3>
            <div className="sets-tab-75ff2d">Based on shared performances with touchstones already in this set</div>
            <div className="set-ts-results">
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).map((ts) => renderTsRow(ts, () => handleAddTouchstone(ts)))}
              {suggestions.filter((t) => !usedTouchstoneIds.has(t.id)).length === 0 && (
                <div className="sets-tab-71a3e5">No suggestions — add some touchstones first</div>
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

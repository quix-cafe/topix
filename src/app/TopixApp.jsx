import { useEffect, useState } from "react";
import { TouchstonePanel } from "../features/touchstones/TouchstonePanel";
import { AnalyticsDashboard } from "../features/analytics/AnalyticsDashboard";
import { saveVaultState } from "../storage/database";
import { setEmbedPaused, isEmbedPaused } from "../engine/embeddings";
import { NetworkGraph } from "../features/graph/NetworkGraph";
import { DebugPanel } from "./DebugPanel";
import { StreamingProgressPanel } from "./StreamingProgressPanel";
import { RunningJobs, useRunningJobs } from "./RunningJobs";
import { PlayTab } from "../features/play/PlayTab";
import { DatabaseTab } from "../features/bits/DatabaseTab";
import { TranscriptTab } from "../features/transcripts/TranscriptTab";
import { ValidationTab } from "../features/errors/ValidationTab";
import { DetailPanel } from "../features/bits/DetailPanel";
import NotesTab from "../features/notes/NotesTab";
import SetsTab from "../features/sets/SetsTab";
import { SettingsTab } from "../features/settings/SettingsTab";
import { SKINS } from "../shared/themes";
import { CommandPalette } from "./CommandPalette";
import { TriageModal } from "./TriageModal";
import { ClearFiltersButton, ScrollToTop } from "./chrome";
import { useTopixApp } from "./useTopixApp";
import "./TopixApp.css";

export default function ComedyParser() {
  const {
    abortControllerRef,
    absorbAllUnmatched,
    activeTab,
    adjustingBit,
    approvedGaps,
    audioCurrentTime,
    audioIsPlaying,
    availableModels,
    bitMgmt,
    bitOps,
    cmdPaletteOpen,
    communion,
    dbStats,
    debugLog,
    debugMode,
    dispatch,
    editingMode,
    embeddingModel,
    embeddingStatus,
    embeddingStore,
    foundBits,
    getMatchesForTopic,
    handleApproveGap,
    handleCullWeakMatches,
    handlePromoteNote,
    handleRetrainCalibrator,
    handleRetranscribeReset,
    handleSelectSkin,
    handleTranscribeDebug,
    hashRouter,
    huntProgress,
    huntTouchstones,
    huntTranscript,
    lastSave,
    matches,
    miniPlayerRef,
    mixBitInit,
    mixGapInit,
    mixTranscriptInit,
    noteNav,
    noteOps,
    notes,
    nowPlaying,
    onCancelMergePreview,
    onConfirmMergePreview,
    onMergeTags,
    parsing,
    playInitFile,
    processing,
    removeOrphanTranscripts,
    restoreFileInput,
    revalidateMatchesRef,
    runDetection,
    selectedModel,
    selectedTopic,
    selectedTranscript,
    set,
    setActiveTab,
    setAdjustingBit,
    setAudioCurrentTime,
    setAudioIsPlaying,
    setCmdPaletteOpen,
    setEditingMode,
    setMixBitInit,
    setMixGapInit,
    setMixTranscriptInit,
    setNoteNav,
    setNowPlaying,
    setOps,
    setPlayInitFile,
    setSelectedTopic,
    setSelectedTranscript,
    setShouldStop,
    setTouchstoneInit,
    setTriageOpen,
    setValidationBatchFixing,
    setValidationBatchProgress,
    setValidationFilter,
    skin,
    state,
    stateRef,
    status,
    streamingProgress,
    tagMergePreview,
    tagMergeResult,
    topics,
    touchstoneInit,
    touchstones,
    transcriptOps,
    transcripts,
    triageOpen,
    tsHandlers,
    update,
    validationBatchFixing,
    validationBatchProgress,
    validationBatchStopRef,
    validationFilter,
    vaultReady,
  } = useTopixApp();

  const serverJobs = useRunningJobs();

  const [audioError, setAudioError] = useState(null);
  useEffect(() => {
    setAudioError(null);
  }, [nowPlaying?.url]);

  return (
    <div className="app-root">

      {/* Header */}
      <div className="app-header">
        {/* Compact Row 1: Title + Clickable KPIs left, Skin + Engine + Actions right */}
        <div className="header-row">
          <div className="header-left">
            <h1 className="app-title">Topix</h1>
            <div className="header-kpis">
              <button className="kpi-pill" onClick={() => setActiveTab("bits")} title="View all bits">
                <strong>{topics.length}</strong> bits
              </button>
              <button className="kpi-pill" onClick={() => setActiveTab("touchstones")} title="View touchstones">
                <strong>{touchstones?.confirmed?.length || 0}</strong> touchstones
                {(touchstones?.possible?.length || 0) > 0 && (
                  <span className="topix-app-7e65b6">+{touchstones.possible.length}</span>
                )}
              </button>
              <button className="kpi-pill" onClick={() => setActiveTab("transcripts")} title="View transcripts">
                <strong>{transcripts.length}</strong> shows
              </button>
              {topics.length > 0 && (() => {
                const assignedCount = new Set((touchstones?.confirmed || []).flatMap((t) => t.bitIds || [])).size;
                const pct = Math.round((assignedCount / topics.length) * 100);
                return (
                  <button className="kpi-pill" onClick={() => setActiveTab("analytics")} title={`${assignedCount} of ${topics.length} bits assigned to confirmed touchstones`}>
                    <strong>{pct}%</strong> clustered
                  </button>
                );
              })()}
            </div>
          </div>

          <div className="header-right">
            <RunningJobs {...serverJobs} />
            {(processing || serverJobs.jobs.length > 0) && (
              <button
                onClick={() => {
                  if (serverJobs.jobs.length) serverJobs.stopAll();
                  if (processing) transcriptOps.handleHardStop();
                }}
                title={[
                  processing && "Abort all active LLM calls and restart Ollama",
                  serverJobs.jobs.length && `Stop ${serverJobs.jobs.length} server job(s) — finished batches are kept`,
                ].filter(Boolean).join("; ")}
                className="stop-btn"
              >
                STOP
              </button>
            )}
            {lastSave && (
              <span className="info-bar" title={dbStats ? `DB: ${JSON.stringify(dbStats)}` : undefined}>
                <span className="indicator">
                  <span className="status-dot green" />
                  Saved {lastSave.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </span>
            )}
            {topics.length > 0 && !processing && (
              <button
                onClick={async () => {
                  try {
                    set('status', `Embedding ${topics.length} bits...`);
                    await embeddingStore.ensureEmbeddings(topics, embeddingModel, ({ done, total, status }) => {
                      set('embeddingStatus', { cached: done, total });
                      set('status', status);
                    });
                    set('embeddingStatus', { cached: embeddingStore.size, total: topics.length });
                    set('status', `Embedded ${topics.length} bits.`);
                  } catch (err) {
                    set('status', `Embedding failed: ${err.message}`);
                  }
                }}
                title={`Pre-compute embeddings (${embeddingStatus.cached}/${topics.length} cached)`}
                className="embed-all-btn"
              >
                Embed {embeddingStatus.cached > 0 ? `${embeddingStatus.cached}/${topics.length}` : "All"}
              </button>
            )}
            <button
              onClick={() => setCmdPaletteOpen(true)}
              title="Global hybrid search & actions (Cmd+K / Ctrl+K)"
              className="btn-sm topix-app-9ae631"
            >
              <span>Search</span>
              <kbd className="topix-app-de73d1">⌘K</kbd>
            </button>
            <select
              className="skin-select"
              value={skin}
              onChange={(e) => handleSelectSkin(e.target.value)}
              title="Switch interface skin"
              aria-label="Interface skin"
            >
              {SKINS.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <button
              onClick={() => update('debugMode', (v) => !v)}
              title="Toggle debug mode: shows prompts and raw responses"
              className={`debug-btn ${debugMode ? "on" : "off"}`}
            >
              {debugMode ? "DEBUG ON" : "DEBUG"}
            </button>
            <ClearFiltersButton activeTab={activeTab} />
          </div>
          <input
            ref={restoreFileInput}
            type="file"
            accept=".json"
            className="hidden"
            onChange={transcriptOps.handleRestoreFile}
          />
        </div>

        {/* Row 2: Tabs */}
        <div className="tab-row">
          {["play", "transcripts", "bits", "touchstones", "notes", "sets", "analytics", "graph", "errors", "settings"].map((tab) => (
            <button
              key={tab}
              className={`tab-btn ${activeTab === tab ? "active" : ""}`}
              onClick={() => setActiveTab(tab)}
            >
              {tab === "settings" ? "\u2699" : tab}
            </button>
          ))}
        </div>
      </div>

      {/* Status bar — clears itself once nothing is running */}
      {status && (
        <div className={`status-bar ${processing ? "busy" : "idle"}`}>
          {processing && <span className="pulse-dot" />}
          <span className="status-text">{status}</span>
          {!processing && <button className="status-close" onClick={() => set('status', '')} aria-label="Dismiss">✕</button>}
        </div>
      )}

      <div key={activeTab} className={`content-area ${activeTab === "play" ? "play" : ""} ${vaultReady || state.vaultLoadFailed ? "ready" : "loading"}`} style={{ paddingBottom: activeTab === "play" ? 0 : ((streamingProgress || processing || huntProgress) && debugMode) ? "calc(min(92vh, var(--dbg-h, 40vh) + 20vh) + 24px)" : (streamingProgress || processing || huntProgress) ? 370 : debugMode ? "calc(var(--dbg-h, 40vh) + 24px)" : 24 }}>
        {/* PLAY TAB */}
        {activeTab === "play" && (
          <PlayTab
            transcripts={transcripts}
            topics={topics}
            processing={processing}
            availableModels={availableModels}
            selectedModel={selectedModel}
            parseAll={parsing.parseAll}
            parseUnparsed={parsing.parseUnparsed}
            setShouldStop={setShouldStop}
            abortControllerRef={abortControllerRef}
            onGoToMix={(tr) => { setMixTranscriptInit(tr); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
            onSyncApply={transcriptOps.handleSyncApply}
            onSyncJournals={noteOps.syncJournals}
            onRetranscribeReset={handleRetranscribeReset}
            onTranscribeDebug={handleTranscribeDebug}
            playInitFile={playInitFile}
            onConsumePlayInit={() => setPlayInitFile(null)}
            onNowPlaying={setNowPlaying}
            nowPlaying={nowPlaying}
            audioIsPlaying={audioIsPlaying}
            audioCurrentTime={audioCurrentTime}
            vaultReady={vaultReady}
          />
        )}

        {/* BITS TAB */}
        {activeTab === "bits" && (
          <DatabaseTab
            topics={topics}
            setSelectedTopic={setSelectedTopic}
            getMatchesForTopic={getMatchesForTopic}
            touchstones={touchstones}
            onAddToTouchstone={tsHandlers.onAddToTouchstone}
          />
        )}

        {/* ANALYTICS TAB */}
        {activeTab === "analytics" && (
          <div>
            {topics.length === 0 ? (
              <div className="empty-state">Parse some transcripts to see analytics.</div>
            ) : (
              <AnalyticsDashboard
                onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); }}
                topics={topics}
                matches={matches}
                touchstones={touchstones}
                transcripts={transcripts}
                onMergeTags={onMergeTags}
                processing={processing}
                tagMergeResult={tagMergeResult}
                onDismissMergeResult={() => set('tagMergeResult', null)}
                tagMergePreview={tagMergePreview}
                onConfirmMergePreview={onConfirmMergePreview}
                onCancelMergePreview={onCancelMergePreview}
              />
            )}
          </div>
        )}

        {/* GRAPH TAB */}
        {activeTab === "graph" && (
          <div>
            {topics.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">🕸️</div>
                Parse some transcripts to see the connection graph.
              </div>
            ) : (
              <>
                <div className="graph-header">
                  <div className="graph-instructions">
                    <p>Scroll to zoom, drag to pan, hover to inspect, click any node to pin focus and filter matches below.</p>
                    {embeddingStatus.cached > 0 && (
                      <span className="graph-embed-count">{embeddingStatus.cached} embeddings</span>
                    )}
                  </div>
                  <div className="header-right">
                    <button
                      onClick={() => {
                        const next = !isEmbedPaused();
                        setEmbedPaused(next);
                        set('status', next ? 'Embedding paused — graph settling' : 'Embedding resumed');
                      }}
                      className={`freeze-btn ${isEmbedPaused() ? "on" : "off"}`}
                    >
                      {isEmbedPaused() ? "Unfreeze" : "Freeze"}
                    </button>
                  </div>
                </div>
                <NetworkGraph topics={topics} matches={matches} touchstones={touchstones} onSelectBit={setSelectedTopic} />
              </>
            )}
          </div>
        )}

        {/* ERRORS TAB */}
        {activeTab === "errors" && (
          <ValidationTab
            topics={topics}
            transcripts={transcripts}
            touchstones={touchstones}
            matches={matches}
            filter={validationFilter}
            onFilterChange={setValidationFilter}
            onUpdateBitPosition={bitOps.handleBoundaryChange}
            onGoToMix={(tr, bitId, gapInfo) => { setMixTranscriptInit(tr); setMixBitInit(bitId || null); setMixGapInit(gapInfo || null); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
            onSelectBit={setSelectedTopic}
            approvedGaps={approvedGaps}
            onApproveGap={handleApproveGap}
            onRevalidateBits={(bitIds) => {
              const s = stateRef.current;
              revalidateMatchesRef.current?.(bitIds, s.topics, s.matches);
            }}
            onJoinBits={bitOps.handleJoinBits}
            onReParseGap={bitMgmt.handleReParseGap}
            onImportGapBits={bitMgmt.handleImportGapBits}
            onDeleteBit={bitMgmt.handleDeleteBit}
            batchFixing={validationBatchFixing}
            setBatchFixing={setValidationBatchFixing}
            batchProgress={validationBatchProgress}
            setBatchProgress={setValidationBatchProgress}
            batchStopRef={validationBatchStopRef}
            universalCorrections={state.universalCorrections || []}
            onUpdateUniversalCorrections={(corrections) => {
              set('universalCorrections', corrections);
              saveVaultState({ topics, matches, transcripts, touchstones, universalCorrections: corrections }).catch(console.error);
            }}
          />
        )}

        {/* TOUCHSTONES TAB */}
        {activeTab === "touchstones" && (
          <div>
            <TouchstonePanel
              touchstones={touchstones}
              bits={topics}
              matches={matches}
              onSelectBit={(bit) => {
                setSelectedTopic(bit);
              }}
              onHunt={huntTouchstones}
              onRectifyOverlaps={transcriptOps.rectifyOverlaps}
              huntProgress={huntProgress}
              processing={processing}
              onGenerateTitle={bitOps.handleGenerateTitle}
              initialTouchstoneId={touchstoneInit}
              onConsumeInitialTouchstone={() => setTouchstoneInit(null)}
              onRenameTouchstone={tsHandlers.onRenameTouchstone}
              onRemoveTouchstone={tsHandlers.onRemoveTouchstone}
              onConfirmTouchstone={tsHandlers.onConfirmTouchstone}
              onRestoreTouchstone={tsHandlers.onRestoreTouchstone}
              onRemoveInstance={tsHandlers.onRemoveInstance}
              onCreateTouchstone={transcriptOps.handleCreateTouchstoneFromBit}
              onUpdateInstanceRelationship={tsHandlers.onUpdateInstanceRelationship}
              onMergeTouchstone={tsHandlers.onMergeTouchstone}
              onRefreshReasons={tsHandlers.onRefreshReasons}
              onAutofixTouchstone={tsHandlers.onAutofixTouchstone}
              onAddToTouchstone={tsHandlers.onAddToTouchstone}
              onUpdateTouchstoneEdits={tsHandlers.onUpdateTouchstoneEdits}
              onGoToMix={(bit) => {
                const tr = transcripts.find((t) => t.id === bit.transcriptId);
                if (tr) {
                  setMixTranscriptInit(tr);
                  setMixBitInit(bit.id);
                  setSelectedTranscript(tr);
                  setActiveTab("transcripts");
                }
              }}
              onCommuneTouchstone={communion.handleCommuneTouchstone}
              onSynthesizeTouchstone={communion.handleSynthesizeTouchstone}
              onMassTouchstoneCommunion={communion.handleMassTouchstoneCommunion}
              onPruneTouchstone={communion.handlePruneTouchstone}
              onMassPrune={communion.handleMassPrune}
              onRecalcScores={communion.handleRecalcScores}
              onCullWeakMatches={handleCullWeakMatches}
              onSaintInstance={tsHandlers.onSaintInstance}
              onToggleCoreBit={tsHandlers.onToggleCoreBit}
              onRelateTouchstone={tsHandlers.onRelateTouchstone}
              onUnrelateTouchstone={tsHandlers.onUnrelateTouchstone}
              onAutoRelateAll={tsHandlers.onAutoRelateAll}
              onRejectCoreless={tsHandlers.onRejectCoreless}
              onRedetect={runDetection}
              onAbsorbUnmatched={absorbAllUnmatched}
              onGenerateTags={tsHandlers.onGenerateTags}
              onGenerateAllTags={tsHandlers.onGenerateAllTags}
              onModernizeTitles={tsHandlers.onModernizeTitles}
              notes={notes}
              onGoToNote={(note) => {
                const tag = (note.tags || [])[0] || null;
                setNoteNav({ source: note.source || "all", tag });
                setActiveTab("notes");
              }}
              universalCorrections={state.universalCorrections}
              selectedModel={selectedModel}
            />
          </div>
        )}

        {/* TRANSCRIPTS TAB */}
        {activeTab === "transcripts" && (
          <TranscriptTab
            transcripts={transcripts}
            topics={topics}
            touchstones={touchstones}
            matches={matches}
            selectedTranscript={selectedTranscript}            selectedTopic={selectedTopic}
            processing={processing}
            selectedModel={selectedModel}
            parseAll={parsing.parseAll}
            parseUnparsed={parsing.parseUnparsed}
            setShouldStop={setShouldStop}
            abortControllerRef={abortControllerRef}
            setSelectedTranscript={setSelectedTranscript}
            setSelectedTopic={setSelectedTopic}
            reParseTranscript={parsing.reParseTranscript}
            onImportParsedJSON={transcriptOps.importParsedJSON}
            purgeTranscriptData={transcriptOps.purgeTranscriptData}
            removeTranscript={transcriptOps.removeTranscript}
            onHuntTranscript={huntTranscript}
            onAbsorbUnmatched={absorbAllUnmatched}
            onJoinBits={bitOps.handleJoinBits}
            onSplitBit={bitOps.handleSplitBit}
            onTakeOverlap={bitOps.handleTakeOverlap}
            onDeleteBit={bitMgmt.handleDeleteBit}
            onScrollBoundary={bitOps.handleScrollBoundary}
            onGenerateTitle={bitOps.handleGenerateTitle}
            onConfirmRename={bitOps.handleConfirmRename}
            onAddPhantomBit={bitMgmt.handleAddPhantomBit}
            onReParseGap={bitMgmt.handleReParseGap}
            onViewBitDetail={setSelectedTopic}
            mixTranscriptInit={mixTranscriptInit}
            mixBitInit={mixBitInit}
            mixGapInit={mixGapInit}
            onConsumeMixInit={() => { setMixTranscriptInit(null); setMixBitInit(null); setMixGapInit(null); }}
            approvedGaps={approvedGaps}
            onApproveGap={handleApproveGap}
            onGoToPlay={(tr) => { setPlayInitFile(tr.playHash || tr.name); setActiveTab("play"); }}
            onCreateSetFromTranscript={async (transcript, trBits, allTs) => {
              // Build set items from transcript bits that belong to touchstones, in bit order
              const seen = new Set();
              const items = [];
              for (const bit of trBits) {
                const ts = allTs.find(t => (t.instances || []).some(inst => inst.bitId === bit.id));
                if (!ts || seen.has(ts.id)) continue;
                seen.add(ts.id);
                items.push({ type: "touchstone", touchstoneId: ts.id, text: "" });
              }
              if (items.length === 0) return;
              const name = transcript.name.replace(/\.\w+$/, "");
              const id = await setOps.createSet(name, items);
              hashRouter.navigateTo("sets");
            }}
            onRemoveOrphans={removeOrphanTranscripts}
            sortCol={state.transcriptSortCol}
            sortDir={state.transcriptSortDir}
            onSortChange={(col, dir) => dispatch({ type: 'MERGE', payload: { transcriptSortCol: col, transcriptSortDir: dir } })}
          />
        )}

        {/* NOTES TAB */}
        {activeTab === "notes" && (
          <NotesTab
            notes={notes}
            touchstones={touchstones}
            topics={topics}
            embeddingStore={embeddingStore}
            embeddingModel={embeddingModel}
            onImportClickUp={noteOps.importClickUp}
            onImportKeep={noteOps.importKeep}
            onSyncJournals={noteOps.syncJournals}
            onClearImports={noteOps.clearImports}
            onRemoveNote={noteOps.removeNote}
            onUpdateSortOrders={noteOps.updateNoteSortOrders}
            onLoadListMeta={noteOps.loadListMeta}
            onUpdateListMeta={noteOps.updateListMeta}
            onUpdateNote={noteOps.updateNote}
            onRenameListTag={noteOps.renameListTag}
            onPromoteNote={handlePromoteNote}
            initialNoteNav={noteNav}
            onConsumeNoteNav={() => setNoteNav(null)}
            onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); }}
          />
        )}

        {/* SETS TAB */}
        {activeTab === "sets" && (
          <SetsTab
            sets={state.sets}
            touchstones={touchstones}
            topics={topics}
            notes={notes}
            onCreateSet={setOps.createSet}
            onDeleteSet={setOps.deleteSet}
            onRenameSet={setOps.renameSet}
            onUpdateSetItems={setOps.updateSetItems}
            onAddItem={setOps.addItem}
            onRemoveItem={setOps.removeItem}
            onUpdateItem={setOps.updateItem}
            onImportFromNote={setOps.importFromNote}
            onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); }}
          />
        )}

        {/* SETTINGS TAB */}
        {activeTab === "settings" && (
          <SettingsTab
            availableModels={availableModels}
            selectedModel={selectedModel}
            onSelectModel={(m) => set('selectedModel', m)}
            embeddingModel={embeddingModel}
            onSelectEmbeddingModel={(newModel) => {
              if (newModel !== stateRef.current.embeddingModel) {
                embeddingStore.clear();
                set('embeddingStatus', { cached: 0, total: 0 });
              }
              set('embeddingModel', newModel);
            }}
            processing={processing}
            matches={matches}
            topics={topics}
            onMassCommunion={communion.handleMassCommunion}
            transcriptOps={transcriptOps}
            skin={skin}
            onSelectSkin={handleSelectSkin}
          />
        )}
      </div>

      {/* Bottom panels — stack when both debug and hunt/streaming are active */}
      {(() => {
        const showProgress = !!(streamingProgress || processing || huntProgress);
        const showDebug = debugMode;
        const bothActive = showProgress && showDebug;

        if (bothActive) {
          return (
            <div className="bottom-panels-stacked">
              <div className="bottom-panel-top">
                <StreamingProgressPanel progress={streamingProgress} foundBits={foundBits} processing={processing} status={status} huntProgress={huntProgress} onDismiss={() => { set('huntProgress', null); set('streamingProgress', null); set('status', ''); }} docked />
              </div>
              <div className="bottom-panel-bottom">
                <DebugPanel log={debugLog} onClear={() => { set('debugLog', []); set('debugMode', false); }} docked />
              </div>
            </div>
          );
        }

        return (
          <>
            {showProgress && !showDebug && <StreamingProgressPanel progress={streamingProgress} foundBits={foundBits} processing={processing} status={status} huntProgress={huntProgress} onDismiss={() => { set('huntProgress', null); set('streamingProgress', null); set('status', ''); }} />}
            {showDebug && !showProgress && <DebugPanel log={debugLog} onClear={() => { set('debugLog', []); set('debugMode', false); }} />}
          </>
        );
      })()}

      {/* Detail Panel */}
      <DetailPanel
        selectedTopic={selectedTopic}
        selectedTranscript={selectedTranscript}
        transcripts={transcripts}
        adjustingBit={adjustingBit}
        editingMode={editingMode}
        touchstones={touchstones}
        topics={topics}
        setSelectedTopic={setSelectedTopic}
        setAdjustingBit={setAdjustingBit}
        setEditingMode={setEditingMode}
        setActiveTab={setActiveTab}
        onGoToMix={(tr, bitId) => { setMixTranscriptInit(tr); setMixBitInit(bitId || null); setSelectedTranscript(tr); setActiveTab("transcripts"); setSelectedTopic(null); }}
        onGoToTouchstone={(touchstoneId) => { setTouchstoneInit(touchstoneId); hashRouter.navigateTo("touchstones", touchstoneId); setSelectedTopic(null); }}
        handleBoundaryChange={bitOps.handleBoundaryChange}
        handleSplitBit={bitOps.handleSplitBit}
        handleJoinBits={bitOps.handleJoinBits}
        getMatchesForTopic={getMatchesForTopic}
        onBaptize={bitOps.handleBaptizeBit}
        onRename={bitOps.handleConfirmRename}
        onReparseTags={bitOps.handleReparseTags}
        onCommuneBit={communion.handleCommuneBit}
        onDeleteBit={bitMgmt.handleDeleteBit}
        onApproveGap={handleApproveGap}
        onRemoveFromTouchstone={tsHandlers.onRemoveFromTouchstone}
        onCreateTouchstone={transcriptOps.handleCreateTouchstoneFromBit}
        onAddToTouchstone={tsHandlers.onAddToTouchstone}
        onRecalcBitConnections={communion.handleRecalcBitConnections}
      />

      {/* Mini audio player */}
      <ScrollToTop />
      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        topics={topics}
        touchstones={touchstones}
        transcripts={transcripts}
        notes={notes}
        sets={state.sets}
        onSelectBit={(b) => { setSelectedTopic(b); }}
        onSelectTouchstone={() => { setActiveTab("touchstones"); }}
        onSelectTranscript={(tr) => { setMixTranscriptInit(tr); setSelectedTranscript(tr); setActiveTab("transcripts"); }}
        onNavigateTab={setActiveTab}
        onSelectSkin={handleSelectSkin}
        onOpenTriage={() => setTriageOpen(true)}
        onRetrainCalibrator={handleRetrainCalibrator}
      />
      <TriageModal
        open={triageOpen}
        onClose={() => setTriageOpen(false)}
        possibleTouchstones={touchstones.possible || []}
        topics={topics}
        onConfirm={tsHandlers.onConfirmTouchstone}
        onReject={tsHandlers.onRemoveTouchstone}
        onRename={tsHandlers.onRenameTouchstone}
        onRemoveBit={tsHandlers.onRemoveInstance}
        onToggleCoreBit={tsHandlers.onToggleCoreBit}
        onRetrainCalibrator={handleRetrainCalibrator}
      />
      {nowPlaying && (activeTab === "play" || audioIsPlaying) && (
        <div className={`mini-player ${activeTab === "play" ? "docked" : ""}`}>
          <div className="mini-player-header">
            <span className="mini-player-title">{nowPlaying.title}</span>
            <button
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.currentTime = Math.max(0, miniPlayerRef.current.currentTime - 10); }}
              className="skip-btn"
              title="Rewind 10 seconds"
            >-10s</button>
            <button
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.currentTime = Math.min(miniPlayerRef.current.duration || 0, miniPlayerRef.current.currentTime + 10); }}
              className="skip-btn"
              title="Forward 10 seconds"
            >+10s</button>
            {activeTab !== "play" && (
              <span onClick={() => setActiveTab("play")} className="mini-player-link">open</span>
            )}
            <span
              onClick={() => { if (miniPlayerRef.current) miniPlayerRef.current.pause(); setNowPlaying(null); setAudioIsPlaying(false); setAudioCurrentTime(0); }}
              className="mini-player-close"
              title="Close audio player"
            >
              x
            </span>
          </div>
          <audio
            ref={miniPlayerRef}
            controls
            preload="metadata"
            src={nowPlaying.url}
            onLoadedMetadata={() => setAudioError(null)}
            onCanPlay={() => setAudioError(null)}
            onPlay={() => { setAudioError(null); setAudioIsPlaying(true); }}
            onPause={() => setAudioIsPlaying(false)}
            onTimeUpdate={(e) => setAudioCurrentTime(e.currentTarget.currentTime || 0)}
            onEnded={() => { setAudioIsPlaying(false); setAudioCurrentTime(0); setNowPlaying(null); }}
            onError={(e) => {
              const err = e.currentTarget.error;
              const reasons = {
                1: "playback aborted",
                2: "network error while streaming audio",
                3: "audio decode error",
                4: "audio source unavailable or unsupported format",
              };
              setAudioIsPlaying(false);
              setAudioError(reasons[err?.code] || "unable to stream audio");
            }}
          />
          {audioError && (
            <div className="mini-player-error" role="alert">
              Audio failed: {audioError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


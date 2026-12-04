import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { usePlayTab } from "./usePlayTab";


const FILTERS = [
  { key: "all", label: "All" },
  { key: "unrated", label: "Unrated" },
  { key: "rated", label: "Rated" },
  { key: "parsed", label: "Parsed" },
  { key: "unparsed", label: "Unparsed" },
];

const SORT_OPTIONS = [
  { key: "name", label: "Name" },
  { key: "rating", label: "Rating" },
  { key: "duration", label: "Duration" },
];

const RATING_SCALE = ["xxxxx", "xxxx_", "xxx__", "xx___", "x____", "_____", "+____", "++___", "+++__", "++++_", "+++++"];

export function PlayTab({
  transcripts,
  topics,
  processing,
  selectedModel,
  parseAll,
  parseUnparsed,
  setShouldStop,
  abortControllerRef,
  onGoToMix,
  onSyncApply,
  playInitFile,
  onConsumePlayInit,
  onNowPlaying,
  nowPlaying,
  audioIsPlaying,
  audioCurrentTime,
  vaultReady,
  onSyncJournals,
  onRetranscribeReset,
  onTranscribeDebug,
}) {
  const {
    activeBitId,
    analyzingLaughs,
    applying,
    autoScroll,
    bitsBoxRef,
    displayFiles,
    editRating,
    editTitle,
    editTrimEnd,
    editTrimStart,
    expandedBitId,
    filter,
    filterCounts,
    fmtTime,
    handleAnalyzeLaughs,
    handleApplySync,
    handleDelete,
    handleSave,
    jumpToBit,
    laughData,
    loading,
    playingBitId,
    playingLineIdx,
    saving,
    search,
    seekAudioTo,
    selectFile,
    selectedDetail,
    selectedHash,
    set,
    setAutoScroll,
    setEditRating,
    setEditTitle,
    setEditTrimEnd,
    setEditTrimStart,
    setExpandedBitId,
    setFilterParam,
    setSortAsc,
    setSortBy,
    setTranscribeStatus,
    sortAsc,
    sortBy,
    startTranscribe,
    syncSummary,
    timelineData,
    totalFilteredDuration,
    transcribeRunning,
    transcribeStatus,
    transcribingHashes,
    transcriptBoxRef,
  } = usePlayTab({ transcripts, topics, processing, selectedModel, parseAll, parseUnparsed, setShouldStop, abortControllerRef, onGoToMix, onSyncApply, playInitFile, onConsumePlayInit, onNowPlaying, nowPlaying, audioIsPlaying, audioCurrentTime, vaultReady, onSyncJournals, onRetranscribeReset, onTranscribeDebug });

  if (loading) {
    return <div className="empty-state">Loading recordings...</div>;
  }

  return (
    <div className={`play-layout ${nowPlaying ? "has-docked-player" : ""}`}>
      {/* Left panel — file list */}
      <div className="play-list-pane">
        <div className="play-toolbar">
          {/* Search */}
          <div className="play-search-wrap">
            <input
              type="text"
              value={search}
              onChange={(e) => set("search", e.target.value)}
              placeholder="Search recordings by title or filename..."
              className="play-search-input"
            />
            {search && (
              <button
                onClick={() => set("search", "")}
                className="play-search-clear"
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>

          {/* Filters with live counts + Transcribe button */}
          <div className="play-filter-row">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => { set("filter", f.key); setFilterParam(f.key); }}
                className={`play-filter-btn ${filter === f.key ? "active" : ""}`}
              >
                <span>{f.label}</span>
                <span className="play-filter-count">{filterCounts[f.key] ?? 0}</span>
              </button>
            ))}
            <button
              disabled={transcribeRunning}
              onClick={startTranscribe}
              className="play-transcribe-btn"
            >
              {transcribeRunning ? "Transcribing..." : "Transcribe"}
            </button>
          </div>

          {/* Sort + Filtered Summary */}
          <div className="play-sort-row">
            <span>Sort:</span>
            {SORT_OPTIONS.map((s) => (
              <button
                key={s.key}
                onClick={() => {
                  if (s.key === "duration" && sortBy === "duration") {
                    setSortAsc((prev) => !prev);
                  } else {
                    setSortBy(s.key);
                    setSortAsc(false);
                  }
                }}
                className={`play-sort-btn ${sortBy === s.key ? "active" : ""}`}
              >
                {s.label} {sortBy === s.key && s.key === "duration" ? (sortAsc ? "\u25B2" : "\u25BC") : ""}
              </button>
            ))}
            <span className="play-summary-meta">
              {displayFiles.length} file{displayFiles.length !== 1 ? "s" : ""} · {totalFilteredDuration}
            </span>
          </div>
        </div>

        {/* Transcribe status */}
        {transcribeStatus !== null && (
          <div className="play-banner">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {transcribeRunning && (
                <span style={{ fontSize: 14, display: "inline-block" }}>🎤</span>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{
                  fontSize: 12.5, fontWeight: 600,
                  color: transcribeStatus.status?.startsWith("Error") ? "var(--danger)" : transcribeRunning ? "var(--success)" : "var(--text-secondary)",
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}>
                  {transcribeStatus.status}
                </div>
                {transcribeStatus.lines?.length > 0 && (
                  <div className="mono" style={{
                    fontSize: 11.5, color: "var(--text-muted)", marginTop: 2,
                    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                  }}>
                    {transcribeStatus.lines[0]}
                  </div>
                )}
              </div>
              {transcribeStatus.filesTotal > 0 && transcribeRunning && (
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {transcribeStatus.filesDone}/{transcribeStatus.filesTotal}
                </span>
              )}
              {!transcribeRunning && (
                <button
                  onClick={() => setTranscribeStatus(null)}
                  className="btn-sm"
                  style={{ padding: "2px 7px" }}
                >✕</button>
              )}
            </div>
            {transcribeRunning && transcribeStatus.progress && (
              <div className="mono" style={{
                marginTop: 6, fontSize: 11.5, color: "var(--text-muted)",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
              }}>
                {transcribeStatus.progress}
              </div>
            )}
          </div>
        )}

        {/* Sync bar */}
        {syncSummary && (
          <div className="play-banner sync">
            <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--info)" }}>{syncSummary}</span>
            <button
              onClick={handleApplySync}
              disabled={applying}
              className="btn-sm btn-green"
            >
              {applying ? "Applying..." : "Apply Sync"}
            </button>
          </div>
        )}

        {/* File list */}
        <div className="play-file-scroll">
          {displayFiles.map((f) => {
            const isSelected = f.hash === selectedHash;
            return (
              <div
                key={f.hash}
                onClick={() => selectFile(f.hash)}
                className={`play-file-row ${isSelected ? "selected" : ""}`}
              >
                {/* Rating badge */}
                <span style={{
                  ...RATING_FONT, fontSize: 11, padding: "2px 6px",
                  borderRadius: 4, flexShrink: 0, letterSpacing: 1,
                  background: ratingColor(f.rating || "_____").bg,
                  color: ratingColor(f.rating || "_____").fg,
                }}>
                  {f.rating || "_____"}
                </span>

                {/* Title */}
                <span className="play-file-title">
                  {f._parsed?.title || f.audio_filename}
                </span>

                {/* Bit count pill or Parse button */}
                {f.bitCount > 0 ? (
                  <span className="play-pill bits" title={`${f.bitCount} bits extracted`}>
                    {f.bitCount} bits
                  </span>
                ) : (() => {
                  if (!f.has_transcript || transcribingHashes.has(f.hash)) {
                    return <span className="play-pill transcribing">transcribing</span>;
                  }
                  const tr = transcripts.find((t) => t.name === f.transcript_filename || t.playHash === f.hash);
                  if (tr) return (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        parseAll([tr]);
                      }}
                      disabled={processing}
                      className="play-pill parse"
                    >
                      parse
                    </button>
                  );
                  return <span className="play-pill sync">sync</span>;
                })()}

                {/* Duration */}
                <span className="play-file-duration">
                  {f.duration_formatted}
                </span>
              </div>
            );
          })}
          {displayFiles.length === 0 && (
            <div className="empty-state">No recordings match this filter.</div>
          )}
        </div>
      </div>

      {/* Right panel — detail */}
      <div className="play-detail-pane">
        {!selectedDetail ? (
          <div className="empty-state" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
            Select a recording to listen, rate, trim, or inspect its transcript
          </div>
        ) : (
          <div className="play-detail-inner">
            {/* Header: title + duration */}
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <div className="play-detail-title">
                {parseFilenameClient(selectedDetail.audio_filename)?.title || selectedDetail.audio_filename}
              </div>
              <span className="mono" style={{ fontSize: 12.5, color: "var(--text-muted)", flexShrink: 0 }}>
                {selectedDetail.duration_formatted}
              </span>
            </div>

            {/* Rating slider */}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{
                ...RATING_FONT, fontSize: 15, fontWeight: 700, letterSpacing: 2,
                color: ratingColor(editRating).fg, background: ratingColor(editRating).bg,
                padding: "3px 8px", borderRadius: 4, flexShrink: 0,
              }}>
                {editRating}
              </span>
              <input
                type="range"
                min={0}
                max={RATING_SCALE.length - 1}
                value={RATING_SCALE.indexOf(editRating) >= 0 ? RATING_SCALE.indexOf(editRating) : 5}
                onChange={(e) => setEditRating(RATING_SCALE[parseInt(e.target.value)])}
                style={{ flex: 1, accentColor: "var(--accent)" }}
              />
            </div>

            {/* Title input */}
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Recording title"
              className="dark-input"
              style={{ width: "100%" }}
            />

            {/* Trim + Save/Delete */}
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="text"
                value={editTrimStart}
                onChange={(e) => setEditTrimStart(e.target.value)}
                placeholder="00:00"
                className="dark-input mono"
                style={{ width: 76, textAlign: "center" }}
              />
              <span style={{ color: "var(--text-muted)", fontSize: 12 }}>to</span>
              <input
                type="text"
                value={editTrimEnd}
                onChange={(e) => setEditTrimEnd(e.target.value)}
                placeholder={selectedDetail.duration_formatted || ""}
                className="dark-input mono"
                style={{ width: 76, textAlign: "center" }}
              />
              <div style={{ flex: 1 }} />
              <button
                onClick={handleSave}
                disabled={saving}
                className="btn btn-primary"
                style={{ padding: "7px 18px", fontSize: 12.5 }}
              >
                {saving ? "Saving..." : "Save"}
              </button>
              <button
                onClick={handleDelete}
                className="btn-sm btn-red"
                style={{ padding: "7px 12px" }}
              >
                Delete
              </button>
            </div>

            {/* Topix status & action */}
            {(() => {
              const bitCount = topics.filter((t) => t.sourceFile === selectedDetail.transcript_filename).length;
              const tr = transcripts.find((t) => t.name === selectedDetail.transcript_filename || t.playHash === selectedDetail.hash);
              if (bitCount > 0) {
                return (
                  <div
                    onClick={() => { if (tr && onGoToMix) onGoToMix(tr); }}
                    className="play-mix-banner"
                  >
                    <span>{bitCount} bits extracted</span>
                    <span>Open in Mix &rarr;</span>
                  </div>
                );
              } else if (selectedDetail.has_transcript !== false) {
                return (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
                    <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>Not parsed yet</span>
                    {tr && (
                      <button
                        onClick={() => parseAll([tr])}
                        disabled={processing}
                        className="play-pill parse"
                        style={{ padding: "4px 12px", fontSize: 12 }}
                      >
                        Parse with {selectedModel}
                      </button>
                    )}
                  </div>
                );
              }
              return null;
            })()}

            {/* Laugh Detection / LPM Heatmap & Timed Breakdown */}
            {selectedDetail.has_audio && (
              <div style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                flexShrink: 0,
              }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                      Laughs &amp; Timing
                    </span>
                    {timelineData && (
                      <span
                        className="pill"
                        style={{
                          fontSize: 10,
                          background: timelineData.exactTiming ? "var(--success-soft)" : "var(--bg-elevated)",
                          color: timelineData.exactTiming ? "var(--success)" : "var(--text-muted)",
                        }}
                        title={timelineData.exactTiming ? "Exact Whisper line-level timestamps" : "Estimated from character offsets — click Timed Transcribe for exact line timing"}
                      >
                        {timelineData.exactTiming ? "Exact Timing" : "Est. Timing"}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      onClick={() => setAutoScroll((v) => !v)}
                      className="btn-sm"
                      style={{
                        padding: "2px 7px",
                        fontSize: 10,
                        color: autoScroll ? "var(--teal)" : "var(--text-muted)",
                        borderColor: autoScroll ? "var(--teal)" : "var(--border-subtle)",
                      }}
                      title="Automatically scroll transcript and highlight the active bit while audio plays"
                    >
                      {autoScroll ? "Auto-scroll ON" : "Auto-scroll OFF"}
                    </button>
                    <button
                      onClick={() => startTranscribe(selectedDetail.audio_filename)}
                      disabled={transcribeRunning}
                      className="btn-sm"
                      style={{ padding: "2px 8px", fontSize: 10, color: "var(--info)", borderColor: "var(--info)" }}
                      title="Transcribe with faster-whisper for exact per-line timestamps + YAMNet laughs (clears existing bits/touchstones for this set)"
                    >
                      {transcribeRunning ? "Transcribing..." : timelineData?.exactTiming ? "Re-transcribe" : "Timed Transcribe"}
                    </button>
                    {laughData ? (
                      <>
                        <span className="pill" style={{ background: "var(--success-soft)", color: "var(--success)", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                          {laughData.lpm} LPM
                        </span>
                        <span style={{ fontSize: 11, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                          {laughData.laughCount} hits · {laughData.laughDensityPct}%
                        </span>
                        <button
                          onClick={() => handleAnalyzeLaughs(true)}
                          disabled={analyzingLaughs}
                          className="btn-sm"
                          style={{ padding: "2px 7px", fontSize: 10 }}
                          title="Re-run YAMNet laugh analysis"
                        >
                          {analyzingLaughs ? "..." : "↻"}
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => handleAnalyzeLaughs(false)}
                        disabled={analyzingLaughs}
                        className="btn-sm"
                        style={{ padding: "3px 10px", fontSize: 11, color: "var(--teal)", borderColor: "var(--teal)" }}
                      >
                        {analyzingLaughs ? "Analyzing audio..." : "Analyze Laughs"}
                      </button>
                    )}
                  </div>
                </div>
                {laughData?.timelineBins && (
                  <div
                    style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 28 }}
                    title="Click any bar to jump audio to that moment"
                  >
                    {laughData.timelineBins.map((val, idx) => {
                      const pct = Math.max(8, Math.round(val * 100));
                      const hot = val >= 0.55;
                      const binSec = ((idx + 0.5) / laughData.timelineBins.length) * (selectedDetail.duration_seconds || laughData.durationSec || 0);
                      return (
                        <div
                          key={idx}
                          onClick={() => seekAudioTo(binSec)}
                          title={`${fmtTime(binSec)} · laugh intensity ${Math.round(val * 100)}%`}
                          style={{
                            flex: 1,
                            height: `${pct}%`,
                            borderRadius: 2,
                            background: hot ? "var(--success)" : val >= 0.30 ? "var(--warning)" : "var(--border-strong)",
                            opacity: hot ? 0.95 : 0.65,
                            cursor: "pointer",
                            transition: "height 0.2s",
                          }}
                        />
                      );
                    })}
                  </div>
                )}
                {/* Per-bit stage timing & laugh breakdown — chronological & expandable */}
                {timelineData?.bits?.length > 0 && (
                  <div ref={bitsBoxRef} style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto", paddingTop: 4, borderTop: "1px solid var(--border-subtle)" }}>
                    {timelineData.bits.map((b, idx) => {
                      const fullBit = topics.find((t) => t.id === b.id);
                      const isExpanded = expandedBitId === b.id;
                      const isPlayingHere = playingBitId === b.id;
                      const isActive = isPlayingHere || activeBitId === b.id;
                      return (
                        <div
                          key={b.id}
                          data-top-bit={b.id}
                          style={{
                            borderRadius: 6,
                            background: isPlayingHere ? "var(--teal-soft)" : isActive ? "var(--bg-elevated)" : "var(--bg-surface)",
                            border: `1px solid ${isPlayingHere ? "var(--teal)" : isActive ? "var(--accent)" : "var(--border-subtle)"}`,
                            overflow: "hidden",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 11.5 }}>
                            <button
                              onClick={() => setExpandedBitId(isExpanded ? null : b.id)}
                              style={{
                                background: "none", border: "none", color: "var(--text-muted)",
                                cursor: "pointer", padding: "0 2px", fontSize: 11, flexShrink: 0,
                              }}
                              title={isExpanded ? "Collapse bit" : "Expand bit text"}
                            >
                              {isExpanded ? "▾" : "▸"}
                            </button>
                            <div
                              onClick={() => jumpToBit(b)}
                              style={{ display: "flex", alignItems: "center", gap: 7, flex: 1, minWidth: 0, cursor: "pointer" }}
                              title={`Scroll transcript & jump audio to ${fmtTime(b.startSec)}`}
                            >
                              <span className="mono" style={{ fontSize: 10, color: isPlayingHere ? "var(--teal)" : "var(--text-muted)", width: 16, textAlign: "right", flexShrink: 0, fontWeight: isPlayingHere ? 700 : 400 }}>
                                {isPlayingHere ? "▶" : `${idx + 1}.`}
                              </span>
                              <span className="mono" style={{ fontSize: 10.5, color: "var(--teal)", flexShrink: 0 }}>{fmtTime(b.startSec)}</span>
                              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600, color: "var(--text-primary)" }}>{b.title}</span>
                              <span className="mono" style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>{Math.round(b.durationSec)}s</span>
                              {b.laughCount > 0 && (
                                <span className="mono" style={{ fontSize: 10, color: "var(--success)", fontWeight: 700, flexShrink: 0 }}>
                                  {b.laughCount} · {b.lpm} LPM
                                </span>
                              )}
                            </div>
                          </div>
                          {isExpanded && fullBit && (
                            <div style={{ padding: "8px 10px 10px 28px", borderTop: "1px solid var(--border-subtle)", background: "var(--bg-input)", fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                              {fullBit.summary && (
                                <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6, fontStyle: "italic" }}>{fullBit.summary}</div>
                              )}
                              <div style={{ whiteSpace: "pre-wrap", maxHeight: 140, overflowY: "auto" }}>{fullBit.fullText}</div>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
                                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                                  {(fullBit.tags || []).slice(0, 6).map((tag) => (
                                    <span key={tag} className="pill" style={{ fontSize: 10, background: "var(--bg-elevated)", color: "var(--text-muted)" }}>#{tag}</span>
                                  ))}
                                </div>
                                <button
                                  onClick={() => jumpToBit(b)}
                                  className="btn-sm"
                                  style={{ padding: "2px 8px", fontSize: 10, color: "var(--teal)", borderColor: "var(--teal)", flexShrink: 0 }}
                                >
                                  Scroll &amp; Play {fmtTime(b.startSec)}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Transcript text — interactive timed lines with laugh volume meters */}
            {timelineData?.lines?.length > 0 ? (
              <div ref={transcriptBoxRef} className="play-transcript-box" style={{ display: "flex", flexDirection: "column", gap: 3, whiteSpace: "normal" }}>
                {(() => {
                  const bitById = new Map((timelineData.bits || []).map((b) => [b.id, b]));
                  let prevBitId = null;
                  return timelineData.lines.map((line) => {
                    const showBitHeader = line.bitId && line.bitId !== prevBitId;
                    prevBitId = line.bitId;
                    const bitMeta = line.bitId ? bitById.get(line.bitId) : null;
                    const isLinePlaying = playingLineIdx === line.idx;
                    const isBitActive = line.bitId && (line.bitId === playingBitId || line.bitId === activeBitId);
                    const laughPct = Math.min(100, Math.round((line.laughIntensity || 0) * 180));
                    return (
                      <div key={line.idx} data-line-idx={line.idx} data-line-sec={line.startSec}>
                        {showBitHeader && bitMeta && (
                          <div
                            data-bit-anchor={bitMeta.id}
                            onClick={() => jumpToBit(bitMeta)}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              marginTop: 8,
                              marginBottom: 4,
                              padding: "5px 8px",
                              borderRadius: 6,
                              background: isBitActive ? "var(--accent-soft)" : "var(--bg-elevated)",
                              borderLeft: `3px solid ${isBitActive ? "var(--teal)" : "var(--accent)"}`,
                              cursor: "pointer",
                              fontSize: 11,
                            }}
                          >
                            <span style={{ fontWeight: 700, color: "var(--text-primary)" }}>{bitMeta.title}</span>
                            <span className="mono" style={{ color: "var(--text-muted)", fontSize: 10 }}>
                              {fmtTime(bitMeta.startSec)}–{fmtTime(bitMeta.endSec)} ({Math.round(bitMeta.durationSec)}s)
                              {bitMeta.laughCount > 0 && (
                                <span style={{ color: "var(--success)", marginLeft: 8, fontWeight: 700 }}>
                                  {bitMeta.laughCount} laughs · {bitMeta.lpm} LPM
                                </span>
                              )}
                            </span>
                          </div>
                        )}
                        <div
                          onClick={() => seekAudioTo(line.startSec)}
                          style={{
                            display: "flex",
                            alignItems: "baseline",
                            gap: 8,
                            padding: "3px 6px",
                            borderRadius: 4,
                            cursor: "pointer",
                            borderLeft: isLinePlaying ? "3px solid var(--teal)" : "3px solid transparent",
                            background: isLinePlaying ? "var(--teal-soft)" : line.laughHit ? "var(--success-soft)" : isBitActive ? "var(--bg-elevated)" : "transparent",
                          }}
                          title={`Jump to ${fmtTime(line.startSec)}${line.laughHit ? ` · laugh intensity ${Math.round(line.laughIntensity * 100)}%` : ""}`}
                        >
                          <span className="mono" style={{ fontSize: 10, color: "var(--teal)", flexShrink: 0, width: 34 }}>
                            {fmtTime(line.startSec)}
                          </span>
                          <span style={{ flex: 1, color: "var(--text-primary)", fontSize: 12.5, lineHeight: 1.5 }}>
                            {line.text}
                          </span>
                          {line.laughHit && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                flexShrink: 0,
                                fontSize: 10,
                                color: "var(--success)",
                                fontWeight: 700,
                              }}
                            >
                              <span
                                style={{
                                  display: "inline-block",
                                  width: Math.max(12, Math.round(laughPct * 0.42)),
                                  height: 6,
                                  borderRadius: 3,
                                  background: "var(--success)",
                                }}
                              />
                              <span className="mono">{Math.round(line.laughIntensity * 100)}%</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            ) : selectedDetail.text ? (
              <div className="play-transcript-box">
                {selectedDetail.text}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

// --- Helpers ---


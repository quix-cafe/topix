import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import { GEMINI_VARIANTS } from "../../llm/geminiModels";
import { usePlayTab } from "./usePlayTab";
import "./PlayTab.css";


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
  availableModels = [],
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
    batchParseModel,
    bitsBoxRef,
    clearSelection,
    displayFiles,
    fetchFiles,
    files,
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
    loadError,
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
    setBatchParseModel,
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

  // Recordings the batch Transcribe would run on: audio without a timed (Whisper) transcript
  const untimed = (files || []).filter((f) => f.has_audio && !f.has_timing).length;
  const localModels = Array.from(new Set([
    ...(selectedModel && selectedModel !== "claude" && selectedModel !== "gemini" && !selectedModel.startsWith("gemini:") ? [selectedModel] : []),
    ...(availableModels || []).filter((m) => m && m !== "claude" && m !== "gemini" && !m.toLowerCase().includes("embed")),
  ]));

  if (loading) {
    return <div className="empty-state">Loading recordings...</div>;
  }

  return (
    <div className={`play-layout ${nowPlaying ? "has-docked-player" : ""} ${selectedDetail ? "has-selection" : ""}`}>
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
            <div className="play-transcribe-group">
              <select
                value={batchParseModel}
                onChange={(e) => setBatchParseModel(e.target.value)}
                disabled={transcribeRunning}
                className="play-parse-model-select"
                title="Model used to parse each transcript in the background while the next recording transcribes"
                aria-label="Batch transcribe parse model"
              >
                <option value="">No auto-parse</option>
                {localModels.length > 0 && (
                  <optgroup label="Local (Ollama)">
                    {localModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Passthru (Web UI)">
                  <option value="claude">Claude</option>
                  {GEMINI_VARIANTS.map((v) => (
                    <option key={v.id} value={`gemini:${v.id}`}>{v.menuLabel}</option>
                  ))}
                </optgroup>
              </select>
              <button
                disabled={transcribeRunning || !untimed}
                onClick={() => startTranscribe()}
                className="play-transcribe-btn"
                title={untimed
                  ? `Timed transcription (per-line timestamps + laugh timing) for the ${untimed} recording(s) without a timed transcript`
                    + (batchParseModel ? ` — each parses in the background with ${batchParseModel}` : "")
                  : "Every recording already has a timed transcript"}
              >
                {transcribeRunning ? "Transcribing..." : `Transcribe${untimed ? ` (${untimed})` : ""}`}
              </button>
            </div>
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
            <div className="play-tab-fb9057">
              {transcribeRunning && (
                <span className="play-tab-d5b771">🎤</span>
              )}
              <div className="play-tab-15fa32">
                <div className="play-tab-3924ba" style={{ color: transcribeStatus.status?.startsWith("Error") ? "var(--danger)" : transcribeRunning ? "var(--success)" : "var(--text-secondary)" }}>
                  {transcribeStatus.status}
                </div>
                {transcribeStatus.lines?.length > 0 && (
                  <div className="mono play-tab-ce9c64">
                    {transcribeStatus.lines[0]}
                  </div>
                )}
                {transcribeStatus.parseStatus && (
                  <div className="mono play-tab-ce9c64" style={{ color: "var(--info)" }}>
                    {transcribeStatus.parseStatus}
                    {transcribeStatus.parseTotal > 0 ? ` (${transcribeStatus.parseDone}/${transcribeStatus.parseTotal})` : ""}
                  </div>
                )}
              </div>
              {transcribeStatus.filesTotal > 0 && transcribeRunning && (
                <span className="mono play-tab-942a09">
                  {transcribeStatus.filesDone}/{transcribeStatus.filesTotal}
                </span>
              )}
              {!transcribeRunning && (
                <button
                  onClick={() => setTranscribeStatus(null)}
                  className="btn-sm play-tab-7fea3f"
                >✕</button>
              )}
            </div>
            {transcribeRunning && transcribeStatus.progress && (
              <div className="mono play-tab-2005c0">
                {transcribeStatus.progress}
              </div>
            )}
          </div>
        )}

        {/* Load error bar */}
        {loadError && (
          <div className="play-banner error" role="alert">
            <span>Couldn't load recordings: {loadError}</span>
            <button onClick={fetchFiles} className="btn-sm">
              Retry
            </button>
          </div>
        )}

        {/* Sync bar */}
        {syncSummary && (
          <div className="play-banner sync">
            <span className="play-tab-aa4ea8">{syncSummary}</span>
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

                {/* Timed transcript (clock) / laugh timing (orb) */}
                <span className="play-file-flags">
                  <svg className={`play-clock ${f.has_timing ? "on" : ""}`} viewBox="0 0 16 16" aria-label={f.has_timing ? "Timed transcript" : "No timed transcript"}>
                    <title>{f.has_timing ? "Timed transcript (exact line timestamps)" : "No timed transcript yet — run Timed Transcribe"}</title>
                    <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
                    <path d="M8 4.3V8l2.6 1.7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className={`play-orb ${f.has_laughs ? "on" : ""}`} role="img" aria-label={f.has_laughs ? "Laugh timing" : "No laugh timing"}
                    title={f.has_laughs ? "Laugh timing analysed" : "No laugh timing yet — run Analyze Laughs"} />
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
          {displayFiles.length === 0 && !loadError && (
            <div className="empty-state">No recordings match this filter.</div>
          )}
        </div>
      </div>

      {/* Right panel — detail */}
      <div className="play-detail-pane">
        {!selectedDetail ? (
          <div className="empty-state play-tab-a34f90">
            Select a recording to listen, rate, trim, or inspect its transcript
          </div>
        ) : (
          <div className="play-detail-inner">
            <button type="button" className="play-back-btn" onClick={clearSelection}>
              &larr; Recordings
            </button>
            {/* Header: title + duration */}
            <div className="play-tab-bbb5d4">
              <div className="play-detail-title">
                {parseFilenameClient(selectedDetail.audio_filename)?.title || selectedDetail.audio_filename}
              </div>
              <span className="mono play-tab-384996">
                {selectedDetail.duration_formatted}
              </span>
            </div>

            {/* Rating slider */}
            <div className="play-tab-fb9057">
              <span style={{
                ...RATING_FONT, fontSize: 15, fontWeight: 700, letterSpacing: 2,
                color: ratingColor(editRating).fg, background: ratingColor(editRating).bg,
                padding: "3px 8px", borderRadius: 4, flexShrink: 0,
              }}>
                {editRating}
              </span>
              <input className="play-tab-a22957"
                type="range"
                min={0}
                max={RATING_SCALE.length - 1}
                value={RATING_SCALE.indexOf(editRating) >= 0 ? RATING_SCALE.indexOf(editRating) : 5}
                onChange={(e) => setEditRating(RATING_SCALE[parseInt(e.target.value)])}
              />
            </div>

            {/* Title input */}
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Recording title"
              className="dark-input play-tab-69d66e"
            />

            {/* Trim + Save/Delete */}
            <div className="play-tab-eba923">
              <input
                type="text"
                value={editTrimStart}
                onChange={(e) => setEditTrimStart(e.target.value)}
                placeholder="00:00"
                className="dark-input mono play-tab-41c8f2"
              />
              <span className="play-tab-bfc60b">to</span>
              <input
                type="text"
                value={editTrimEnd}
                onChange={(e) => setEditTrimEnd(e.target.value)}
                placeholder={selectedDetail.duration_formatted || ""}
                className="dark-input mono play-tab-41c8f2"
              />
              <div className="play-tab-ee3d55" />
              <button
                onClick={handleSave}
                disabled={saving}
                className="btn btn-primary play-tab-df3b9f"
              >
                {saving ? "Saving..." : "Save"}
              </button>
              <button
                onClick={handleDelete}
                className="btn-sm btn-red play-tab-cb8db6"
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
                  <div className="play-tab-783e97">
                    <span className="play-tab-5a46e4">Not parsed yet</span>
                    {tr && (
                      <button
                        onClick={() => parseAll([tr])}
                        disabled={processing}
                        className="play-pill parse play-tab-e0e335"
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
              <div className="play-tab-d681d6">
                <div className="play-tab-9225d1">
                  <div className="play-tab-c779fa">
                    <span className="play-tab-8c5ad5">
                      Laughs &amp; Timing
                    </span>
                    {timelineData && (
                      <span
                        className="pill play-tab-cdc34a"
                        style={{ background: timelineData.exactTiming ? "var(--success-soft)" : "var(--bg-elevated)", color: timelineData.exactTiming ? "var(--success)" : "var(--text-muted)" }}
                        title={timelineData.exactTiming ? "Exact Whisper line-level timestamps" : "Estimated from character offsets — click Timed Transcribe for exact line timing"}
                      >
                        {timelineData.exactTiming ? "Exact Timing" : "Est. Timing"}
                      </span>
                    )}
                  </div>
                  <div className="play-tab-c779fa">
                    <button
                      onClick={() => setAutoScroll((v) => !v)}
                      className="btn-sm play-tab-ca04d2"
                      style={{ color: autoScroll ? "var(--teal)" : "var(--text-muted)", borderColor: autoScroll ? "var(--teal)" : "var(--border-subtle)" }}
                      title="Automatically scroll transcript and highlight the active bit while audio plays"
                    >
                      {autoScroll ? "Auto-scroll ON" : "Auto-scroll OFF"}
                    </button>
                    <button
                      onClick={() => startTranscribe(selectedDetail.audio_filename)}
                      disabled={transcribeRunning}
                      className="btn-sm play-tab-00d8fe"
                      title="Transcribe with faster-whisper for exact per-line timestamps + YAMNet laughs (clears existing bits/touchstones for this set)"
                    >
                      {transcribeRunning ? "Transcribing..." : timelineData?.exactTiming ? "Re-transcribe" : "Timed Transcribe"}
                    </button>
                    {laughData ? (
                      <>
                        <span className="pill play-tab-d335ac">
                          {laughData.lpm} LPM
                        </span>
                        <span className="play-tab-97cc1c">
                          {laughData.laughCount} hits · {laughData.laughDensityPct}%
                        </span>
                        <button
                          onClick={() => handleAnalyzeLaughs(true)}
                          disabled={analyzingLaughs}
                          className="btn-sm play-tab-ca04d2"
                          title="Re-run YAMNet laugh analysis"
                        >
                          {analyzingLaughs ? "..." : "↻"}
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => handleAnalyzeLaughs(false)}
                        disabled={analyzingLaughs}
                        className="btn-sm play-tab-caceaa"
                      >
                        {analyzingLaughs ? "Analyzing audio..." : "Analyze Laughs"}
                      </button>
                    )}
                  </div>
                </div>
                {laughData?.timelineBins && (
                  <div className="play-tab-06124e"
                    title="Click any bar to jump audio to that moment"
                  >
                    {laughData.timelineBins.map((val, idx) => {
                      const pct = Math.max(8, Math.round(val * 100));
                      const hot = val >= 0.55;
                      const binSec = ((idx + 0.5) / laughData.timelineBins.length) * (selectedDetail.duration_seconds || laughData.durationSec || 0);
                      return (
                        <div className="play-tab-b6ab79"
                          key={idx}
                          onClick={() => seekAudioTo(binSec)}
                          title={`${fmtTime(binSec)} · laugh intensity ${Math.round(val * 100)}%`}
                          style={{ height: `${pct}%`, background: hot ? "var(--success)" : val >= 0.30 ? "var(--warning)" : "var(--border-strong)", opacity: hot ? 0.95 : 0.65 }}
                        />
                      );
                    })}
                  </div>
                )}
                {/* Per-bit stage timing & laugh breakdown — chronological & expandable */}
                {timelineData?.bits?.length > 0 && (
                  <div className="play-tab-e176e0" ref={bitsBoxRef}>
                    {timelineData.bits.map((b, idx) => {
                      const fullBit = topics.find((t) => t.id === b.id);
                      const isExpanded = expandedBitId === b.id;
                      const isPlayingHere = playingBitId === b.id;
                      const isActive = isPlayingHere || activeBitId === b.id;
                      return (
                        <div className="play-tab-9e7cc8"
                          key={b.id}
                          data-top-bit={b.id}
                          style={{ borderRadius: 6, background: isPlayingHere ? "var(--teal-soft)" : isActive ? "var(--bg-elevated)" : "var(--bg-surface)", border: `1px solid ${isPlayingHere ? "var(--teal)" : isActive ? "var(--accent)" : "var(--border-subtle)"}` }}
                        >
                          <div className="play-tab-7da575">
                            <button className="play-tab-6a3a65"
                              onClick={() => setExpandedBitId(isExpanded ? null : b.id)}
                              title={isExpanded ? "Collapse bit" : "Expand bit text"}
                            >
                              {isExpanded ? "▾" : "▸"}
                            </button>
                            <div className="play-tab-8165b3"
                              onClick={() => jumpToBit(b)}
                              title={`Scroll transcript & jump audio to ${fmtTime(b.startSec)}`}
                            >
                              <span className="mono play-tab-67211c" style={{ fontSize: 10, color: isPlayingHere ? "var(--teal)" : "var(--text-muted)", fontWeight: isPlayingHere ? 700 : 400 }}>
                                {isPlayingHere ? "▶" : `${idx + 1}.`}
                              </span>
                              <span className="mono play-tab-42356b">{fmtTime(b.startSec)}</span>
                              <span className="play-tab-a9c5dd">{b.title}</span>
                              <span className="mono play-tab-3901b9">{Math.round(b.durationSec)}s</span>
                              {b.laughCount > 0 && (
                                <span className="mono play-tab-ee0575">
                                  {b.laughCount} · {b.lpm} LPM
                                </span>
                              )}
                            </div>
                          </div>
                          {isExpanded && fullBit && (
                            <div className="play-tab-6c6519">
                              {fullBit.summary && (
                                <div className="play-tab-c56e65">{fullBit.summary}</div>
                              )}
                              <div className="play-tab-22ccb5">{fullBit.fullText}</div>
                              <div className="play-tab-b82e53">
                                <div className="play-tab-f7aba4">
                                  {(fullBit.tags || []).slice(0, 6).map((tag) => (
                                    <span key={tag} className="pill play-tab-4f5821">#{tag}</span>
                                  ))}
                                </div>
                                <button
                                  onClick={() => jumpToBit(b)}
                                  className="btn-sm play-tab-fc626f"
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
              <div ref={transcriptBoxRef} className="play-transcript-box play-tab-00965a">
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
                          <div className="play-tab-9f9f3d"
                            data-bit-anchor={bitMeta.id}
                            onClick={() => jumpToBit(bitMeta)}
                            style={{ borderRadius: 6, background: isBitActive ? "var(--accent-soft)" : "var(--bg-elevated)", borderLeft: `3px solid ${isBitActive ? "var(--teal)" : "var(--accent)"}` }}
                          >
                            <span className="play-tab-6a399a">{bitMeta.title}</span>
                            <span className="mono play-tab-647426">
                              {fmtTime(bitMeta.startSec)}–{fmtTime(bitMeta.endSec)} ({Math.round(bitMeta.durationSec)}s)
                              {bitMeta.laughCount > 0 && (
                                <span className="play-tab-78f05b">
                                  {bitMeta.laughCount} laughs · {bitMeta.lpm} LPM
                                </span>
                              )}
                            </span>
                          </div>
                        )}
                        <div className="play-tab-1e7c2d"
                          onClick={() => seekAudioTo(line.startSec)}
                          style={{ borderRadius: 4, borderLeft: isLinePlaying ? "3px solid var(--teal)" : "3px solid transparent", background: isLinePlaying ? "var(--teal-soft)" : line.laughHit ? "var(--success-soft)" : isBitActive ? "var(--bg-elevated)" : "transparent" }}
                          title={`Jump to ${fmtTime(line.startSec)}${line.laughHit ? ` · laugh intensity ${Math.round(line.laughIntensity * 100)}%` : ""}`}
                        >
                          <span className="mono play-tab-2e5594">
                            {fmtTime(line.startSec)}
                          </span>
                          <span className="play-tab-c67641">
                            {line.text}
                          </span>
                          {line.laughHit && (
                            <span className="play-tab-4455ef"
                            >
                              <span className="play-tab-e9f442"
                                style={{ width: Math.max(12, Math.round(laughPct * 0.42)) }}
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


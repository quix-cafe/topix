import { RELATIONSHIP_COLORS, confidenceColor } from "./colors";
import { VIEW_MODES } from "./viewModes";
import { useNetworkGraph } from "./useNetworkGraph";
import "./graph.css";

const SORTABLE_COLUMNS = [
  { col: "source", label: "Source", left: true },
  { col: "target", label: "Target", left: true },
  { col: "relationship", label: "Type" },
  { col: "confidence", label: "Match %" },
];

const relLabel = (rel) => rel.replace("_", " ");

function BitCell({ title, file, bit, onSelectBit }) {
  const clickable = Boolean(onSelectBit);
  return (
    <td className="graph-table__bit">
      <div
        className={`graph-table__bit-title ${clickable ? "is-clickable" : ""}`}
        onClick={() => { if (bit && onSelectBit) onSelectBit(bit); }}
        title={clickable ? "Click to open bit details & edit" : undefined}
      >
        {title}
      </div>
      <div className="graph-table__file">{file}</div>
    </td>
  );
}

export function NetworkGraph({ topics, matches, touchstones, onSelectBit }) {
  const {
    clearPinRef,
    colorMode,
    containerRef,
    downloadPng,
    exporting,
    filterRel,
    handleTableSort,
    hoverLabelRef,
    hullCanvasRef,
    isFlowMode,
    minConfidence,
    pinnedFilter,
    pinnedTouchstoneBits,
    relCounts,
    setColorMode,
    setFilterRel,
    setMinConfidence,
    setShowIsolated,
    setTableLimit,
    setViewMode,
    showIsolated,
    sortArrow,
    tableLimit,
    tableRows,
    tableSortCol,
    topicMap,
    viewMode,
  } = useNetworkGraph({ topics, matches, touchstones, onSelectBit });

  const minPct = Math.round(minConfidence * 100);

  return (
    <div>
      <div className="graph-toolbar">
        <div className="graph-toolbar__group">
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setViewMode(m.id)}
              title={m.title}
              className={`btn-sm graph-view-btn ${viewMode === m.id ? "is-active" : ""}`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="graph-toolbar__actions">
          {!isFlowMode && (
            <>
              <button
                onClick={() => setColorMode((m) => (m === "touchstone" ? "source" : "touchstone"))}
                className="btn-sm"
                title="Switch node coloring between Touchstone membership and Source Transcript"
              >
                Color: {colorMode === "touchstone" ? "Touchstones" : "Transcripts"}
              </button>
              <button
                onClick={() => setShowIsolated((v) => !v)}
                className="btn-sm"
                title="Show or hide bits that have 0 matches above the confidence threshold"
              >
                {showIsolated ? "Hide Isolated" : "Show Isolated"}
              </button>
            </>
          )}
          <button
            onClick={downloadPng}
            disabled={exporting}
            className="btn-sm graph-btn-info"
            title="Render the whole graph (not just the visible area) at poster resolution"
          >
            {exporting ? "Rendering poster…" : "Download PNG"}
          </button>
        </div>
      </div>

      {/* Live hover / pinned status strip (text is written directly by the Sigma hook) */}
      <div ref={hoverLabelRef} className="graph-hover-strip">
        Loading WebGL graph...
      </div>

      <div className="graph-stage">
        <div ref={containerRef} className="graph-stage__sigma" />
        <canvas ref={hullCanvasRef} className="graph-stage__hulls" />
      </div>

      {!isFlowMode && (
        <div className="graph-confidence" style={{ "--conf-color": confidenceColor(minConfidence, 0.50) }}>
          <span className="graph-confidence__label">Min confidence</span>
          <input
            type="range"
            min={50}
            max={95}
            step={5}
            value={minPct}
            onChange={(e) => setMinConfidence(Number(e.target.value) / 100)}
            className="graph-confidence__slider"
          />
          <span className="graph-confidence__value">{minPct}%</span>
        </div>
      )}

      {matches.length > 0 && (
        <div className="graph-matches">
          <div className="graph-matches__header">
            <div className="graph-matches__title-row">
              <span className="graph-matches__title">
                Matches ({tableRows.length}{filterRel !== "all" || pinnedFilter ? ` of ${matches.length}` : ""})
              </span>
              {pinnedFilter && (
                <span className="graph-focus-chip">
                  <span>Focused: {pinnedFilter.label}</span>
                  <button onClick={() => clearPinRef.current?.()} title="Clear node filter">✕</button>
                </span>
              )}
            </div>
            <div className="graph-toolbar__group">
              <button
                onClick={() => setFilterRel("all")}
                className={`graph-rel-btn graph-rel-btn--all ${filterRel === "all" ? "is-active" : ""}`}
              >
                All
              </button>
              {Object.entries(relCounts).map(([rel, count]) => (
                <button
                  key={rel}
                  onClick={() => setFilterRel(filterRel === rel ? "all" : rel)}
                  className={`graph-rel-btn ${filterRel === rel ? "is-active" : ""}`}
                  style={RELATIONSHIP_COLORS[rel] ? { "--rel-color": RELATIONSHIP_COLORS[rel] } : undefined}
                >
                  {relLabel(rel)} ({count})
                </button>
              ))}
            </div>
          </div>

          {pinnedTouchstoneBits.length > 0 && (
            <div className="graph-siblings">
              <div className="graph-siblings__heading">
                Touchstone siblings ({pinnedTouchstoneBits.length} bits — click any to inspect/edit)
              </div>
              <div className="graph-siblings__list">
                {pinnedTouchstoneBits.map((b) => (
                  <button
                    key={b.id}
                    onClick={() => onSelectBit && onSelectBit(b)}
                    className={`graph-sibling ${onSelectBit ? "is-clickable" : ""}`}
                    title={`${b.title} (${b.sourceFile || "unknown"}) — click to open details`}
                  >
                    <span className="graph-sibling__title">{b.title}</span>
                    {b.sourceFile && <span className="graph-sibling__file">{b.sourceFile}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="graph-table-wrap">
            <table className="graph-table">
              <thead>
                <tr>
                  {SORTABLE_COLUMNS.map(({ col, label, left }) => (
                    <th
                      key={col}
                      className={`${left ? "is-left" : ""} ${tableSortCol === col ? "is-sorted" : ""}`}
                      onClick={() => handleTableSort(col)}
                    >
                      {label}{sortArrow(col)}
                    </th>
                  ))}
                  <th className="is-static">Reason</th>
                </tr>
              </thead>
              <tbody>
                {tableRows.slice(0, tableLimit).map((row) => (
                  <tr key={row.id}>
                    <BitCell title={row.sourceTitle} file={row.sourceFile} bit={topicMap.get(row.sourceId)} onSelectBit={onSelectBit} />
                    <BitCell title={row.targetTitle} file={row.targetFile} bit={topicMap.get(row.targetId)} onSelectBit={onSelectBit} />
                    <td className="graph-table__rel" style={RELATIONSHIP_COLORS[row.relationship] ? { "--rel-color": RELATIONSHIP_COLORS[row.relationship] } : undefined}>
                      <span>{relLabel(row.relationship)}</span>
                    </td>
                    <td className="graph-table__pct" style={{ "--conf-color": confidenceColor(row.confidence, minConfidence) }}>
                      {row.matchPercentage}%
                    </td>
                    <td className="graph-table__reason" title={row.reason}>
                      {row.reason || "-"}
                    </td>
                  </tr>
                ))}
                {tableRows.length > tableLimit && (
                  <tr>
                    <td colSpan={5} className="graph-table__more">
                      <button onClick={() => setTableLimit((n) => n + 400)} className="btn-sm">
                        Show more ({tableRows.length - tableLimit} remaining)
                      </button>
                    </td>
                  </tr>
                )}
                {tableRows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="graph-table__empty">
                      No matches above {minPct}% confidence
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

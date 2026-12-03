import { useRef, useEffect, useState, useMemo } from "react";
import { useHashParam } from "../hooks/useHashParam";
import * as d3 from "d3";
import Graph from "graphology";
import Sigma from "sigma";

// Confidence-based color stops — fixed palette from 50% to 100%
const COLOR_STOPS = [
  { pct: 0.50, r: 120, g: 40,  b: 140 },  // 50% — deep purple
  { pct: 0.55, r: 140, g: 50,  b: 170 },  // 55% — purple
  { pct: 0.60, r: 155, g: 55,  b: 195 },  // 60% — bright purple
  { pct: 0.65, r: 160, g: 65,  b: 215 },  // 65% — purple-violet
  { pct: 0.70, r: 160, g: 60,  b: 210 },  // 70% — purple
  { pct: 0.75, r: 140, g: 80,  b: 230 },  // 75% — blue-purple
  { pct: 0.80, r: 100, g: 110, b: 240 },  // 80% — indigo
  { pct: 0.85, r: 70,  g: 140, b: 220 },  // 85% — blue
  { pct: 0.90, r: 50,  g: 180, b: 180 },  // 90% — teal
  { pct: 0.95, r: 50,  g: 200, b: 140 },  // 95% — teal-green
  { pct: 1.00, r: 80,  g: 210, b: 100 },  // 100% — green
];

function confidenceColor(confidence, minPct) {
  const range = 1.0 - minPct;
  const t = range > 0 ? Math.max(0, Math.min(1, (confidence - minPct) / range)) : 1;
  // Map t to the absolute color scale
  const absPct = minPct + t * range;
  let lo = COLOR_STOPS[0], hi = COLOR_STOPS[COLOR_STOPS.length - 1];
  for (let i = 0; i < COLOR_STOPS.length - 1; i++) {
    if (absPct >= COLOR_STOPS[i].pct && absPct <= COLOR_STOPS[i + 1].pct) {
      lo = COLOR_STOPS[i];
      hi = COLOR_STOPS[i + 1];
      break;
    }
  }
  const f = hi.pct === lo.pct ? 0 : (absPct - lo.pct) / (hi.pct - lo.pct);
  const r = Math.round(lo.r + (hi.r - lo.r) * f);
  const g = Math.round(lo.g + (hi.g - lo.g) * f);
  const b = Math.round(lo.b + (hi.b - lo.b) * f);
  return `rgb(${r},${g},${b})`;
}

export function NetworkGraph({ topics, matches }) {
  const containerRef = useRef(null);
  const sigmaRef = useRef(null);
  const hoverLabelRef = useRef(null);
  const [minConfidence, setMinConfidence] = useState(0.75);
  const [showIsolated, setShowIsolated] = useState(false);
  const [tableLimit, setTableLimit] = useState(200);

  const graphSig = `${topics.length}:${matches.length}:${minConfidence}:${showIsolated}`;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || topics.length === 0) return;

    const styles = getComputedStyle(document.documentElement);
    const textColor = styles.getPropertyValue("--text-primary").trim() || "#e2e8f0";
    const mutedEdge = styles.getPropertyValue("--border-strong").trim() || "#2e324a";

    // Precompute node degree in O(M)
    const degreeMap = new Map();
    for (const m of matches) {
      if ((m.confidence || 0) < minConfidence) continue;
      degreeMap.set(m.sourceId, (degreeMap.get(m.sourceId) || 0) + 1);
      degreeMap.set(m.targetId, (degreeMap.get(m.targetId) || 0) + 1);
    }

    const colorBySource = d3.scaleOrdinal(d3.schemeSet2);
    const filteredTopics = showIsolated ? topics : topics.filter((t) => (degreeMap.get(t.id) || 0) > 0);
    const simNodes = filteredTopics.map((t, idx) => {
      const deg = degreeMap.get(t.id) || 0;
      const angle = (idx / Math.max(1, filteredTopics.length)) * Math.PI * 2;
      const rad = 180 + (idx % 7) * 28;
      return {
        id: t.id,
        title: t.title || "Untitled",
        source: t.sourceFile || "",
        degree: deg,
        size: Math.min(16, 4 + Math.sqrt(deg) * 2.2),
        color: colorBySource(t.sourceFile || ""),
        x: Math.cos(angle) * rad,
        y: Math.sin(angle) * rad,
      };
    });

    const nodeIds = new Set(simNodes.map((n) => n.id));
    const seenEdgeKeys = new Set();
    const simLinks = [];
    for (const m of matches) {
      if (!nodeIds.has(m.sourceId) || !nodeIds.has(m.targetId) || m.sourceId === m.targetId) continue;
      if ((m.confidence || 0) < minConfidence) continue;
      const ek = m.sourceId < m.targetId ? `${m.sourceId}:${m.targetId}` : `${m.targetId}:${m.sourceId}`;
      if (seenEdgeKeys.has(ek)) continue;
      seenEdgeKeys.add(ek);
      simLinks.push({
        source: m.sourceId,
        target: m.targetId,
        confidence: m.confidence || 0,
        color: confidenceColor(m.confidence || 0, minConfidence),
      });
    }

    // Fast bounded pre-layout (runs once, never blocks pan/zoom)
    const sim = d3
      .forceSimulation(simNodes)
      .force("link", d3.forceLink(simLinks).id((d) => d.id).distance(60).strength(0.6))
      .force("charge", d3.forceManyBody().strength(-45).distanceMax(200).theta(0.9))
      .force("center", d3.forceCenter(0, 0))
      .stop();

    const ticks = simNodes.length > 700 ? 35 : 55;
    for (let i = 0; i < ticks; i++) sim.tick();

    // Build Graphology graph for WebGL Sigma renderer
    const graph = new Graph({ multi: false, type: "undirected" });
    for (const n of simNodes) {
      graph.addNode(n.id, {
        label: n.title,
        x: Number.isFinite(n.x) ? n.x : 0,
        y: Number.isFinite(n.y) ? n.y : 0,
        size: n.size,
        color: n.color,
        source: n.source,
        degree: n.degree,
      });
    }
    for (const l of simLinks) {
      const sId = typeof l.source === "object" ? l.source.id : l.source;
      const tId = typeof l.target === "object" ? l.target.id : l.target;
      if (graph.hasNode(sId) && graph.hasNode(tId) && !graph.hasEdge(sId, tId)) {
        graph.addEdge(sId, tId, {
          size: Math.max(0.6, l.confidence * 1.8),
          color: l.color,
        });
      }
    }

    let hoveredId = null;
    let hoveredNeighbors = null;

    const renderer = new Sigma(graph, container, {
      renderEdgeLabels: false,
      labelRenderedSizeThreshold: 9,
      labelDensity: 0.07,
      labelGridCellSize: 70,
      labelColor: { color: textColor },
      defaultEdgeColor: mutedEdge,
      zIndex: true,
      allowInvalidContainer: true,
      nodeReducer: (node, data) => {
        if (!hoveredId) return data;
        if (node === hoveredId || hoveredNeighbors?.has(node)) {
          return { ...data, zIndex: 2, highlighted: node === hoveredId };
        }
        return { ...data, color: mutedEdge, label: "", zIndex: 0 };
      },
      edgeReducer: (edge, data) => {
        if (!hoveredId) return data;
        if (graph.hasExtremity(edge, hoveredId)) {
          return { ...data, size: (data.size || 1) * 1.6, zIndex: 2 };
        }
        return { ...data, hidden: true };
      },
    });
    sigmaRef.current = renderer;

    const defaultHint = `${simNodes.length} bits · ${simLinks.length} edges (WebGL GPU) — scroll to zoom, drag to pan, hover to isolate`;
    if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;

    renderer.on("enterNode", ({ node }) => {
      hoveredId = node;
      hoveredNeighbors = new Set(graph.neighbors(node));
      const attrs = graph.getNodeAttributes(node);
      if (hoverLabelRef.current) {
        hoverLabelRef.current.textContent = `${attrs.label} · ${attrs.degree} connections · ${attrs.source}`;
      }
      renderer.refresh({ skipIndexation: true });
    });

    renderer.on("leaveNode", () => {
      hoveredId = null;
      hoveredNeighbors = null;
      if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;
      renderer.refresh({ skipIndexation: true });
    });

    return () => {
      sigmaRef.current = null;
      renderer.kill();
    };
  }, [graphSig]);

  // Table data
  const [tableSortCol, setTableSortCol] = useHashParam("gsc", "confidence");
  const [tableSortDir, setTableSortDir] = useHashParam("gsd", "desc");
  const [filterRel, setFilterRel] = useHashParam("gr", "all");

  const topicMap = useMemo(() => {
    const m = new Map();
    for (const t of topics) m.set(t.id, t);
    return m;
  }, [topics]);

  const tableRows = useMemo(() => {
    let rows = matches
      .map((m) => {
        const src = topicMap.get(m.sourceId);
        const tgt = topicMap.get(m.targetId);
        if (!src || !tgt) return null;
        return {
          id: m.id,
          sourceTitle: src.title,
          sourceFile: src.sourceFile,
          targetTitle: tgt.title,
          targetFile: tgt.sourceFile,
          relationship: m.relationship || "unknown",
          confidence: m.confidence || 0,
          matchPercentage: m.matchPercentage || Math.round((m.confidence || 0) * 100),
          reason: m.reason || "",
        };
      })
      .filter(Boolean)
      .filter((r) => r.confidence >= minConfidence);

    if (filterRel !== "all") {
      rows = rows.filter((r) => r.relationship === filterRel);
    }

    const dir = tableSortDir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      switch (tableSortCol) {
        case "source": return dir * a.sourceTitle.localeCompare(b.sourceTitle);
        case "target": return dir * a.targetTitle.localeCompare(b.targetTitle);
        case "relationship": return dir * a.relationship.localeCompare(b.relationship);
        case "confidence": return dir * (a.confidence - b.confidence);
        default: return 0;
      }
    });

    return rows;
  }, [matches, topicMap, tableSortCol, tableSortDir, filterRel, minConfidence]);

  const handleTableSort = (col) => {
    if (tableSortCol === col) {
      setTableSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setTableSortCol(col);
      setTableSortDir(col === "confidence" ? "desc" : "asc");
    }
  };

  const relColors = {
    same_bit: "#ff6b6b",
    evolved: "#ffa94d",
    callback: "#74c0fc",
    related: "#555",
  };

  const thStyle = (col) => ({
    padding: "10px 8px",
    textAlign: col === "source" || col === "target" ? "left" : "center",
    color: tableSortCol === col ? "#4ecdc4" : "#888",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.5px",
    fontSize: "10px",
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
  });

  const sortArrow = (col) => {
    if (tableSortCol !== col) return "";
    return tableSortDir === "asc" ? " ▲" : " ▼";
  };

  const relCounts = useMemo(() => {
    const counts = {};
    for (const m of matches) {
      if ((m.confidence || 0) < minConfidence) continue;
      const rel = m.relationship || "unknown";
      counts[rel] = (counts[rel] || 0) + 1;
    }
    return counts;
  }, [matches, minConfidence]);

  const downloadPng = () => {
    const renderer = sigmaRef.current;
    if (!renderer) return;
    const { width, height } = renderer.getDimensions();
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d");
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-surface").trim() || "#0d0d1a";
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    const canvases = renderer.getCanvases();
    for (const key of ["edges", "nodes", "labels", "hovers"]) {
      if (canvases[key]) ctx.drawImage(canvases[key], 0, 0, width, height);
    }
    const a = document.createElement("a");
    a.download = "topix-graph.png";
    a.href = out.toDataURL("image/png");
    a.click();
  };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 12 }}>
        <div ref={hoverLabelRef} style={{ fontSize: 12, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          Pre-settled Canvas graph — scroll to zoom, drag to pan, hover nodes to isolate
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button
            onClick={() => setShowIsolated((v) => !v)}
            className="btn-sm"
            title="Show or hide bits that have 0 matches above the confidence threshold"
          >
            {showIsolated ? "Hide Isolated" : "Show Isolated"}
          </button>
          <button
            onClick={downloadPng}
            className="btn-sm"
            style={{
              background: "var(--teal-soft)", color: "var(--teal)",
              border: "1px solid var(--teal)", fontWeight: 600,
            }}
          >
            Download PNG
          </button>
        </div>
      </div>
      <div
        ref={containerRef}
        style={{ width: "100%", height: "540px", position: "relative", background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-lg)", overflow: "hidden" }}
      />

      {/* Confidence slider */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10, padding: "8px 14px", background: "var(--bg-surface)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
        <span style={{ fontSize: 11, color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" }}>Min confidence</span>
        <input
          type="range"
          min={50}
          max={95}
          step={5}
          value={Math.round(minConfidence * 100)}
          onChange={(e) => setMinConfidence(Number(e.target.value) / 100)}
          style={{ flex: 1, accentColor: confidenceColor(minConfidence, 0.50) }}
        />
        <span style={{ fontSize: 12, fontWeight: 700, color: confidenceColor(minConfidence, 0.50), minWidth: 36, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          {Math.round(minConfidence * 100)}%
        </span>
      </div>

      {/* Match table */}
      {matches.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)" }}>
              Matches ({tableRows.length}{filterRel !== "all" ? ` of ${matches.length}` : ""})
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                onClick={() => setFilterRel("all")}
                style={{
                  padding: "4px 10px",
                  background: filterRel === "all" ? "var(--teal)" : "var(--bg-elevated)",
                  color: filterRel === "all" ? "#000" : "var(--text-secondary)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                All
              </button>
              {Object.entries(relCounts).map(([rel, count]) => (
                <button
                  key={rel}
                  onClick={() => setFilterRel(filterRel === rel ? "all" : rel)}
                  style={{
                    padding: "4px 10px",
                    background: filterRel === rel ? (relColors[rel] || "var(--text-muted)") : "var(--bg-elevated)",
                    color: filterRel === rel ? "#000" : (relColors[rel] || "var(--text-secondary)"),
                    border: `1px solid ${relColors[rel] || "var(--border-strong)"}44`,
                    borderRadius: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {rel.replace("_", " ")} ({count})
                </button>
              ))}
            </div>
          </div>

          <div style={{ maxHeight: 420, overflowY: "auto", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", background: "var(--bg-surface)" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: "2px solid var(--border-strong)", background: "var(--bg-elevated)", position: "sticky", top: 0, zIndex: 1 }}>
                  <th style={thStyle("source")} onClick={() => handleTableSort("source")}>Source{sortArrow("source")}</th>
                  <th style={thStyle("target")} onClick={() => handleTableSort("target")}>Target{sortArrow("target")}</th>
                  <th style={thStyle("relationship")} onClick={() => handleTableSort("relationship")}>Type{sortArrow("relationship")}</th>
                  <th style={thStyle("confidence")} onClick={() => handleTableSort("confidence")}>Match %{sortArrow("confidence")}</th>
                  <th style={{ ...thStyle("reason"), cursor: "default" }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {tableRows.slice(0, tableLimit).map((row) => (
                  <tr key={row.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "8px 10px", color: "var(--text-primary)" }}>
                      <div style={{ fontWeight: 600 }}>{row.sourceTitle}</div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{row.sourceFile}</div>
                    </td>
                    <td style={{ padding: "8px 10px", color: "var(--text-primary)" }}>
                      <div style={{ fontWeight: 600 }}>{row.targetTitle}</div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{row.targetFile}</div>
                    </td>
                    <td style={{ padding: "8px 10px", textAlign: "center" }}>
                      <span style={{
                        color: relColors[row.relationship] || "var(--text-secondary)",
                        fontWeight: 600,
                        fontSize: 11,
                      }}>
                        {row.relationship.replace("_", " ")}
                      </span>
                    </td>
                    <td style={{ padding: "8px 10px", textAlign: "center", fontWeight: 700, color: confidenceColor(row.confidence, minConfidence), fontVariantNumeric: "tabular-nums" }}>
                      {row.matchPercentage}%
                    </td>
                    <td style={{ padding: "8px 10px", color: "var(--text-secondary)", fontSize: 11, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.reason}>
                      {row.reason || "-"}
                    </td>
                  </tr>
                ))}
                {tableRows.length > tableLimit && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 12 }}>
                      <button onClick={() => setTableLimit((n) => n + 400)} className="btn-sm">
                        Show more ({tableRows.length - tableLimit} remaining)
                      </button>
                    </td>
                  </tr>
                )}
                {tableRows.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ padding: 20, textAlign: "center", color: "#555" }}>
                      No matches{filterRel !== "all" ? ` of type "${filterRel}"` : ""}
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

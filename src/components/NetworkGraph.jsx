import { useRef, useEffect, useState, useMemo } from "react";
import { useHashParam } from "../hooks/useHashParam";
import * as d3 from "d3";
import Graph from "graphology";
import Sigma from "sigma";

// Confidence-based color stops — fixed palette from 50% to 100%
const COLOR_STOPS = [
  { pct: 0.50, r: 120, g: 40,  b: 140 },
  { pct: 0.55, r: 140, g: 50,  b: 170 },
  { pct: 0.60, r: 155, g: 55,  b: 195 },
  { pct: 0.65, r: 160, g: 65,  b: 215 },
  { pct: 0.70, r: 160, g: 60,  b: 210 },
  { pct: 0.75, r: 140, g: 80,  b: 230 },
  { pct: 0.80, r: 100, g: 110, b: 240 },
  { pct: 0.85, r: 70,  g: 140, b: 220 },
  { pct: 0.90, r: 50,  g: 180, b: 180 },
  { pct: 0.95, r: 50,  g: 200, b: 140 },
  { pct: 1.00, r: 80,  g: 210, b: 100 },
];

const TS_HULL_PALETTE = [
  "#ff6b6b", "#4ecdc4", "#51cf66", "#ffa94d", "#74c0fc", "#da77f2",
  "#ffd43b", "#f783ac", "#63e6be", "#a9e34b", "#ff8787", "#91a7ff",
  "#e599f7", "#38d9a9", "#ffc078", "#66d9e8",
];

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function hashColor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return TS_HULL_PALETTE[Math.abs(h) % TS_HULL_PALETTE.length];
}

function confidenceColor(confidence, minPct) {
  const range = 1.0 - minPct;
  const t = range > 0 ? Math.max(0, Math.min(1, (confidence - minPct) / range)) : 1;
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

function drawRoundedHull(ctx, pts, pad = 15) {
  if (pts.length === 0) return;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], pad, 0, Math.PI * 2);
    return;
  }
  if (pts.length === 2) {
    const [a, b] = pts;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ang = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.arc(a[0], a[1], pad, ang + Math.PI / 2, ang + (3 * Math.PI) / 2);
    ctx.arc(b[0], b[1], pad, ang - Math.PI / 2, ang + Math.PI / 2);
    ctx.closePath();
    return;
  }
  const hull = d3.polygonHull(pts);
  if (!hull || hull.length < 3) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    ctx.beginPath();
    ctx.ellipse(
      (Math.min(...xs) + Math.max(...xs)) / 2,
      (Math.min(...ys) + Math.max(...ys)) / 2,
      (Math.max(...xs) - Math.min(...xs)) / 2 + pad,
      (Math.max(...ys) - Math.min(...ys)) / 2 + pad,
      0, 0, Math.PI * 2
    );
    return;
  }
  const [cx, cy] = d3.polygonCentroid(hull);
  const expanded = hull.map(([x, y]) => {
    const dx = x - cx, dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return [x + (dx / len) * pad, y + (dy / len) * pad];
  });
  ctx.beginPath();
  const n = expanded.length;
  const mid = (p1, p2) => [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  const start = mid(expanded[n - 1], expanded[0]);
  ctx.moveTo(start[0], start[1]);
  for (let i = 0; i < n; i++) {
    const curr = expanded[i];
    const next = expanded[(i + 1) % n];
    const m = mid(curr, next);
    ctx.quadraticCurveTo(curr[0], curr[1], m[0], m[1]);
  }
  ctx.closePath();
}

const VIEW_MODES = [
  { id: "organic", label: "Organic Web", title: "Pure gravity web of linked bits — hover any bit to reveal its touchstone boundary" },
  { id: "islands", label: "Touchstone Islands", title: "Non-overlapping Fibonacci spiral of touchstones with persistent boundaries" },
  { id: "galaxy", label: "Semantic Galaxy", title: "2D PCA map of qwen3-embedding vectors — similar themes form natural continents" },
  { id: "flow", label: "Setlist Flow", title: "Touchstone-level graph showing how jokes actually transition back-to-back across your sets" },
];

export function NetworkGraph({ topics, matches, touchstones }) {
  const containerRef = useRef(null);
  const hullCanvasRef = useRef(null);
  const sigmaRef = useRef(null);
  const graphRef = useRef(null);
  const layoutsRef = useRef({});
  const animRef = useRef(null);
  const hoverLabelRef = useRef(null);

  const [viewMode, setViewMode] = useHashParam("gv", "organic");
  const [minConfidence, setMinConfidence] = useState(0.75);
  const [showIsolated, setShowIsolated] = useState(false);
  const [colorMode, setColorMode] = useState("touchstone"); // "touchstone" | "source"
  const [tableLimit, setTableLimit] = useState(200);
  const [semanticCoords, setSemanticCoords] = useState(null);

  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  const activeTouchstones = useMemo(() => {
    if (!touchstones) return [];
    const list = Array.isArray(touchstones)
      ? touchstones
      : [...(touchstones.confirmed || []), ...(touchstones.possible || [])];
    return list.filter((ts) => (ts.bitIds?.length || 0) >= 2);
  }, [touchstones]);

  // Fetch 2D PCA embedding coords lazily when Semantic Galaxy is opened (cached thereafter)
  useEffect(() => {
    if (viewMode !== "galaxy" || semanticCoords) return;
    let cancelled = false;
    fetch("/api/v2/embeddings/coords")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.coords) setSemanticCoords(data.coords);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [viewMode, semanticCoords]);

  const isFlowMode = viewMode === "flow";
  const graphSig = `${isFlowMode ? "flow" : "bits"}:${topics.length}:${matches.length}:${activeTouchstones.length}:${minConfidence}:${showIsolated}:${colorMode}`;

  // Build graph + precompute layouts whenever structural inputs or bit-vs-flow topology changes
  useEffect(() => {
    const container = containerRef.current;
    const hullCanvas = hullCanvasRef.current;
    if (!container || topics.length === 0) return;

    if (animRef.current) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }

    const styles = getComputedStyle(document.documentElement);
    const textColor = styles.getPropertyValue("--text-primary").trim() || "#e2e8f0";
    const mutedEdge = styles.getPropertyValue("--border-strong").trim() || "#2e324a";
    const unassignedColor = styles.getPropertyValue("--text-muted").trim() || "#64748b";
    const accentColor = styles.getPropertyValue("--accent").trim() || "#ff6b6b";

    const graph = new Graph({ multi: false, type: "undirected" });
    let hullGroups = [];
    let defaultHint = "";

    if (isFlowMode) {
      // ── SETLIST FLOW VIEW (Touchstone-level transition graph) ──
      const bitToTs = new Map();
      const tsById = new Map();
      for (const ts of activeTouchstones) {
        tsById.set(ts.id, ts);
        for (const bid of ts.bitIds || []) {
          if (!bitToTs.has(bid) || ts.category === "confirmed") bitToTs.set(bid, ts.id);
        }
      }

      // Compute stage transitions across transcripts
      const transWeights = new Map();
      const bySource = new Map();
      for (const b of topics) {
        if (!b.sourceFile) continue;
        if (!bySource.has(b.sourceFile)) bySource.set(b.sourceFile, []);
        bySource.get(b.sourceFile).push(b);
      }
      for (const list of bySource.values()) {
        list.sort((a, b) => (a.textPosition?.startChar ?? 0) - (b.textPosition?.startChar ?? 0));
        const seq = list.map((b) => bitToTs.get(b.id)).filter(Boolean);
        for (let i = 0; i < seq.length - 1; i++) {
          if (seq[i] === seq[i + 1]) continue;
          const k = seq[i] < seq[i + 1] ? `${seq[i]}::${seq[i + 1]}` : `${seq[i + 1]}::${seq[i]}`;
          transWeights.set(k, (transWeights.get(k) || 0) + 1);
        }
      }
      // Also include manual relatedIds
      for (const ts of activeTouchstones) {
        for (const relId of ts.relatedIds || []) {
          if (!tsById.has(relId) || relId === ts.id) continue;
          const k = ts.id < relId ? `${ts.id}::${relId}` : `${relId}::${ts.id}`;
          transWeights.set(k, (transWeights.get(k) || 0) + 2);
        }
      }

      const flowNodes = activeTouchstones.map((ts, idx) => {
        const r = 65 * Math.sqrt(idx + 1);
        const ang = idx * GOLDEN_ANGLE;
        return {
          id: ts.id,
          label: ts.name || "Untitled Touchstone",
          category: ts.category,
          freq: ts.bitIds?.length || 2,
          size: Math.min(20, 5 + Math.sqrt(ts.bitIds?.length || 2) * 2.6),
          color: hashColor(ts.id),
          x: Math.cos(ang) * r,
          y: Math.sin(ang) * r,
        };
      });

      const flowLinks = [];
      for (const [k, w] of transWeights.entries()) {
        if (w < 1) continue;
        const [a, b] = k.split("::");
        if (tsById.has(a) && tsById.has(b)) {
          flowLinks.push({ source: a, target: b, weight: w });
        }
      }

      const sim = d3
        .forceSimulation(flowNodes)
        .force("link", d3.forceLink(flowLinks).id((d) => d.id).distance((l) => Math.max(45, 110 - l.weight * 12)).strength((l) => Math.min(0.8, 0.15 + l.weight * 0.12)))
        .force("charge", d3.forceManyBody().strength(-160).distanceMax(340))
        .force("center", d3.forceCenter(0, 0))
        .force("collide", d3.forceCollide().radius((d) => d.size + 10))
        .stop();
      for (let i = 0; i < 80; i++) sim.tick();

      for (const n of flowNodes) {
        graph.addNode(n.id, {
          label: n.label,
          x: n.x,
          y: n.y,
          size: n.size,
          color: n.color,
          degree: n.freq,
          source: `${n.freq} performances (${n.category})`,
        });
      }
      for (const l of flowLinks) {
        const sId = typeof l.source === "object" ? l.source.id : l.source;
        const tId = typeof l.target === "object" ? l.target.id : l.target;
        if (graph.hasNode(sId) && graph.hasNode(tId) && !graph.hasEdge(sId, tId)) {
          graph.addEdge(sId, tId, {
            size: Math.min(5, 0.7 + l.weight * 0.7),
            color: l.weight >= 3 ? accentColor : mutedEdge,
          });
        }
      }
      layoutsRef.current = {};
      defaultHint = `${flowNodes.length} touchstones · ${flowLinks.length} stage transitions (WebGL Setlist Flow) — hover a joke to see its set neighbors`;
    } else {
      // ── BIT-LEVEL VIEWS: Organic Web / Touchstone Islands / Semantic Galaxy ──
      const bitToTs = new Map();
      const sortedTs = [...activeTouchstones].sort((a, b) =>
        (a.category === "confirmed" ? 0 : 1) - (b.category === "confirmed" ? 0 : 1) ||
        (b.bitIds?.length || 0) - (a.bitIds?.length || 0)
      );
      const tsCenterMap = new Map();
      const SPIRAL_SPACING = 88;
      sortedTs.forEach((ts, idx) => {
        const r = SPIRAL_SPACING * Math.sqrt(idx + 1);
        const ang = idx * GOLDEN_ANGLE;
        tsCenterMap.set(ts.id, { x: Math.cos(ang) * r, y: Math.sin(ang) * r, color: hashColor(ts.id) });
        for (const bid of ts.bitIds || []) {
          if (!bitToTs.has(bid)) bitToTs.set(bid, ts);
        }
      });
      const outerHaloR = SPIRAL_SPACING * Math.sqrt(sortedTs.length + 4) + 110;

      const degreeMap = new Map();
      for (const m of matches) {
        if ((m.confidence || 0) < minConfidence) continue;
        degreeMap.set(m.sourceId, (degreeMap.get(m.sourceId) || 0) + 1);
        degreeMap.set(m.targetId, (degreeMap.get(m.targetId) || 0) + 1);
      }

      const colorBySource = d3.scaleOrdinal(d3.schemeSet2);
      const filteredTopics = showIsolated
        ? topics
        : topics.filter((t) => (degreeMap.get(t.id) || 0) > 0 || bitToTs.has(t.id));

      const baseNodes = filteredTopics.map((t, idx) => {
        const deg = degreeMap.get(t.id) || 0;
        const ts = bitToTs.get(t.id);
        const center = ts ? tsCenterMap.get(ts.id) : null;
        return {
          id: t.id,
          title: t.title || "Untitled",
          source: t.sourceFile || "",
          tsId: ts?.id || null,
          tsName: ts?.name || null,
          degree: deg,
          size: Math.min(14, 3.8 + Math.sqrt(deg) * 2.0),
          color: colorMode === "touchstone"
            ? (center ? center.color : unassignedColor)
            : colorBySource(t.sourceFile || ""),
          idx,
        };
      });

      const nodeIds = new Set(baseNodes.map((n) => n.id));
      const seenEdgeKeys = new Set();
      const edgeList = [];
      for (const m of matches) {
        if (!nodeIds.has(m.sourceId) || !nodeIds.has(m.targetId) || m.sourceId === m.targetId) continue;
        if ((m.confidence || 0) < minConfidence) continue;
        const ek = m.sourceId < m.targetId ? `${m.sourceId}:${m.targetId}` : `${m.targetId}:${m.sourceId}`;
        if (seenEdgeKeys.has(ek)) continue;
        seenEdgeKeys.add(ek);
        edgeList.push({
          source: m.sourceId,
          target: m.targetId,
          confidence: m.confidence || 0,
          color: confidenceColor(m.confidence || 0, minConfidence),
        });
      }

      // 1) Pure Organic Gravity Layout (strictly driven by real match links)
      const orgNodes = baseNodes.map((n) => {
        const ang = n.idx * GOLDEN_ANGLE;
        const r = 18 * Math.sqrt(n.idx + 1);
        return { id: n.id, x: Math.cos(ang) * r, y: Math.sin(ang) * r };
      });
      const orgLinks = edgeList.map((e) => ({ source: e.source, target: e.target, confidence: e.confidence }));
      const orgSim = d3
        .forceSimulation(orgNodes)
        .force("link", d3.forceLink(orgLinks).id((d) => d.id).distance(50).strength((l) => 0.35 + l.confidence * 0.45))
        .force("charge", d3.forceManyBody().strength(-42).distanceMax(220).theta(0.9))
        .force("center", d3.forceCenter(0, 0))
        .stop();
      for (let i = 0; i < (orgNodes.length > 700 ? 45 : 65); i++) orgSim.tick();
      const organicPos = new Map(orgNodes.map((n) => [n.id, [n.x, n.y]]));

      // 2) Touchstone Islands Layout (Fibonacci spiral + tight intra-island positions)
      const tsLocalCounter = new Map();
      const islandsPos = new Map();
      for (const n of baseNodes) {
        const center = n.tsId ? tsCenterMap.get(n.tsId) : null;
        if (center) {
          const localIdx = tsLocalCounter.get(n.tsId) || 0;
          tsLocalCounter.set(n.tsId, localIdx + 1);
          const localR = localIdx === 0 ? 0 : 11 + 7.5 * Math.sqrt(localIdx);
          const localAng = localIdx * GOLDEN_ANGLE;
          islandsPos.set(n.id, [center.x + Math.cos(localAng) * localR, center.y + Math.sin(localAng) * localR]);
        } else {
          const ang = n.idx * GOLDEN_ANGLE;
          const r = outerHaloR + (n.idx % 5) * 28;
          islandsPos.set(n.id, [Math.cos(ang) * r, Math.sin(ang) * r]);
        }
      }

      layoutsRef.current = { organic: organicPos, islands: islandsPos };

      const initialPos = viewModeRef.current === "islands"
        ? islandsPos
        : viewModeRef.current === "galaxy" && semanticCoords
          ? null
          : organicPos;

      for (const n of baseNodes) {
        const pos = initialPos
          ? initialPos.get(n.id)
          : (semanticCoords?.[n.id] || organicPos.get(n.id));
        graph.addNode(n.id, {
          label: n.title,
          x: pos?.[0] ?? 0,
          y: pos?.[1] ?? 0,
          size: n.size,
          color: n.color,
          source: n.source,
          degree: n.degree,
          tsId: n.tsId,
          tsName: n.tsName,
        });
      }
      for (const e of edgeList) {
        if (graph.hasNode(e.source) && graph.hasNode(e.target) && !graph.hasEdge(e.source, e.target)) {
          graph.addEdge(e.source, e.target, {
            size: Math.max(0.6, e.confidence * 1.6),
            color: e.color,
          });
        }
      }

      // Primary-ownership hull groups
      const primaryByTs = new Map();
      for (const n of baseNodes) {
        if (!n.tsId) continue;
        if (!primaryByTs.has(n.tsId)) primaryByTs.set(n.tsId, []);
        primaryByTs.get(n.tsId).push(n.id);
      }
      for (const ts of sortedTs) {
        const members = primaryByTs.get(ts.id) || [];
        if (members.length < 2) continue;
        hullGroups.push({
          id: ts.id,
          name: ts.name || "Touchstone",
          confirmed: ts.category === "confirmed",
          color: hashColor(ts.id),
          members,
        });
      }
      defaultHint = `${baseNodes.length} bits · ${edgeList.length} edges (WebGL) — hover any bit to inspect its touchstone & neighbors`;
    }

    graphRef.current = graph;
    let hoveredId = null;
    let hoveredNeighbors = null;
    let hoveredTsId = null;

    const renderer = new Sigma(graph, container, {
      renderEdgeLabels: false,
      labelRenderedSizeThreshold: isFlowMode ? 5 : 9,
      labelDensity: isFlowMode ? 0.14 : 0.07,
      labelGridCellSize: 70,
      labelColor: { color: textColor },
      defaultEdgeColor: mutedEdge,
      zIndex: true,
      allowInvalidContainer: true,
      nodeReducer: (node, data) => {
        if (!hoveredId) return data;
        if (node === hoveredId || hoveredNeighbors?.has(node) || (hoveredTsId && data.tsId === hoveredTsId)) {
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

    // Hull overlay: persistent in "islands", hover-only in "organic" & "galaxy", hidden in "flow"
    const drawHulls = () => {
      if (!hullCanvas) return;
      const { width, height } = renderer.getDimensions();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (hullCanvas.width !== targetW || hullCanvas.height !== targetH) {
        hullCanvas.width = targetW;
        hullCanvas.height = targetH;
      }
      const ctx = hullCanvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const mode = viewModeRef.current;
      if (mode === "flow" || hullGroups.length === 0) return;

      const showAll = mode === "islands";
      if (!showAll && !hoveredTsId) return;

      const camRatio = renderer.getCamera().ratio || 1;
      const pad = Math.max(10, Math.min(24, 15 / Math.sqrt(camRatio)));
      ctx.font = "700 11px 'DM Sans', sans-serif";
      ctx.textAlign = "center";

      for (const grp of hullGroups) {
        const isHoveredGrp = hoveredTsId && grp.id === hoveredTsId;
        if (!showAll && !isHoveredGrp) continue;

        const pts = [];
        let minY = Infinity, sumX = 0, visibleCount = 0;
        for (const bid of grp.members) {
          if (!graph.hasNode(bid)) continue;
          const attrs = graph.getNodeAttributes(bid);
          const vp = renderer.graphToViewport({ x: attrs.x, y: attrs.y });
          pts.push([vp.x, vp.y]);
          sumX += vp.x;
          if (vp.y < minY) minY = vp.y;
          if (vp.x >= -60 && vp.x <= width + 60 && vp.y >= -60 && vp.y <= height + 60) visibleCount++;
        }
        if (visibleCount === 0) continue;

        drawRoundedHull(ctx, pts, pad);
        ctx.fillStyle = grp.color;
        ctx.globalAlpha = hoveredId ? (isHoveredGrp ? 0.18 : 0.03) : (grp.confirmed ? 0.11 : 0.06);
        ctx.fill();

        ctx.strokeStyle = grp.color;
        ctx.lineWidth = isHoveredGrp ? 2.2 : (grp.confirmed ? 1.4 : 1.0);
        ctx.globalAlpha = hoveredId ? (isHoveredGrp ? 0.95 : 0.12) : (grp.confirmed ? 0.65 : 0.40);
        if (!grp.confirmed) ctx.setLineDash([4, 4]);
        else ctx.setLineDash([]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isHoveredGrp || (showAll && ((camRatio < 0.85 && grp.confirmed) || camRatio < 0.55))) {
          ctx.globalAlpha = isHoveredGrp ? 1 : 0.88;
          ctx.fillStyle = grp.color;
          ctx.fillText(grp.name.slice(0, 34), sumX / pts.length, minY - pad - 5);
        }
      }
      ctx.globalAlpha = 1;
    };

    renderer.on("afterRender", drawHulls);
    drawHulls();

    if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;

    renderer.on("enterNode", ({ node }) => {
      hoveredId = node;
      hoveredNeighbors = new Set(graph.neighbors(node));
      const attrs = graph.getNodeAttributes(node);
      hoveredTsId = attrs.tsId || null;
      if (hoverLabelRef.current) {
        hoverLabelRef.current.textContent = `${attrs.tsName ? `[${attrs.tsName}] ` : ""}${attrs.label} · ${attrs.degree} · ${attrs.source}`;
      }
      renderer.refresh({ skipIndexation: true });
    });

    renderer.on("leaveNode", () => {
      hoveredId = null;
      hoveredNeighbors = null;
      hoveredTsId = null;
      if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;
      renderer.refresh({ skipIndexation: true });
    });

    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
      sigmaRef.current = null;
      graphRef.current = null;
      renderer.kill();
    };
  }, [graphSig]);

  // Smooth 450ms WebGL morph when switching between Organic Web / Touchstone Islands / Semantic Galaxy!
  useEffect(() => {
    if (viewMode === "flow") return;
    const graph = graphRef.current;
    const renderer = sigmaRef.current;
    if (!graph || !renderer) return;

    const targetMap = viewMode === "islands"
      ? layoutsRef.current.islands
      : viewMode === "galaxy" && semanticCoords
        ? null
        : layoutsRef.current.organic;

    if (viewMode === "galaxy" && !semanticCoords) return; // wait for PCA fetch
    if (viewMode !== "galaxy" && !targetMap) return;

    const starts = new Map();
    const ends = new Map();
    graph.forEachNode((id, attrs) => {
      starts.set(id, [attrs.x, attrs.y]);
      const dest = viewMode === "galaxy"
        ? (semanticCoords[id] || layoutsRef.current.organic?.get(id) || [attrs.x, attrs.y])
        : (targetMap.get(id) || [attrs.x, attrs.y]);
      ends.set(id, dest);
    });

    if (animRef.current) cancelAnimationFrame(animRef.current);
    const t0 = performance.now();
    const duration = 450;

    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3); // cubic ease-out
      graph.forEachNode((id) => {
        const s = starts.get(id);
        const e = ends.get(id);
        if (!s || !e) return;
        graph.setNodeAttribute(id, "x", s[0] + (e[0] - s[0]) * ease);
        graph.setNodeAttribute(id, "y", s[1] + (e[1] - s[1]) * ease);
      });
      renderer.refresh({ skipIndexation: true });
      if (p < 1) {
        animRef.current = requestAnimationFrame(step);
      } else {
        animRef.current = null;
        renderer.refresh();
      }
    };
    animRef.current = requestAnimationFrame(step);

    return () => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };
  }, [viewMode, semanticCoords]);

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
    related: "#888",
  };

  const thStyle = (col) => ({
    padding: "10px 8px",
    textAlign: col === "source" || col === "target" ? "left" : "center",
    color: tableSortCol === col ? "var(--teal)" : "var(--text-muted)",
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
    if (hullCanvasRef.current && viewMode === "islands") {
      ctx.drawImage(hullCanvasRef.current, 0, 0, width, height);
    }
    const canvases = renderer.getCanvases();
    for (const key of ["edges", "nodes", "labels", "hovers"]) {
      if (canvases[key]) ctx.drawImage(canvases[key], 0, 0, width, height);
    }
    const a = document.createElement("a");
    a.download = `topix-graph-${viewMode}.png`;
    a.href = out.toDataURL("image/png");
    a.click();
  };

  return (
    <div>
      {/* View switcher + controls */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setViewMode(m.id)}
              title={m.title}
              className="btn-sm"
              style={{
                padding: "5px 12px",
                fontSize: 11.5,
                fontWeight: 700,
                background: viewMode === m.id ? "var(--teal)" : "var(--bg-elevated)",
                color: viewMode === m.id ? "#000" : "var(--text-secondary)",
                borderColor: viewMode === m.id ? "var(--teal)" : "var(--border-subtle)",
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, flexShrink: 0, flexWrap: "wrap" }}>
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

      {/* Live hover status strip */}
      <div ref={hoverLabelRef} style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        Loading WebGL graph...
      </div>

      <div style={{ position: "relative", width: "100%", height: "560px", background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-lg)", overflow: "hidden" }}>
        <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
        <canvas
          ref={hullCanvasRef}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 2 }}
        />
      </div>

      {/* Confidence slider */}
      {!isFlowMode && (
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
      )}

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
                      <span style={{ color: relColors[row.relationship] || "var(--text-secondary)", fontWeight: 600, fontSize: 11 }}>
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
                    <td colSpan={5} style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
                      No matches above {Math.round(minConfidence * 100)}% confidence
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

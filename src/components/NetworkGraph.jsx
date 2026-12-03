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

function confidenceColor(confidence, minPct, alpha = 1) {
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
  return alpha < 1 ? `rgba(${r},${g},${b},${alpha})` : `rgb(${r},${g},${b})`;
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
  { id: "organic", label: "Organic Web", title: "Pure gravity web of linked bits — strong matches glow brightly, weaker matches appear half-visible; click a node to pin focus" },
  { id: "islands", label: "Touchstone Islands", title: "Non-overlapping touchstone islands positioned by cross-touchstone gravity so tightly related jokes sit next to each other" },
  { id: "flow", label: "Setlist Flow", title: "Touchstone-level graph showing how jokes actually transition back-to-back across your sets" },
];

export function NetworkGraph({ topics, matches, touchstones, onSelectBit }) {
  const containerRef = useRef(null);
  const hullCanvasRef = useRef(null);
  const sigmaRef = useRef(null);
  const graphRef = useRef(null);
  const layoutsRef = useRef({});
  const animRef = useRef(null);
  const hoverLabelRef = useRef(null);
  const clearPinRef = useRef(null);

  const [rawViewMode, setViewMode] = useHashParam("gv", "organic");
  const viewMode = VIEW_MODES.some((m) => m.id === rawViewMode) ? rawViewMode : "organic";
  const [minConfidence, setMinConfidence] = useState(0.75);
  const [showIsolated, setShowIsolated] = useState(false);
  const [colorMode, setColorMode] = useState("touchstone"); // "touchstone" | "source"
  const [tableLimit, setTableLimit] = useState(200);
  const [pinnedFilter, setPinnedFilter] = useState(null); // { id, label, isFlow, bitIds? }

  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  const activeTouchstones = useMemo(() => {
    if (!touchstones) return [];
    const list = Array.isArray(touchstones)
      ? touchstones
      : [...(touchstones.confirmed || []), ...(touchstones.possible || [])];
    return list.filter((ts) => (ts.bitIds?.length || 0) >= 2);
  }, [touchstones]);

  const isFlowMode = viewMode === "flow";
  const graphSig = `${isFlowMode ? "flow" : "bits"}:${topics.length}:${matches.length}:${activeTouchstones.length}:${minConfidence}:${showIsolated}:${colorMode}`;

  useEffect(() => {
    const container = containerRef.current;
    const hullCanvas = hullCanvasRef.current;
    if (!container || topics.length === 0) return;

    if (animRef.current) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }

    const styles = getComputedStyle(document.documentElement);
    const bgSurface = styles.getPropertyValue("--bg-surface").trim() || "#0d0d1a";
    const bgElevated = styles.getPropertyValue("--bg-elevated").trim() || "#1a1a2e";
    const borderStrong = styles.getPropertyValue("--border-strong").trim() || "#2e324a";
    const textPrimary = styles.getPropertyValue("--text-primary").trim() || "#e2e8f0";
    const isLightSkin = document.documentElement.dataset.skin === "paper";
    const labelMidGray = isLightSkin ? "#475569" : "#9ca3af";
    const dimNodeColor = isLightSkin ? "#cbd5e1" : "#242736";
    const dimEdgeColor = isLightSkin ? "#e2e8f0" : "#1b1e2c";
    const weakEdgeColor = isLightSkin ? "#94a3b8" : "#5a6278";
    const mutedEdge = borderStrong;
    const unassignedColor = styles.getPropertyValue("--text-muted").trim() || "#64748b";
    const accentColor = styles.getPropertyValue("--accent").trim() || "#ff6b6b";
    const tealColor = styles.getPropertyValue("--info").trim() || "#38bdf8";
    const backdropShadow = isLightSkin ? "#00000028" : "#000000aa";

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
        .force("link", d3.forceLink(flowLinks).id((d) => d.id).distance((l) => Math.max(45, 100 - l.weight * 10)).strength((l) => Math.min(0.8, 0.18 + l.weight * 0.12)))
        .force("charge", d3.forceManyBody().strength(-110).distanceMax(260))
        .force("x", d3.forceX(0).strength(0.09))
        .force("y", d3.forceY(0).strength(0.09))
        .force("collide", d3.forceCollide().radius((d) => d.size + 10))
        .stop();
      for (let i = 0; i < 85; i++) sim.tick();

      for (const n of flowNodes) {
        graph.addNode(n.id, {
          label: n.label,
          labelColor: labelMidGray,
          backdropColor: bgElevated,
          backdropBorderColor: borderStrong,
          backdropShadowColor: backdropShadow,
          x: n.x,
          y: n.y,
          size: n.size,
          color: n.color,
          degree: n.freq,
          source: `${n.freq} performances (${n.category})`,
        });
      }
      const flowBaseEdge = isLightSkin ? "#94a3b8" : "#64748b";
      for (const l of flowLinks) {
        const sId = typeof l.source === "object" ? l.source.id : l.source;
        const tId = typeof l.target === "object" ? l.target.id : l.target;
        if (graph.hasNode(sId) && graph.hasNode(tId) && !graph.hasEdge(sId, tId)) {
          graph.addEdge(sId, tId, {
            size: Math.min(5, 0.9 + l.weight * 0.75),
            weight: l.weight,
            confidence: Math.min(1, 0.55 + l.weight * 0.12),
            color: l.weight >= 3 ? accentColor : l.weight === 2 ? tealColor : flowBaseEdge,
          });
        }
      }
      layoutsRef.current = {};
      defaultHint = `${flowNodes.length} touchstones · ${flowLinks.length} stage transitions — hover or click any touchstone to pin & see closely related neighbors`;
    } else {
      // ── BIT-LEVEL VIEWS: Organic Web & Force-Positioned Touchstone Islands ──
      const bitToTs = new Map();
      const sortedTs = [...activeTouchstones].sort((a, b) =>
        (a.category === "confirmed" ? 0 : 1) - (b.category === "confirmed" ? 0 : 1) ||
        (b.bitIds?.length || 0) - (a.bitIds?.length || 0)
      );
      for (const ts of sortedTs) {
        for (const bid of ts.bitIds || []) {
          if (!bitToTs.has(bid)) bitToTs.set(bid, ts);
        }
      }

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
        return {
          id: t.id,
          title: t.title || "Untitled",
          source: t.sourceFile || "",
          tsId: ts?.id || null,
          tsName: ts?.name || null,
          degree: deg,
          size: Math.min(14, 3.8 + Math.sqrt(deg) * 2.0),
          color: colorMode === "touchstone"
            ? (ts ? hashColor(ts.id) : unassignedColor)
            : colorBySource(t.sourceFile || ""),
          idx,
        };
      });

      const nodeById = new Map(baseNodes.map((n) => [n.id, n]));
      const seenEdgeKeys = new Set();
      const edgeList = [];
      for (const m of matches) {
        const srcN = nodeById.get(m.sourceId);
        const tgtN = nodeById.get(m.targetId);
        if (!srcN || !tgtN || m.sourceId === m.targetId) continue;
        if ((m.confidence || 0) < minConfidence) continue;
        const ek = m.sourceId < m.targetId ? `${m.sourceId}:${m.targetId}` : `${m.targetId}:${m.sourceId}`;
        if (seenEdgeKeys.has(ek)) continue;
        seenEdgeKeys.add(ek);
        const sameTs = Boolean(srcN.tsId && srcN.tsId === tgtN.tsId);
        edgeList.push({
          source: m.sourceId,
          target: m.targetId,
          sameTs,
          confidence: m.confidence || 0,
          relationship: m.relationship || "same_bit",
          color: confidenceColor(m.confidence || 0, minConfidence),
        });
      }

      // 1) Pure Organic Gravity Layout (strictly driven by actual match links)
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

      // 2) Force-Positioned Touchstone Islands Layout:
      //    Position island centers using cross-touchstone match gravity + collision avoidance
      //    so tightly related touchstones sit right next to each other!
      const primaryByTs = new Map();
      for (const n of baseNodes) {
        if (!n.tsId) continue;
        if (!primaryByTs.has(n.tsId)) primaryByTs.set(n.tsId, []);
        primaryByTs.get(n.tsId).push(n.id);
      }

      const islandMetaNodes = [];
      const islandById = new Map();
      sortedTs.forEach((ts, idx) => {
        const members = primaryByTs.get(ts.id) || [];
        if (members.length === 0) return;
        const islandR = Math.max(18, 12 + 8.5 * Math.sqrt(members.length));
        const r = 82 * Math.sqrt(idx + 1);
        const ang = idx * GOLDEN_ANGLE;
        const node = {
          id: ts.id,
          radius: islandR,
          x: Math.cos(ang) * r,
          y: Math.sin(ang) * r,
        };
        islandMetaNodes.push(node);
        islandById.set(ts.id, node);
      });

      // Aggregate cross-touchstone match counts into island-to-island gravity links
      const crossTsWeights = new Map();
      for (const e of edgeList) {
        const sTs = nodeById.get(e.source)?.tsId;
        const tTs = nodeById.get(e.target)?.tsId;
        if (!sTs || !tTs || sTs === tTs) continue;
        if (!islandById.has(sTs) || !islandById.has(tTs)) continue;
        const k = sTs < tTs ? `${sTs}::${tTs}` : `${tTs}::${sTs}`;
        crossTsWeights.set(k, (crossTsWeights.get(k) || 0) + 1);
      }
      const islandLinks = [];
      for (const [k, count] of crossTsWeights.entries()) {
        const [a, b] = k.split("::");
        const ra = islandById.get(a).radius;
        const rb = islandById.get(b).radius;
        islandLinks.push({
          source: a,
          target: b,
          count,
          dist: ra + rb + Math.max(20, 65 - count * 5),
        });
      }

      const islandSim = d3
        .forceSimulation(islandMetaNodes)
        .force(
          "link",
          d3.forceLink(islandLinks)
            .id((d) => d.id)
            .distance((l) => l.dist)
            .strength((l) => Math.min(0.95, 0.25 + l.count * 0.14))
        )
        .force("charge", d3.forceManyBody().strength(-120).distanceMax(420))
        .force("center", d3.forceCenter(0, 0))
        .force("collide", d3.forceCollide().radius((d) => d.radius + 22).iterations(3))
        .stop();
      for (let i = 0; i < 85; i++) islandSim.tick();

      let maxIslandExtent = 260;
      for (const n of islandMetaNodes) {
        const d = Math.hypot(n.x, n.y) + n.radius;
        if (d > maxIslandExtent) maxIslandExtent = d;
      }
      const outerHaloR = maxIslandExtent + 70;

      const tsLocalCounter = new Map();
      const islandsPos = new Map();
      for (const n of baseNodes) {
        const center = n.tsId ? islandById.get(n.tsId) : null;
        if (center) {
          const localIdx = tsLocalCounter.get(n.tsId) || 0;
          tsLocalCounter.set(n.tsId, localIdx + 1);
          const localR = localIdx === 0 ? 0 : 9 + 7 * Math.sqrt(localIdx);
          const localAng = localIdx * GOLDEN_ANGLE;
          islandsPos.set(n.id, [center.x + Math.cos(localAng) * localR, center.y + Math.sin(localAng) * localR]);
        } else {
          const ang = n.idx * GOLDEN_ANGLE;
          const r = outerHaloR + (n.idx % 5) * 26;
          islandsPos.set(n.id, [Math.cos(ang) * r, Math.sin(ang) * r]);
        }
      }

      layoutsRef.current = { organic: organicPos, islands: islandsPos };
      const initialPos = viewModeRef.current === "islands" ? islandsPos : organicPos;

      for (const n of baseNodes) {
        const pos = initialPos.get(n.id) || [0, 0];
        graph.addNode(n.id, {
          label: n.title,
          labelColor: labelMidGray,
          backdropColor: bgElevated,
          backdropBorderColor: borderStrong,
          backdropShadowColor: backdropShadow,
          x: pos[0],
          y: pos[1],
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
            size: e.sameTs ? Math.max(0.7, e.confidence * 1.5) : Math.max(0.9, e.confidence * 1.8),
            confidence: e.confidence,
            sameTs: e.sameTs,
            color: e.sameTs ? e.color : confidenceColor(e.confidence, minConfidence, 0.72),
          });
        }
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
      defaultHint = `${baseNodes.length} bits · ${edgeList.length} edges — hover to preview, click any node to pin focus (click empty space or Esc to unpin)`;
    }

    graphRef.current = graph;

    // Focus state: sticky click-pinned node takes priority over hover
    let pinnedId = null;
    let hoveredId = null;
    let activeId = null;
    let activeNeighbors = null;
    let strongNeighbors = null;
    let activeTsIds = null; // primary tsId + any connected neighbor tsIds

    const recomputeFocus = () => {
      activeId = pinnedId || hoveredId;
      if (!activeId || !graph.hasNode(activeId)) {
        activeId = null;
        activeNeighbors = null;
        strongNeighbors = null;
        activeTsIds = null;
        if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;
        return;
      }

      const attrs = graph.getNodeAttributes(activeId);
      activeNeighbors = new Set(graph.neighbors(activeId));
      strongNeighbors = new Set();
      activeTsIds = new Set();
      if (attrs.tsId) activeTsIds.add(attrs.tsId);

      // Rank neighbors by edge strength so we highlight strong ones brightly and weak ones half-visible
      graph.forEachEdge(activeId, (edge, eAttrs, src, tgt) => {
        const other = src === activeId ? tgt : src;
        const conf = eAttrs.confidence ?? 0.8;
        if (isFlowMode ? (eAttrs.weight || 1) >= 2 : conf >= 0.85) {
          strongNeighbors.add(other);
        }
        const otherAttrs = graph.getNodeAttributes(other);
        if (otherAttrs.tsId) activeTsIds.add(otherAttrs.tsId);
      });

      // On Organic Web / Islands, if the focused bit belongs to a touchstone, also include
      // weak external neighbors of its sibling touchstone bits (and their touchstones)
      if (!isFlowMode && attrs.tsId) {
        graph.forEachNode((nid, nAttrs) => {
          if (nAttrs.tsId === attrs.tsId) {
            graph.forEachNeighbor(nid, (nb) => {
              activeNeighbors.add(nb);
              const nbTs = graph.getNodeAttributes(nb)?.tsId;
              if (nbTs) activeTsIds.add(nbTs);
            });
          }
        });
      }

      if (hoverLabelRef.current) {
        const pinTag = pinnedId ? "[PINNED — click stage or Esc to clear] " : "";
        hoverLabelRef.current.textContent =
          `${pinTag}${attrs.tsName ? `[${attrs.tsName}] ` : ""}${attrs.label} · ${activeNeighbors.size} connections · ${attrs.source}`;
      }
    };

    const renderer = new Sigma(graph, container, {
      renderEdgeLabels: false,
      labelRenderedSizeThreshold: isFlowMode ? 2 : 9,
      labelDensity: isFlowMode ? 0.35 : 0.08,
      labelGridCellSize: isFlowMode ? 55 : 70,
      defaultEdgeColor: mutedEdge,
      zIndex: true,
      allowInvalidContainer: true,
      nodeReducer: (node, data) => {
        const base = {
          ...data,
          backdropColor: bgElevated,
          backdropBorderColor: borderStrong,
          backdropShadowColor: backdropShadow,
        };
        if (!activeId) return { ...base, labelColor: labelMidGray };
        if (node === activeId) {
          return { ...base, zIndex: 3, highlighted: true, forceLabel: true, labelColor: textPrimary };
        }
        if (pinnedId && node === hoveredId) {
          return { ...base, zIndex: 4, highlighted: true, forceLabel: true, label: data.label, labelColor: textPrimary };
        }
        const isNeighbor = activeNeighbors?.has(node);
        const isStrong = strongNeighbors?.has(node);
        const primaryTs = !isFlowMode ? graph.getNodeAttributes(activeId).tsId : null;
        const isSameTs = Boolean(primaryTs && data.tsId === primaryTs);

        if (isFlowMode) {
          if (isNeighbor) {
            return {
              ...base,
              zIndex: isStrong ? 3 : 2,
              forceLabel: true,
              size: isStrong ? data.size * 1.15 : data.size,
              color: isStrong ? data.color : weakEdgeColor,
              labelColor: isStrong ? textPrimary : labelMidGray,
            };
          }
          return { ...base, color: dimNodeColor, label: "", zIndex: 0 };
        }

        // Bit-level views: ALL sibling bits in the focused touchstone light up brightly!
        if (isSameTs) {
          return { ...base, zIndex: 3, highlighted: true, forceLabel: isStrong || data.degree >= 3, labelColor: textPrimary };
        }
        if (isStrong) {
          return { ...base, zIndex: 2, forceLabel: true, labelColor: textPrimary };
        }
        if (isNeighbor) {
          return { ...base, zIndex: 1, color: weakEdgeColor, label: data.label, labelColor: labelMidGray };
        }
        return { ...base, color: dimNodeColor, label: "", zIndex: 0 };
      },
      edgeReducer: (edge, data) => {
        if (!activeId) return data;
        const [u, v] = graph.extremities(edge);
        const touchesActive = u === activeId || v === activeId;

        if (isFlowMode) {
          if (touchesActive) {
            const w = data.weight || 1;
            if (w >= 3) {
              return { ...data, color: accentColor, size: Math.min(4.8, 2.4 + w * 0.5), zIndex: 3 };
            }
            if (w === 2) {
              return { ...data, color: tealColor, size: 2.2, zIndex: 2 };
            }
            return { ...data, color: weakEdgeColor, size: 1.2, zIndex: 1 };
          }
          // Non-related links: solid dark gray (never colored)
          return { ...data, color: dimEdgeColor, size: 0.4, zIndex: 0 };
        }

        const primaryTs = graph.getNodeAttributes(activeId).tsId;
        const uTs = graph.getNodeAttributes(u).tsId;
        const vTs = graph.getNodeAttributes(v).tsId;
        const bothInPrimaryTs = Boolean(primaryTs && uTs === primaryTs && vTs === primaryTs);
        const touchesPrimaryTs = Boolean(primaryTs && (uTs === primaryTs || vTs === primaryTs));

        if (touchesActive || bothInPrimaryTs) {
          const conf = data.confidence ?? 0.8;
          if (conf >= 0.85 || bothInPrimaryTs) {
            return {
              ...data,
              color: bothInPrimaryTs ? data.color : tealColor,
              size: Math.max(2.0, (data.size || 1) * 1.7),
              zIndex: 3,
            };
          }
          return { ...data, color: weakEdgeColor, size: 1.0, zIndex: 1 };
        }
        if (touchesPrimaryTs) {
          // Weak external connections from sibling bits in the focused touchstone: mid-dark gray
          return { ...data, color: weakEdgeColor, size: 0.85, zIndex: 1 };
        }
        // All non-related links: subtle dark gray (never colored)
        return { ...data, color: dimEdgeColor, size: 0.35, zIndex: 0 };
      },
    });
    sigmaRef.current = renderer;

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
      if (!showAll && !activeTsIds) return;

      const camRatio = renderer.getCamera().ratio || 1;
      const pad = Math.max(10, Math.min(24, 15 / Math.sqrt(camRatio)));
      ctx.font = "700 11px 'DM Sans', sans-serif";
      ctx.textAlign = "center";

      const primaryActiveTs = activeId && graph.hasNode(activeId) ? graph.getNodeAttributes(activeId).tsId : null;
      // Progressive zoom-based label threshold for Touchstone Islands (largest touchstones first when zoomed out)
      const minMembersForLabel =
        camRatio >= 1.15 ? 14 :
        camRatio >= 0.85 ? 9 :
        camRatio >= 0.58 ? 5 :
        camRatio >= 0.38 ? 3 : 2;
      const placedLabelBoxes = [];

      // hullGroups is already sorted largest-confirmed-first so big touchstones get label priority
      for (const grp of hullGroups) {
        const isPrimaryFocus = primaryActiveTs && grp.id === primaryActiveTs;
        const isLinkedFocus = activeTsIds && activeTsIds.has(grp.id);
        if (!showAll && !isPrimaryFocus) continue;

        const pts = [];
        let visibleCount = 0;
        for (const bid of grp.members) {
          if (!graph.hasNode(bid)) continue;
          const attrs = graph.getNodeAttributes(bid);
          const vp = renderer.graphToViewport({ x: attrs.x, y: attrs.y });
          pts.push([vp.x, vp.y]);
          if (vp.x >= -60 && vp.x <= width + 60 && vp.y >= -60 && vp.y <= height + 60) visibleCount++;
        }
        if (visibleCount === 0) continue;

        // In Organic Web, prevent unlinked/distant member bits from stretching a giant empty hull:
        // keep the main boundary around the spatial core and tether distant outliers with dashed lines + halo rings
        let corePts = pts;
        let outlierPts = [];
        if (mode === "organic" && pts.length >= 3) {
          const xs = pts.map((p) => p[0]).sort((a, b) => a - b);
          const ys = pts.map((p) => p[1]).sort((a, b) => a - b);
          const medX = xs[Math.floor(xs.length / 2)];
          const medY = ys[Math.floor(ys.length / 2)];
          const dists = pts.map((p) => Math.hypot(p[0] - medX, p[1] - medY));
          const sortedD = [...dists].sort((a, b) => a - b);
          const medD = sortedD[Math.floor(sortedD.length / 2)] || 40;
          const cutoff = Math.max(110, medD * 2.2);
          corePts = [];
          for (let i = 0; i < pts.length; i++) {
            if (dists[i] <= cutoff) corePts.push(pts[i]);
            else outlierPts.push(pts[i]);
          }
          if (corePts.length === 0) {
            corePts = pts;
            outlierPts = [];
          }
        }

        const sumX = corePts.reduce((acc, p) => acc + p[0], 0);
        const sumY = corePts.reduce((acc, p) => acc + p[1], 0);
        const cx = sumX / corePts.length;
        const cy = sumY / corePts.length;
        const minY = Math.min(...corePts.map((p) => p[1]));
        const maxY = Math.max(...corePts.map((p) => p[1]));

        drawRoundedHull(ctx, corePts, pad);
        ctx.fillStyle = grp.color;
        ctx.globalAlpha = activeId
          ? (isPrimaryFocus ? 0.20 : isLinkedFocus ? 0.13 : 0.03)
          : (grp.confirmed ? 0.11 : 0.06);
        ctx.fill();

        ctx.strokeStyle = grp.color;
        ctx.lineWidth = isPrimaryFocus ? 2.4 : isLinkedFocus ? 1.8 : (grp.confirmed ? 1.3 : 1.0);
        ctx.globalAlpha = activeId
          ? (isPrimaryFocus ? 0.98 : isLinkedFocus ? 0.85 : 0.10)
          : (grp.confirmed ? 0.65 : 0.38);
        if (!grp.confirmed) ctx.setLineDash([4, 4]);
        else ctx.setLineDash([]);
        ctx.stroke();

        // Draw faint dashed tethers + halo rings for any distant outlier bits in the same touchstone
        if (outlierPts.length > 0) {
          ctx.setLineDash([4, 5]);
          ctx.lineWidth = 1.2;
          ctx.globalAlpha = 0.55;
          for (const [ox, oy] of outlierPts) {
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(ox, oy);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(ox, oy, Math.max(9, pad * 0.65), 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);

        // When a node is hovered/pinned in Touchstone Islands, fade out all non-connected touchstone titles
        const wantsLabel = activeId
          ? (isPrimaryFocus || isLinkedFocus)
          : (showAll && grp.members.length >= minMembersForLabel);

        if (wantsLabel) {
          const label = grp.name.slice(0, 32);
          const halfW = (ctx.measureText(label).width / 2) + 6;
          const overlaps = (y) => {
            const box = { x1: cx - halfW, x2: cx + halfW, y1: y - 13, y2: y + 3 };
            return placedLabelBoxes.some(
              (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
            );
          };

          let ly = minY - pad - 5;
          let shouldDraw = true;

          if (activeId) {
            // In focus mode, ALWAYS show both the primary and every linked touchstone's title;
            // if two adjacent islands collide, nudge the second label below its hull or up/down
            if (!isPrimaryFocus && overlaps(ly)) {
              const candidates = [
                maxY + pad + 13,
                ly - 15,
                maxY + pad + 28,
                ly - 30,
              ];
              const freeY = candidates.find((y) => !overlaps(y));
              if (freeY !== undefined) ly = freeY;
            }
          } else if (overlaps(ly)) {
            shouldDraw = false;
          }

          if (shouldDraw) {
            placedLabelBoxes.push({ x1: cx - halfW, x2: cx + halfW, y1: ly - 13, y2: ly + 3 });
            if (activeId) {
              ctx.globalAlpha = 0.86;
              ctx.fillStyle = bgElevated;
              ctx.fillRect(cx - halfW + 2, ly - 11, (halfW - 2) * 2, 14);
            }
            ctx.globalAlpha = isPrimaryFocus ? 1 : isLinkedFocus ? 0.96 : 0.90;
            ctx.fillStyle = grp.color;
            ctx.fillText(label, cx, ly);
          }
        }
      }
      ctx.globalAlpha = 1;
    };

    renderer.on("afterRender", drawHulls);
    drawHulls();
    if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;

    renderer.on("enterNode", ({ node }) => {
      hoveredId = node;
      if (!pinnedId) {
        recomputeFocus();
      } else if (hoverLabelRef.current && graph.hasNode(node)) {
        const ha = graph.getNodeAttributes(node);
        hoverLabelRef.current.textContent =
          `[HOVER] ${ha.tsName ? `[${ha.tsName}] ` : ""}${ha.label} · ${ha.source}`;
      }
      renderer.refresh({ skipIndexation: true });
    });

    renderer.on("leaveNode", () => {
      hoveredId = null;
      if (!pinnedId) {
        recomputeFocus();
      } else {
        recomputeFocus();
      }
      renderer.refresh({ skipIndexation: true });
    });

    const syncPinnedState = () => {
      if (!pinnedId || !graph.hasNode(pinnedId)) {
        setPinnedFilter(null);
        return;
      }
      const a = graph.getNodeAttributes(pinnedId);
      if (isFlowMode) {
        const ts = activeTouchstones.find((t) => t.id === pinnedId);
        setPinnedFilter({ id: pinnedId, label: a.label, isFlow: true, bitIds: new Set(ts?.bitIds || []) });
      } else {
        setPinnedFilter({ id: pinnedId, label: a.label, isFlow: false });
      }
    };

    clearPinRef.current = () => {
      pinnedId = null;
      recomputeFocus();
      syncPinnedState();
      renderer.refresh({ skipIndexation: true });
    };

    renderer.on("clickNode", ({ node }) => {
      pinnedId = pinnedId === node ? null : node;
      recomputeFocus();
      syncPinnedState();
      renderer.refresh({ skipIndexation: true });
    });

    renderer.on("clickStage", () => {
      if (pinnedId) {
        pinnedId = null;
        recomputeFocus();
        syncPinnedState();
        renderer.refresh({ skipIndexation: true });
      }
    });

    const onKeyDown = (e) => {
      if (e.key === "Escape" && pinnedId) {
        pinnedId = null;
        recomputeFocus();
        syncPinnedState();
        renderer.refresh({ skipIndexation: true });
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearPinRef.current = null;
      if (animRef.current) cancelAnimationFrame(animRef.current);
      sigmaRef.current = null;
      graphRef.current = null;
      renderer.kill();
    };
  }, [graphSig]);

  // Smooth 450ms WebGL morph when switching between Organic Web <-> Touchstone Islands
  useEffect(() => {
    if (viewMode === "flow") return;
    const graph = graphRef.current;
    const renderer = sigmaRef.current;
    if (!graph || !renderer) return;

    const targetMap = viewMode === "islands" ? layoutsRef.current.islands : layoutsRef.current.organic;
    if (!targetMap) return;

    const starts = new Map();
    const ends = new Map();
    graph.forEachNode((id, attrs) => {
      starts.set(id, [attrs.x, attrs.y]);
      ends.set(id, targetMap.get(id) || [attrs.x, attrs.y]);
    });

    if (animRef.current) cancelAnimationFrame(animRef.current);
    const t0 = performance.now();
    const duration = 450;

    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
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
  }, [viewMode]);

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
          sourceId: m.sourceId,
          targetId: m.targetId,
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
      .filter((r) => (pinnedFilter?.isFlow ? true : r.confidence >= minConfidence));

    if (pinnedFilter) {
      if (pinnedFilter.isFlow && pinnedFilter.bitIds) {
        rows = rows.filter((r) => pinnedFilter.bitIds.has(r.sourceId) || pinnedFilter.bitIds.has(r.targetId));
      } else {
        rows = rows.filter((r) => r.sourceId === pinnedFilter.id || r.targetId === pinnedFilter.id);
      }
    }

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
  }, [matches, topicMap, tableSortCol, tableSortDir, filterRel, minConfidence, pinnedFilter]);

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
    color: tableSortCol === col ? "var(--info)" : "var(--text-muted)",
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

  const pinnedTouchstoneBits = useMemo(() => {
    if (!pinnedFilter?.isFlow || !pinnedFilter.bitIds) return [];
    const list = [];
    for (const bid of pinnedFilter.bitIds) {
      const b = topicMap.get(bid);
      if (b) list.push(b);
    }
    return list;
  }, [pinnedFilter, topicMap]);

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
                background: viewMode === m.id ? "var(--info-soft)" : "var(--bg-elevated)",
                color: viewMode === m.id ? "var(--info)" : "var(--text-secondary)",
                border: viewMode === m.id ? "1px solid var(--info)" : "1px solid var(--border-subtle)",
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
              background: "var(--info-soft)", color: "var(--info)",
              border: "1px solid var(--info-border)", fontWeight: 600,
            }}
          >
            Download PNG
          </button>
        </div>
      </div>

      {/* Live hover / pinned status strip */}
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
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)" }}>
                Matches ({tableRows.length}{filterRel !== "all" || pinnedFilter ? ` of ${matches.length}` : ""})
              </span>
              {pinnedFilter && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 6, background: "var(--info-soft)", border: "1px solid var(--info-border)", fontSize: 11, color: "var(--info)", fontWeight: 600 }}>
                  <span>Focused: {pinnedFilter.label}</span>
                  <button
                    onClick={() => clearPinRef.current?.()}
                    style={{ background: "none", border: "none", color: "var(--info)", cursor: "pointer", padding: 0, fontWeight: 700, fontSize: 11 }}
                    title="Clear node filter"
                  >
                    ✕
                  </button>
                </span>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                onClick={() => setFilterRel("all")}
                style={{
                  padding: "4px 10px",
                  background: filterRel === "all" ? "var(--info-soft)" : "var(--bg-elevated)",
                  color: filterRel === "all" ? "var(--info)" : "var(--text-secondary)",
                  border: filterRel === "all" ? "1px solid var(--info)" : "1px solid var(--border-subtle)",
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

          {pinnedTouchstoneBits.length > 0 && (
            <div style={{ marginBottom: 10, padding: "8px 10px", background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-md)" }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>
                Touchstone siblings ({pinnedTouchstoneBits.length} bits — click any to inspect/edit)
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {pinnedTouchstoneBits.map((b) => (
                  <button
                    key={b.id}
                    onClick={() => onSelectBit && onSelectBit(b)}
                    style={{
                      padding: "4px 9px",
                      fontSize: 11,
                      background: "var(--bg-elevated)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-strong)",
                      borderRadius: 6,
                      cursor: onSelectBit ? "pointer" : "default",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                    title={`${b.title} (${b.sourceFile || "unknown"}) — click to open details`}
                  >
                    <span style={{ fontWeight: 600 }}>{b.title}</span>
                    {b.sourceFile && <span style={{ fontSize: 10, color: "var(--text-muted)" }}>{b.sourceFile}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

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
                      <div
                        onClick={() => { const b = topicMap.get(row.sourceId); if (b && onSelectBit) onSelectBit(b); }}
                        style={{ fontWeight: 600, cursor: onSelectBit ? "pointer" : "default", color: onSelectBit ? "var(--text-primary)" : undefined }}
                        title={onSelectBit ? "Click to open bit details & edit" : undefined}
                      >
                        {row.sourceTitle}
                      </div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{row.sourceFile}</div>
                    </td>
                    <td style={{ padding: "8px 10px", color: "var(--text-primary)" }}>
                      <div
                        onClick={() => { const b = topicMap.get(row.targetId); if (b && onSelectBit) onSelectBit(b); }}
                        style={{ fontWeight: 600, cursor: onSelectBit ? "pointer" : "default", color: onSelectBit ? "var(--text-primary)" : undefined }}
                        title={onSelectBit ? "Click to open bit details & edit" : undefined}
                      >
                        {row.targetTitle}
                      </div>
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

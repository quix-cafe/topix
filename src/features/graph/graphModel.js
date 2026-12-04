/**
 * Pure graph construction for the three views. Builds the graphology graph,
 * runs the d3-force layouts (organic web, touchstone islands, setlist flow), and
 * returns hull groups + precomputed positions so the renderer can morph between views.
 */
import * as d3 from "d3";
import Graph from "graphology";
import { GOLDEN_ANGLE, confidenceColor, hashColor } from "./colors";

/**
 * @returns {{ graph: Graph, hullGroups: Array, defaultHint: string, layouts: {organic?: Map, islands?: Map} }}
 */
export function buildGraphModel({ isFlowMode, topics, matches, activeTouchstones, minConfidence, showIsolated, colorMode, theme, initialView }) {
  const { bgSurface, bgElevated, borderStrong, textPrimary, isLightSkin, labelMidGray, dimNodeColor, dimEdgeColor, weakEdgeColor, mutedEdge, unassignedColor, accentColor, tealColor, backdropShadow } = theme;
  const graph = new Graph({ multi: false, type: "undirected" });
  let hullGroups = [];
  let layouts = {};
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
    layouts = {};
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

    layouts = { organic: organicPos, islands: islandsPos };
    const initialPos = initialView === "islands" ? islandsPos : organicPos;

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

  return { graph, hullGroups, defaultHint, layouts };
}

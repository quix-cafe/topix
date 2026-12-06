import { useRef, useEffect, useState, useMemo } from "react";
import { useHashParam } from "../../shared/useHashParam";
import Sigma from "sigma";
import { drawRoundedHull } from "./hullGeometry";
import { readGraphTheme } from "./graphTheme";
import { buildGraphModel } from "./graphModel";
import { exportGraphPng } from "./exportPng";
import { VIEW_MODES } from "./viewModes";



export function useNetworkGraph({ topics, matches, touchstones, onSelectBit }) {
  const containerRef = useRef(null);
  const hullCanvasRef = useRef(null);
  const sigmaRef = useRef(null);
  const graphRef = useRef(null);
  const layoutsRef = useRef({});
  const animRef = useRef(null);
  const hoverLabelRef = useRef(null);
  const clearPinRef = useRef(null);
  const posterRef = useRef(null); // { drawHullsOn } for the current renderer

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

    const theme = readGraphTheme();
    const { bgSurface, bgElevated, borderStrong, textPrimary, isLightSkin, labelMidGray, dimNodeColor, dimEdgeColor, weakEdgeColor, mutedEdge, unassignedColor, accentColor, tealColor, backdropShadow } = theme;

    const { graph, hullGroups, defaultHint, layouts } = buildGraphModel({
      isFlowMode, topics, matches, activeTouchstones, minConfidence, showIsolated, colorMode, theme,
      initialView: viewModeRef.current,
    });
    layoutsRef.current = layouts;

    graphRef.current = graph;

    // Focus state: sticky click-pinned node takes priority over hover
    let pinnedId = null;
    let hoveredId = null;
    let activeId = null;
    let activeNeighbors = null;
    let strongNeighbors = null;
    let activeTsIds = null; // primary tsId + any connected neighbor tsIds
    let hoveredIsland = null; // Islands view: the island under the pointer (when not on a node)
    let overNode = false;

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

      if (hoverLabelRef.current && hoveredIsland && !pinnedId) {
        const outside = [...activeTsIds].filter((t) => t !== hoveredIsland.id).length;
        hoverLabelRef.current.textContent =
          `[ISLAND] ${hoveredIsland.name} · ${hoveredIsland.members.length} bits · connected to ${outside} other touchstone${outside === 1 ? "" : "s"}`;
      } else if (hoverLabelRef.current) {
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

    // Draw touchstone hulls + island titles for any renderer/canvas pair (the live view,
    // or the offscreen poster renderer at print resolution).
    const drawHullsOn = (r, canvas, pixelRatio) => {
      if (!canvas) return;
      const { width, height } = r.getDimensions();
      const dpr = pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const mode = viewModeRef.current;
      if (mode === "flow" || hullGroups.length === 0) return;

      const showAll = mode === "islands";
      if (!showAll && !activeTsIds) return;

      const camRatio = r.getCamera().ratio || 1;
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
          const vp = r.graphToViewport({ x: attrs.x, y: attrs.y });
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
    const drawHulls = () => drawHullsOn(renderer, hullCanvas);
    posterRef.current = { drawHullsOn };

    renderer.on("afterRender", drawHulls);
    drawHulls();
    if (hoverLabelRef.current) hoverLabelRef.current.textContent = defaultHint;

    renderer.on("enterNode", ({ node }) => {
      overNode = true;
      hoveredIsland = null;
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
      overNode = false;
      hoveredId = null;
      if (!pinnedId) {
        recomputeFocus();
      } else {
        recomputeFocus();
      }
      renderer.refresh({ skipIndexation: true });
    });

    // Touchstone Islands: hovering anywhere inside an island's boundary (not just on a node)
    // focuses the island — its bits and all their connections light up, as for a node hover.
    let moveFrame = 0;
    const islandAt = (x, y) => {
      let best = null;
      let bestRatio = Infinity;
      for (const g of hullGroups) {
        const pts = [];
        for (const m of g.members) {
          if (!graph.hasNode(m)) continue;
          const a = graph.getNodeAttributes(m);
          pts.push(renderer.graphToViewport({ x: a.x, y: a.y }));
        }
        if (pts.length < 2) continue;
        const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length;
        const cy = pts.reduce((t, p) => t + p.y, 0) / pts.length;
        const r = Math.max(...pts.map((p) => Math.hypot(p.x - cx, p.y - cy))) + 22; // the hull's padding
        const ratio = Math.hypot(x - cx, y - cy) / r;
        if (ratio <= 1 && ratio < bestRatio) { best = g; bestRatio = ratio; }
      }
      return best;
    };
    const representative = (g) => {
      let rep = null;
      let deg = -1;
      for (const m of g.members) {
        if (graph.hasNode(m) && graph.degree(m) > deg) { rep = m; deg = graph.degree(m); }
      }
      return rep;
    };
    renderer.on("moveBody", ({ event }) => {
      if (viewModeRef.current !== "islands" || overNode || pinnedId) return;
      cancelAnimationFrame(moveFrame);
      const { x, y } = event;
      moveFrame = requestAnimationFrame(() => {
        const g = islandAt(x, y);
        if ((g?.id || null) === (hoveredIsland?.id || null)) return;
        hoveredIsland = g;
        hoveredId = g ? representative(g) : null;
        recomputeFocus();
        renderer.refresh({ skipIndexation: true });
      });
    });
    renderer.on("leaveStage", () => {
      if (!hoveredIsland || pinnedId) return;
      hoveredIsland = null;
      hoveredId = null;
      recomputeFocus();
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
      posterRef.current = null;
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

  const [exporting, setExporting] = useState(false);
  const downloadPng = async () => {
    if (exporting || !sigmaRef.current) return;
    setExporting(true);
    try {
      await exportGraphPng({
        renderer: sigmaRef.current,
        graph: graphRef.current,
        drawHullsOn: posterRef.current?.drawHullsOn,
        filename: `topix-graph-${viewMode}.png`,
      });
    } catch (err) {
      console.error("[Graph] PNG export failed:", err);
      window.alert(`PNG export failed: ${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  return {
    clearPinRef,
    exporting,
    colorMode,
    containerRef,
    downloadPng,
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
  };
}


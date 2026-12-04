/**
 * Poster-resolution PNG export of the *whole* graph, independent of the on-screen
 * viewport (zoom/pan/window size).
 *
 * How: build a second, offscreen Sigma renderer on the same graphology graph with the
 * live renderer's settings (so node/edge reducers — colours, focus/pin state, labels —
 * look exactly as on screen), sized to the graph's own aspect ratio, with the camera
 * reset so every node fits. Sigma sizes its canvases and label atlas from
 * window.devicePixelRatio, so we temporarily report a large ratio while it is built and
 * rendered; that renders every element at print resolution instead of upscaling pixels.
 *
 * Sigma v4 draws into one WebGL "stage" canvas with preserveDrawingBuffer: false, so it
 * is composited in the same task as the synchronous refresh().
 */

/**
 * Requested long edge of the exported image, in device pixels (≈ 40" at 300 dpi). Browsers
 * cap a WebGL drawing buffer (Chrome ≈ 33 MP, i.e. ~5700 px square), so the actual export
 * is the largest size the browser will render in one pass, up to this target.
 */
const TARGET_LONG_EDGE_PX = 12000;
/** CSS layout size of the offscreen view; keeps label/node proportions close to the screen. */
const LAYOUT_LONG_EDGE_CSS = 1600;
const MARGIN_FRACTION = 0.04;

function maxCanvasEdge(gl) {
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  return Math.min(
    gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
    gl.getParameter(gl.MAX_TEXTURE_SIZE),
    viewport ? Math.min(viewport[0], viewport[1]) : Infinity,
    32767, // 2D canvas hard limit per side
  );
}

/**
 * Temporarily make Sigma (and anything else) see `ratio` as the device pixel ratio while
 * `fn` (sync or async) runs. The live renderer caches its own ratio, so it is unaffected.
 */
async function withPixelRatio(ratio, fn) {
  const own = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => ratio });
  try {
    return await fn();
  } finally {
    if (own) Object.defineProperty(window, "devicePixelRatio", own);
    else delete window.devicePixelRatio;
  }
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

/** Cheap "how much is drawn" signal: summed alpha of a 96px thumbnail of the stage. */
function inkLevel(stage, probe) {
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, probe.width, probe.height);
  ctx.drawImage(stage, 0, 0, probe.width, probe.height);
  const px = ctx.getImageData(0, 0, probe.width, probe.height).data;
  let sum = 0;
  for (let i = 3; i < px.length; i += 4) sum += px[i];
  return sum;
}

function graphAspect(graph) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  graph.forEachNode((_, a) => {
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
  });
  const w = maxX - minX, h = maxY - minY;
  if (!(w > 0) || !(h > 0)) return 1;
  return Math.min(4, Math.max(0.25, w / h));
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = filename;
  a.href = url;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * @param {object} p
 * @param {import("sigma").default} p.renderer  live renderer (settings + reducers are reused)
 * @param {import("graphology").default} p.graph
 * @param {(r, canvas, pixelRatio) => void} [p.drawHullsOn]  hull/title painter
 * @param {string} p.filename
 * @param {number} [p.longEdgePx]
 */
export async function exportGraphPng({ renderer, graph, drawHullsOn, filename, longEdgePx = TARGET_LONG_EDGE_PX }) {
  if (!renderer || !graph) return;
  const Sigma = renderer.constructor;

  // Offscreen layout box with the graph's aspect ratio
  const aspect = graphAspect(graph);
  const cssW = Math.round(aspect >= 1 ? LAYOUT_LONG_EDGE_CSS : LAYOUT_LONG_EDGE_CSS * aspect);
  const cssH = Math.round(aspect >= 1 ? LAYOUT_LONG_EDGE_CSS / aspect : LAYOUT_LONG_EDGE_CSS);
  let ratio = Math.min(longEdgePx, maxCanvasEdge(renderer.getWebGLContext())) / Math.max(cssW, cssH);

  const host = document.createElement("div");
  Object.assign(host.style, { position: "fixed", left: "-100000px", top: "0", width: `${cssW}px`, height: `${cssH}px`, pointerEvents: "none" });
  const sigmaBox = document.createElement("div");
  Object.assign(sigmaBox.style, { position: "absolute", inset: "0" });
  host.appendChild(sigmaBox);
  document.body.appendChild(host);

  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-surface").trim() || "#0d0d1a";
  let poster = null;
  try {
    let stage = null;
    // Build the renderer; if the browser silently shrank the drawing buffer below the
    // canvas size, nothing lands where Sigma draws — retry at the largest ratio that fits.
    for (let attempt = 0; attempt < 5; attempt++) {
      await withPixelRatio(ratio, () => {
        poster = new Sigma(graph, sigmaBox, {
          ...renderer.getSettings(),
          // Reducers are constructor options, not settings: pass them so colours,
          // label colours/backdrops and focus state match the screen.
          nodeReducer: renderer.nodeReducer,
          edgeReducer: renderer.edgeReducer,
          allowInvalidContainer: true,
        });
      });
      const gl = poster.getWebGLContext();
      stage = gl.canvas;
      const fit = Math.min(gl.drawingBufferWidth / stage.width, gl.drawingBufferHeight / stage.height);
      if (fit >= 0.999) break;
      poster.kill();
      poster = null;
      ratio = Math.max(1, ratio * fit * 0.97);
    }
    if (!poster) throw new Error("Could not allocate a WebGL canvas for the export");

    const blob = await withPixelRatio(ratio, async () => {
      poster.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1 + MARGIN_FRACTION, angle: 0 });

      // A fresh renderer finishes its GPU/label setup over a few frames. Re-render each
      // frame until the drawing stops changing, then composite in that same task
      // (the WebGL buffer is only readable right after a render).
      const probe = Object.assign(document.createElement("canvas"), { width: 96, height: 96 });
      let last = -1, stable = 0;
      for (let frame = 0; frame < 60 && stable < 2; frame++) {
        await nextFrame();
        poster.refresh();
        const ink = inkLevel(stage, probe);
        stable = ink > 0 && ink === last ? stable + 1 : 0;
        last = ink;
      }
      if (last <= 0) throw new Error("The graph renderer produced an empty image");
      poster.refresh();

      const out = document.createElement("canvas");
      out.width = stage.width;
      out.height = stage.height;
      const ctx = out.getContext("2d");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, out.width, out.height);
      for (const c of sigmaBox.querySelectorAll("canvas")) {
        if (c.width && c.height) ctx.drawImage(c, 0, 0, out.width, out.height);
      }
      if (drawHullsOn) {
        const hulls = document.createElement("canvas");
        drawHullsOn(poster, hulls, ratio);
        if (hulls.width && hulls.height) ctx.drawImage(hulls, 0, 0, out.width, out.height);
      }
      return new Promise((resolve, reject) =>
        out.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas too large to encode"))), "image/png"));
    });
    downloadBlob(blob, filename);
    return { width: Math.round(cssW * ratio), height: Math.round(cssH * ratio) };
  } finally {
    poster?.kill();
    host.remove();
  }
}

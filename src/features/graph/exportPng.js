/**
 * Save the current graph view as a PNG.
 *
 * Sigma v4 draws everything into a single WebGL "stage" canvas created with
 * preserveDrawingBuffer: false, so its pixels are only readable in the same task as a
 * render. refresh() renders synchronously (and fires afterRender → hull redraw), so we
 * composite immediately after it.
 */
export function exportGraphPng({ renderer, container, hullCanvas, filename }) {
  if (!renderer) return;
  renderer.refresh();
  const stage = renderer.getWebGLContext().canvas;
  const { width, height } = stage;
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-surface").trim() || "#0d0d1a";
  ctx.fillRect(0, 0, width, height);
  // Every canvas Sigma mounted (stage + any 2D overlay layers), in DOM order
  const layers = container ? [...container.querySelectorAll("canvas")] : [stage];
  for (const c of layers) {
    if (c.width && c.height) ctx.drawImage(c, 0, 0, width, height);
  }
  // Touchstone hulls / island titles sit above the graph
  if (hullCanvas?.width && hullCanvas?.height) ctx.drawImage(hullCanvas, 0, 0, width, height);
  out.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.download = filename;
    a.href = url;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

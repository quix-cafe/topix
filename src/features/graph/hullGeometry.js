/** Canvas geometry for touchstone hull outlines. */
import * as d3 from "d3";

export function drawRoundedHull(ctx, pts, pad = 15) {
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

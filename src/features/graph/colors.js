/** Node/edge/hull colour helpers shared by the graph views. */

// Confidence-based color stops — fixed palette from 50% to 100%
export const COLOR_STOPS = [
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

export const TS_HULL_PALETTE = [
  "#ff6b6b", "#4ecdc4", "#51cf66", "#ffa94d", "#74c0fc", "#da77f2",
  "#ffd43b", "#f783ac", "#63e6be", "#a9e34b", "#ff8787", "#91a7ff",
  "#e599f7", "#38d9a9", "#ffc078", "#66d9e8",
];

export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function hashColor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return TS_HULL_PALETTE[Math.abs(h) % TS_HULL_PALETTE.length];
}

export function confidenceColor(confidence, minPct, alpha = 1) {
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

/** Match relationship → accent colour (table chips and filter buttons). */
export const RELATIONSHIP_COLORS = {
  same_bit: "#ff6b6b",
  evolved: "#ffa94d",
  callback: "#74c0fc",
  related: "#888",
};

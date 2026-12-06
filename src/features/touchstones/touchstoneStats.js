// Per-touchstone numbers shared by the list rows, the detail header and the overview.

export const WORDS_PER_MINUTE = 150;
export const FIT_ORDER = ["sainted", "blessed", "purgatory", "damned"];
export const RELATIONSHIP_LABELS = { same_bit: "same", evolved: "evolved", related: "related", callback: "callback", "tag-on": "tag-on" };

const words = (text) => (text ? text.trim().split(/\s+/).length : 0);

/** An instance's fit grade (older data has only a score). */
export function fitStatus(inst) {
  return inst.communionStatus || (typeof inst.communionScore === "number" ? (inst.communionScore >= 70 ? "blessed" : "damned") : "purgatory");
}

export function instancePct(inst) {
  return Math.round(inst.matchPercentage || (inst.confidence || 0) * 100);
}

/** Estimated running time: the ideal text if there is one, else the average performance. */
export function durationSecs(ts, bitById) {
  if (ts.idealText) return (words(ts.idealText) / WORDS_PER_MINUTE) * 60;
  const ds = (ts.instances || []).map((i) => words(bitById.get(i.bitId)?.fullText)).filter((w) => w > 0);
  return ds.length ? (ds.reduce((a, b) => a + b, 0) / ds.length / WORDS_PER_MINUTE) * 60 : 0;
}

export function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return mins > 0 ? `~${mins}:${String(secs).padStart(2, "0")}` : `~${secs}s`;
}

export function summarize(ts, bitById, noteCount = 0) {
  const instances = ts.instances || [];
  const avgPct = instances.length >= 2
    ? Math.round(instances.reduce((s, i) => s + (i.confidence || 0), 0) / instances.length * 100)
    : ts.matchInfo?.avgMatchPercentage || 0;
  const fit = { sainted: 0, blessed: 0, purgatory: 0, damned: 0 };
  const rel = {};
  for (const i of instances) {
    fit[fitStatus(i)] = (fit[fitStatus(i)] || 0) + 1;
    if (i.relationship) rel[i.relationship] = (rel[i.relationship] || 0) + 1;
  }
  const shows = new Set(instances.map((i) => bitById.get(i.bitId)?.sourceFile || i.sourceFile)).size;
  return {
    avgPct,
    performances: instances.length,
    shows,
    duration: durationSecs(ts, bitById),
    fit,
    rel,
    noteCount,
    flowCount: (ts.relatedTouchstoneIds || []).length,
    anchored: (ts.coreBitIds || []).length > 0 || fit.sainted > 0,
  };
}

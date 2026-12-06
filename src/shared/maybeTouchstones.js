/**
 * "Maybe" touchstones for a bit: touchstones (confirmed / possible) that contain bits this bit
 * matches, but not this bit itself. → [{...touchstone, matchPct}] strongest first.
 * Shared by the Bits tab cards and the bit detail panel.
 */
export function maybeTouchstones(bitId, matchesForBit, touchstones) {
  const all = [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])];
  const byBit = new Map();
  for (const ts of all) {
    for (const b of ts.bitIds || []) {
      if (!byBit.has(b)) byBit.set(b, []);
      byBit.get(b).push(ts);
    }
  }
  const found = new Map();
  for (const m of matchesForBit || []) {
    const other = m.sourceId === bitId ? m.targetId : m.sourceId;
    const pct = m.matchPercentage || (m.confidence || 0) * 100;
    for (const ts of byBit.get(other) || []) {
      if ((ts.bitIds || []).includes(bitId) || (ts.removedBitIds || []).includes(bitId)) continue; // not where it was rejected
      if (!found.has(ts.id) || found.get(ts.id).matchPct < pct) found.set(ts.id, { ...ts, matchPct: pct });
    }
  }
  return [...found.values()].sort((a, b) => b.matchPct - a.matchPct);
}

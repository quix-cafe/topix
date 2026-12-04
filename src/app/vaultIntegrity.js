/**
 * Referential cleanup for a loaded vault: drop matches and touchstone memberships that
 * point at bits which no longer exist (left behind by older delete/re-parse paths).
 * Pure: returns new collections plus counts of what was removed.
 */
export function pruneDanglingRefs({ topics, matches, touchstones }) {
  const ids = new Set((topics || []).map((b) => b.id));
  const keptMatches = (matches || []).filter((m) => ids.has(m.sourceId) && ids.has(m.targetId));
  let memberships = 0;
  const cleanTs = (ts) => {
    const bitIds = (ts.bitIds || []).filter((id) => ids.has(id));
    const instances = (ts.instances || []).filter((i) => ids.has(i.bitId));
    const coreBitIds = ts.coreBitIds ? ts.coreBitIds.filter((id) => ids.has(id)) : ts.coreBitIds;
    const dropped = (ts.bitIds || []).length - bitIds.length;
    if (dropped === 0 && instances.length === (ts.instances || []).length && coreBitIds?.length === ts.coreBitIds?.length) return ts;
    memberships += dropped;
    return { ...ts, bitIds, instances, ...(ts.coreBitIds ? { coreBitIds } : {}), ...(ts.instances ? { frequency: instances.length } : {}) };
  };
  const ts = touchstones || {};
  const cleaned = {
    ...ts,
    confirmed: (ts.confirmed || []).map(cleanTs),
    possible: (ts.possible || []).map(cleanTs),
    rejected: (ts.rejected || []).map(cleanTs),
  };
  return {
    matches: keptMatches,
    touchstones: cleaned,
    removed: { matches: (matches || []).length - keptMatches.length, memberships },
  };
}

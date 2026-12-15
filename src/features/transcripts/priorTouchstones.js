/**
 * Touchstone links of bits that are about to be replaced (re-transcribe, re-parse, imported
 * parse), kept on the transcript as `priorTouchstones`. Once new bits land, the server matches
 * each record to the closest new bit and puts it back in that touchstone (services/reapply.py,
 * run automatically by live matching and by a transcript hunt).
 */
export function collectPriorTouchstones(state, removedBitIds) {
  const prior = [];
  if (!removedBitIds?.size) return prior;
  const bitsById = new Map((state.topics || []).map((t) => [t.id, t]));
  for (const cat of ["confirmed", "possible"]) {
    for (const ts of state.touchstones?.[cat] || []) {
      for (const inst of ts.instances || []) {
        if (!removedBitIds.has(inst.bitId)) continue;
        const bit = bitsById.get(inst.bitId);
        prior.push({
          touchstoneId: ts.id, touchstoneName: ts.name, keyword: ts.keyword || null,
          bitTitle: bit?.title || "", text: (bit?.fullText || "").slice(0, 2000),
          startChar: bit?.textPosition?.startChar ?? null, endChar: bit?.textPosition?.endChar ?? null,
          relationship: inst.relationship || "same_bit", grade: inst.communionStatus || null,
          userGraded: !!inst.userGraded, core: (ts.userCoreBitIds || []).includes(inst.bitId),
          recordedAt: Date.now(),
        });
      }
    }
  }
  return prior;
}

/** `tr` with `prior` merged into its saved links (a newer record for a touchstone replaces an older one). */
export function withPriorTouchstones(tr, prior) {
  if (!prior.length) return tr;
  const keep = (tr.priorTouchstones || []).filter((p) => !prior.some((q) => q.touchstoneId === p.touchstoneId));
  return { ...tr, priorTouchstones: [...keep, ...prior] };
}

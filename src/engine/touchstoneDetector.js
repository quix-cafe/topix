/**
 * getBitTouchstones is used by the bit detail panel. pruneWeakBits / rebuildMatchInfo /
 * recalcMatchScores now run on the server (backend/app/services/maintenance.py, hunt.py) and
 * stay here only as the reference for backend/tests/test_maintenance.py.
 */


// Edge quality score — only same_bit and evolved form touchstone links.
// Related/callback are informational but do NOT create cluster edges.
function edgeScore(m) {
  const pct = m.matchPercentage || (m.confidence || 0) * 100;
  const relWeight = { same_bit: 1.0, evolved: 0.8 }[m.relationship] || 0;
  return pct * relWeight;
}

// Minimum edge score to form a cluster link (same_bit@70% = 70, evolved@70% = 56)
const MIN_EDGE_SCORE = 50;

/**
 * Get touchstones for a specific bit
 */
export function getBitTouchstones(bitId, touchstones) {
  return touchstones.filter((t) => t.bitIds.includes(bitId));
}

/**
 * Prune bits from a touchstone using text similarity as ground truth.
 * No LLM calls — ignores claimed match scores entirely and checks whether
 * the actual text of each bit corroborates membership.
 *
 * Strategy:
 *   1. Identify the "anchor" text — the core bits' fullText, or the 2 most-connected bits
 *   2. For every other bit, compute word overlap against ALL anchor texts
 *   3. Prune bits whose best text similarity to any anchor is below threshold
 *   4. Graph connectivity is a secondary signal (zero-edge bits always pruned)
 *
 * This catches the main failure mode: LLM gives inflated same_bit scores
 * to bits that are merely on the same topic but not the same joke.
 *
 * @param {object} touchstone - The touchstone to prune
 * @param {array} matches - All match edges
 * @param {array} bits - All bits (for text lookup)
 * @returns {{ pruned: object|null, removed: string[], details: object[] }}
 */
export function pruneWeakBits(touchstone, matches, bits) {
  const bitIds = new Set(touchstone.bitIds);
  if (bitIds.size <= 2) return { pruned: touchstone, removed: [], details: [] };

  const bitById = new Map(bits.map(b => [b.id, b]));
  const coreBitIdSet = new Set(touchstone.coreBitIds || []);

  // ── Identify anchor bits (ground truth for what this touchstone IS) ──
  // Use core bits if available; otherwise pick the 2 bits with strongest mutual edges
  let anchorIds;
  if (coreBitIdSet.size >= 2) {
    anchorIds = [...coreBitIdSet];
  } else {
    // Find the pair with the strongest edge within this touchstone
    let bestPair = null, bestScore = 0;
    for (const m of matches) {
      if (!bitIds.has(m.sourceId) || !bitIds.has(m.targetId)) continue;
      const score = edgeScore(m);
      if (score > bestScore) { bestScore = score; bestPair = [m.sourceId, m.targetId]; }
    }
    anchorIds = bestPair || [...bitIds].slice(0, 2);
  }
  const anchorSet = new Set(anchorIds);

  // Pre-compute anchor word bags (words 4+ chars, lowercased)
  const anchorWordBags = anchorIds
    .map(id => bitById.get(id))
    .filter(b => b?.fullText)
    .map(b => textToWordBag(b.fullText));

  // If the touchstone has an idealText, use it as the primary anchor —
  // it's the distilled essence of the joke and the best signal for membership
  if (touchstone.idealText) {
    anchorWordBags.unshift(textToWordBag(touchstone.idealText));
  }

  // Extract key terms from userReasons ("why matched") — these are high-signal
  // words/phrases the user explicitly identified as defining this touchstone
  const reasonKeywords = new Set();
  for (const reason of (touchstone.userReasons || [])) {
    for (const word of textToWordBag(reason)) {
      reasonKeywords.add(word);
    }
  }

  if (anchorWordBags.length === 0) return { pruned: touchstone, removed: [], details: [] };

  // ── Also compute pairwise text similarity between ALL pairs ──
  // This gives us median similarity to calibrate the threshold
  const allBitsWithText = [...bitIds].map(id => ({ id, bag: textToWordBag(bitById.get(id)?.fullText || "") })).filter(b => b.bag.size > 0);
  const pairSims = [];
  for (let i = 0; i < allBitsWithText.length; i++) {
    for (let j = i + 1; j < allBitsWithText.length; j++) {
      pairSims.push(wordBagOverlap(allBitsWithText[i].bag, allBitsWithText[j].bag));
    }
  }
  pairSims.sort((a, b) => a - b);
  const medianSim = pairSims.length > 0 ? pairSims[Math.floor(pairSims.length / 2)] : 0;

  // Threshold: at least 60% of median pairwise similarity, with a floor of 0.08
  // This is adaptive — a touchstone about a very specific joke will have high median sim
  // and thus a high threshold; a broad cluster will have lower threshold
  const SIM_FLOOR = 0.08;
  const threshold = Math.max(SIM_FLOOR, medianSim * 0.6);

  // ── Build graph connectivity as secondary signal ──
  const neighborCount = new Map();
  for (const id of bitIds) neighborCount.set(id, 0);
  for (const m of matches) {
    if (!bitIds.has(m.sourceId) || !bitIds.has(m.targetId)) continue;
    if (edgeScore(m) < MIN_EDGE_SCORE) continue;
    neighborCount.set(m.sourceId, (neighborCount.get(m.sourceId) || 0) + 1);
    neighborCount.set(m.targetId, (neighborCount.get(m.targetId) || 0) + 1);
  }

  // ── Evaluate each bit ──
  const removed = [];
  const details = [];
  for (const id of bitIds) {
    // Never prune sainted/blessed instances
    const instance = (touchstone.instances || []).find(i => i.bitId === id);
    if (instance?.communionStatus === "sainted" || instance?.communionStatus === "blessed") continue;
    // Never prune anchors
    if (anchorSet.has(id)) continue;

    const bit = bitById.get(id);
    const bag = bit?.fullText ? textToWordBag(bit.fullText) : new Set();
    const neighbors = neighborCount.get(id) || 0;

    // Compute best text similarity to any anchor (including idealText if present)
    let bestAnchorSim = 0;
    for (const anchorBag of anchorWordBags) {
      const sim = wordBagOverlap(bag, anchorBag);
      if (sim > bestAnchorSim) bestAnchorSim = sim;
    }

    // Check how many user-defined reason keywords appear in this bit's text
    let reasonHits = 0;
    if (reasonKeywords.size > 0) {
      for (const kw of reasonKeywords) {
        if (bag.has(kw)) reasonHits++;
      }
    }
    const reasonScore = reasonKeywords.size > 0 ? reasonHits / reasonKeywords.size : 0;

    // Also compute avg similarity to ALL other touchstone members
    let totalSim = 0, simCount = 0;
    for (const other of allBitsWithText) {
      if (other.id === id) continue;
      totalSim += wordBagOverlap(bag, other.bag);
      simCount++;
    }
    const avgSim = simCount > 0 ? totalSim / simCount : 0;

    // A bit is saved from pruning if it matches enough user-defined reason keywords
    // (these are high-confidence signals the user explicitly provided)
    const savedByReasons = reasonScore >= 0.4;

    const shouldPrune = !savedByReasons && (
      // No text at all
      bag.size === 0 ||
      // Zero graph edges AND below text threshold
      (neighbors === 0 && bestAnchorSim < threshold * 1.5) ||
      // Below text similarity threshold to anchors AND below average
      (bestAnchorSim < threshold && avgSim < threshold)
    );

    if (shouldPrune) {
      removed.push(id);
      details.push({ id, title: bit?.title, anchorSim: bestAnchorSim, avgSim, reasonScore, neighbors, threshold });
    }
  }

  if (removed.length === 0) return { pruned: touchstone, removed: [], details: [] };

  const removedSet = new Set(removed);
  const keptBitIds = touchstone.bitIds.filter(id => !removedSet.has(id));
  const keptInstances = (touchstone.instances || []).filter(i => !removedSet.has(i.bitId));

  if (keptBitIds.length < 2 && !touchstone.manual) {
    return { pruned: null, removed, details };
  }

  return {
    pruned: {
      ...touchstone,
      bitIds: keptBitIds,
      coreBitIds: (touchstone.coreBitIds || []).filter(id => !removedSet.has(id)),
      instances: keptInstances,
      frequency: keptBitIds.length,
      sourceCount: new Set(keptInstances.map(i => i.sourceFile)).size,
      removedBitIds: [...new Set([...(touchstone.removedBitIds || []), ...removed])],
    },
    removed,
    details,
  };
}

/**
 * Recalculate match percentages using text similarity as a ceiling.
 * Instant — no LLM calls. For each match edge:
 *   1. Compute word overlap between the two bits' fullText
 *   2. Map that overlap to a percentage ceiling (0.30 overlap → 90% ceiling, etc.)
 *   3. If the stored matchPercentage exceeds the ceiling, cap it
 *   4. Downgrade relationship if capped score drops below relationship threshold
 *   5. Remove matches that drop below minimum viable score
 *
 * @param {array} matches - All match edges
 * @param {array} bits - All bits (for text lookup)
 * @returns {{ updated: array, stats: { capped: number, downgraded: number, removed: number, unchanged: number } }}
 */
/**
 * Rebuild a touchstone's matchInfo from current match data.
 * Call this after recalcMatchScores to update the stale snapshot.
 */
export function rebuildMatchInfo(touchstone, matches) {
  const bitIdSet = new Set(touchstone.bitIds);
  const relevantMatches = matches.filter(m =>
    bitIdSet.has(m.sourceId) && bitIdSet.has(m.targetId)
  );

  const updatedInstances = (touchstone.instances || []).map(inst => {
    const instMatches = relevantMatches.filter(m =>
      m.sourceId === inst.bitId || m.targetId === inst.bitId
    );
    const bestMatch = instMatches.reduce((best, m) => {
      const pct = m.matchPercentage || (m.confidence || 0) * 100;
      return pct > (best.matchPercentage || 0) ? { ...best, matchPercentage: pct, relationship: m.relationship } : best;
    }, { matchPercentage: 0, relationship: inst.relationship });

    const pct = bestMatch.matchPercentage || inst.matchPercentage || 0;
    return {
      ...inst,
      relationship: bestMatch.relationship || inst.relationship,
      matchPercentage: pct,
      confidence: pct / 100,
    };
  });

  return {
    ...touchstone,
    instances: updatedInstances,
    matchInfo: {
      ...touchstone.matchInfo,
      totalMatches: relevantMatches.length,
      sameBitCount: relevantMatches.filter(m => m.relationship === "same_bit").length,
      evolvedCount: relevantMatches.filter(m => m.relationship === "evolved").length,
      relatedCount: relevantMatches.filter(m => m.relationship === "related").length,
      callbackCount: relevantMatches.filter(m => m.relationship === "callback").length,
      avgConfidence: relevantMatches.length > 0
        ? relevantMatches.reduce((s, m) => s + (m.confidence || 0), 0) / relevantMatches.length
        : 0,
      avgMatchPercentage: relevantMatches.length > 0
        ? Math.round(relevantMatches.reduce((s, m) => s + (m.matchPercentage || (m.confidence || 0) * 100), 0) / relevantMatches.length)
        : 0,
      reasons: relevantMatches.filter(m => m.reason).map(m => m.reason),
    },
  };
}

export function recalcMatchScores(matches, bits) {
  const bitById = new Map(bits.map(b => [b.id, b]));
  const stats = { capped: 0, downgraded: 0, removed: 0, unchanged: 0 };
  const updated = [];

  for (const m of matches) {
    const src = bitById.get(m.sourceId);
    const tgt = bitById.get(m.targetId);

    if (!src?.fullText || !tgt?.fullText) {
      updated.push(m);
      stats.unchanged++;
      continue;
    }

    const srcBag = textToWordBag(src.fullText);
    const tgtBag = textToWordBag(tgt.fullText);
    const overlap = wordBagOverlap(srcBag, tgtBag);

    // Map text overlap to a percentage ceiling.
    // These thresholds are calibrated for comedy bits:
    //   - Same joke verbatim: ~0.40+ overlap (comedy bits reuse specific punchline words)
    //   - Evolved joke: ~0.15-0.40 overlap (shared premise words, different execution)
    //   - Merely same topic: ~0.05-0.15 overlap (some shared vocabulary)
    //   - Unrelated: <0.05 overlap
    let ceiling;
    if (overlap >= 0.35) ceiling = 100;
    else if (overlap >= 0.25) ceiling = 90;
    else if (overlap >= 0.15) ceiling = 80;
    else if (overlap >= 0.10) ceiling = 70;
    else if (overlap >= 0.06) ceiling = 55;
    else ceiling = 35; // below this, even "evolved" is suspect

    const storedPct = m.matchPercentage || (m.confidence || 0) * 100;
    const newPct = Math.min(storedPct, ceiling);

    if (newPct < 50) {
      // Below minimum viable — remove
      stats.removed++;
      continue;
    }

    // Determine if relationship needs downgrade
    let newRel = m.relationship;
    if (newPct < 70 && m.relationship === "same_bit") {
      newRel = "evolved";
      stats.downgraded++;
    } else if (newPct < 70 && m.relationship === "evolved") {
      // evolved below 70 is suspect but keep it for now
    }

    if (newPct === storedPct && newRel === m.relationship) {
      updated.push(m);
      stats.unchanged++;
    } else {
      updated.push({
        ...m,
        matchPercentage: newPct,
        confidence: newPct / 100,
        relationship: newRel,
        _priorMatchPercentage: storedPct,
        _priorRelationship: m.relationship,
        _textOverlap: Math.round(overlap * 100),
      });
      stats.capped++;
    }
  }

  return { updated, stats };
}

/** Convert text to a Set of lowercased words (4+ chars), stripping common stop words */
function textToWordBag(text) {
  if (!text) return new Set();
  const STOP = new Set(["that", "this", "with", "have", "from", "they", "been", "were", "will", "would", "could", "should", "their", "there", "about", "which", "when", "what", "just", "like", "know", "going", "really", "right", "think", "because", "people", "thing", "things"]);
  const words = text.toLowerCase().split(/\W+/).filter(w => w.length >= 4 && !STOP.has(w));
  return new Set(words);
}

/** Compute Jaccard-like overlap between two word bags */
function wordBagOverlap(bag1, bag2) {
  if (bag1.size === 0 || bag2.size === 0) return 0;
  let overlap = 0;
  const [smaller, larger] = bag1.size <= bag2.size ? [bag1, bag2] : [bag2, bag1];
  for (const w of smaller) { if (larger.has(w)) overlap++; }
  return overlap / Math.max(bag1.size, bag2.size);
}

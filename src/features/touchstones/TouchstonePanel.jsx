import { useState, useMemo, useEffect, useRef } from "react";
import { searchTouchstones } from "../../shared/touchstoneSearch";
import { onQueueChange, getQueueSnapshot, cancelPendingGenerations } from "../../llm/ollama";
import { KeywordBadge, StyledFilename, FitBar, pctColor } from "./touchstoneShared";
import { summarize, formatDuration } from "./touchstoneStats";
import { TouchstoneDetail } from "./TouchstoneDetail";
import { useTouchstonePanel } from "./useTouchstonePanel";
import "./TouchstonePanel.css";
import "./TouchstoneSplit.css";

function LLMQueueStatus() {
  const [queue, setQueue] = useState(getQueueSnapshot);
  useEffect(() => onQueueChange(setQueue), []);
  if (queue.total === 0) return null;
  return (
    <div className="touchstone-panel-f7f3e4">
      <span className="touchstone-panel-e2e290">
        {queue.active ? queue.active.label : "waiting"}
      </span>
      {queue.pending.length > 0 && (
        <span className="touchstone-panel-e5e678">+ {queue.pending.length} queued</span>
      )}
      {queue.pending.length > 0 && (
        <button className="touchstone-panel-d459e2" onClick={cancelPendingGenerations}>
          cancel
        </button>
      )}
    </div>
  );
}

const SORTS = {
  size: { label: "Most performances", fn: (a, b) => b.s.performances - a.s.performances },
  fit: { label: "Best match", fn: (a, b) => b.s.avgPct - a.s.avgPct },
  weak: { label: "Weakest match", fn: (a, b) => a.s.avgPct - b.s.avgPct },
  shows: { label: "Most shows", fn: (a, b) => b.s.shows - a.s.shows },
  length: { label: "Longest", fn: (a, b) => b.s.duration - a.s.duration },
  name: { label: "Name", fn: (a, b) => (a.ts.name || "").localeCompare(b.ts.name || "") },
};

/**
 * Touchstones — recurring bits across shows. Split view: the list (review queue, confirmed,
 * rejected) on the left; the selected touchstone, or an overview with the tools, on the right.
 * ↑/↓ (or j/k) step through the list, Esc closes the touchstone.
 */
export function TouchstonePanel(props) {
  const {
    touchstones, bits, matches, notes, onSelectBit, onHunt, onRectifyOverlaps, huntProgress, processing,
    onGenerateTitle, onRenameTouchstone, onRemoveInstance, onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onCreateTouchstone,
    onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone, onRefreshReasons, onUpdateTouchstoneEdits,
    onCommuneTouchstone, onSynthesizeTouchstone, onMassTouchstoneCommunion, onPruneTouchstone, onMassPrune, onRecalcScores, onCullWeakMatches, onSaintInstance, onToggleCoreBit,
    onRelateTouchstone, onUnrelateTouchstone, onAutoRelateAll, onRejectCoreless, onRedetect, onAbsorbUnmatched,
    onGenerateTags, onGenerateAllTags, onModernizeTitles,
    onGoToNote, universalCorrections, selectedModel, onAutofixTouchstone, onAddToTouchstone,
  } = props;
  const {
    allTouchstones, autoOpenMerge, autoOpenRelate, confirmed, creatingFrom, newTouchstoneName, possible, rejected,
    selectedTag, selectedTouchstone, selectedTouchstoneId, setAutoOpenMerge, setAutoOpenRelate, setCreatingFrom,
    setNewTouchstoneName, setSelectedTag, setSelectedTouchstoneId, setTouchstoneFilter, touchstoneFilter,
  } = useTouchstonePanel(props);

  const [sortKey, setSortKey] = useState("size");
  const [open, setOpen] = useState({ possible: true, confirmed: true, rejected: false });

  const bitById = useMemo(() => new Map((bits || []).map((b) => [b.id, b])), [bits]);
  const notesByTs = useMemo(() => {
    const m = new Map();
    for (const n of notes || []) if (n.matchedTouchstoneId) m.set(n.matchedTouchstoneId, (m.get(n.matchedTouchstoneId) || 0) + 1);
    return m;
  }, [notes]);
  const stats = useMemo(() => new Map(allTouchstones.map((t) => [t.id, summarize(t, bitById, notesByTs.get(t.id) || 0)])),
    [allTouchstones, bitById, notesByTs]);

  // A possible touchstone that's mostly a confirmed one's material (held bits, or ≥ 85 % matches
  // into it) — the same rule Autofix's free pre-check uses
  const overlapHint = useMemo(() => {
    const t = selectedTouchstone;
    if (!t || t.category !== "possible") return null;
    const mine = new Set(t.bitIds || []);
    if (mine.size < 2) return null;
    const strong = (matches || []).filter((m) => (m.matchPercentage || (m.confidence || 0) * 100) >= 85
      && (mine.has(m.sourceId) !== mine.has(m.targetId)));
    let best = null;
    for (const o of confirmed) {
      const theirs = new Set(o.bitIds || []);
      const covered = new Set([...mine].filter((b) => theirs.has(b)));
      for (const m of strong) {
        const [a, b] = mine.has(m.sourceId) ? [m.sourceId, m.targetId] : [m.targetId, m.sourceId];
        if (theirs.has(b)) covered.add(a);
      }
      if (covered.size / mine.size >= 0.5 && (!best || covered.size > best.n)) best = { other: o, n: covered.size, of: mine.size };
    }
    return best;
  }, [selectedTouchstone, matches, confirmed]);

  // Filter (search + theme) and sort each group
  const q = touchstoneFilter.trim();
  const groups = useMemo(() => {
    const prep = (list, filterable) => {
      let l = list;
      if (filterable && selectedTag) l = l.filter((t) => (t.themeTags || []).includes(selectedTag));
      if (filterable && q) l = searchTouchstones(l, q);
      return l.map((ts) => ({ ts, s: stats.get(ts.id) })).filter((x) => x.s).sort(SORTS[sortKey].fn);
    };
    return [
      { key: "possible", label: "Review", hint: "possible touchstones — confirm, merge or reject", items: prep(possible, true) },
      { key: "confirmed", label: "Confirmed", items: prep(confirmed, true) },
      { key: "rejected", label: "Rejected", items: q || selectedTag ? [] : prep(rejected, false) },
    ];
  }, [possible, confirmed, rejected, stats, q, selectedTag, sortKey]);
  const visibleOrder = groups.flatMap((g) => (open[g.key] ? g.items.map((x) => x.ts.id) : []));

  // Keyboard: ↑/↓ or j/k move through the visible list, Esc closes
  const orderRef = useRef(visibleOrder);
  orderRef.current = visibleOrder;
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable) return;
      const order = orderRef.current;
      const idx = order.indexOf(selectedTouchstoneId);
      if (e.key === "ArrowDown" || e.key === "j") {
        const next = order[Math.min(order.length - 1, idx + 1)];
        if (next) { e.preventDefault(); setSelectedTouchstoneId(next); }
      } else if (e.key === "ArrowUp" || e.key === "k") {
        const prev = order[Math.max(0, idx - 1)];
        if (prev && idx > 0) { e.preventDefault(); setSelectedTouchstoneId(prev); }
      } else if (e.key === "Escape" && selectedTouchstoneId) {
        setSelectedTouchstoneId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTouchstoneId]);

  // Keep the selected row in view in the list
  const listRef = useRef(null);
  useEffect(() => {
    if (!selectedTouchstoneId || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-ts-row="${selectedTouchstoneId}"]`);
    el?.scrollIntoView({ block: "nearest" });
    const cat = selectedTouchstone?.category;
    if (cat && !open[cat]) setOpen((o) => ({ ...o, [cat]: true }));
  }, [selectedTouchstoneId]);

  // Nothing at all yet
  if (!creatingFrom && confirmed.length === 0 && possible.length === 0 && rejected.length === 0) {
    const transcriptCount = new Set((bits || []).map((b) => b.sourceFile)).size;
    return (
      <div className="touchstone-panel-681c5e">
        <div className="touchstone-panel-c57416">{"🔄"}</div>
        <div className="touchstone-panel-303c51">No recurring touchstones detected yet.</div>
        {transcriptCount >= 2 && onHunt && <HuntButton onHunt={onHunt} huntProgress={huntProgress} processing={processing} />}
        {(bits || []).length > 0 && <CreateTouchstoneFromBit bits={bits} onCreateTouchstone={onCreateTouchstone} allTouchstones={allTouchstones} />}
      </div>
    );
  }

  // Create-from-bit flow
  if (creatingFrom) {
    const create = () => {
      if (!newTouchstoneName.trim()) return;
      onCreateTouchstone(newTouchstoneName.trim(), creatingFrom.id);
      setCreatingFrom(null);
      setNewTouchstoneName("");
    };
    return (
      <div>
        <button className="touchstone-panel-5f3eb6" onClick={() => { setCreatingFrom(null); setNewTouchstoneName(""); }}>&larr; Cancel</button>
        <h3 className="touchstone-panel-138a94">Create Touchstone from "{creatingFrom.title}"</h3>
        <p className="touchstone-panel-cc00b5">This creates a new touchstone seeded with this bit. Future matching will find other instances across transcripts.</p>
        <div className="touchstone-panel-06dbe6">
          <input className="touchstone-panel-eb6a21" type="text" value={newTouchstoneName} autoFocus
            onChange={(e) => setNewTouchstoneName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") create(); }}
            placeholder="Touchstone name (e.g. the punchline or topic)" />
          <button className="btn-sm" onClick={create} disabled={!newTouchstoneName.trim()}>Create</button>
        </div>
        {creatingFrom.fullText && <div className="touchstone-panel-95cc18">{creatingFrom.fullText}</div>}
      </div>
    );
  }

  // Reviewing: after confirming/rejecting a possible touchstone, move on to the next one
  const nextInReview = (id) => {
    const ids = groups[0].items.map((x) => x.ts.id);
    const i = ids.indexOf(id);
    if (i < 0) return null;
    return ids[i + 1] || ids[i - 1] || null;
  };
  const shownCount = groups[0].items.length + groups[1].items.length;

  return (
    <div className={`ts-split ${selectedTouchstone ? "has-selection" : ""}`}>
      {/* ── List ─────────────────────────────────────────── */}
      <aside className="ts-list-pane" ref={listRef}>
        <div className="ts-list-controls">
          <div className="ts-search">
            <input type="text" value={touchstoneFilter} onChange={(e) => setTouchstoneFilter(e.target.value)}
              placeholder="Filter by name, keyword, theme, text…" className="play-search-input" />
            {touchstoneFilter && <button onClick={() => setTouchstoneFilter("")} className="play-search-clear" aria-label="Clear touchstone filter">✕</button>}
          </div>
          <div className="ts-list-sortrow">
            <label className="ts-muted">Sort
              <select value={sortKey} onChange={(e) => setSortKey(e.target.value)} className="ts-select">
                {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            {(q || selectedTag) && <span className="ts-muted">{shownCount} shown</span>}
            {selectedTag && <button className="ts-theme on" onClick={() => setSelectedTag("")} title="Clear theme filter">{selectedTag} ✕</button>}
          </div>
        </div>

        {groups.map((g) => (g.items.length > 0 || g.key !== "rejected") && (
          <section key={g.key} className={`ts-group ${g.key}`}>
            <button className="ts-group-head" onClick={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))} aria-expanded={!!open[g.key]}>
              <span className="ts-caret">{open[g.key] ? "▾" : "▸"}</span>
              <span className="ts-group-label">{g.label}</span>
              <span className="mono ts-group-count">{g.items.length}</span>
            </button>
            {open[g.key] && g.items.length === 0 && <div className="ts-empty-group">{q || selectedTag ? "No matches." : "Nothing here."}</div>}
            {open[g.key] && g.items.map(({ ts, s }) => (
              <TouchstoneRow key={ts.id} ts={ts} s={s} selected={ts.id === selectedTouchstoneId} processing={processing}
                onOpen={() => setSelectedTouchstoneId(ts.id)}
                onConfirm={ts.category === "possible" ? onConfirmTouchstone : null}
                onReject={ts.category !== "rejected" ? onRemoveTouchstone : null}
                onRestore={ts.category === "rejected" ? onRestoreTouchstone : null} />
            ))}
          </section>
        ))}
      </aside>

      {/* ── Detail or overview ───────────────────────────── */}
      <main className="ts-main-pane">
        {selectedTouchstone ? (
          <TouchstoneDetail
            key={selectedTouchstone.id}
            touchstone={selectedTouchstone}
            stats={stats.get(selectedTouchstone.id)}
            bits={bits}
            bitById={bitById}
            allTouchstones={allTouchstones}
            onSelectBit={onSelectBit}
            onBack={() => setSelectedTouchstoneId(null)}
            onGenerateTitle={onGenerateTitle}
            onRenameTouchstone={onRenameTouchstone}
            onRemoveInstance={onRemoveInstance}
            onRemoveTouchstone={onRemoveTouchstone && selectedTouchstone.category !== "rejected" ? (id) => { const next = nextInReview(id); onRemoveTouchstone(id); if (next) setSelectedTouchstoneId(next); } : null}
            onConfirmTouchstone={onConfirmTouchstone && selectedTouchstone.category === "possible" ? (id) => { const next = nextInReview(id); onConfirmTouchstone(id); if (next) setSelectedTouchstoneId(next); } : null}
            onRestoreTouchstone={onRestoreTouchstone && selectedTouchstone.category === "rejected" ? (id) => onRestoreTouchstone(id) : null}
            onUpdateInstanceRelationship={onUpdateInstanceRelationship}
            onGoToMix={onGoToMix}
            onMergeTouchstone={onMergeTouchstone}
            onRefreshReasons={onRefreshReasons}
            onAutofixTouchstone={onAutofixTouchstone}
            overlapHint={overlapHint}
            onAddToTouchstone={onAddToTouchstone}
            mergeTargets={allTouchstones.filter((t) => t.id !== selectedTouchstoneId && t.category !== "rejected")}
            processing={processing}
            autoOpenMerge={autoOpenMerge}
            onConsumeAutoOpenMerge={() => setAutoOpenMerge(false)}
            autoOpenRelate={autoOpenRelate}
            onConsumeAutoOpenRelate={() => setAutoOpenRelate(false)}
            onUpdateTouchstoneEdits={onUpdateTouchstoneEdits}
            onCommuneTouchstone={onCommuneTouchstone}
            onPruneTouchstone={onPruneTouchstone}
            onToggleCoreBit={onToggleCoreBit}
            onSynthesizeTouchstone={onSynthesizeTouchstone}
            onSaintInstance={onSaintInstance}
            onRelateTouchstone={onRelateTouchstone}
            onUnrelateTouchstone={onUnrelateTouchstone}
            onNavigateToTouchstone={(id) => setSelectedTouchstoneId(id)}
            notes={notes}
            onGoToNote={onGoToNote}
            universalCorrections={universalCorrections}
            selectedModel={selectedModel}
            onGenerateTags={onGenerateTags}
          />
        ) : (
          <Overview {...{ confirmed, possible, rejected, bits, stats, groups, huntProgress, processing, onHunt,
            onRectifyOverlaps, onRecalcScores, onCullWeakMatches, onMassPrune, onMassTouchstoneCommunion, onAutoRelateAll,
            onRejectCoreless, onAbsorbUnmatched, onGenerateAllTags, onRedetect, onModernizeTitles, onCreateTouchstone,
            allTouchstones, isFiltered: !!(q || selectedTag) }}
            onStartReview={() => groups[0].items[0] && setSelectedTouchstoneId(groups[0].items[0].ts.id)} />
        )}
      </main>
    </div>
  );
}

function TouchstoneRow({ ts, s, selected, processing, onOpen, onConfirm, onReject, onRestore }) {
  const tip = [
    (ts.themeTags || []).length ? `Themes: ${ts.themeTags.join(", ")}` : "",
    ts.idealText ? ts.idealText.slice(0, 280) : ts.matchInfo?.reasons?.[0] || "",
  ].filter(Boolean).join("\n\n");
  const stop = (fn) => (e) => { e.stopPropagation(); fn(ts.id); };
  return (
    <div role="button" tabIndex={-1} data-ts-row={ts.id} className={`ts-row ${selected ? "selected" : ""}`} onClick={onOpen} title={tip}>
      <div className="ts-row-top">
        <span className="ts-row-name">
          <KeywordBadge keyword={ts.keyword} />
          <span className="ts-row-title">{ts.name}</span>
        </span>
        <span className="mono ts-row-pct" style={{ color: pctColor(s.avgPct) }}>{s.avgPct}%</span>
      </div>
      <div className="ts-row-meta">
        <span className="mono">{s.performances}×</span>
        <span className="mono">{s.shows} show{s.shows !== 1 ? "s" : ""}</span>
        {s.duration > 0 && <span className="mono">{formatDuration(s.duration)}</span>}
        <FitBar fit={s.fit} compact />
        {!s.anchored && ts.category !== "rejected" && <span className="ts-flag warn" title="No core or sainted bit — may drift">no core</span>}
        {s.noteCount > 0 && <span className="ts-flag" title={`${s.noteCount} matched note(s)`}>✎{s.noteCount}</span>}
        {s.flowCount > 0 && <span className="ts-flag" title={`${s.flowCount} flow neighbor(s)`}>⇄{s.flowCount}</span>}
        {ts.manualName && <span className="ts-flag" title="Title edited by hand">edited</span>}
        <span className="ts-row-actions">
          {onConfirm && <button className="ts-icon-btn ok" disabled={processing} onClick={stop(onConfirm)} title="Confirm" aria-label="Confirm">✓</button>}
          {onRestore && <button className="ts-icon-btn" disabled={processing} onClick={stop(onRestore)} title="Restore" aria-label="Restore">↺</button>}
          {onReject && <button className="ts-icon-btn bad" disabled={processing} onClick={stop(onReject)} title="Reject" aria-label="Reject">✕</button>}
        </span>
      </div>
    </div>
  );
}

function Overview({ confirmed, possible, rejected, bits, stats, groups, huntProgress, processing, onHunt, onStartReview,
  onRectifyOverlaps, onRecalcScores, onCullWeakMatches, onMassPrune, onMassTouchstoneCommunion, onAutoRelateAll,
  onRejectCoreless, onAbsorbUnmatched, onGenerateAllTags, onRedetect, onModernizeTitles, onCreateTouchstone, allTouchstones, isFiltered }) {
  const live = [...groups[0].items, ...groups[1].items];
  const totalSecs = live.reduce((sum, x) => sum + x.s.duration, 0);
  const clustered = new Set([...confirmed, ...possible].flatMap((t) => t.bitIds || [])).size;
  const all = confirmed.length + possible.length + rejected.length;
  const autoCount = [...confirmed, ...possible, ...rejected].filter((t) => t.name && !t.manualName).length;
  const unanchored = [...confirmed, ...possible].filter((t) => !stats.get(t.id)?.anchored).length;

  const tools = [
    { group: "Find & group", items: [
      onRectifyOverlaps && possible.length > 0 && { label: "Merge Overlaps", run: onRectifyOverlaps, desc: "Merge candidate touchstones that share bits, keeping the strongest matches." },
      onAbsorbUnmatched && { label: "Auto-Assign Matches", run: async () => { if (!(await onAbsorbUnmatched())) alert("No unmatched bits to assign — all strong matches are already in touchstones."); },
        desc: "Put unassigned bits into touchstones they strongly match (85%+ single, or 90%+ to 2+ members)." },
      onRedetect && { label: "Re-detect", run: onRedetect, desc: "Re-run detection from the current matches and rebuild the possible groupings." },
      onAutoRelateAll && (confirmed.length + possible.length) >= 2 && { label: "Link Set Neighbors",
        run: () => { if (!onAutoRelateAll()) alert("No new flow relations found (need 3+ adjacent appearances across setlists)."); },
        desc: "Link touchstones that often appear back-to-back in your sets." },
    ] },
    { group: "Quality", items: [
      onRecalcScores && { label: "Recalc Scores", run: onRecalcScores, desc: "Cap inflated match scores using actual text similarity. Instant, no LLM." },
      onCullWeakMatches && { label: "Cull Weak Matches", run: () => { if (confirm("Remove weak false-positive bridge matches (calibrator score < 45%) and re-run Leiden clustering?")) onCullWeakMatches(); },
        desc: "Use the trained calibrator to strip noisy bridge matches (<45%) that bloat clusters. Instant." },
      onMassPrune && all > 0 && { label: "Prune Bad Fits", run: onMassPrune, desc: "Remove bits that don't fit their touchstone's anchors, everywhere." },
      onMassTouchstoneCommunion && all > 0 && { label: `Score All Fits (${all})`, run: onMassTouchstoneCommunion,
        desc: "LLM-grade every bit against its touchstone: sainted, blessed, purgatory or damned." },
      onRejectCoreless && (confirmed.length + possible.length) > 0 && { label: `Reject Unanchored${unanchored ? ` (${unanchored})` : ""}`,
        run: () => { if (!onRejectCoreless()) alert("All touchstones have core or sainted bits."); },
        desc: "Reject touchstones without a core or sainted anchor bit (unverified groups that may drift)." },
    ] },
    { group: "Names & tags", items: [
      onGenerateAllTags && (confirmed.length + possible.length) > 0 && { label: "Auto Tag", run: async () => { if (!(await onGenerateAllTags())) alert("All touchstones already have tags."); },
        desc: "Generate theme tags for every untagged touchstone." },
      onModernizeTitles && autoCount > 0 && { label: `Modernize Titles (${autoCount})`,
        run: async () => { if (confirm(`Modernize ${autoCount} auto-generated title${autoCount !== 1 ? "s" : ""} via local Ollama? This will not affect manually-edited titles.`)) await onModernizeTitles(); },
        desc: "Rename every auto-generated title from its ideal text and reasons. Hand-edited titles are kept." },
    ] },
  ].map((g) => ({ ...g, items: g.items.filter(Boolean) })).filter((g) => g.items.length);

  return (
    <div className="ts-overview">
      <div className="ts-overview-stats">
        <Stat value={confirmed.length + possible.length} label="touchstones" />
        <Stat value={confirmed.length} label="confirmed" tone="ok" />
        <Stat value={possible.length} label="to review" tone="warn" />
        {rejected.length > 0 && <Stat value={rejected.length} label="rejected" tone="dim" />}
        <Stat value={`${(bits || []).length ? Math.round((clustered / bits.length) * 100) : 0}%`} label={`of ${(bits || []).length} bits grouped`} />
        {totalSecs > 0 && <Stat value={formatDuration(totalSecs)} label={isFiltered ? `material (${live.length} shown)` : "of material"} />}
      </div>

      {possible.length > 0 && (
        <div className="ts-callout">
          <div>
            <strong>{possible.length} possible touchstone{possible.length !== 1 ? "s" : ""}</strong> waiting for review.
            <div className="ts-muted">Step through them with ↑/↓; confirm (✓) or reject (✕) from the list or the detail.</div>
          </div>
          <button className="ts-btn primary" onClick={onStartReview}>Start review</button>
        </div>
      )}

      {onHunt && <HuntButton onHunt={onHunt} huntProgress={huntProgress} processing={processing} label="Find Matches" />}
      <LLMQueueStatus />

      <div className="ts-tools">
        {tools.map((g) => (
          <div key={g.group} className="ts-tool-group">
            <div className="ts-section-label">{g.group}</div>
            {g.items.map((t) => (
              <div key={t.label} className="ts-tool">
                <button className="ts-btn" onClick={t.run} disabled={processing}>{t.label}</button>
                <span className="ts-muted">{t.desc}</span>
              </div>
            ))}
          </div>
        ))}
      </div>

      {(bits || []).length > 0 && onCreateTouchstone && (
        <CreateTouchstoneFromBit bits={bits} onCreateTouchstone={onCreateTouchstone} allTouchstones={allTouchstones} />
      )}
    </div>
  );
}

function Stat({ value, label, tone }) {
  return (
    <div className={`ts-stat ${tone || ""}`}>
      <div className="mono ts-stat-value">{value}</div>
      <div className="ts-stat-label">{label}</div>
    </div>
  );
}

/** Mini picker to select a bit for new touchstone creation */
function CreateTouchstoneFromBit({ bits, onSelect, onCreateTouchstone, allTouchstones }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const handleSelect = (bit) => {
    if (onSelect) {
      onSelect(bit);
    } else if (onCreateTouchstone) {
      // Direct create with bit title
      onCreateTouchstone(bit.title, bit.id);
    }
    setOpen(false);
    setSearch("");
  };

  const filtered = search.trim()
    ? bits.filter((b) => (b.title + " " + (b.tags || []).join(" ") + " " + (b.keywords || []).join(" ")).toLowerCase().includes(search.toLowerCase()))
    : bits.slice(0, 20);

  return (
    <div className="touchstone-panel-045aac">
      <button className="touchstone-panel-f9a7e9"
        onClick={() => setOpen(!open)}
      >
        {open ? "Cancel" : "+ New Touchstone from Bit"}
      </button>
      {open && (
        <div className="touchstone-panel-e991ee">
          <input className="touchstone-panel-664c94"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bits..."
            autoFocus
          />
          <div className="touchstone-panel-c271af">
            {filtered.map((bit) => (
              <div className="touchstone-panel-5b1423"
                key={bit.id}
                onClick={() => handleSelect(bit)}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#1a1a2a"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
              >
                <div className="touchstone-panel-f6cfca">
                  <span className="touchstone-panel-695e97">{bit.title}</span>
                  <StyledFilename sourceFile={bit.sourceFile} />
                  {(allTouchstones || []).filter(t => t.bitIds?.includes(bit.id)).map(t => (
                    <span className="touchstone-panel-7e9260" key={t.id} style={{ background: t.category === "confirmed" ? "#51cf6618" : t.category === "rejected" ? "#44444418" : "#ffa94d18", color: t.category === "confirmed" ? "#51cf66" : t.category === "rejected" ? "#666" : "#ffa94d" }}>
                      {t.keyword ? `${t.keyword} · ` : ""}{t.name}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function HuntButton({ onHunt, huntProgress, processing, label = "Hunt for Touchstones" }) {
  const isHunting = processing && huntProgress && huntProgress.current < huntProgress.total;
  const isDone = huntProgress && huntProgress.current === huntProgress.total && huntProgress.total > 0;

  return (
    <div className="touchstone-panel-045aac">
      <button className="touchstone-panel-9dd3a1" onClick={onHunt} disabled={processing} style={{ background: processing ? "#33333a" : "#4ecdc4", color: processing ? "#888" : "#000", cursor: processing ? "default" : "pointer" }}>
        {isHunting ? `Finding Matches... ${huntProgress.current}/${huntProgress.total}` : label}
      </button>
      {huntProgress && (
        <div className="touchstone-panel-36ca0a">
          {huntProgress.total > 0 && (
            <div className="touchstone-panel-3f5617">
              <div className="touchstone-panel-e6f518" style={{ width: `${(huntProgress.current / huntProgress.total) * 100}%`, background: isDone ? "#51cf66" : "#4ecdc4" }} />
            </div>
          )}
          <div className="touchstone-panel-be4915">
            <span className="touchstone-panel-f59598" style={{ color: isDone ? "#51cf66" : "#888" }}>{huntProgress.status}</span>
            {huntProgress.found > 0 && <span className="touchstone-panel-b1d018">{huntProgress.found} found</span>}
          </div>

          {/* Current query — what's being compared right now */}
          {isHunting && huntProgress.lastPrompt && (
            <div className="touchstone-panel-f02fdc">
              <div className="touchstone-panel-23d0f6">
                Currently Comparing (Batch {huntProgress.current}/{huntProgress.total})
              </div>
              {(() => {
                // Extract source title and candidate titles from the prompt
                const sourceMatch = huntProgress.lastPrompt.match(/^SOURCE BIT:\nTitle: (.+)/m);
                const candidateMatches = [...huntProgress.lastPrompt.matchAll(/^CANDIDATE \d+:\nTitle: (.+)/gm)];
                const sourceTitle = sourceMatch ? sourceMatch[1] : "?";
                const candTitles = candidateMatches.map(m => m[1]);
                return (
                  <>
                    <div className="touchstone-panel-c373d7">"{sourceTitle}"</div>
                    <div className="touchstone-panel-204225">
                      vs {candTitles.length} candidate{candTitles.length !== 1 ? "s" : ""}: {candTitles.map((t, i) => (
                        <span key={i}>{i > 0 ? ", " : ""}"{t}"</span>
                      ))}
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* LLM response for current batch */}
          {huntProgress.lastResponse && (
            <div className="touchstone-panel-29619f">
              <div className="touchstone-panel-23d0f6">
                LLM Response
              </div>
              <pre className="touchstone-panel-0902c3">
                {huntProgress.lastResponse}
              </pre>
            </div>
          )}

          {/* Matches found so far */}
          {huntProgress.recentMatches && huntProgress.recentMatches.length > 0 && (
            <div className="touchstone-panel-968de2">
              <div className="touchstone-panel-23d0f6">
                Matches Found ({huntProgress.recentMatches.length})
              </div>
              {huntProgress.recentMatches.map((m, idx) => (
                <div className="touchstone-panel-44b44b" key={idx}>
                  <div className="touchstone-panel-c2bcea">
                    <span className="touchstone-panel-c373d7">
                      "{m.sourceTitle}" ↔ "{m.candidateTitle}"
                    </span>
                    <span className="touchstone-panel-6e4777" style={{ color: m.relationship === "same_bit" ? "#ff6b6b" : "#ffa94d" }}>
                      {m.percentage}% {m.relationship}
                    </span>
                  </div>
                  {m.reason && (
                    <div className="touchstone-panel-7d7c84">
                      {m.reason}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


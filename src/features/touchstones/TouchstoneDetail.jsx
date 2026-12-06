import { useEffect, useMemo, useState } from "react";
import { TouchstonePicker } from "./TouchstonePicker";
import { TouchstoneIdealText } from "./TouchstoneIdealText";
import { KeywordBadge, StyledFilename, FitBar, RELATIONSHIP_OPTIONS, COMMUNION_STATUS_CONFIG, pctColor } from "./touchstoneShared";
import { summarize, formatDuration, fitStatus, instancePct, FIT_ORDER, RELATIONSHIP_LABELS } from "./touchstoneStats";
import { useTouchstoneDetail } from "./useTouchstoneDetail";
import { EXTERNAL_PROVIDERS, TASK_LABELS } from "./useTouchstoneLLM";
import { getJob } from "../../api/jobs";
import { ReportPanel, Suggestions, Elapsed, StepList } from "./TouchstoneReports";
import "./TouchstoneSplit.css";

const STEP_TITLE = { center: "Center", judge: "Judge", ideal: "Ideal text", prune: "Prune", overlap: "Overlap", name: "Name" };
const EXTERNAL_TITLES = {
  autofix: "One pass, in order: pin down the center of the joke → judge every performance against it (same/evolved stay, wandering ones leave) → check overlap with touchstones that share material → write the ideal text. Then prune.",
  verify: "Judge every performance against an anchor and rewrite the why-matched reasons; rejected bits leave",
  commune: "Score every performance against the reasons; low scores leave",
  synthesize: "Write the ideal text from the trusted performances",
};
const PERF_SORTS = {
  core: "Core first",
  fit: "Fit grade",
  match: "Match %",
  show: "Show",
  number: "Instance #",
};
const REL_COLOR = { same_bit: "#51cf66", evolved: "#ffa94d", related: "#4ecdc4", callback: "#cc5de8", "tag-on": "#74c0fc" };

/**
 * One touchstone: what the bit is (ideal text, why its performances match), every performance
 * (compact rows that open to the full text), and its connections. Everything editable in place.
 */
export function TouchstoneDetail(props) {
  const {
    touchstone, stats, bits, bitById: bitByIdProp, allTouchstones, onSelectBit, onBack, onGenerateTitle, onRemoveInstance,
    onRemoveTouchstone, onConfirmTouchstone, onRestoreTouchstone, onUpdateInstanceRelationship, onGoToMix, onMergeTouchstone,
    onRefreshReasons, mergeTargets, processing, onUpdateTouchstoneEdits, onCommuneTouchstone, onPruneTouchstone, onToggleCoreBit,
    onSynthesizeTouchstone, onSaintInstance, onRelateTouchstone, onUnrelateTouchstone, onNavigateToTouchstone, notes, onGoToNote,
    onGenerateTags, onAutofixTouchstone, onAddToTouchstone, overlapHint,
  } = props;
  const h = useTouchstoneDetail(props);
  const { instances, applyCorrections, userReasons, rejectedReasons, corrections, expandedInstances, setExpandedInstances } = h;

  const [fitFilter, setFitFilter] = useState(null);
  const [perfSort, setPerfSort] = useState("core");

  const bitById = useMemo(() => bitByIdProp || new Map((bits || []).map((b) => [b.id, b])), [bitByIdProp, bits]);
  const matchedNotes = useMemo(() => (notes || []).filter((n) => n.matchedTouchstoneId === touchstone.id), [notes, touchstone.id]);
  const s = stats || summarize(touchstone, bitById, matchedNotes.length);
  const coreIds = new Set(touchstone.coreBitIds || []);
  const relatedTs = (touchstone.relatedTouchstoneIds || []).map((id) => allTouchstones.find((t) => t.id === id)).filter(Boolean);
  const llm = h.llm;
  // Is the checkpointed Autofix still running (e.g. started before a reload)? Then it isn't "stopped".
  const [cpJob, setCpJob] = useState(null);
  const cpJobId = touchstone.autofixResume?.jobId;
  useEffect(() => {
    if (!cpJobId) { setCpJob(null); return undefined; }
    let live = true;
    const check = () => getJob(cpJobId).then((j) => { if (live) setCpJob(["queued", "running"].includes(j?.status) ? "running" : "stopped"); })
      .catch(() => live && setCpJob("stopped"));
    check();
    const t = setInterval(check, 5000);
    return () => { live = false; clearInterval(t); };
  }, [cpJobId]);
  const runLocalAutofix = async () => {
    llm.setReport(null);
    try {
      const res = await onAutofixTouchstone(touchstone.id);
      llm.setReport({ ...res, task: "autofix" });
    } catch (e) {
      llm.setReport({ task: "autofix", provider: "local", error: e.message });
    }
  };
  const category = touchstone.category === "confirmed" ? "Confirmed" : touchstone.category === "rejected" ? "Rejected" : "Possible";

  const saveTitle = () => {
    if (!h.titleDraft.trim()) return;
    onUpdateTouchstoneEdits?.(touchstone.id, { name: h.titleDraft.trim(), keyword: h.keywordDraft.trim(), manualName: true });
    h.setEditingTitle(false);
  };
  const titleKeys = (e) => { if (e.key === "Enter") saveTitle(); else if (e.key === "Escape") h.setEditingTitle(false); };

  // Performances: filter by fit grade, then sort
  const performances = useMemo(() => {
    const rows = instances.map((inst) => ({ inst, bit: bitById.get(inst.bitId) })).filter((r) => r.bit)
      .filter((r) => !fitFilter || fitStatus(r.inst) === fitFilter);
    const fitRank = (i) => FIT_ORDER.indexOf(fitStatus(i));
    const by = {
      core: (a, b) => (coreIds.has(b.inst.bitId) - coreIds.has(a.inst.bitId)) || (fitRank(a.inst) - fitRank(b.inst)) || (instancePct(b.inst) - instancePct(a.inst)),
      fit: (a, b) => (fitRank(a.inst) - fitRank(b.inst)) || (instancePct(b.inst) - instancePct(a.inst)),
      match: (a, b) => instancePct(b.inst) - instancePct(a.inst),
      show: (a, b) => (a.bit.sourceFile || "").localeCompare(b.bit.sourceFile || "", undefined, { numeric: true }),
      number: (a, b) => (a.inst.instanceNumber || 0) - (b.inst.instanceNumber || 0),
    }[perfSort];
    return rows.sort(by);
  }, [instances, bitById, fitFilter, perfSort, touchstone.coreBitIds]);
  const allOpen = performances.length > 0 && performances.every((r) => expandedInstances.has(r.inst.bitId));

  const llmReasons = (touchstone.matchInfo?.reasons || []).filter((r) => !userReasons.includes(r)).slice(0, Math.max(0, 6 - userReasons.length));

  return (
    <article className="tsd">
      {/* ── Header: identity, facts, tags, actions ── */}
      <button className="tsd-back" onClick={onBack} title="Back to the touchstones dashboard (Esc)">← All touchstones</button>
      <header className="tsd-head">
        <div className="tsd-titlerow">
          {h.editingTitle ? (
            <div className="tsd-title-edit">
              <input className="tsd-input keyword" value={h.keywordDraft} onChange={(e) => h.setKeywordDraft(e.target.value)} onKeyDown={titleKeys} placeholder="keyword" />
              <input className="tsd-input" value={h.titleDraft} onChange={(e) => h.setTitleDraft(e.target.value)} onKeyDown={titleKeys} placeholder="title" autoFocus />
              <button className="ts-btn primary" onClick={saveTitle}>Save</button>
              <button className="ts-btn ghost" onClick={() => h.setEditingTitle(false)}>Cancel</button>
            </div>
          ) : (
            <h2 className="tsd-title" title="Click to edit the title and keyword"
              onClick={() => { h.setKeywordDraft(touchstone.keyword || ""); h.setTitleDraft(touchstone.name || ""); h.setEditingTitle(true); }}>
              <KeywordBadge keyword={touchstone.keyword} />
              <span>{touchstone.name}</span>
              {touchstone.manualName && <span className="ts-flag">edited</span>}
            </h2>
          )}
          <button className="ts-icon-btn close" onClick={onBack} title="Close (Esc)" aria-label="Close touchstone">✕</button>
        </div>

        <div className="tsd-facts">
          <span className={`tsd-status ${touchstone.category || "possible"}`}>{category}</span>
          <span className="mono tsd-pct" style={{ background: pctColor(s.avgPct) }}>{s.avgPct}%</span>
          <span><b>{s.performances}</b> performance{s.performances !== 1 ? "s" : ""}</span>
          <span><b>{s.shows}</b> show{s.shows !== 1 ? "s" : ""}</span>
          {s.duration > 0 && <span className="mono">{formatDuration(s.duration)}</span>}
          {Object.entries(s.rel).map(([r, n]) => (
            <span key={r} style={{ color: REL_COLOR[r] }}>{n} {RELATIONSHIP_LABELS[r] || r}</span>
          ))}
          {!s.anchored && touchstone.category !== "rejected" && <span className="ts-flag warn" title="Star a core bit or saint one so prune/score have an anchor">no core bit</span>}
          {h.renamePending?.loading && <span className="ts-muted">generating a title…</span>}
        </div>

        <FitBar fit={s.fit} active={fitFilter} onPick={setFitFilter} />

        <div className="tsd-tags">
          {(touchstone.themeTags || []).map((tag) => (
            <span className="ts-theme on static" key={tag}>
              {tag}
              <button className="tsd-x" aria-label={`Remove tag ${tag}`}
                onClick={() => onUpdateTouchstoneEdits?.(touchstone.id, { themeTags: (touchstone.themeTags || []).filter((t) => t !== tag) })}>×</button>
            </span>
          ))}
          <input className="tsd-input tag" value={h.newTagInput} onChange={(e) => h.setNewTagInput(e.target.value)} placeholder="+ tag"
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !h.newTagInput.trim()) return;
              const tag = h.newTagInput.trim().toLowerCase();
              if (!(touchstone.themeTags || []).includes(tag)) onUpdateTouchstoneEdits?.(touchstone.id, { themeTags: [...(touchstone.themeTags || []), tag] });
              h.setNewTagInput("");
            }} />
          {onGenerateTags && <button className="ts-btn small" onClick={() => onGenerateTags(touchstone.id)} disabled={processing} title="Generate theme tags with the local model">AI Tag</button>}
        </div>

        {overlapHint && (
          <div className="tsd-overlap">
            <span>Mostly overlaps <b>{overlapHint.other.name}</b> — {overlapHint.n} of {overlapHint.of} bits are in it or strongly match it.
              An external Autofix asks one quick question first and merges if it's the same joke.</span>
            <span className="tsd-inline">
              <button className="ts-btn small" onClick={() => onNavigateToTouchstone?.(overlapHint.other.id)}>Open</button>
              {onMergeTouchstone && (
                <button className="ts-btn small" disabled={processing} onClick={async () => {
                  if (!window.confirm(`Merge "${touchstone.name}" into "${overlapHint.other.name}"? The local model checks each bit.`)) return;
                  const r = await onMergeTouchstone(touchstone.id, overlapHint.other.id);
                  if (r && (r.accepted > 0 || r.alreadyMerged)) onNavigateToTouchstone?.(overlapHint.other.id);
                }}>Merge into it</button>
              )}
            </span>
          </div>
        )}

        <div className="tsd-actions">
          <div className="tsd-action-row">
            {onConfirmTouchstone && <button className="ts-btn ok" onClick={() => onConfirmTouchstone(touchstone.id)}>Confirm</button>}
            {onRestoreTouchstone && <button className="ts-btn" onClick={() => onRestoreTouchstone(touchstone.id)}>Restore</button>}
            {onRemoveTouchstone && <button className="ts-btn bad" onClick={() => onRemoveTouchstone(touchstone.id)}>Reject</button>}
            <span className="tsd-sep" />
            {onMergeTouchstone && mergeTargets?.length > 0 && (
              <button className={`ts-btn ${h.mergeOpen ? "on" : ""}`} onClick={() => { h.setMergeOpen(!h.mergeOpen); h.setMergeSearch(""); h.setMergeResult(null); h.setRelateOpen(false); }}>
                {h.mergeOpen ? "Cancel merge" : "Merge into…"}
              </button>
            )}
            {onRelateTouchstone && (
              <button className={`ts-btn ${h.relateOpen ? "on" : ""}`} onClick={() => { h.setRelateOpen(!h.relateOpen); h.setRelateSearch(""); h.setMergeOpen(false); }}>
                {h.relateOpen ? "Cancel relate" : "Relate…"}
              </button>
            )}
          </div>

          <div className="tsd-action-row local">
            <span className="tsd-row-label" title="Runs on your local model; external verdicts are never overridden">Local</span>
            {onAutofixTouchstone && (
              <button className="ts-btn auto" disabled={processing || instances.length < 2} onClick={runLocalAutofix}
                title="Find the center of the joke → judge every performance against it → check overlap with other touchstones → write the ideal text → prune">✦ Autofix</button>
            )}
            {onRefreshReasons && instances.length >= 2 && (
              <button className="ts-btn" onClick={() => onRefreshReasons(touchstone.id)} disabled={processing}
                title="Re-check performances against an anchor and rewrite the reasons (can remove bits it rejects)">Why Matched</button>
            )}
            {onCommuneTouchstone && (
              <button className="ts-btn" onClick={() => onCommuneTouchstone(touchstone.id)} disabled={processing}
                title="Grade every performance against the reasons: sainted, blessed, purgatory or damned">Score Fits</button>
            )}
            {onSynthesizeTouchstone && (
              <button className="ts-btn" onClick={() => onSynthesizeTouchstone(touchstone.id)} disabled={processing || touchstone.manualIdealText}
                title={touchstone.manualIdealText ? "The ideal text was edited by hand — unlock it first" : "Write one polished ideal version from the trusted performances"}>
                {touchstone.manualIdealText ? "Synthesize (locked)" : "Synthesize"}
              </button>
            )}
            {onPruneTouchstone && touchstone.bitIds.length > 2 && (
              <button className="ts-btn" onClick={() => onPruneTouchstone(touchstone.id)} disabled={processing}
                title="Remove bits the text doesn't support against the core/sainted anchors (no LLM)">Prune</button>
            )}
            {onGenerateTitle && !h.renamePending && !h.editingTitle && (
              <button className="ts-btn" onClick={h.handleAutoRename} title="Suggest a title from the performances">Suggest Title</button>
            )}
          </div>

          <div className="tsd-action-row external">
            <span className="tsd-row-label" title="Gemini / Claude through the passthru, or copy & paste. Their verdicts are treated as ground truth.">External</span>
            <select className="ts-select tsd-provider" value={llm.provider} onChange={(e) => llm.setProvider(e.target.value)} aria-label="External model">
              {EXTERNAL_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            {["autofix", "verify", "commune", "synthesize"].map((task) => (
              <button key={task} className={`ts-btn ${task === "autofix" ? "auto" : ""}`} disabled={!!llm.running || (task !== "synthesize" && instances.length < 2)}
                onClick={() => llm.runExternal(task)} title={EXTERNAL_TITLES[task]}>
                {task === "autofix" ? "✦ Autofix" : TASK_LABELS[task]}
              </button>
            ))}
          </div>
        </div>

        {h.renamePending && !h.renamePending.loading && h.renamePending.suggested != null && (
          <div className="tsd-panel">
            <div className="ts-section-label">Suggested title</div>
            <div className="tsd-inline">
              <input className="tsd-input grow" value={h.renamePending.suggested} autoFocus
                onChange={(e) => h.setRenamePending((p) => ({ ...p, suggested: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") h.confirmRename(); else if (e.key === "Escape") h.setRenamePending(null); }} />
              <button className="ts-btn primary" onClick={h.confirmRename}>OK</button>
              <button className="ts-btn ghost" onClick={() => h.setRenamePending(null)}>Cancel</button>
            </div>
          </div>
        )}

        {h.mergeOpen && (
          <TouchstonePicker accentColor="#c4b5fd" header="Merge this touchstone's bits into another one. The LLM checks each bit belongs."
            targets={mergeTargets.filter((t) => t.id !== touchstone.id)} search={h.mergeSearch} setSearch={h.setMergeSearch}
            disabled={processing} result={h.mergeResult}
            onSelect={async (target) => {
              if (!window.confirm(`Merge "${touchstone.name}" into "${target.name}"? The LLM will verify each bit.`)) return;
              h.setMergeOpen(false);
              try {
                const result = await onMergeTouchstone(touchstone.id, target.id);
                h.setMergeResult(result);
                if (result && (result.accepted > 0 || result.alreadyMerged)) onNavigateToTouchstone?.(target.id);
              } catch (err) { console.error("[MergePicker] Error:", err); }
            }} />
        )}

        {h.relateOpen && onRelateTouchstone && (
          <TouchstonePicker accentColor="#e599f7" header="Link a touchstone that often comes right before or after this one in your sets."
            targets={allTouchstones.filter((t) => t.id !== touchstone.id && t.category !== "rejected")}
            linkedIds={touchstone.relatedTouchstoneIds || []}
            search={h.relateSearch} setSearch={h.setRelateSearch}
            onSelect={(target) => { onRelateTouchstone(touchstone.id, target.id); h.setRelateOpen(false); }} />
        )}

        {touchstone.autofixResume && !llm.running && cpJob !== "running" && (
          <div className="tsd-overlap">
            <span>An Autofix ({touchstone.autofixResume.provider}) stopped at <b>{STEP_TITLE[touchstone.autofixResume.step] || touchstone.autofixResume.step}</b>
              {touchstone.autofixResume.at ? ` (${new Date(touchstone.autofixResume.at).toLocaleTimeString()})` : ""}. What it finished is kept.</span>
            <span className="tsd-inline">
              <button className="ts-btn small auto" onClick={llm.resumeAutofix}>Resume</button>
              <button className="ts-btn small ghost" onClick={llm.discardAutofix}>Discard</button>
            </span>
          </div>
        )}

        {cpJob === "running" && !llm.running && (
          <div className="tsd-panel running"><span className="tsd-spinner" aria-hidden="true" /> An Autofix is running on this touchstone (started earlier) — results land here when it's done.</div>
        )}

        {llm.running && (
          <div className="tsd-panel running">
            <span className="tsd-spinner" aria-hidden="true" />
            <b>{TASK_LABELS[llm.running.task]}</b> <span className="ts-muted">{llm.running.message}</span>
            <Elapsed since={llm.running.startedAt} />
          </div>
        )}

        {llm.paste && (
          <div className="tsd-panel">
            <div className="tsd-inline spread">
              <b>{TASK_LABELS[llm.paste.task]}{llm.paste.stepName && llm.paste.task === "autofix" ? ` — step: ${llm.paste.stepName}` : ""} · copy & paste</b>
              <button className="ts-btn small ghost" onClick={() => llm.setPaste(null)}>Cancel</button>
            </div>
            {(llm.paste.steps || []).length > 0 && <StepList steps={llm.paste.steps} />}
            <div className="ts-muted">
              {llm.paste.copied ? "This step's prompt is on your clipboard." : "Copy this step's prompt."}{" "}
              Paste it into your LLM{llm.paste.task === "autofix" ? " — keep using the same chat for every step —" : ""} then paste its whole reply below.
            </div>
            <div className="tsd-inline">
              <button className="ts-btn small" onClick={async () => { try { await navigator.clipboard.writeText(llm.paste.prompt); llm.setPaste((p) => ({ ...p, copied: true })); } catch { /* ignore */ } }}>
                Copy prompt again
              </button>
              <details className="tsd-details"><summary>Show prompt ({(llm.paste.prompt || "").length} chars)</summary>
                <textarea className="tsd-textarea" readOnly value={llm.paste.prompt || ""} onFocus={(e) => e.target.select()} />
              </details>
            </div>
            <textarea className="tsd-textarea" value={llm.paste.text} autoFocus placeholder="Paste the reply here (JSON, code block and all)…"
              onChange={(e) => llm.setPaste((p) => ({ ...p, text: e.target.value }))} />
            <div className="tsd-inline">
              <button className="ts-btn primary" onClick={llm.submitPaste} disabled={!llm.paste.text.trim()}>Apply reply</button>
            </div>
          </div>
        )}

        {llm.report && <ReportPanel report={llm.report} onClose={() => llm.setReport(null)} onNavigate={onNavigateToTouchstone} />}

        <Suggestions touchstone={touchstone} allTouchstones={allTouchstones} processing={processing}
          onMerge={onMergeTouchstone} onRelate={onRelateTouchstone} onNavigate={onNavigateToTouchstone}
          onAddToTouchstone={onAddToTouchstone} onRemoveInstance={onRemoveInstance} bitById={bitById}
          onDismiss={(id) => onUpdateTouchstoneEdits?.(touchstone.id, { autofixSuggestions: (touchstone.autofixSuggestions || []).filter((x) => x.touchstoneId !== id) })} />
      </header>

      {/* ── What the bit is ── */}
      <TouchstoneIdealText touchstone={touchstone} onUpdateTouchstoneEdits={onUpdateTouchstoneEdits} />

      <section className="tsd-section">
        <div className="tsd-section-head">
          <h3>Why matched</h3>
          {touchstone.center?.by && <span className="ts-muted">center set by {touchstone.center.by}</span>}
        </div>
        {touchstone.center?.premise && (
          <div className="tsd-center">
            <div><span className="ts-section-label">Premise</span> {touchstone.center.premise}</div>
            {touchstone.center.punchline && <div><span className="ts-section-label">Punchline</span> {touchstone.center.punchline}</div>}
          </div>
        )}
        {userReasons.length + llmReasons.length === 0 && <div className="ts-muted">No reasons yet.</div>}
        <ul className="tsd-reasons">
          {userReasons.map((r, i) => (
            <li key={`u-${i}`} className="user">
              <span className="ts-flag">yours</span><span>{r}</span>
              {onUpdateTouchstoneEdits && <button className="tsd-x" onClick={() => h.removeReason(r, -1)} title="Remove your reason">×</button>}
            </li>
          ))}
          {llmReasons.map((r, i) => (
            <li key={`l-${i}`}>
              <span>{r}</span>
              {onUpdateTouchstoneEdits && <button className="tsd-x" onClick={() => h.removeReason(r, i)} title="Remove (won't come back on refresh)">×</button>}
            </li>
          ))}
        </ul>
        {onUpdateTouchstoneEdits && (
          <div className="tsd-inline">
            <input className="tsd-input grow" value={h.newReason} onChange={(e) => h.setNewReason(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") h.addUserReason(); }} placeholder="Add your own reason these belong together…" />
            <button className="ts-btn" onClick={h.addUserReason} disabled={!h.newReason.trim()}>Add</button>
          </div>
        )}
        {rejectedReasons.length > 0 && (
          <details className="tsd-details" open={h.rejectedReasonsOpen} onToggle={(e) => h.setRejectedReasonsOpen(e.currentTarget.open)}>
            <summary>Removed reasons ({rejectedReasons.length})</summary>
            {rejectedReasons.map((r, i) => (
              <div key={i} className="tsd-inline spread removed">
                <span>{r}</span>
                <button className="ts-btn small ghost" onClick={() => h.unRejectReason(r)} title="Allow this reason to be regenerated">undo</button>
              </div>
            ))}
          </details>
        )}
      </section>

      {/* ── Every performance ── */}
      <section className="tsd-section">
        <div className="tsd-section-head">
          <h3>Performances <span className="mono ts-muted">{fitFilter ? `${performances.length} of ${instances.length}` : instances.length}</span></h3>
          <span className="tsd-inline">
            {fitFilter && (
              <button className="ts-btn small ghost" onClick={() => setFitFilter(null)}>
                {COMMUNION_STATUS_CONFIG[fitFilter].label} only ✕
              </button>
            )}
            <label className="ts-muted">Sort
              <select className="ts-select" value={perfSort} onChange={(e) => setPerfSort(e.target.value)}>
                {Object.entries(PERF_SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <button className="ts-btn small" onClick={() => setExpandedInstances(allOpen ? new Set() : new Set(performances.map((r) => r.inst.bitId)))}>
              {allOpen ? "Hide all text" : "Show all text"}
            </button>
          </span>
        </div>

        <div className="tsd-perfs">
          {performances.map(({ inst, bit }) => {
            const open = expandedInstances.has(inst.bitId);
            const isCore = coreIds.has(inst.bitId);
            const fit = inst.communionStatus || "purgatory";
            const fitCfg = COMMUNION_STATUS_CONFIG[fit] || COMMUNION_STATUS_CONFIG.purgatory;
            const relColor = REL_COLOR[inst.relationship] || "#888";
            const pct = instancePct(inst);
            return (
              <div key={inst.bitId} className={`tsd-perf ${isCore ? "core" : ""} ${open ? "open" : ""}`}>
                <div className="tsd-perf-row" onClick={() => h.toggleExpand(inst.bitId)} title={open ? "Hide text" : "Show text"}>
                  {onToggleCoreBit ? (
                    <button className={`tsd-star ${isCore ? "on" : ""}`} aria-pressed={isCore}
                      onClick={(e) => { e.stopPropagation(); onToggleCoreBit(touchstone.id, inst.bitId); }}
                      title={isCore ? "Core bit (anchor for prune/score) — click to unmark" : "Mark as a core bit (anchor for prune/score)"}>
                      {isCore ? "★" : "☆"}
                    </button>
                  ) : <span className="tsd-star" />}
                  <span className="mono tsd-perf-num">#{inst.instanceNumber}</span>
                  <div className="tsd-perf-body">
                    <div className="tsd-perf-title">
                      {applyCorrections(bit.title)}
                      {inst.externalVerdict && (
                        <span className={`ts-flag ${inst.externalVerdict.accepted === false || inst.externalVerdict.status === "damned" ? "warn" : "ok"} tsd-ext`}
                          title={`Judged by ${inst.externalVerdict.provider} (${inst.externalVerdict.kind === "verify" ? "why matched" : "commune"})${inst.externalVerdict.reasoning ? `: ${inst.externalVerdict.reasoning}` : ""} — local passes leave it alone`}>
                          {inst.externalVerdict.provider}{inst.externalVerdict.score != null ? ` ${inst.externalVerdict.score}` : ""}
                        </span>
                      )}
                    </div>
                    <div className="tsd-perf-sub">
                      <StyledFilename sourceFile={bit.sourceFile} />
                      {!open && bit.summary && <span className="tsd-perf-summary">{applyCorrections(bit.summary)}</span>}
                    </div>
                  </div>
                  <div className="tsd-perf-controls" onClick={(e) => e.stopPropagation()}>
                    <select className="tsd-pill-select" value={inst.relationship || "matched"} title="How this performance relates to the bit"
                      onChange={(e) => onUpdateInstanceRelationship?.(touchstone.id, inst.bitId, e.target.value)}
                      style={{ color: relColor, borderColor: `${relColor}55`, background: `${relColor}14` }}>
                      {RELATIONSHIP_OPTIONS.map((o) => <option key={o} value={o}>{o.replace("_", " ")}</option>)}
                    </select>
                    {onSaintInstance && (
                      <select className="tsd-pill-select" value={fit} title="Fit grade"
                        onChange={(e) => onSaintInstance(touchstone.id, inst.bitId, e.target.value)}
                        style={{ color: fitCfg.color, borderColor: fitCfg.border, background: fitCfg.bg }}>
                        {Object.entries(COMMUNION_STATUS_CONFIG).map(([k, v]) => <option key={k} value={k}>{v.icon} {v.label}</option>)}
                      </select>
                    )}
                    <span className="mono tsd-perf-pct" style={{ color: pct ? pctColor(pct) : undefined }}>{pct ? `${pct}%` : "—"}</span>
                    <button className="ts-btn small" onClick={() => onSelectBit(bit)} title="Open the bit">Detail</button>
                    {onGoToMix && <button className="ts-btn small" onClick={() => onGoToMix(bit)} title="Open in the transcript mixer">Mix</button>}
                    {onRemoveInstance && instances.length > 1 && (
                      <button className="ts-icon-btn bad" aria-label="Remove from touchstone" title="Remove from this touchstone"
                        onClick={() => { if (window.confirm(`Remove "${bit.title}" from this touchstone?`)) onRemoveInstance(touchstone.id, inst.bitId); }}>✕</button>
                    )}
                  </div>
                </div>
                {open && (
                  <div className="tsd-perf-open">
                    {bit.summary && <div className="tsd-perf-summary-full">{applyCorrections(bit.summary)}</div>}
                    {(inst.externalVerdict?.reasoning || inst.communionReasoning) && (
                      <div className="tsd-perf-verdict">
                        <span className="ts-section-label">{inst.externalVerdict?.reasoning ? `${inst.externalVerdict.provider} verdict` : "Fit reasoning"}</span>{" "}
                        {inst.externalVerdict?.reasoning || inst.communionReasoning}
                      </div>
                    )}
                    {bit.fullText && <div className="tsd-perf-text">{applyCorrections(bit.fullText)}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Connections & corrections ── */}
      <div className="tsd-more">
        {onUpdateTouchstoneEdits && (
          <details className="tsd-section tsd-details" open={h.correctionsOpen} onToggle={(e) => h.setCorrectionsOpen(e.currentTarget.open)}>
            <summary>
              <h3>Word corrections <span className="mono ts-muted">{corrections.length}</span></h3>
              {!h.correctionsOpen && corrections.length > 0 && (
                <span className="tsd-inline wrap">{corrections.map((c, i) => <span key={i} className="ts-flag">{c.from} → {c.to}</span>)}</span>
              )}
            </summary>
            {corrections.map((c, i) => (
              <div className="tsd-inline" key={i}>
                <span className="tsd-strike">{c.from}</span><span className="ts-muted">→</span><span className="tsd-fixed">{c.to}</span>
                <button className="tsd-x" onClick={() => h.removeCorrection(i)} aria-label="Remove correction">×</button>
              </div>
            ))}
            <div className="tsd-inline">
              <input className="tsd-input" value={h.newCorrFrom} onChange={(e) => h.setNewCorrFrom(e.target.value)} placeholder="Wrong word" />
              <span className="ts-muted">→</span>
              <input className="tsd-input" value={h.newCorrTo} onChange={(e) => h.setNewCorrTo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") h.addCorrection(); }} placeholder="Correct word" />
              <button className="ts-btn" onClick={h.addCorrection} disabled={!h.newCorrFrom.trim() || !h.newCorrTo.trim()}>Add</button>
            </div>
            <div className="ts-muted">Applied to the text shown here and to text sent to the LLM.</div>
          </details>
        )}

        {relatedTs.length > 0 && (
          <details className="tsd-section tsd-details" open={h.flowNeighborsOpen} onToggle={(e) => h.setFlowNeighborsOpen(e.currentTarget.open)}>
            <summary><h3>Flow neighbors <span className="mono ts-muted">{relatedTs.length}</span></h3></summary>
            {relatedTs.map((rt) => (
              <div key={rt.id} className="tsd-link-row" onClick={() => onNavigateToTouchstone?.(rt.id)}>
                <span className="ts-row-name"><KeywordBadge keyword={rt.keyword} /><span>{rt.name}</span></span>
                <span className={`tsd-status small ${rt.category}`}>{rt.category}</span>
                {onUnrelateTouchstone && (
                  <button className="tsd-x" onClick={(e) => { e.stopPropagation(); onUnrelateTouchstone(touchstone.id, rt.id); }} title="Unlink flow neighbor">×</button>
                )}
              </div>
            ))}
          </details>
        )}

        {matchedNotes.length > 0 && (
          <details className="tsd-section tsd-details" open={h.matchedNotesOpen} onToggle={(e) => h.setMatchedNotesOpen(e.currentTarget.open)}>
            <summary><h3>Notes <span className="mono ts-muted">{matchedNotes.length}</span></h3></summary>
            {matchedNotes.map((note) => (
              <div key={note.id} className="tsd-link-row note" onClick={() => onGoToNote?.(note)} style={{ cursor: onGoToNote ? "pointer" : "default" }}>
                <div className="tsd-inline wrap">
                  <b>{note.title || "Untitled"}</b>
                  {(note.tags || []).length > 0 && <span className="ts-flag">{note.tags[0]}</span>}
                  <span className="ts-muted">{note.source}</span>
                  {note.matchScore != null && <span className="mono ts-muted">{Math.round(note.matchScore * 100)}%</span>}
                </div>
                {note.text && <div className="tsd-note-text">{note.text}</div>}
              </div>
            ))}
          </details>
        )}
      </div>
    </article>
  );
}

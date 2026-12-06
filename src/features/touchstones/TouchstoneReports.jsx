import { useEffect, useState } from "react";
import { KeywordBadge } from "./touchstoneShared";

const TASK_NAMES = { autofix: "Autofix", verify: "Why Matched", commune: "Commune", synthesize: "Synthesize" };
const VERDICT_TONE = {
  same_bit: "ok", evolved: "ok", blessed: "gold", accepted: "ok", sainted: "ok",
  related: "warn", damned: "warn", overlap: "warn",
  unrelated: "bad", removed: "bad", rejected: "bad", same: "info", distinct: "dim",
};
const pretty = (v) => String(v || "").replace(/_/g, " ");

export function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return <span className="mono ts-muted">{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}</span>;
}

const STEP_LABELS = { precheck: "Pre-check", center: "Center", judge: "Judge", ideal: "Ideal text", prune: "Prune", erode: "Erode", overlap: "Overlap", name: "Name" };

/** Autofix steps done so far: name, what happened, time taken. */
export function StepList({ steps }) {
  return (
    <ol className="tsd-steps">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="tsd-chip ok">{STEP_LABELS[s.step] || s.step}</span>
          <span className="tsd-step-status">{s.status}</span>
          {s.ms ? <span className="mono ts-muted">{s.ms < 1000 ? `${s.ms}ms` : `${(s.ms / 1000).toFixed(1)}s`}</span> : null}
        </li>
      ))}
    </ol>
  );
}

const fmtMs = (ms) => (!ms ? "" : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`);
const clip = (t, n = 140) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : t);
const SHOW = 8;

/**
 * What an LLM pass changed — compact: the outcome, the center, and only what changed (merges,
 * performances that left or were marked for pruning). Every verdict and the raw reply fold away.
 */
export function ReportPanel({ report, onClose, onNavigate }) {
  const [more, setMore] = useState(false);
  const task = TASK_NAMES[report.task] || report.task;
  if (report.error) {
    return (
      <div className="tsd-panel bad">
        <div className="tsd-inline spread">
          <b>{task} failed</b>
          <button className="ts-btn small ghost" onClick={onClose}>Close</button>
        </div>
        <div className="tsd-report-error">{report.error}</div>
      </div>
    );
  }
  const bits = report.bits || [];
  // What changed for performances: left (removed / already elsewhere / pruned) or marked for pruning
  const left = bits.filter((b) => String(b.action).startsWith("removed"));
  const marked = bits.filter((b) => String(b.action).includes("damned"));
  const prunedTitles = new Set([...left, ...marked].map((b) => b.title));
  const prunedExtra = ((report.prune || {}).bits || []).filter((t) => !prunedTitles.has(t));
  const changes = [
    ...left.map((b) => ({ key: b.bitId, title: b.title, tag: b.elsewhere ? `still in "${b.elsewhere}"` : "removed", tone: b.elsewhere ? "dim" : "bad", why: b.reasoning })),
    ...marked.map((b) => ({
      key: b.bitId, title: b.title, tone: "bad", why: b.reasoning,
      tag: report.prune ? (report.prune.bits || []).includes(b.title) ? "pruned" : "damned" : "marked for pruning",
    })),
    ...prunedExtra.map((t) => ({ key: `p-${t}`, title: t, tag: "pruned (text)", tone: "bad" })),
  ];
  const review = bits.filter((b) => String(b.action).includes("purgatory"));
  const merged = report.merged || [];
  const shown = more ? changes : changes.slice(0, SHOW);

  return (
    <div className="tsd-panel report">
      <div className="tsd-inline spread">
        <span><b>{task}</b> <span className="ts-muted">· {report.provider}{report.duration_ms ? ` · ${fmtMs(report.duration_ms)}` : ""}</span></span>
        <button className="ts-btn small ghost" onClick={onClose}>Close</button>
      </div>
      <div className="tsd-report-status">{report.status}</div>
      {(report.steps || []).length > 0 && (
        <div className="tsd-step-chips">
          {report.steps.map((st, i) => (
            <span key={i} className="tsd-chip ok" title={st.status}>{STEP_LABELS[st.step] || st.step}{st.ms ? ` ${fmtMs(st.ms)}` : ""}</span>
          ))}
        </div>
      )}

      {report.center?.premise && (
        <div className="tsd-center">
          <div><span className="ts-section-label">Premise</span> {report.center.premise}</div>
          {report.center.punchline && <div><span className="ts-section-label">Punchline</span> {report.center.punchline}</div>}
        </div>
      )}

      {report.naming && (
        <div className="tsd-report-naming">
          <span className="ts-section-label">Named</span>
          {report.naming.keyword && <KeywordBadge keyword={report.naming.keyword} />}
          <b>{report.naming.title}</b>
          {report.naming.keptTitle && <span className="ts-muted">(your title kept — suggested “{report.naming.suggested}”)</span>}
          {(report.naming.themeTags || []).map((t) => <span key={t} className="ts-theme static">{t}</span>)}
        </div>
      )}

      {report.rejected && (
        <div className="tsd-report-merges bad">Too few performances held up, so this possible touchstone was <b>rejected</b>. Restore it from the Rejected list if you disagree.</div>
      )}
      {report.warning && <div className="tsd-report-merges warn">{report.warning}</div>}
      {((report.moved || []).length > 0 || (report.linked || []).length > 0) && (
        <div className="tsd-report-merges">
          {(report.moved || []).map((m) => (
            <div key={`m-${m.other}`}>Moved {m.count} bit(s) to <button className="tsd-linkish" onClick={() => onNavigate?.(m.other)}>{m.name}</button>.</div>
          ))}
          {(report.linked || []).length > 0 && (
            <div>Linked as related: {report.linked.map((l, i) => (
              <span key={l.other}>{i ? ", " : ""}<button className="tsd-linkish" onClick={() => onNavigate?.(l.other)}>{l.name}</button></span>
            ))}.</div>
          )}
        </div>
      )}

      {(merged.length > 0 || report.mergedInto) && (
        <div className="tsd-report-merges">
          {report.mergedInto && <div>This touchstone was a duplicate and was merged into <b>{report.mergedInto.name}</b> (you're looking at it now).</div>}
          {merged.filter((m) => !report.mergedInto || m.other !== report.mergedInto.id).map((m) => (
            <div key={m.other}>Merged duplicate <button className="tsd-linkish" onClick={() => onNavigate?.(m.other)}>{m.name}</button> in (+{m.joined} bits).</div>
          ))}
        </div>
      )}

      {changes.length > 0 && (
        <div>
          <div className="ts-section-label">Left or leaving this touchstone ({changes.length})</div>
          <div className="tsd-report-bits">
            {shown.map((c) => (
              <div key={c.key} className="tsd-report-line">
                <span className="tsd-report-title">{c.title}</span>
                <span className={`tsd-chip ${c.tone}`}>{c.tag}</span>
                {c.why && <span className="tsd-report-why" title={c.why}>{clip(c.why)}</span>}
              </div>
            ))}
          </div>
          {changes.length > SHOW && (
            <button className="ts-btn small ghost" onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show all ${changes.length}`}</button>
          )}
        </div>
      )}
      {review.length > 0 && (
        <div className="ts-muted">Kept for your review (purgatory): {review.map((b) => b.title).join(" · ")}</div>
      )}
      {report.ideal && (
        <details className="tsd-details">
          <summary>Ideal text {report.ideal.applied ? "updated" : "saved as a version (yours is hand-edited)"}</summary>
          {report.ideal.text && <div className="tsd-pre">{report.ideal.text}</div>}
        </details>
      )}
      {report.unjudged > 0 && <div className="ts-muted">{report.unjudged} performance(s) couldn't be judged (model error) and were left as they were.</div>}

      {(bits.length > 0 || report.raw) && (
        <details className="tsd-details">
          <summary>Details — every verdict{report.raw ? " and the raw reply" : ""}</summary>
          {bits.map((b) => (
            <div key={b.bitId} className="tsd-report-line">
              <span className="tsd-report-title">{b.title}</span>
              <span className={`tsd-chip ${VERDICT_TONE[b.verdict] || "dim"}`}>{pretty(b.verdict)}{b.score != null ? ` ${b.score}` : ""}</span>
              {b.reasoning && <span className="tsd-report-why">{b.reasoning}</span>}
            </div>
          ))}
          {(report.overlaps || []).length > 0 && (
            <div className="ts-muted">Compared with: {report.overlaps.map((o) => `${o.name} (${o.verdict})`).join(" · ")}</div>
          )}
          {report.prune?.status && <div className="ts-muted">Prune: {report.prune.status}</div>}
          {report.raw && <div className="tsd-pre">{report.raw}</div>}
        </details>
      )}
    </div>
  );
}

/** Merge / move / link suggestions left by Autofix (kept on the touchstone until acted on or dismissed). */
export function Suggestions({ touchstone, allTouchstones, processing, onMerge, onRelate, onNavigate, onAddToTouchstone, onRemoveInstance, onDismiss, bitById }) {
  const list = (touchstone.autofixSuggestions || [])
    .map((s) => ({ ...s, other: allTouchstones.find((t) => t.id === s.touchstoneId) }))
    .filter((s) => s.other);
  if (!list.length) return null;
  const related = new Set(touchstone.relatedTouchstoneIds || []);

  const merge = async (fromId, intoId, label, s) => {
    const trusted = !!s.by && s.by !== "local";
    if (!window.confirm(trusted ? `${label}? ${s.by} called them the same joke, so all bits join without another check.` : `${label}? The local model checks each bit belongs.`)) return;
    const res = await onMerge(fromId, intoId, { trusted, by: s.by });
    if (res && (res.accepted > 0 || res.alreadyMerged)) {
      if (fromId === touchstone.id) onNavigate?.(intoId);
      else onDismiss(fromId);
    }
  };
  const move = (s) => {
    const ids = (s.bitIds || []).filter((b) => touchstone.bitIds.includes(b) && !(s.other.bitIds || []).includes(b));
    if (!ids.length || !window.confirm(`Move ${ids.length} performance(s) to "${s.other.name}"?`)) return;
    for (const b of ids) {
      onAddToTouchstone(b, s.other.id);
      onRemoveInstance(touchstone.id, b);
    }
    onDismiss(s.touchstoneId);
  };

  return (
    <div className="tsd-panel suggestions">
      <div className="ts-section-label">Autofix suggestions</div>
      {list.map((s) => (
        <div key={s.touchstoneId} className="tsd-suggestion">
          <div className="tsd-inline wrap">
            <span className={`tsd-chip ${VERDICT_TONE[s.verdict] || "dim"}`}>{s.verdict === "same" ? "same joke" : s.verdict}</span>
            <button className="tsd-linkish" onClick={() => onNavigate?.(s.other.id)}>
              <KeywordBadge keyword={s.other.keyword} /> {s.other.name}
            </button>
            <span className="ts-muted">{s.other.category} · {(s.other.bitIds || []).length}×{s.by ? ` · per ${s.by}` : ""}</span>
          </div>
          {s.reasoning && <div className="tsd-report-why">{s.reasoning}</div>}
          {s.verdict === "overlap" && (s.bitIds || []).length > 0 && (
            <div className="ts-muted">Belong there: {s.bitIds.map((b) => bitById.get(b)?.title || b).join(" · ")}</div>
          )}
          <div className="tsd-inline wrap">
            {s.verdict === "same" && onMerge && (
              <>
                <button className="ts-btn small" disabled={processing} onClick={() => merge(touchstone.id, s.other.id, `Merge "${touchstone.name}" into "${s.other.name}"`, s)}>Merge this into it</button>
                <button className="ts-btn small" disabled={processing} onClick={() => merge(s.other.id, touchstone.id, `Merge "${s.other.name}" into "${touchstone.name}"`, s)}>Merge it into this</button>
              </>
            )}
            {s.verdict === "overlap" && onAddToTouchstone && onRemoveInstance && (s.bitIds || []).length > 0 && (() => {
              const movable = s.bitIds.filter((b) => touchstone.bitIds.includes(b) && !(s.other.bitIds || []).includes(b));
              return movable.length > 0
                ? <button className="ts-btn small" onClick={() => move(s)}>Move {movable.length} bit(s) there</button>
                : <span className="ts-flag ok">bits already moved</span>;
            })()}
            {onRelate && (related.has(s.other.id)
              ? <span className="ts-flag ok">linked as related</span>
              : <button className="ts-btn small" onClick={() => onRelate(touchstone.id, s.other.id)}>Link as related</button>)}
            <button className="ts-btn small ghost" onClick={() => onDismiss(s.touchstoneId)}>Dismiss</button>
          </div>
        </div>
      ))}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { getGenreHistory, getGenres } from "../../api/jobs";
import { REVISION_EVENT } from "../../app/useVaultLiveSync";
import { GENRE_CAT_COLORS, KIND_BY_ID } from "../notes/noteKinds";
import "./GenreHistory.css";

/**
 * Classifications over time: every genre verdict any model made for a note or a touchstone
 * premise, and every note-kind verdict (Fragment / Premise / …), kept after later runs overwrite it. Compare two sources (a model's latest verdict,
 * or an item's first/latest verdict): where each item's main genre went (flow), how often each
 * genre is used (shares), how runs drift (trend), and which items changed (list).
 */

const PSEUDO = [
  { id: "@first", label: "first verdict" },
  { id: "@prev", label: "previous verdict" },
  { id: "@latest", label: "latest verdict" },
];
const MAX_NODES = 12; // per side of the flow; the rest fold into "other"
const catOf = (id) => String(id || "").split(".")[0];
const colorOf = (id) => (id === "other" ? "var(--text-dim)" : KIND_BY_ID[id]?.color || GENRE_CAT_COLORS[catOf(id)] || "var(--text-dim)");
const pct = (x) => `${Math.round(x * 100)}%`;
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—");

/** One target's verdicts, oldest first → the one a source picks (or null). */
function pick(verdicts, source) {
  if (!verdicts.length) return null;
  if (source === "@first") return verdicts[0];
  if (source === "@latest") return verdicts[verdicts.length - 1];
  if (source === "@prev") return verdicts.length > 1 ? verdicts[verdicts.length - 2] : null;
  for (let i = verdicts.length - 1; i >= 0; i--) if (verdicts[i].provider === source) return verdicts[i];
  return null;
}

/** The flow diagram: left = the "from" source's main genre, right = the "to" source's. */
function FlowDiagram({ pairs, keyOf, nameOf, focus, onFocus, selected, onSelect }) {
  const [hover, setHover] = useState(null);
  const layout = useMemo(() => {
    const count = (side) => {
      const c = new Map();
      for (const p of pairs) c.set(keyOf(p[side]), (c.get(keyOf(p[side])) || 0) + 1);
      const sorted = [...c.entries()].sort((a, b) => b[1] - a[1]);
      const keep = new Set(sorted.slice(0, MAX_NODES).map(([k]) => k));
      return { keep, fold: (k) => (keep.has(k) ? k : "other") };
    };
    const L = count("a"), R = count("b");
    const links = new Map();
    for (const p of pairs) {
      const s = L.fold(keyOf(p.a)), t = R.fold(keyOf(p.b));
      const k = `${s}→${t}`;
      if (!links.has(k)) links.set(k, { s, t, items: [] });
      links.get(k).items.push(p);
    }
    const nodes = (side) => {
      const m = new Map();
      for (const l of links.values()) { const k = l[side]; m.set(k, (m.get(k) || 0) + l.items.length); }
      return [...m.entries()].sort((a, b) => (a[0] === "other") - (b[0] === "other") || b[1] - a[1]).map(([id, n]) => ({ id, n }));
    };
    const left = nodes("s"), right = nodes("t");
    const W = 960, NODE_W = 10, GAP = 6, M = 230, top = 8, LABEL_H = 15;
    const rows = Math.max(left.length, right.length);
    const H = Math.max(280, rows * 30 + 40);
    const scale = (H - top * 2 - (GAP + LABEL_H) * (rows - 1)) / Math.max(1, pairs.length);
    const place = (list, x) => {
      let y = top;
      const out = new Map();
      for (const n of list) {
        const h = Math.max(2, n.n * scale);
        const slot = Math.max(h, LABEL_H); // small nodes keep room for their label
        out.set(n.id, { ...n, x, y: y + (slot - h) / 2, h, offIn: 0, offOut: 0, slotEnd: y + slot });
        y += slot + GAP;
      }
      return out;
    };
    const ln = place(left, M), rn = place(right, W - M - NODE_W);
    // ribbons: ordered so they cross as little as possible
    const order = (m) => new Map([...m.keys()].map((k, i) => [k, i]));
    const lo = order(ln), ro = order(rn);
    const ribbons = [...links.values()]
      .sort((a, b) => lo.get(a.s) - lo.get(b.s) || ro.get(a.t) - ro.get(b.t))
      .map((l) => {
        const h = l.items.length * scale;
        const sn = ln.get(l.s), tn = rn.get(l.t);
        const y0 = sn.y + sn.offOut; sn.offOut += h;
        return { ...l, h, y0, tn };
      });
    for (const r of [...ribbons].sort((a, b) => ro.get(a.t) - ro.get(b.t) || lo.get(a.s) - lo.get(b.s))) {
      r.y1 = r.tn.y + r.tn.offIn; r.tn.offIn += r.h;
    }
    const bottom = (m) => Math.max(0, ...[...m.values()].map((n) => n.slotEnd));
    return { W, H: Math.max(bottom(ln), bottom(rn)) + top, NODE_W, ln, rn, ribbons, M };
  }, [pairs, keyOf]);

  const { W, H, NODE_W, ln, rn, ribbons } = layout;
  const x0 = layout.M + NODE_W, x1 = W - layout.M - NODE_W, xm = (x0 + x1) / 2;
  const lit = (r) => (selected ? selected === `${r.s}→${r.t}` : hover ? hover.key === `${r.s}→${r.t}` : focus ? r.s === focus || r.t === focus : true);
  const label = (n, side) => {
    const nm = n.id === "other" ? "other" : nameOf(n.id);
    const short = nm.length > 26 ? `${nm.slice(0, 25)}…` : nm;
    return (
      <text key={`${side}${n.id}`} x={side === "l" ? n.x - 8 : n.x + NODE_W + 8} y={n.y + n.h / 2} dy="0.35em"
        textAnchor={side === "l" ? "end" : "start"} className={`gh-node-label ${focus === n.id ? "on" : ""}`}
        onClick={() => onFocus(focus === n.id ? null : n.id)}>
        <title>{`${nm} — ${n.n} (click to follow this genre)`}</title>
        {short} <tspan className="gh-node-n">{n.n}</tspan>
      </text>
    );
  };
  return (
    <div className="gh-flow-wrap" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="gh-flow" role="img" aria-label="Flow of each item's main genre from one source to the other">
        {ribbons.map((r) => {
          const key = `${r.s}→${r.t}`;
          const d = `M${x0},${r.y0} C${xm},${r.y0} ${xm},${r.y1} ${x1},${r.y1} L${x1},${r.y1 + r.h} C${xm},${r.y1 + r.h} ${xm},${r.y0 + r.h} ${x0},${r.y0 + r.h} Z`;
          return (
            <path key={key} d={d} className={`gh-ribbon ${r.s === r.t ? "same" : ""} ${lit(r) ? "lit" : ""}`} style={{ "--rc": colorOf(r.s) }}
              onMouseMove={(e) => {
                const box = e.currentTarget.ownerSVGElement.getBoundingClientRect();
                setHover({ key, r, x: e.clientX - box.left, y: e.clientY - box.top });
              }}
              onClick={() => onSelect(selected === key ? null : key)} />
          );
        })}
        {[...ln.values()].map((n) => <rect key={`l${n.id}`} x={n.x} y={n.y} width={NODE_W} height={n.h} rx="2" fill={colorOf(n.id)} />)}
        {[...rn.values()].map((n) => <rect key={`r${n.id}`} x={n.x} y={n.y} width={NODE_W} height={n.h} rx="2" fill={colorOf(n.id)} />)}
        {[...ln.values()].map((n) => label(n, "l"))}
        {[...rn.values()].map((n) => label(n, "r"))}
      </svg>
      {hover && (
        <div className="gh-tip" style={{ left: hover.x, top: hover.y }}>
          <b>{hover.r.s === "other" ? "other" : nameOf(hover.r.s)}</b> → <b>{hover.r.t === "other" ? "other" : nameOf(hover.r.t)}</b>
          <div>{hover.r.items.length} item{hover.r.items.length === 1 ? "" : "s"}{hover.r.s === hover.r.t ? " · unchanged" : ""} — click to list them</div>
        </div>
      )}
    </div>
  );
}

/** Share of items each source puts in each genre: a ring for "from", a dot for "to". */
function Shares({ rows, nameOf, focus, onFocus, labelA, labelB }) {
  const max = Math.max(0.01, ...rows.flatMap((r) => [r.a, r.b]));
  return (
    <div className="gh-shares" role="table" aria-label="Share of items per genre">
      <div className="gh-share-legend" aria-hidden="true">
        <span><i className="gh-mark ring" /> {labelA}</span><span><i className="gh-mark dot" /> {labelB}</span>
      </div>
      {rows.map((r) => (
        <button key={r.id} role="row" className={`gh-share ${focus === r.id ? "on" : ""}`} onClick={() => onFocus(focus === r.id ? null : r.id)}
          title={`${nameOf(r.id)}: ${labelA} ${pct(r.a)} (${r.na}) → ${labelB} ${pct(r.b)} (${r.nb})`}>
          <span className="gh-share-name" role="cell"><i className="gh-swatch" style={{ background: colorOf(r.id) }} />{nameOf(r.id)}</span>
          <span className="gh-share-track" role="cell">
            <span className="gh-share-span" style={{ left: `${(Math.min(r.a, r.b) / max) * 100}%`, width: `${(Math.abs(r.a - r.b) / max) * 100}%` }} />
            <i className="gh-mark ring" style={{ left: `${(r.a / max) * 100}%` }} />
            <i className="gh-mark dot" style={{ left: `${(r.b / max) * 100}%` }} />
          </span>
          <span className="gh-share-val" role="cell">{pct(r.a)} → {pct(r.b)}</span>
        </button>
      ))}
    </div>
  );
}

export function GenreHistory({ onGoToTouchstone }) {
  const [data, setData] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState(null);
  const [facetPick, setFacet] = useState(null); // genre | kind; until picked: whichever ran last
  const [scopePick, setScope] = useState("note"); // note | touchstone | all
  const [levelPick, setLevel] = useState("genre"); // genre | category
  const facet = facetPick || [...(data?.rows || [])].reverse().find((r) => !r.seeded)?.facet || "genre";
  const isKind = facet === "kind";
  const scope = isKind ? "note" : scopePick; // kinds are for notes only
  const level = isKind ? "genre" : levelPick;
  const word = isKind ? "kind" : level; // what one verdict is called
  const [countAll, setCountAll] = useState(false); // shares: main genre only, or every genre given
  const [from, setFrom] = useState(null);
  const [to, setTo] = useState(null);
  const [focus, setFocus] = useState(null);
  const [selected, setSelected] = useState(null);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [showN, setShowN] = useState(50);

  const load = () => getGenreHistory().then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    getGenres().then(setCatalog).catch(() => {});
    let t = null;
    const onRev = () => { clearTimeout(t); t = setTimeout(load, 800); }; // a run writes in batches: settle first
    window.addEventListener(REVISION_EVENT, onRev);
    return () => { window.removeEventListener(REVISION_EVENT, onRev); clearTimeout(t); };
  }, []);

  const names = useMemo(() => {
    const m = {};
    for (const c of catalog?.categories || []) { m[c.id] = c.name; for (const g of c.genres) m[g.id] = g.name; }
    return m;
  }, [catalog]);
  const nameOf = (id) => names[id] || (id === "null" ? "not comedy" : id);

  const rows = useMemo(() => (data?.rows || []).filter((r) => (r.facet || "genre") === facet && (scope === "all" || r.type === scope) && r.genres?.length), [data, scope, facet]);
  const byTarget = useMemo(() => {
    const m = new Map();
    for (const r of rows) { const k = `${r.type}:${r.target}`; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    return m;
  }, [rows]);
  const providers = useMemo(() => {
    const c = new Map();
    for (const r of rows) c.set(r.provider, (c.get(r.provider) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  }, [rows]);
  // Defaults: local → gemini when both exist; else previous → latest
  const A = from || (providers.includes("local") && providers.some((p) => p !== "local") ? "local" : "@prev");
  const B = to || (A === "local" ? providers.find((p) => p !== "local") : "@latest");
  const sourceLabel = (s) => PSEUDO.find((p) => p.id === s)?.label || s;

  const keyOf = useMemo(() => (v) => (level === "category" ? catOf(v.genres[0].id) : v.genres[0].id), [level]);
  const pairs = useMemo(() => {
    const out = [];
    for (const [k, vs] of byTarget) {
      const a = pick(vs, A), b = pick(vs, B);
      if (a && b && a.id !== b.id) out.push({ key: k, type: vs[0].type, target: vs[0].target, a, b });
    }
    return out;
  }, [byTarget, A, B]);
  const changed = useMemo(() => pairs.filter((p) => keyOf(p.a) !== keyOf(p.b)), [pairs, keyOf]);

  const shares = useMemo(() => {
    const n = Math.max(1, pairs.length);
    const ca = new Map(), cb = new Map();
    const ids = (v) => {
      const gs = countAll ? v.genres : v.genres.slice(0, 1);
      return [...new Set(gs.map((g) => (level === "category" ? catOf(g.id) : g.id)))];
    };
    for (const p of pairs) {
      for (const id of ids(p.a)) ca.set(id, (ca.get(id) || 0) + 1);
      for (const id of ids(p.b)) cb.set(id, (cb.get(id) || 0) + 1);
    }
    return [...new Set([...ca.keys(), ...cb.keys()])]
      .map((id) => ({ id, na: ca.get(id) || 0, nb: cb.get(id) || 0, a: (ca.get(id) || 0) / n, b: (cb.get(id) || 0) / n }))
      .sort((x, y) => Math.max(y.a, y.b) - Math.max(x.a, x.b))
      .slice(0, level === "category" ? 10 : 16);
  }, [pairs, countAll, level]);

  // Trend: each run's mix (runs before the history began are grouped per provider)
  const focusId = focus || shares[0]?.id;
  const runs = useMemo(() => {
    const m = new Map();
    const runSize = new Map();
    for (const r of rows) if (r.run) runSize.set(r.run, (runSize.get(r.run) || 0) + 1);
    for (const r of rows) {
      // one-item runs (a single note/touchstone re-done) fold into one row per model
      const k = !r.run ? `seed:${r.provider}` : runSize.get(r.run) < 3 ? `single:${r.provider}` : r.run;
      if (!m.has(k)) m.set(k, { id: k, provider: r.provider, model: r.model, seeded: !r.run, single: k.startsWith("single:"), at: r.at, items: [] });
      const g = m.get(k);
      g.items.push(r);
      if (r.at && (!g.at || r.at < g.at)) g.at = r.at;
    }
    const k = (v) => (level === "category" ? catOf(v.genres[0].id) : v.genres[0].id);
    return [...m.values()].map((g) => {
      const c = new Map();
      for (const v of g.items) c.set(k(v), (c.get(k(v)) || 0) + 1);
      const top = [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      return { ...g, n: g.items.length, top, focusShare: (c.get(focusId) || 0) / g.items.length };
    }).sort((a, b) => (a.at || "").localeCompare(b.at || ""));
  }, [rows, level, focusId]);

  const listed = useMemo(() => {
    let l = onlyChanged ? changed : pairs;
    if (selected) { const [s, t] = selected.split("→"); l = pairs.filter((p) => (s === "other" || keyOf(p.a) === s) && (t === "other" || keyOf(p.b) === t)); }
    else if (focus) l = l.filter((p) => keyOf(p.a) === focus || keyOf(p.b) === focus);
    return [...l].sort((x, y) => (y.b.at || "").localeCompare(x.b.at || ""));
  }, [pairs, changed, onlyChanged, selected, focus, keyOf]);

  const labelFor = (p) => data?.labels?.[p.key] || p.target;
  const genreList = (v) => v.genres.map((g) => nameOf(level === "category" ? catOf(g.id) : g.id)).filter((x, i, a) => a.indexOf(x) === i).join(", ");
  const sourceOptions = [...providers.map((p) => ({ id: p, label: p })), ...PSEUDO];
  const total = rows.length;

  return (
    <div className="gh">
      <div className="gh-head">
        <h3 className="gh-title">Classifications over time<span className="gh-count">{total} verdicts · {byTarget.size} items · {providers.join(", ") || "no runs yet"}</span></h3>
        <button className="gh-refresh" onClick={load} title="Reload the history">↻</button>
      </div>
      {error && <div className="gh-empty">Couldn't load the history: {error}</div>}

      <div className="gh-controls">
        <div className="gh-seg" role="radiogroup" aria-label="What">
          {[["genre", "Genres"], ["kind", "Kinds"]].map(([id, l]) => (
            <button key={id} role="radio" aria-checked={facet === id} className={facet === id ? "on" : ""}
              onClick={() => { setFacet(id); setFrom(null); setTo(null); setFocus(null); setSelected(null); }}>{l}</button>
          ))}
        </div>
        {!isKind && <div className="gh-seg" role="radiogroup" aria-label="Items">
          {[["note", "Notes"], ["touchstone", "Touchstones"], ["all", "Both"]].map(([id, l]) => (
            <button key={id} role="radio" aria-checked={scope === id} className={scope === id ? "on" : ""}
              onClick={() => { setScope(id); setSelected(null); }}>{l}</button>
          ))}
        </div>}
        <label className="gh-field">from
          <select value={A} onChange={(e) => { setFrom(e.target.value); setSelected(null); }}>
            {sourceOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        <span className="gh-arrow">→</span>
        <label className="gh-field">to
          <select value={B || ""} onChange={(e) => { setTo(e.target.value); setSelected(null); }}>
            {sourceOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        {!isKind && <div className="gh-seg" role="radiogroup" aria-label="Level">
          {[["genre", "Genres"], ["category", "Categories"]].map(([id, l]) => (
            <button key={id} role="radio" aria-checked={level === id} className={level === id ? "on" : ""}
              onClick={() => { setLevel(id); setFocus(null); setSelected(null); }}>{l}</button>
          ))}
        </div>}
      </div>

      {!pairs.length ? (
        <div className="gh-empty">
          Nothing to compare yet: no item has a verdict from both <b>{sourceLabel(A)}</b> and <b>{sourceLabel(B || "—")}</b>.
          Run {isKind ? "Categorize / Re-categorize" : "genres"} with another model (Notes → Actions{isKind ? "" : ", or Premises & Punchlines above"}) and the changes show up here.
        </div>
      ) : (
        <>
          <div className="gh-summary">
            <div><b>{pairs.length}</b> items judged by both</div>
            <div><b>{pct(1 - changed.length / pairs.length)}</b> kept the same {isKind ? "kind" : `main ${level}`}</div>
            <div><b>{changed.length}</b> changed</div>
            {focusId && <div className="gh-focus">following <i className="gh-swatch" style={{ background: colorOf(focusId) }} /><b>{nameOf(focusId)}</b>
              {focus && <button onClick={() => setFocus(null)} aria-label="Stop following">×</button>}</div>}
          </div>

          <div className="gh-section-label">Where each {isKind ? "note's kind" : `item's main ${level}`} went <span>{sourceLabel(A)} → {sourceLabel(B)} · click a name to follow it, a band to list its items</span></div>
          <FlowDiagram pairs={pairs} keyOf={keyOf} nameOf={nameOf} focus={focus} onFocus={(f) => { setFocus(f); setSelected(null); }}
            selected={selected} onSelect={setSelected} />

          <div className="gh-grid">
            <div>
              <div className="gh-section-label">Share of items per {word}
                {!isKind && <label className="gh-check"><input type="checkbox" checked={countAll} onChange={(e) => setCountAll(e.target.checked)} /> count every {level} given, not just the main one</label>}
              </div>
              <Shares rows={shares} nameOf={nameOf} focus={focus} onFocus={(f) => { setFocus(f); setSelected(null); }}
                labelA={sourceLabel(A)} labelB={sourceLabel(B)} />
            </div>
            <div>
              <div className="gh-section-label">Runs over time <span>share of items whose {isKind ? "kind" : `main ${level}`} is <b>{nameOf(focusId)}</b></span></div>
              <table className="gh-runs">
                <thead><tr><th>When</th><th>Model</th><th>Items</th><th>{nameOf(focusId)}</th><th>Top</th></tr></thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td>{r.seeded ? <span title="Classified before the history began">before</span>
                        : r.single ? <span title="Items re-done one or two at a time">one-offs</span> : fmtDay(r.at)}</td>
                      <td>{r.provider}{r.model && !r.single ? <span className="gh-dim"> · {r.model}</span> : ""}</td>
                      <td className="mono">{r.n}</td>
                      <td><span className="gh-bar"><span style={{ width: pct(r.focusShare), background: colorOf(focusId) }} /></span><span className="mono">{pct(r.focusShare)}</span></td>
                      <td className="gh-dim">{r.top.map(([id, n]) => `${nameOf(id)} ${pct(n / r.n)}`).join(" · ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="gh-section-label">
            {selected ? <>Items in {selected.split("→").map((x) => (x === "other" ? "other" : nameOf(x))).join(" → ")} <button className="gh-link" onClick={() => setSelected(null)}>show all</button></>
              : <>Items {focus ? <>involving <b>{nameOf(focus)}</b></> : ""}</>}
            {!selected && <label className="gh-check"><input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> only changed</label>}
            <span>{listed.length}</span>
          </div>
          <div className="gh-list">
            {listed.slice(0, showN).map((p) => (
              <div key={p.key} className="gh-item">
                <div className="gh-item-name">
                  <span className="gh-type">{p.type === "touchstone" ? "TS" : "note"}</span>
                  {p.type === "touchstone" && onGoToTouchstone
                    ? <button className="gh-link" onClick={() => onGoToTouchstone(p.target)}>{labelFor(p)}</button>
                    : <span>{labelFor(p)}</span>}
                </div>
                <div className="gh-item-change">
                  <span className="gh-was" title={`${p.a.provider} · ${p.a.at || ""}\n${p.a.why || ""}`}>{genreList(p.a)}</span>
                  <span className="gh-arrow">→</span>
                  <span className="gh-now" title={`${p.b.provider} · ${p.b.at || ""}`}>{genreList(p.b)}</span>
                </div>
                {p.b.why && <div className="gh-why">{p.b.provider}: {p.b.why}</div>}
              </div>
            ))}
            {listed.length > showN && <button className="gh-link gh-more" onClick={() => setShowN((n) => n + 100)}>show more ({listed.length - showN})</button>}
          </div>
        </>
      )}
    </div>
  );
}

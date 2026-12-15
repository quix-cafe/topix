import { useEffect, useMemo, useRef, useState } from "react";
import { classifyGenres, generateCenters, getGenres, watchJob } from "../../api/jobs";
import { requestVaultSync } from "../../app/useVaultLiveSync";
import { EXTERNAL_PROVIDERS } from "../touchstones/useTouchstoneLLM";
import { parseGeminiVariant } from "../../llm/geminiModels";
import "./GenreTable.css";

const PROVIDERS = [{ id: "local", label: "Local model" }, ...EXTERNAL_PROVIDERS.filter((p) => p.id !== "manual")];
const PROVIDER_KEY = "topix.genreProvider";
const CAT_COLORS = { I: "var(--info)", II: "var(--teal)", III: "#c4b5fd", IV: "var(--danger)", V: "var(--warning)" };

function loadProvider() {
  try { return localStorage.getItem(PROVIDER_KEY) || "local"; } catch { return "local"; }
}

/** The genre list, as a small popover next to the Classify button. */
function GenreListPopover({ catalog }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span className="gt-info" ref={ref}>
      <button className={`gt-info-btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)} title="The genre list" aria-label="Show the genre list">ⓘ</button>
      {open && catalog && (
        <div className="gt-popover" role="dialog" aria-label="Joke genres">
          <div className="gt-pop-head">Joke genres <span className="mono">v{catalog.version}</span></div>
          {catalog.categories.map((c) => (
            <div key={c.id} className="gt-pop-cat">
              <div className="gt-pop-cat-name" style={{ color: CAT_COLORS[c.id] }}>{c.name}</div>
              {c.blurb && <div className="gt-pop-blurb">{c.blurb}</div>}
              {c.genres.map((g) => (
                <div key={g.id} className="gt-pop-genre"><span className="mono">{g.id}</span> <b>{g.name}</b> — {g.description}</div>
              ))}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

/**
 * Premises & Punchlines — every touchstone whose center an Autofix pinned down, with its joke
 * genres. Genres are only classified when you press Classify (never during Autofix): the list
 * may change, and results from an older list are flagged.
 */
/** Hover text for a genre pill: name, weight, category, and the genre's description from the list. */
function genreTip(g, catalog) {
  const def = (catalog?.categories || []).flatMap((c) => c.genres).find((x) => x.id === g.id);
  const weight = g.weight != null ? ` — ${Math.round(g.weight * 100)}% weight` : "";
  return `${g.id} ${g.name}${weight}\n${g.category}${def?.description ? `\n\n${def.description}` : ""}\n\n(click to filter)`;
}

export function GenreTable({ touchstones, onGoToTouchstone }) {
  const [catalog, setCatalog] = useState(null);
  const [provider, setProviderRaw] = useState(loadProvider);
  const [redoAll, setRedoAll] = useState(false);
  const [running, setRunning] = useState(null);
  const [result, setResult] = useState(null);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState({ col: "bits", dir: 1 }); // click a column header to sort; again to reverse
  const [selected, setSelected] = useState(() => new Set());

  useEffect(() => { getGenres().then(setCatalog).catch(() => setCatalog(null)); }, []);
  const setProvider = (v) => { setProviderRaw(v); try { localStorage.setItem(PROVIDER_KEY, v); } catch { /* ignore */ } };

  const hasCenter = (t) => !!(t.center?.premise || t.center?.punchline);
  const everything = useMemo(() => [...(touchstones?.confirmed || []), ...(touchstones?.possible || [])], [touchstones]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let out = everything.filter((t) => (!filter
      || (filter === "_nocenter" ? !hasCenter(t)
        : filter === "_none" ? hasCenter(t) && !(t.genres || []).length
          : (t.genres || []).some((g) => g.id === filter || g.id.split(".")[0] === filter)))
      && (!q || `${t.name} ${t.keyword || ""} ${t.center?.premise || ""} ${t.center?.punchline || ""}`.toLowerCase().includes(q)));
    const byName = (a, b) => (a.name || "").localeCompare(b.name || "");
    // empty values sort last whichever way the column is sorted
    const text = (v) => (v || "").trim();
    const cmpText = (x, y) => (!x && !y ? 0 : !x ? 1 : !y ? -1 : sort.dir * x.localeCompare(y));
    const key = {
      name: (t) => text(t.name),
      premise: (t) => text(t.center?.premise),
      punchline: (t) => text(t.center?.punchline),
      genre: (t) => ((t.genres || [])[0]?.id || ""),
    }[sort.col];
    if (sort.col === "bits") {
      const n = (t) => (t.bitIds || []).length;
      return [...out].sort((a, b) => sort.dir * (n(b) - n(a)) || byName(a, b)); // ▼ = most first
    }
    out = [...out].sort((a, b) => (sort.col === "genre"
      ? (!key(a) && !key(b) ? 0 : !key(a) ? 1 : !key(b) ? -1 : sort.dir * key(a).localeCompare(key(b), undefined, { numeric: true }))
      : cmpText(key(a), key(b))) || byName(a, b));
    return out;
  }, [everything, filter, query, sort]);
  const total = everything.filter(hasCenter);
  // How many touchstones carry each genre (any rank), and each category (any of its genres)
  const genreCounts = useMemo(() => {
    const g = new Map();
    const c = new Map();
    for (const t of everything) {
      const cats = new Set();
      for (const x of t.genres || []) {
        g.set(x.id, (g.get(x.id) || 0) + 1);
        cats.add(x.id.split(".")[0]);
      }
      for (const k of cats) c.set(k, (c.get(k) || 0) + 1);
    }
    return { g, c };
  }, [everything]);
  const missing = everything.length - total.length;
  const classified = total.filter((t) => (t.genres || []).length && t.genresVersion === catalog?.version).length;
  const stale = total.filter((t) => (t.genres || []).length && catalog && t.genresVersion !== catalog.version).length;

  const providerBody = () => {
    const gm = provider.match(/^gemini-(.+)$/);
    const { geminiModel, thinkingLevel } = gm ? parseGeminiVariant(gm[1]) : {};
    return { provider: gm ? "gemini" : provider, gemini_model: geminiModel, thinking_level: thinkingLevel };
  };
  const runCenters = async (ids = null) => {
    setResult(null);
    setRunning("Starting…");
    try {
      const job = await generateCenters({ ...providerBody(), touchstone_ids: ids });
      const final = await watchJob(job, (e) => { if (e.status === "running" && e.message) setRunning(e.message); });
      setResult(final.status === "completed" ? final.result?.status : `Failed: ${final.error || final.status}`);
    } catch (e) {
      setResult(`Failed: ${e.message}`);
    } finally {
      setRunning(null);
    }
  };

  /** ids: classify just these (always re-done); none: every touchstone (missing ones unless "redo all"). */
  const run = async (ids = null) => {
    setResult(null);
    setRunning("Starting…");
    try {
      const job = await classifyGenres({ only_missing: ids ? false : !redoAll, touchstone_ids: ids, ...providerBody() });
      const final = await watchJob(job, (e) => { if (e.status === "running" && e.message) setRunning(e.message); });
      setResult(final.status === "completed" ? final.result?.status : `Failed: ${final.error || final.status}`);
    } catch (e) {
      setResult(`Failed: ${e.message}`);
    } finally {
      setRunning(null);
      requestVaultSync();
    }
  };

  return (
    <div className="gt">
      <div className="gt-head">
        <h3 className="gt-title">Premises &amp; Punchlines <span className="gt-count">{everything.length} touchstones · {total.length} with a premise · {classified} classified{stale ? ` · ${stale} from an older list` : ""}</span></h3>
        <div className="gt-controls">
          <select className="gt-select" value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Model">
            {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <button className="gt-btn alt" onClick={() => runCenters()} disabled={!!running || !missing}
            title={running ? "Wait for the current run to finish" : !missing ? "Every touchstone already has a premise & punchline"
              : "Write a premise & punchline (Autofix's center step only) for touchstones that have none"}>
            Generate premises{missing ? ` (${missing})` : ""}
          </button>
          <label className="gt-check"><input type="checkbox" checked={redoAll} onChange={(e) => setRedoAll(e.target.checked)} /> redo all</label>
          <button className="gt-btn" onClick={() => run()} disabled={!!running || !total.length}
            title={redoAll ? "Classify every touchstone again" : "Classify touchstones not yet classified against the current list"}>
            {running ? "Classifying…" : "Classify genres"}
          </button>
          <GenreListPopover catalog={catalog} />
        </div>
      </div>
      {(running || result) && <div className="gt-status">{running || result}</div>}
      <div className="gt-filters">
        <input className="gt-search" placeholder="Search premise, punchline, title…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="gt-select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by genre">
          <option value="">All genres</option>
          <option value="_nocenter">No premise / punchline</option>
          <option value="_none">Not classified</option>
          {(catalog?.categories || []).map((c) => (
            <optgroup key={c.id} label={c.name}>
              <option value={c.id}>All of {c.name}</option>
              {c.genres.map((g) => <option key={g.id} value={g.id}>{g.id} {g.name}</option>)}
            </optgroup>
          ))}
        </select>
        {selected.size > 0 && (
          <div className="gt-selbar">
          <b>{selected.size} selected</b>
          <button className="gt-btn" disabled={!!running || ![...selected].some((id) => hasCenter(everything.find((t) => t.id === id) || {}))}
            onClick={() => run([...selected])} title="Classify the selected touchstones (those with a premise)">Classify selected</button>
          <button className="gt-btn alt" disabled={!!running || ![...selected].some((id) => !hasCenter(everything.find((t) => t.id === id) || {}))}
            onClick={() => runCenters([...selected])} title="Write premises for the selected touchstones that have none">Premise for selected</button>
          <button className="gt-btn alt" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      </div>
      {everything.length === 0 ? (
        <div className="gt-empty">No touchstones yet.</div>
      ) : (
        <div className="gt-table-wrap">
          <table className="gt-table">
            <thead><tr>
              <th className="gt-selcol">
                <input type="checkbox" aria-label="Select all shown" checked={rows.length > 0 && rows.every((t) => selected.has(t.id))}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((t) => t.id)) : new Set())} />
              </th>
              {[["name", "Touchstone"], ["bits", "Bits"], ["premise", "Premise"], ["punchline", "Punchline"], ["genre", "Genre"]].map(([col, label]) => (
                <th key={col} className="gt-sortable" onClick={() => setSort((s0) => ({ col, dir: s0.col === col ? -s0.dir : 1 }))}
                  aria-sort={sort.col === col ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
                  {label}{sort.col === col ? (sort.dir > 0 ? " ▲" : " ▼") : ""}
                </th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map((t) => {
                const old = (t.genres || []).length && catalog && t.genresVersion !== catalog.version;
                return (
                  <tr key={t.id} className={selected.has(t.id) ? "sel" : ""}>
                    <td className="gt-selcol">
                      <input type="checkbox" aria-label={`Select ${t.name}`} checked={selected.has(t.id)}
                        onChange={(e) => setSelected((cur) => { const n = new Set(cur); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n; })} />
                    </td>
                    <td className="gt-ts">
                      <button className="gt-link" onClick={() => onGoToTouchstone?.(t.id)} title="Open touchstone">
                        {t.keyword && <span className="gt-kw">{t.keyword}</span>}
                        <span>{t.name}</span>
                      </button>
                      <div className="gt-meta">{t.category}{t.center?.by ? ` · center by ${t.center.by}${t.center.quick ? " (quick)" : ""}` : ""}</div>
                    </td>
                    <td className="gt-bits mono">{(t.bitIds || []).length}</td>
                    <td>{t.center?.premise || <span className="gt-none">no premise yet</span>}</td>
                    <td>{t.center?.punchline || <span className="gt-none">—</span>}</td>
                    <td className="gt-genres" title={t.genresWhy ? `${t.genresWhy}${t.genresBy ? ` — ${t.genresBy}` : ""}` : undefined}>
                      {(t.genres || []).map((g, i) => (
                        <button key={g.id} className={`gt-genre ${i === 0 ? "primary" : ""}`} onClick={() => setFilter(g.id)}
                          style={{ "--gc": CAT_COLORS[g.id.split(".")[0]] }} title={genreTip(g, catalog)}>
                          {g.name}
                        </button>
                      ))}
                      {old ? <span className="gt-old" title="Classified against an older genre list">older list</span> : null}
                      {!(t.genres || []).length && <span className="gt-none">—</span>}
                      {/* classify stays available once classified, to re-run it with another model */}
                      <button className="gt-rowbtn" disabled={!!running}
                        onClick={() => (hasCenter(t) ? run([t.id]) : runCenters([t.id]))}
                        title={!hasCenter(t) ? "Write its premise & punchline"
                          : old ? "Classify again against the current list"
                            : (t.genres || []).length ? `Classify again with the model picked above${t.genresBy ? ` (now: ${t.genresBy})` : ""}`
                              : "Classify this one"}>
                        {hasCenter(t) ? "classify" : "premise"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {catalog?.categories?.length > 0 && (
        <div className="gt-index">
          <button className={`gt-index-all ${!filter ? "on" : ""}`} onClick={() => setFilter("")}>All genres</button>
          <div className="gt-index-cols">
            {catalog.categories.map((c) => (
              <div key={c.id} className="gt-index-cat" style={{ "--gc": CAT_COLORS[c.id] }}>
                <button className={`gt-index-head ${filter === c.id ? "on" : ""}`} onClick={() => setFilter(filter === c.id ? "" : c.id)}
                  title={c.blurb || `All of ${c.name}`}>
                  <span>{c.name}</span><span className="gt-index-n">{genreCounts.c.get(c.id) || 0}</span>
                </button>
                {c.genres.map((g) => (
                  <button key={g.id} className={`gt-index-g ${filter === g.id ? "on" : ""} ${genreCounts.g.get(g.id) ? "" : "zero"}`}
                    onClick={() => setFilter(filter === g.id ? "" : g.id)} title={g.description || g.name}>
                    <span>{g.name}</span><span className="gt-index-n">{genreCounts.g.get(g.id) || 0}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

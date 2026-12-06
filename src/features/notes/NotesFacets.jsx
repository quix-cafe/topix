import { useState } from "react";
import { CATEGORY_COLORS } from "./NotesTab.helpers";
import { CLASSIFY_PROVIDERS } from "../../shared/llmProviders";
import { NOTE_KINDS, GENRE_CAT_COLORS } from "./noteKinds";

export const PURPOSES = [
  { key: "set", label: "Set" },
  { key: "category", label: "Category" },
  { key: "project", label: "Project" },
  { key: "prompts", label: "Prompts" },
  { key: "misc", label: "Misc" },
];
const SOURCES = [
  { key: "clickup", label: "ClickUp", color: "#60a5fa" },
  { key: "keep", label: "Keep", color: "#a78bfa" },
  { key: "journal", label: "Journal", color: "#34d399" },
];
const kindLabel = (id) => (id === "null" ? "not comedy" : id);
/** How picked filters combine (a, b in one section; c in another). */
const FILTER_MODES = [
  { id: "single", label: "a", title: "One at a time: picking a filter replaces the others" },
  { id: "any", label: "a + b", title: "Any: a note matching any pick shows (adds up)" },
  { id: "mixed", label: "(a+b)·c", title: "Any pick within a section, every section: the default" },
  { id: "all", label: "a · b", title: "All: a note must match every pick (narrows down)" },
];

function loadOpen() {
  try { return JSON.parse(localStorage.getItem("topix.noteFacetsOpen") || "null") || {}; } catch { return {}; }
}

/** One collapsible section of the filter panel. */
function Section({ id, title, open, onToggle, active, onClear, hint, children }) {
  const isOpen = open[id] ?? true;
  return (
    <div className={`nf-section ${active ? "has-active" : ""}`}>
      <div className="nf-section-head-row">
        <button className="nf-section-head" onClick={() => onToggle(id, !isOpen)} aria-expanded={isOpen} title={hint}>
          <span className="nf-caret">{isOpen ? "▾" : "▸"}</span>{title}
        </button>
        {active && onClear && <button className="nf-section-clear" onClick={onClear} title={`Clear ${title.toLowerCase()} filters`}>clear</button>}
      </div>
      {isOpen && <div className="nf-section-body">{children}</div>}
    </div>
  );
}

/** A filter row: label + count; click to filter, click again to clear. */
function Row({ label, count, active, onClick, color, title, dim, indent }) {
  return (
    <button className={`nf-row ${active ? "on" : ""} ${dim || !count ? "dim" : ""} ${indent ? "indent" : ""}`} style={color ? { "--fc": color } : undefined}
      onClick={onClick} title={title}>
      <span className="nf-label">{label}</span>
      <span className="nf-count">{count ?? ""}</span>
    </button>
  );
}

/** The left-hand filter panel: every way to slice notes, one look. Click rows to pick any number;
 * the mode chooser on top says how the picks combine. Counts are what each pick would show. */
export function NotesFacetPanel({ h, listsSection }) {
  const [open, setOpen] = useState(loadOpen);
  const toggle = (id, v) => setOpen((o) => {
    const n = { ...o, [id]: v };
    try { localStorage.setItem("topix.noteFacetsOpen", JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  });
  const [openCats, setOpenCats] = useState({});
  const pick = (setter, cur, v) => h.pickFilter(setter, cur, v);
  const fc = h.facetCounts;
  const genreCatalog = h.genreCatalog;
  const clearSet = (setter) => (e) => { e.stopPropagation(); setter(new Set()); h.setPage(0); };

  return (
    <aside className="nf-panel">
      <div className="nf-mode" role="radiogroup" aria-label="How filters combine">
        {FILTER_MODES.map((m) => (
          <button key={m.id} role="radio" aria-checked={h.filterMode === m.id} title={m.title}
            className={`nf-mode-btn ${h.filterMode === m.id ? "on" : ""}`}
            onClick={() => { h.setFilterMode(m.id); h.setPage(0); }}>{m.label}</button>
        ))}
      </div>
      <Section id="kind" title="Kind" open={open} onToggle={toggle} active={h.kindSet.size > 0} onClear={clearSet(h.setKindSet)}>
        {NOTE_KINDS.map((k) => (
          <Row key={k.id} label={kindLabel(k.id)} count={fc.kind[k.id] || 0} color={k.color} title={k.desc}
            active={h.kindSet.has(k.id)} onClick={() => pick(h.setKindSet, h.kindSet, k.id)} />
        ))}
        <Row label="unsorted" count={fc.kind.unsorted || 0} active={h.kindSet.has("unsorted")} dim
          onClick={() => pick(h.setKindSet, h.kindSet, "unsorted")} />
      </Section>

      <Section id="genre" title="Genre" open={open} onToggle={toggle} active={h.genreSet.size > 0} onClear={clearSet(h.setGenreSet)}>
        {(genreCatalog?.categories || []).map((c) => {
          const expanded = openCats[c.id] ?? [...h.genreSet].some((g) => g.split(".")[0] === c.id && g.includes("."));
          return (
            <div key={c.id}>
              <div className="nf-cat">
                <button className="nf-cat-toggle" onClick={() => setOpenCats((o) => ({ ...o, [c.id]: !expanded }))} aria-label="Show genres">
                  {expanded ? "▾" : "▸"}
                </button>
                <Row label={c.name} count={fc.genre[c.id] || 0} color={GENRE_CAT_COLORS[c.id]} title={c.blurb}
                  active={h.genreSet.has(c.id)} onClick={() => pick(h.setGenreSet, h.genreSet, c.id)} />
              </div>
              {expanded && c.genres.map((g) => (
                <Row key={g.id} indent label={g.name} count={fc.genre[g.id] || 0} title={g.description}
                  active={h.genreSet.has(g.id)} onClick={() => pick(h.setGenreSet, h.genreSet, g.id)} />
              ))}
            </div>
          );
        })}
        <Row label="no genre yet" count={fc.genre._none || 0} dim active={h.genreSet.has("_none")}
          title="Comedy notes without genres" onClick={() => pick(h.setGenreSet, h.genreSet, "_none")} />
      </Section>

      <Section id="status" title="Status" open={open} onToggle={toggle} active={h.statusSet.size > 0} onClear={clearSet(h.setStatusSet)}>
        <Row label="♥ hearted" count={fc.heart.hearted || 0} color="#fb7185" active={h.statusSet.has("hearted")}
          onClick={() => pick(h.setStatusSet, h.statusSet, "hearted")} />
        <Row label="not hearted" count={fc.heart.notHearted || 0} dim active={h.statusSet.has("notHearted")}
          onClick={() => pick(h.setStatusSet, h.statusSet, "notHearted")} />
        <Row label="linked" count={fc.link.linked || 0} title="Linked to a touchstone" color="#5eead4" active={h.statusSet.has("linked")}
          onClick={() => pick(h.setStatusSet, h.statusSet, "linked")} />
        <Row label="not linked" count={fc.link.unlinked || 0} dim active={h.statusSet.has("unlinked")}
          onClick={() => pick(h.setStatusSet, h.statusSet, "unlinked")} />
      </Section>

      <Section id="source" title="Source" open={open} onToggle={toggle} active={h.sourceSet.size > 0} onClear={clearSet(h.setSourceSet)}>
        {SOURCES.map((s) => (
          <Row key={s.key} label={s.label} count={fc.source[s.key] || 0} color={s.color} active={h.sourceSet.has(s.key)}
            title={s.key === "journal" ? "Journal notes (generation 2)" : `${s.label} notes (generation 1)`}
            onClick={() => pick(h.setSourceSet, h.sourceSet, s.key)} />
        ))}
      </Section>

      <Section id="purpose" title="Purpose" open={open} onToggle={toggle} active={h.purposeSet.size > 0} onClear={clearSet(h.setPurposeSet)}
        hint="also narrows the lists below">
        {PURPOSES.map((p) => (
          <Row key={p.key} label={p.label} count={fc.purpose[p.key] || 0} color={CATEGORY_COLORS[p.key]?.color}
            active={h.purposeSet.has(p.key)} onClick={() => pick(h.setPurposeSet, h.purposeSet, p.key)} />
        ))}
        <Row label="no purpose" count={fc.purpose._none || 0} dim active={h.purposeSet.has("_none")}
          onClick={() => pick(h.setPurposeSet, h.purposeSet, "_none")} />
      </Section>

      <Section id="lists" title="Lists" open={open} onToggle={toggle} active={h.listSet.size > 0} onClear={clearSet(h.setListSet)}>
        {listsSection}
      </Section>
    </aside>
  );
}

/** Removable chips for every picked filter value. */
function activeChips(h) {
  const chips = [];
  const add = (key, label, clear, color) => chips.push({ key, label, clear, color });
  const genreName = (id) => (id === "_none" ? "no genre yet"
    : (h.genreCatalog?.categories || []).flatMap((c) => [{ id: c.id, name: c.name }, ...c.genres]).find((g) => g.id === id)?.name || id);
  const each = (set, setter, prefix, label, color) => {
    for (const v of set) add(`${prefix}:${v}`, label(v), () => { const n = new Set(set); n.delete(v); setter(n); }, color?.(v));
  };
  if (h.search) add("q", `“${h.search}”`, () => h.setSearch(""));
  each(h.kindSet, h.setKindSet, "kind", (v) => (v === "unsorted" ? "unsorted" : kindLabel(v)), (v) => NOTE_KINDS.find((k) => k.id === v)?.color);
  each(h.genreSet, h.setGenreSet, "genre", genreName, (v) => GENRE_CAT_COLORS[v.split(".")[0]]);
  each(h.sourceSet, h.setSourceSet, "src", (v) => SOURCES.find((x) => x.key === v)?.label || v, (v) => SOURCES.find((x) => x.key === v)?.color);
  each(h.statusSet, h.setStatusSet, "st", (v) => ({ hearted: "♥ hearted", notHearted: "not hearted", linked: "linked", unlinked: "not linked" }[v] || v));
  each(h.purposeSet, h.setPurposeSet, "pu", (v) => (v === "_none" ? "no purpose" : v), (v) => CATEGORY_COLORS[v]?.color);
  each(h.listSet, h.setListSet, "list", (v) => `list: ${v}`);
  return chips;
}

/** Top bar: search, what's filtered, sort, and one Actions menu. */
export function NotesTopBar({ h, notesTotal, onShowImport }) {
  const chips = activeChips(h);
  const clearAll = () => {
    h.setSearch("");
    for (const setter of [h.setKindSet, h.setGenreSet, h.setSourceSet, h.setStatusSet, h.setPurposeSet, h.setListSet]) setter(new Set());
    h.setPage(0);
  };
  const [menu, setMenu] = useState(false);
  const act = (fn) => () => { setMenu(false); fn(); };
  const inList = h.tagFilter !== "all" && h.tagFilter !== "(unlisted)";
  const shown = h.filtered.length;
  return (
    <div className="nt-top">
      <div className="nt-top-row">
        <input type="text" placeholder="Search notes…" value={h.search} className="dark-input nt-search"
          onChange={(e) => { h.setSearch(e.target.value); h.setPage(0); }} />
        <select className="nk-select" value={h.sortBy} onChange={(e) => h.setSortBy(e.target.value)} aria-label="Sort">
          <option value="recent">{inList ? "List order" : "Recent first"}</option>
          <option value="date">Date: newest first</option>
          <option value="date-asc">Date: oldest first</option>
          <option value="kind">Most fleshed-out first</option>
          <option value="unsure">Least sure kind first</option>
          <option value="length">Longest first</option>
          <option value="genre">By genre</option>
        </select>
        {h.rearranging ? (
          <button className="nk-btn" onClick={() => h.setRearranging(false)}>Done rearranging</button>
        ) : (
          <div className="nt-menu-wrap">
            <button className={`nk-btn alt ${menu ? "on" : ""}`} onClick={() => setMenu((m) => !m)} aria-expanded={menu}>Actions ▾</button>
            {menu && (
              <>
                <div className="nt-menu-scrim" onClick={() => setMenu(false)} />
                <div className="nt-menu" role="menu">
                  <div className="nt-menu-label">Model for categorizing &amp; genres</div>
                  <select className="nk-select nt-menu-model" value={h.aiProvider} onChange={(e) => h.setAiProvider(e.target.value)} aria-label="Model">
                    {CLASSIFY_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                  <button role="menuitem" disabled={!!h.aiRunning || !h.kindCounts.unsorted} onClick={act(h.categorizeUnsorted)}>
                    Categorize unsorted notes <span>{h.kindCounts.unsorted || 0}</span>
                  </button>
                  <button role="menuitem" disabled={!!h.aiRunning || !shown} onClick={act(h.categorizeShown)}>
                    Re-categorize the notes shown <span>{shown}</span>
                  </button>
                  <button role="menuitem" disabled={!!h.aiRunning || !shown} onClick={act(() => h.genresForShown(false))}>
                    Joke genres for the notes shown <span>missing</span>
                  </button>
                  <button role="menuitem" disabled={!!h.aiRunning || !shown} onClick={act(() => h.genresForShown(true))}>
                    Redo joke genres for the notes shown <span>{shown}</span>
                  </button>
                  <div className="nt-menu-sep" />
                  <button role="menuitem" disabled={h.bulkSuggesting} onClick={act(h.suggestMatchesBulk)}
                    title="Link unlinked notes to touchstones by similarity (links you made are kept)">
                    Suggest touchstone links for all notes
                  </button>
                  <button role="menuitem" disabled={!inList} onClick={act(h.handleStartRearrange)}
                    title={inList ? "Drag to reorder this list" : "Pick a list first"}>
                    Rearrange this list
                  </button>
                  <button role="menuitem" onClick={act(onShowImport)}>Import &amp; manage…</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <div className="nt-chips">
        <span className="nt-count"><b>{shown}</b>{shown !== notesTotal ? ` of ${notesTotal}` : ""} notes
          {h.matchedCount > 0 ? ` · ${h.matchedCount} linked` : ""}
          {h.rearranging ? " · drag to reorder" : ""}</span>
        {chips.map((c) => (
          <button key={c.key} className="nt-chip" style={c.color ? { "--cc": c.color } : undefined}
            onClick={() => { c.clear(); h.setPage(0); }} title="Remove this filter">
            {c.label} <span aria-hidden="true">×</span>
          </button>
        ))}
        {chips.length > 1 && <button className="nt-clear" onClick={clearAll}>clear all</button>}
      </div>
      {(h.aiRunning || h.aiResult || h.bulkProgress?.message) && (
        <div className="nk-status">
          {h.aiRunning ? <><span className="pulse-dot" /> {h.aiRunning}</> : h.aiResult}
          {h.bulkProgress?.message && <span className="mono">{h.bulkProgress.message}</span>}
          {!h.aiRunning && h.aiResult && <button className="nk-x" onClick={() => h.setAiResult(null)} aria-label="Dismiss">✕</button>}
        </div>
      )}
    </div>
  );
}

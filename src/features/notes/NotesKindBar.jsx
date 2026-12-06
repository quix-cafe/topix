import { NOTE_KINDS, KIND_BY_ID, GENRE_CAT_COLORS } from "./noteKinds";

/** The kind pill on a note card; click to set the kind yourself. */
export function NoteKindPill({ note, onSet }) {
  const k = note.kind ? KIND_BY_ID[note.kind] : null;
  const tip = k
    ? `${note.kind === "null" ? "Not comedy" : note.kind}${note.kindBy === "you" ? " (set by you)" : note.kindBy ? ` — ${note.kindBy}${note.kindConfidence != null ? `, ${Math.round(note.kindConfidence * 100)}% sure` : ""}` : ""}${note.kindWhy ? `\n${note.kindWhy}` : ""}\n\nChange it:`
    : "Not categorized — pick a kind";
  return (
    <label className={`nk-pill ${k ? "" : "empty"} ${note.kindBy === "you" ? "mine" : ""}`} style={{ "--kc": k?.color || "var(--text-dim)" }}
      title={tip} onClick={(e) => e.stopPropagation()}>
      {k ? (note.kind === "null" ? "not comedy" : note.kind) : "kind?"}
      <select value={note.kind || ""} onChange={(e) => onSet(note.id, e.target.value || null)} aria-label="Note kind">
        <option value="">— unsorted —</option>
        {NOTE_KINDS.map((x) => <option key={x.id} value={x.id}>{x.id === "null" ? "not comedy" : x.id}</option>)}
      </select>
    </label>
  );
}

/** Small genre pills on a note card (hover: description and weight). */
export function NoteGenrePills({ note, catalog, onFilter }) {
  if (!(note.genres || []).length) return null;
  const defs = Object.fromEntries((catalog?.categories || []).flatMap((c) => c.genres.map((g) => [g.id, g])));
  return note.genres.map((g, i) => (
    <button key={g.id} className={`nk-genre ${i === 0 ? "primary" : ""}`} style={{ "--gc": GENRE_CAT_COLORS[g.id.split(".")[0]] }}
      onClick={(e) => { e.stopPropagation(); onFilter?.(g.id); }}
      title={`${g.id} ${g.name}${g.weight != null ? ` — ${Math.round(g.weight * 100)}% weight` : ""}\n${g.category}${defs[g.id]?.description ? `\n\n${defs[g.id].description}` : ""}${note.genresWhy ? `\n\nWhy: ${note.genresWhy}` : ""}\n\n(click to filter)`}>
      {g.name}
    </button>
  ));
}

/** The purpose pill (Set / Category / Project / Prompts / Misc); click to change. A purpose that
 * comes from the note's list is shown dotted. */
export function NotePurposePill({ note, effective, purposes, colors, onSet }) {
  const inherited = effective && !note.noteCategory;
  const c = effective ? colors[effective] || colors.misc : null;
  return (
    <label className={`nk-pill ${effective ? "" : "empty"} ${inherited ? "inherited" : ""}`} style={{ "--kc": c?.color || "var(--text-dim)" }}
      title={effective ? `Purpose: ${effective}${inherited ? " (from its list)" : ""} — click to change` : "No purpose — pick one"}
      onClick={(e) => e.stopPropagation()}>
      {effective || "purpose?"}
      <select value={note.noteCategory || ""} onChange={(e) => onSet(note.id, e.target.value || null)} aria-label="Note purpose">
        <option value="">{inherited ? `— from its list (${effective}) —` : "— none —"}</option>
        {purposes.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
    </label>
  );
}

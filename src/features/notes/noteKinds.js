/** Note kinds (set by the model or by you) and their look. */
export const NOTE_KINDS = [
  { id: "Fragment", color: "#94a3b8", desc: "A scrap — a word, an image, a half-thought. No comedic angle yet." },
  { id: "Premise", color: "#2dd4bf", desc: "A funny idea or setup with an angle, but no worked-out punchline." },
  { id: "One-Liner", color: "#f5c218", desc: "A complete short joke: setup and punchline in a line or two." },
  { id: "Bit", color: "#51cf66", desc: "A worked-out chunk: a premise developed with beats, tags or a story." },
  { id: "Tag", color: "#f783ac", desc: "A comedic tag: an extra line, topper or alternate punchline for an existing joke. Set automatically when you attach a note to a touchstone." },
  { id: "List", color: "#74c0fc", desc: "A list: a setlist, joke titles, tags, a brainstorm." },
  { id: "null", color: "#6b7280", desc: "Not about comedy (errands, reminders, personal notes)." },
];
export const KIND_BY_ID = Object.fromEntries(NOTE_KINDS.map((k) => [k.id, k]));
/** Sort rank: most fleshed-out first; unsorted last. */
export const KIND_RANK = { Bit: 0, "One-Liner": 1, Premise: 2, Tag: 3, List: 4, Fragment: 5, null: 6 };
export const GENRE_CAT_COLORS = { I: "var(--info)", II: "var(--teal)", III: "#c4b5fd", IV: "var(--danger)", V: "var(--warning)" };

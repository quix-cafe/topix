/** Raw notes from external sources (ClickUp CSV, Google Keep, daily journals). Each resolves to an array. */
import { getJson } from "./http.js";

const notesFrom = (source) => async () => (await getJson(`/api/notes/${source}`))?.notes || [];
export const fetchClickupNotes = notesFrom("clickup");
export const fetchKeepNotes = notesFrom("keep");
export const fetchJournalNotes = notesFrom("journals");

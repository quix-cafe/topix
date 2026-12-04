/** Global hybrid search (FTS5 + dense) for the command palette. */
import { getJson } from "./http.js";

/** {bits, touchstones, notes, transcripts, sets} */
export const hybridSearch = (q, limit = 8) =>
  getJson(`/api/v2/search/hybrid?q=${encodeURIComponent(q)}&limit=${limit}`);

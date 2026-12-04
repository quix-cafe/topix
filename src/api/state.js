/** Whole-vault mirror between browser IndexedDB and backend SQLite (to be replaced by granular REST). */
import { getJson, postJson } from "./http.js";

export const syncVaultToServer = (patch) => postJson("/api/v2/state/sync", patch);
export const loadVaultFromServer = () => getJson("/api/v2/state/load");

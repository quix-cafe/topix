/** Whole-vault mirror between browser IndexedDB and backend SQLite (to be replaced by granular REST). */
import { getJson, postJson } from "./http.js";

export const syncVaultToServer = (patch) => postJson("/api/v2/state/sync", patch);
export const loadVaultFromServer = () => getJson("/api/v2/state/load");

/** Entities changed after `since`: {revision, upserted: {...}, deleted: {...}} or {revision, reset: true}. */
export const getVaultChanges = (since) => getJson(`/api/v2/vault/changes?since=${encodeURIComponent(since)}`);

/** Server-Sent Events URL announcing `{revision}` bumps (or `{reset: true}` after a restore). */
export const VAULT_EVENTS_URL = "/api/v2/vault/events";

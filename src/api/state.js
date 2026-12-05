/** Whole-vault reads, restore, and the change feed. Edits go through api/vault.js. */
import { getJson, postJson } from "./http.js";

export const loadVaultFromServer = () => getJson("/api/v2/state/load");

/** Restore a backup: the server backs up its DB, replaces the vault, and tells every tab to reload. */
export const importVaultToServer = (vault) => postJson("/api/v2/vault/import", vault);

/** Entities changed after `since`: {revision, upserted: {...}, deleted: {...}} or {revision, reset: true}. */
export const getVaultChanges = (since) => getJson(`/api/v2/vault/changes?since=${encodeURIComponent(since)}`);

/** Server-Sent Events URL announcing `{revision}` bumps (or `{reset: true}` after a restore). */
export const VAULT_EVENTS_URL = "/api/v2/vault/events";

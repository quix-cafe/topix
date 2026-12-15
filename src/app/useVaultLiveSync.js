import { useEffect } from "react";
import { getVaultChanges, VAULT_EVENTS_URL } from "../api/state";
import { applyVaultDelta } from "./store";
import { VisibleEventSource } from "../api/visibleEventSource";
import { isInFlight } from "../api/vault";
import { cacheServerSideStores, getKnownRevision, getServerShadow, getUnsyncedKeys, noteRevision, setServerShadow } from "../storage/database";

/**
 * Keep this tab in step with the server vault: listen for revision bumps (SSE) and merge
 * the changes made elsewhere (other tabs, browsers, server jobs) into state. After a
 * database restore (`reset`) the whole vault is reloaded.
 */
/** Drop entities whose own commands are still in flight (their echo would roll back newer local edits). */
function withoutInFlight(delta) {
  const upserted = {};
  for (const [entity, val] of Object.entries(delta.upserted || {})) {
    upserted[entity] = Array.isArray(val) ? val.filter((x) => !isInFlight(entity, x.id)) : val;
  }
  const deleted = {};
  for (const [entity, ids] of Object.entries(delta.deleted || {})) {
    deleted[entity] = ids.filter((id) => !isInFlight(entity, id));
  }
  return { ...delta, upserted, deleted };
}

const BATCH_KEYS = ["transcripts", "topics", "matches", "touchstones"];
const TS_CATS = ["confirmed", "possible", "rejected"];

/** id → item for a list collection, or across categories for touchstones. */
function indexOf(key, value) {
  const m = new Map();
  if (key === "touchstones") { for (const c of TS_CATS) for (const t of value?.[c] || []) m.set(t.id, t); }
  else for (const x of value || []) m.set(x.id, x);
  return m;
}

/**
 * Per-entity protection for batch-written collections: drop from the delta only the entities
 * this tab has changed locally (local object !== the server shadow's), so the rest of the
 * server's changes — e.g. a server hunt writing matches — still merge while you edit.
 * Returns {delta, skip} with those collections removed from the collection-level skip set.
 */
function protectLocalEdits(delta, skip, state) {
  const shadow = getServerShadow();
  const upserted = { ...delta.upserted };
  const deleted = { ...delta.deleted };
  const rest = new Set(skip);
  for (const k of BATCH_KEYS) {
    if (!skip.has(k) || shadow[k] === undefined) continue;
    const local = indexOf(k, state[k]);
    const base = indexOf(k, shadow[k]);
    const mine = new Set();
    for (const [id, x] of local) if (base.get(id) !== x) mine.add(id); // edited/created here
    for (const id of base.keys()) if (!local.has(id)) mine.add(id); // deleted here
    if (Array.isArray(upserted[k])) upserted[k] = upserted[k].filter((x) => !mine.has(x.id));
    // Deletions from the server always apply (e.g. a touchstone an Autofix merged away): keeping a
    // local copy of something that no longer exists only leaves a ghost until the next reload
    rest.delete(k);
  }
  return { delta: { ...delta, upserted, deleted }, skip: rest };
}

const SYNC_EVENT = "topix:vault-sync";
export const REVISION_EVENT = "topix:vault-revision";

/** Ask the live sync to pull server changes now (e.g. when a server job finishes), without
 * waiting for its event — a safety net if an event was missed. */
export function requestVaultSync() {
  window.dispatchEvent(new Event(SYNC_EVENT));
}

export function useVaultLiveSync({ dispatch, stateRef, vaultReady, vaultLoadFailed, reloadVault, localDirtyKeys, markPersisted }) {
  useEffect(() => {
    if (!vaultReady || vaultLoadFailed || typeof EventSource === "undefined") return undefined;
    let closed = false;
    let busy = false;
    let wanted = 0;

    const catchUp = async () => {
      if (busy) return;
      busy = true;
      try {
        while (!closed && wanted > getKnownRevision()) {
          const since = getKnownRevision();
          const delta = await getVaultChanges(since);
          if (delta.reset) {
            await reloadVault();
            noteRevision(delta.revision);
            break;
          }
          if (!(delta.revision > since)) break;
          // Never merge over our own edits: unsaved (dirty) or sent but not yet acknowledged
          const prev = stateRef.current;
          const pendingKeys = new Set([...getUnsyncedKeys(), ...localDirtyKeys()]);
          const { delta: merged, skip } = protectLocalEdits(withoutInFlight(delta), pendingKeys, prev);
          const next = applyVaultDelta(prev, merged, skip);
          // The server's copy advances by exactly what the server sent (never by local edits)
          const shadow = getServerShadow();
          const nextShadow = applyVaultDelta(shadow, merged, skip);
          const patch = {};
          for (const k of ["transcripts", "topics", "matches", "notes", "sets", "touchstones", "universalCorrections"]) {
            if (next[k] !== prev[k]) patch[k] = next[k];
          }
          const shadowPatch = {};
          for (const k of [...BATCH_KEYS, "universalCorrections"]) {
            if (shadow[k] !== undefined && nextShadow[k] !== shadow[k]) shadowPatch[k] = nextShadow[k];
          }
          setServerShadow(shadowPatch);
          if (Object.keys(patch).length) {
            // Collections without local edits now equal the server: nothing to save back
            markPersisted(Object.fromEntries(Object.entries(patch).filter(([k]) => !pendingKeys.has(k))));
            dispatch({ type: "MERGE", payload: patch });
          }
          await cacheServerSideStores(delta.upserted, skip);
          noteRevision(delta.revision);
          window.dispatchEvent(new CustomEvent(REVISION_EVENT, { detail: delta.revision }));
        }
      } catch (err) {
        console.warn("[Vault] Live update failed:", err?.message || err);
      } finally {
        busy = false;
      }
    };

    const es = new VisibleEventSource(VAULT_EVENTS_URL); // hidden tabs free their connection; the first message on reconnect is the current revision
    es.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.reset) {
        reloadVault();
        return;
      }
      if (msg.revision > getKnownRevision()) {
        wanted = Math.max(wanted, msg.revision);
        catchUp();
      }
    };
    const syncNow = () => { wanted = Math.max(wanted, getKnownRevision() + 1); catchUp(); };
    window.addEventListener(SYNC_EVENT, syncNow);
    return () => {
      closed = true;
      es.close();
      window.removeEventListener(SYNC_EVENT, syncNow);
    };
  }, [vaultReady, vaultLoadFailed]);
}

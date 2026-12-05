import { useEffect } from "react";
import { getVaultChanges, VAULT_EVENTS_URL } from "../api/state";
import { applyVaultDelta } from "./store";
import { isInFlight } from "../api/vault";
import { cacheServerSideStores, getKnownRevision, getUnsyncedKeys, noteRevision, setServerShadow } from "../storage/database";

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
          const skip = new Set([...getUnsyncedKeys(), ...localDirtyKeys()]);
          const prev = stateRef.current;
          const next = applyVaultDelta(prev, withoutInFlight(delta), skip);
          const patch = {};
          for (const k of ["transcripts", "topics", "matches", "notes", "sets", "touchstones", "universalCorrections"]) {
            if (next[k] !== prev[k]) patch[k] = next[k];
          }
          if (Object.keys(patch).length) {
            markPersisted(patch); // came from the server: nothing to save back
            setServerShadow(patch); // …and it is now the server's copy to diff future saves against
            dispatch({ type: "MERGE", payload: patch });
          }
          await cacheServerSideStores(delta.upserted, skip);
          noteRevision(delta.revision);
        }
      } catch (err) {
        console.warn("[Vault] Live update failed:", err?.message || err);
      } finally {
        busy = false;
      }
    };

    const es = new EventSource(VAULT_EVENTS_URL);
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
    return () => {
      closed = true;
      es.close();
    };
  }, [vaultReady, vaultLoadFailed]);
}

/**
 * Per-entity vault commands (PUT/DELETE /api/v2/vault/{entity}/{id}, POST …/batch).
 *
 * Commands for the same entity id run strictly in order (a later edit can never be
 * overtaken by an earlier one), and ids with commands in flight are reported by
 * `isInFlight` so live updates don't briefly roll the UI back to an older server copy.
 * Every command resolves to the patch envelope {revision, changed, upserted, deleted}.
 */
import { deleteJson, postJson, request } from "./http.js";

const chains = new Map(); // "entity:id" → promise of the last queued command
const inflight = new Map(); // "entity:id" → number of queued/running commands

const key = (entity, id) => `${entity}:${id}`;

/** True while any per-entity command is queued or running. */
export function hasCommandsInFlight() {
  return inflight.size > 0;
}

export function isInFlight(entity, id) {
  return (inflight.get(key(entity, id)) || 0) > 0;
}

function serialized(entity, ids, run) {
  const keys = ids.map((id) => key(entity, id));
  const prior = Promise.all(keys.map((k) => chains.get(k)).filter(Boolean)).catch(() => {});
  for (const k of keys) inflight.set(k, (inflight.get(k) || 0) + 1);
  const p = prior.then(run).finally(() => {
    for (const k of keys) {
      const n = (inflight.get(k) || 1) - 1;
      if (n <= 0) inflight.delete(k); else inflight.set(k, n);
      if (chains.get(k) === p) chains.delete(k);
    }
  });
  for (const k of keys) chains.set(k, p);
  return p;
}

const enc = encodeURIComponent;

export const putEntity = (entity, item) =>
  serialized(entity, [item.id], async () => (await request("PUT", `/api/v2/vault/${enc(entity)}/${enc(item.id)}`, { body: item })).json());

export const deleteEntity = (entity, id) =>
  serialized(entity, [id], () => deleteJson(`/api/v2/vault/${enc(entity)}/${enc(id)}`));

export const batchEntities = (entity, { upsert = [], delete: del = [] }) =>
  serialized(entity, [...upsert.map((x) => x.id), ...del], () =>
    postJson(`/api/v2/vault/${enc(entity)}/batch`, { upsert, delete: del }));

/** Replace a whole-value side key (noteListMeta, removedJournals). */
export const putSideValue = (key, value) =>
  serialized("meta", [key], async () => (await request("PUT", `/api/v2/vault/meta/${enc(key)}`, { body: value })).json());

/**
 * Diff `next` against `prev` (lists of {id, …}) → {upsert, delete}. Unchanged items are
 * detected by reference first, then by content.
 */
export function diffById(prev = [], next = []) {
  const before = new Map(prev.map((x) => [x.id, x]));
  const upsert = [];
  for (const item of next) {
    const old = before.get(item.id);
    before.delete(item.id);
    if (old === item) continue;
    if (old && JSON.stringify(old) === JSON.stringify(item)) continue;
    upsert.push(item);
  }
  return { upsert, delete: [...before.keys()] };
}

/** Entity-level changes across collections in one transaction: {transcripts|topics|matches|notes|sets: {upsert, delete}, touchstones: {upsert: [{category, touchstone}], delete}, side: {...}}. */
export const postVaultBatch = (batch) => postJson("/api/v2/vault/batch", batch);

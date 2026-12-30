import * as Y from "yjs";
import type { ServerBaseInputStore, ServerBaseInputs } from "./collab-server-base";

/**
 * The snapshot math behind `collab-server-base` (#3215), loaded with the orphan-save watch
 * after the join, so the routes that open a collab document do not carry it up front.
 */

/** What the server holds per document, with the facts taken so far folded in. */
const resolved = new WeakMap<Y.Doc, Y.Snapshot>();

/** True once anything is known about what the server holds for `ydoc`. */
export function hasServerBase(store: ServerBaseInputStore, ydoc: Y.Doc): boolean {
  return store.peek(ydoc) !== undefined || resolved.has(ydoc);
}

/** The base of `ydoc`, or null while no snapshot was read and no save landed. */
export function serverBaseOf(store: ServerBaseInputStore, ydoc: Y.Doc): Y.Snapshot | null {
  const current = resolved.get(ydoc) ?? null;
  const inputs = store.take(ydoc);
  if (!inputs) return current;
  const base = foldServerBase(current, inputs);
  if (base) resolved.set(ydoc, base);
  return base;
}

/** The server holds `known`, learned without a read (a peer's save carried this state). */
export function noteServerHolds(ydoc: Y.Doc, known: Y.Snapshot): void {
  resolved.set(ydoc, foldServerBase(resolved.get(ydoc) ?? null, { snapshot: known }) ?? known);
}

type DeleteRange = { clock: number; len: number };

/** `current` raised by `inputs`; null while nothing is known. */
export function foldServerBase(
  current: Y.Snapshot | null,
  inputs: ServerBaseInputs,
): Y.Snapshot | null {
  let base = current;
  const raise = (next: Y.Snapshot) => {
    base = base ? unionSnapshots(base, next) : next;
  };
  if (inputs.seed) raise(seedSnapshot(inputs.seed));
  if (inputs.read) {
    try {
      raise(snapshotOfUpdate(inputs.read));
    } catch {
      // Not a v1 update this client can read: the base stays as it was.
    }
  }
  if (inputs.snapshot) raise(inputs.snapshot);
  return base;
}

export type OrphanSaveVerdict = "covered" | "peer-saved" | "save";

/** What to do with a document no local edit of this tab is pending in. */
export function orphanSaveVerdict(
  base: Y.Snapshot,
  local: Y.Snapshot,
  peerSavedTags: readonly string[],
): OrphanSaveVerdict {
  if (snapshotCovers(base, local)) return "covered";
  if (peerSavedTags.length > 0 && peerSavedTags.includes(snapshotTag(local))) return "peer-saved";
  return "save";
}

/** True when every item and every deletion in `local` is also in `base`. */
export function snapshotCovers(base: Y.Snapshot, local: Y.Snapshot): boolean {
  for (const [client, clock] of local.sv) {
    if ((base.sv.get(client) ?? 0) < clock) return false;
  }
  for (const [client, ranges] of local.ds.clients) {
    const covered = mergedRanges(base.ds.clients.get(client) ?? []);
    for (const range of mergedRanges(ranges)) {
      if (!rangeCovered(range, covered)) return false;
    }
  }
  return true;
}

/**
 * A short, stable tag of a document state, the same on every peer holding that state. Peers
 * publish the tag of what their last save carried, so a peer with the same state knows the
 * server has it without a request.
 */
export function snapshotTag(snapshot: Y.Snapshot): string {
  const bytes = Y.encodeSnapshot(normalizedSnapshot(snapshot));
  return `${bytes.length.toString(36)}.${fnv1a(bytes, 2166136261)}.${fnv1a(bytes, 3735928559)}`;
}

function seedSnapshot(seed: (target: Y.Doc) => void): Y.Snapshot {
  const temp = new Y.Doc();
  try {
    seed(temp);
    return Y.snapshot(temp);
  } finally {
    temp.destroy();
  }
}

function snapshotOfUpdate(update: Uint8Array): Y.Snapshot {
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  return Y.createSnapshot(Y.decodeUpdate(update).ds, sv);
}

function unionSnapshots(a: Y.Snapshot, b: Y.Snapshot): Y.Snapshot {
  const sv = new Map(a.sv);
  for (const [client, clock] of b.sv) sv.set(client, Math.max(sv.get(client) ?? 0, clock));
  return Y.createSnapshot(Y.mergeDeleteSets([a.ds, b.ds]), sv);
}

/** Delete ranges sorted and joined per client, so two peers with one state encode it alike. */
function normalizedSnapshot(snapshot: Y.Snapshot): Y.Snapshot {
  const ds = Y.createDeleteSet();
  for (const [client, ranges] of snapshot.ds.clients) {
    const merged = mergedRanges(ranges);
    if (merged.length > 0) ds.clients.set(client, merged as never);
  }
  return Y.createSnapshot(ds, snapshot.sv);
}

function mergedRanges(ranges: readonly DeleteRange[]): DeleteRange[] {
  const sorted = [...ranges].filter((r) => r.len > 0).sort((a, b) => a.clock - b.clock);
  const out: DeleteRange[] = [];
  for (const { clock, len } of sorted) {
    const last = out[out.length - 1];
    if (last && clock <= last.clock + last.len) {
      last.len = Math.max(last.len, clock + len - last.clock);
    } else {
      out.push({ clock, len });
    }
  }
  return out;
}

/** `covered` is sorted and joined, so one range must hold all of `range`. */
function rangeCovered(range: DeleteRange, covered: readonly DeleteRange[]): boolean {
  return covered.some((c) => c.clock <= range.clock && range.clock + range.len <= c.clock + c.len);
}

function fnv1a(bytes: Uint8Array, seed: number): string {
  let hash = seed;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

import * as Y from "yjs";

/**
 * What the server is known to hold for one open collab document (#3215): the Yjs state of
 * the last snapshot read from it, merged with the state each save of this tab carried. A
 * lower bound: another tab's save is not in it. Kept per `Y.Doc`, so a rejoin (a new doc)
 * starts unknown.
 *
 * Content the base does not cover may be typing whose author left before saving it (a
 * reload or a close inside the save delay). `docs-collab-orphan-save` decides who saves it.
 */
const bases = new WeakMap<Y.Doc, Y.Snapshot>();
/** A base worked out only when first asked for (the seed of a text with no stored state). */
const lazyBases = new WeakMap<Y.Doc, () => Y.Snapshot>();
const savedListeners = new WeakMap<Y.Doc, Set<(saved: Y.Snapshot) => void>>();
const readListeners = new WeakMap<Y.Doc, Set<() => void>>();

type DeleteRange = { clock: number; len: number };

/** The base of `ydoc`, or null while no snapshot was read and no save landed. */
export function serverBaseOf(ydoc: Y.Doc): Y.Snapshot | null {
  const lazy = lazyBases.get(ydoc);
  if (lazy) {
    lazyBases.delete(ydoc);
    raiseBase(ydoc, lazy());
  }
  return bases.get(ydoc) ?? null;
}

/**
 * The server has the document's text but no stored Yjs state: what it holds is the
 * deterministic seed of that text. `seed` writes it into an empty doc; it runs only if a
 * check needs the base.
 */
export function noteServerSeedOnly(ydoc: Y.Doc, seed: (target: Y.Doc) => void): void {
  lazyBases.set(ydoc, () => {
    const temp = new Y.Doc();
    try {
      seed(temp);
      return Y.snapshot(temp);
    } finally {
      temp.destroy();
    }
  });
  for (const listener of readListeners.get(ydoc) ?? []) listener();
}

/** A snapshot read from the server for `ydoc`: the full stored state as one update. */
export function noteServerStateRead(ydoc: Y.Doc, update: Uint8Array): void {
  let read: Y.Snapshot;
  try {
    read = snapshotOfUpdate(update);
  } catch {
    // Not a v1 update this client can read: the base stays as it was.
    return;
  }
  raiseBase(ydoc, read);
  for (const listener of readListeners.get(ydoc) ?? []) listener();
}

/** A save of `ydoc` landed; `sent` is the document's snapshot when the request started. */
export function noteServerSaveLanded(ydoc: Y.Doc, sent: Y.Snapshot): void {
  raiseBase(ydoc, sent);
  for (const listener of savedListeners.get(ydoc) ?? []) listener(sent);
}

/** The server holds `known`, learned without a read (a peer's save carried this state). */
export function noteServerHolds(ydoc: Y.Doc, known: Y.Snapshot): void {
  raiseBase(ydoc, known);
}

export function onServerSaveLanded(ydoc: Y.Doc, listener: (sent: Y.Snapshot) => void) {
  return subscribe(savedListeners, ydoc, listener);
}

export function onServerStateRead(ydoc: Y.Doc, listener: () => void) {
  return subscribe(readListeners, ydoc, listener);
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

function raiseBase(ydoc: Y.Doc, next: Y.Snapshot): void {
  const current = bases.get(ydoc);
  bases.set(ydoc, current ? unionSnapshots(current, next) : next);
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

function subscribe<T>(map: WeakMap<Y.Doc, Set<T>>, ydoc: Y.Doc, listener: T): () => void {
  const set = map.get(ydoc) ?? new Set<T>();
  set.add(listener);
  map.set(ydoc, set);
  return () => set.delete(listener);
}

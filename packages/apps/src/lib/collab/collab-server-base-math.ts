import * as Y from "yjs";
import type {
  DeleteRange,
  DocState,
  ServerBaseInputs,
  ServerBaseStore,
} from "./collab-server-base";

/**
 * The snapshot math behind `collab-server-base` (#3215), loaded with the orphan-save watch
 * after the join, so the routes that open a collab document do not carry it up front.
 */

/** What the server holds per document, with the facts taken so far folded in. */
const resolved = new WeakMap<Y.Doc, DocState>();

/** True once anything is known about what the server holds for `ydoc`. */
export function hasServerBase(store: ServerBaseStore, ydoc: Y.Doc): boolean {
  return store.facts.has(ydoc) || resolved.has(ydoc);
}

/** The base of `ydoc`, or null while no snapshot was read and no save landed. */
export function serverBaseOf(store: ServerBaseStore, ydoc: Y.Doc): DocState | null {
  const current = resolved.get(ydoc) ?? null;
  const inputs = store.facts.get(ydoc);
  store.facts.delete(ydoc);
  if (!inputs) return current;
  const base = foldServerBase(current, inputs);
  if (base) resolved.set(ydoc, base);
  return base;
}

/** The server holds `known`, learned without a read (a peer's save carried this state). */
export function noteServerHolds(ydoc: Y.Doc, known: DocState): void {
  resolved.set(ydoc, foldServerBase(resolved.get(ydoc) ?? null, { snapshot: known }) ?? known);
}

/** `current` raised by `inputs`; null while nothing is known. */
export function foldServerBase(
  current: DocState | null,
  inputs: ServerBaseInputs,
): DocState | null {
  let base = current;
  const raise = (next: DocState) => {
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
  const held = heldBySave(inputs);
  if (held) raise(held);
  return base;
}

/** What a landed save holds: the state it sent, or the state after the `base` it recorded. */
export function heldBySave({ snapshot, write }: ServerBaseInputs): DocState | undefined {
  return write && snapshot && sameState(write.before, snapshot) ? write.after : snapshot;
}

function sameState(a: DocState, b: DocState): boolean {
  return snapshotCovers(a, b) && snapshotCovers(b, a);
}

export type OrphanSaveVerdict = "covered" | "peer-saved" | "save";

/** What to do with a document no local edit of this tab is pending in. */
export function orphanSaveVerdict(
  base: DocState,
  local: DocState,
  peerSavedTags: readonly string[],
): OrphanSaveVerdict {
  if (snapshotCovers(base, local)) return "covered";
  if (peerSavedTags.length > 0 && peerSavedTags.includes(snapshotTag(local))) return "peer-saved";
  return "save";
}

/** True when every item and every deletion in `local` is also in `base`. */
export function snapshotCovers(base: DocState, local: DocState): boolean {
  for (const [client, clock] of local.sv) {
    if ((base.sv.get(client) ?? 0) < clock) return false;
  }
  for (const [client, ranges] of local.ds) {
    const covered = mergedRanges(base.ds.get(client) ?? []);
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
export function snapshotTag(snapshot: DocState): string {
  // A canonical text of the state: clients in order, delete ranges sorted and joined.
  const byClient = (a: [number, unknown], b: [number, unknown]) => a[0] - b[0];
  const vector = [...snapshot.sv].sort(byClient).map(([client, clock]) => `${client}:${clock}`);
  const deletes = [...snapshot.ds]
    .sort(byClient)
    .map(
      ([client, ranges]) => `${client}:${mergedRanges(ranges).map((r) => `${r.clock}+${r.len}`)}`,
    )
    .filter((entry) => !entry.endsWith(":"));
  const bytes = new TextEncoder().encode(`${vector}|${deletes}`);
  return `${bytes.length.toString(36)}.${fnv1a(bytes, 2166136261)}.${fnv1a(bytes, 3735928559)}`;
}

function seedSnapshot(seed: (target: Y.Doc) => void): DocState {
  const temp = new Y.Doc();
  try {
    seed(temp);
    return snapshotOfUpdate(Y.encodeStateAsUpdate(temp));
  } finally {
    temp.destroy();
  }
}

function snapshotOfUpdate(update: Uint8Array): DocState {
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  return { sv, ds: Y.decodeUpdate(update).ds.clients };
}

function unionSnapshots(a: DocState, b: DocState): DocState {
  const sv = new Map(a.sv);
  for (const [client, clock] of b.sv) sv.set(client, Math.max(sv.get(client) ?? 0, clock));
  const ds = new Map<number, DeleteRange[]>();
  for (const client of new Set([...a.ds.keys(), ...b.ds.keys()])) {
    ds.set(client, mergedRanges([...(a.ds.get(client) ?? []), ...(b.ds.get(client) ?? [])]));
  }
  return { sv, ds };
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

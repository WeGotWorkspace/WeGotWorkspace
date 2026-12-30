import type * as Y from "yjs";
import type { ServerBaseInputs } from "./collab-server-base-math";

/**
 * What the server is known to hold for one open collab document (#3215): the Yjs state of
 * the last snapshot read from it, merged with the state each save of this tab carried. A
 * lower bound: another tab's save is not in it. Kept per `Y.Doc`, so a rejoin (a new doc)
 * starts unknown.
 *
 * Content the base does not cover may be typing whose author left before saving it (a
 * reload or a close inside the save delay). `docs-collab-orphan-save` decides who saves it.
 *
 * This module only records the raw facts, newest of each kind: a newer read or save of one
 * document holds everything an older one did. The math that turns them into a snapshot sits
 * in `collab-server-base-math`, loaded when a check first asks.
 */
const pending = new WeakMap<Y.Doc, ServerBaseInputs>();
const resolved = new WeakMap<Y.Doc, Y.Snapshot>();
const lastLanded = new WeakMap<Y.Doc, Y.Snapshot>();
const savedListeners = new WeakMap<Y.Doc, Set<(saved: Y.Snapshot) => void>>();
const readListeners = new WeakMap<Y.Doc, Set<() => void>>();

/** The lazily loaded snapshot math. */
export function loadServerBaseMath() {
  return import("./collab-server-base-math");
}

/** True once anything is known about what the server holds for `ydoc`. */
export function hasServerBase(ydoc: Y.Doc): boolean {
  return pending.has(ydoc) || resolved.has(ydoc);
}

/** The base of `ydoc`, or null while no snapshot was read and no save landed. */
export async function serverBaseOf(ydoc: Y.Doc): Promise<Y.Snapshot | null> {
  const inputs = pending.get(ydoc);
  if (!inputs) return resolved.get(ydoc) ?? null;
  const { foldServerBase } = await loadServerBaseMath();
  // Inputs noted while the module loaded are folded too: read them only now.
  const latest = pending.get(ydoc) ?? inputs;
  pending.delete(ydoc);
  const base = foldServerBase(resolved.get(ydoc) ?? null, latest);
  if (base) resolved.set(ydoc, base);
  return base;
}

/**
 * The server has the document's text but no stored Yjs state: what it holds is the
 * deterministic seed of that text. `seed` writes it into an empty doc; it runs only if a
 * check needs the base.
 */
export function noteServerSeedOnly(ydoc: Y.Doc, seed: (target: Y.Doc) => void): void {
  note(ydoc, { seed });
  for (const listener of readListeners.get(ydoc) ?? []) listener();
}

/** A snapshot read from the server for `ydoc`: the full stored state as one update. */
export function noteServerStateRead(ydoc: Y.Doc, update: Uint8Array): void {
  note(ydoc, { read: update });
  for (const listener of readListeners.get(ydoc) ?? []) listener();
}

/** A save of `ydoc` landed; `sent` is the document's snapshot when the request started. */
export function noteServerSaveLanded(ydoc: Y.Doc, sent: Y.Snapshot): void {
  note(ydoc, { snapshot: sent });
  lastLanded.set(ydoc, sent);
  for (const listener of savedListeners.get(ydoc) ?? []) listener(sent);
}

/** What the newest landed save of `ydoc` carried, for a watch that starts after it. */
export function lastServerSaveLanded(ydoc: Y.Doc): Y.Snapshot | null {
  return lastLanded.get(ydoc) ?? null;
}

/** The server holds `known`, learned without a read (a peer's save carried this state). */
export function noteServerHolds(ydoc: Y.Doc, known: Y.Snapshot): void {
  note(ydoc, { snapshot: known });
}

export function onServerSaveLanded(ydoc: Y.Doc, listener: (sent: Y.Snapshot) => void) {
  return subscribe(savedListeners, ydoc, listener);
}

export function onServerStateRead(ydoc: Y.Doc, listener: () => void) {
  return subscribe(readListeners, ydoc, listener);
}

/** Newest of each kind wins: the local doc and the server's state only grow. */
function note(ydoc: Y.Doc, input: ServerBaseInputs): void {
  pending.set(ydoc, { ...pending.get(ydoc), ...input });
}

function subscribe<T>(map: WeakMap<Y.Doc, Set<T>>, ydoc: Y.Doc, listener: T): () => void {
  const set = map.get(ydoc) ?? new Set<T>();
  set.add(listener);
  map.set(ydoc, set);
  return () => set.delete(listener);
}

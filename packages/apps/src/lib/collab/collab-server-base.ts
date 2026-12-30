import type * as Y from "yjs";

/**
 * What the server is known to hold for one open collab document (#3215): the Yjs state of
 * the last snapshot read from it, merged with the state each save of this tab carried. A
 * lower bound: another tab's save is not in it. Kept per `Y.Doc`, so a rejoin (a new doc)
 * starts unknown.
 *
 * Content the base does not cover may be typing whose author left before saving it (a
 * reload or a close inside the save delay). `docs-collab-orphan-save-watch` decides who
 * saves it.
 *
 * This module is on the eager path of every collab route, so it only records the raw
 * facts, newest of each kind: a newer read or save of one document holds everything an
 * older one did. The watch, loaded after the join, takes them and folds them into a
 * snapshot with `collab-server-base-math`.
 */
export type ServerBaseInputs = {
  /** A snapshot read from the server: its full stored state as one update. */
  read?: Uint8Array;
  /** The document's snapshot when a save that landed started. */
  snapshot?: Y.Snapshot;
  /** The server stores no state, only text: this writes that text's seed into an empty doc. */
  seed?: (target: Y.Doc) => void;
};

/** The recorded facts per document, and the watch to tell of each new one. */
export const serverBaseStore = {
  facts: new WeakMap<Y.Doc, ServerBaseInputs>(),
  watchers: new WeakMap<Y.Doc, (input: ServerBaseInputs) => void>(),
};

export type ServerBaseStore = typeof serverBaseStore;

/** Records a fact about what the server holds for `ydoc`, and tells the watch. */
export function noteServerBase(ydoc: Y.Doc, input: ServerBaseInputs): void {
  const { facts, watchers } = serverBaseStore;
  facts.set(ydoc, { ...facts.get(ydoc), ...input });
  watchers.get(ydoc)?.(input);
}

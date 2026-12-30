import * as Y from "yjs";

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
export type DeleteRange = { clock: number; len: number };

/** A document state: the clock each client reached, and the ranges deleted per client. */
export type DocState = { sv: Map<number, number>; ds: Map<number, readonly DeleteRange[]> };

/**
 * The state of `ydoc` now. Built from what the save path's own encoders already use, so it
 * adds no Yjs code to the routes.
 */
export function docStateOf(ydoc: Y.Doc): DocState {
  return {
    sv: Y.decodeStateVector(Y.encodeStateVector(ydoc)),
    ds: Y.createDeleteSetFromStructStore(ydoc.store).clients,
  };
}

/** The state an update holds. Throws on an update this client cannot read. */
function docStateOfUpdate(update: Uint8Array): DocState {
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  return { sv, ds: Y.decodeUpdate(update).ds.clients };
}

/** The state `seed` writes into an empty doc. */
function docStateOfSeed(seed: (target: Y.Doc) => void): DocState {
  const temp = new Y.Doc();
  try {
    seed(temp);
    return docStateOf(temp);
  } finally {
    temp.destroy();
  }
}

export type ServerBaseInputs = {
  /** A snapshot read from the server: its full stored state as one update. */
  read?: Uint8Array;
  /** The document's state when a save that landed started. */
  snapshot?: DocState;
  /**
   * The doc just before and after the `base` a text-fields save records once it lands. When
   * `before` is `snapshot`, the save holds `after`: peers then match its tag.
   */
  write?: { before: DocState; after: DocState };
  /** The server stores no state, only text: this writes that text's seed into an empty doc. */
  seed?: (target: Y.Doc) => void;
};

/** The recorded facts per document, and the watch to tell of each new one. */
export const serverBaseStore = {
  facts: new WeakMap<Y.Doc, ServerBaseInputs>(),
  watchers: new WeakMap<Y.Doc, (input: ServerBaseInputs) => void>(),
  // The Yjs reads the watch needs, handed over so its lazy chunk imports nothing.
  stateOf: docStateOf,
  stateOfUpdate: docStateOfUpdate,
  stateOfSeed: docStateOfSeed,
};

export type ServerBaseStore = typeof serverBaseStore;

/** Records a fact about what the server holds for `ydoc`, and tells the watch. */
export function noteServerBase(ydoc: Y.Doc, input: ServerBaseInputs): void {
  const { facts, watchers } = serverBaseStore;
  facts.set(ydoc, { ...facts.get(ydoc), ...input });
  watchers.get(ydoc)?.(input);
}

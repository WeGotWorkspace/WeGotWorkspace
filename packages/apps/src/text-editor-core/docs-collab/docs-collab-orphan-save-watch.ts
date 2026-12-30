import type * as Y from "yjs";
import type * as awarenessProtocol from "y-protocols/awareness";
import type { DocState, ServerBaseInputs, ServerBaseStore } from "@/lib/collab/collab-server-base";
import {
  hasServerBase,
  heldBySave,
  noteServerHolds,
  orphanSaveVerdict,
  serverBaseOf,
  snapshotTag,
} from "@/lib/collab/collab-server-base-math";
import type { DocsCollabSessionRefs } from "./docs-collab-types";

/**
 * Saving typing whose author left before saving it (#3215).
 *
 * A tab saves only its own edits. When it types and goes away inside the save delay (a reload,
 * a close), the other tabs hold the text but never send it, and it is lost once they close
 * too. So after a quiet spell each tab compares its document with what the server is known to
 * hold (`collab-server-base`). Content the server may lack is saved, unless a live peer
 * reports in its awareness state that its last save carried exactly this document.
 *
 * Normally the author saves within the save delay and publishes that tag, so the others see it
 * and send nothing: no extra requests. Tabs are staggered by awareness client id, so the first
 * one saves and the rest see its tag. A save that does overlap is safe: `If-Match` sends the
 * late one through the usual 412 merge.
 *
 * Loaded by `useDocsCollabOrphanSave` once a session has joined, so the initial route chunks
 * do not carry it: nothing here acts before a quiet spell of several seconds. What it needs
 * from the eager code comes in as arguments, so this chunk imports nothing already loaded.
 */

/** Longer than a save's own delay and round trip, so a live author has saved and said so. */
export const ORPHAN_SAVE_QUIET_MS = 8_000;
/** The gap between tabs, by awareness rank: enough for the first tab's save to land. */
export const ORPHAN_SAVE_STAGGER_MS = 3_000;
/** The awareness field that carries the tag of what this tab's last save carried. */
export const SAVED_TAG_FIELD = "savedTag";

/** This tab's place among the tabs on the document, lowest client id first. */
export function orphanSaveRank(selfId: number, liveIds: Iterable<number>): number {
  return [...liveIds].filter((id) => id < selfId).length;
}

export type OrphanSaveWatch = {
  refs: DocsCollabSessionRefs;
  session: { ydoc: Y.Doc; awareness: awarenessProtocol.Awareness };
  persistToServer: () => Promise<boolean>;
  scheduleSave: () => void;
  /** The facts `collab-server-base` recorded about what the server holds. */
  store: ServerBaseStore;
  /** Whether a doc update came from a peer or storage rather than this tab's typing. */
  isRemoteUpdate: (
    origin: unknown,
    persistence: DocsCollabSessionRefs["persistenceRef"]["current"],
  ) => boolean;
  /** Whether the browser is online. */
  online: () => boolean;
  /** Calls back on each connectivity change. Returns the stop. */
  subscribeOnline: (onChange: () => void) => () => void;
};

/** Watches one joined session for typing its author left unsaved. Returns the stop. */
export function watchOrphanSaves({
  refs,
  session,
  persistToServer,
  scheduleSave,
  store,
  isRemoteUpdate,
  online,
  subscribeOnline,
}: OrphanSaveWatch): () => void {
  const { ydoc, awareness } = session;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // The last tag each peer published, kept after it leaves: it still means the server held that state.
  const peerTags = new Map<number, string>();
  const noteTags = (ids: number[]) => {
    for (const id of ids) {
      if (id === awareness.clientID) continue;
      const tag = (awareness.getStates().get(id) as Record<string, unknown> | undefined)?.[
        SAVED_TAG_FIELD
      ];
      if (typeof tag === "string") peerTags.set(id, tag);
    }
  };
  noteTags([...awareness.getStates().keys()]);

  let stopped = false;
  // A check that found the tab offline runs again once it is back online.
  let waitingForOnline = false;
  const offlineAtCheck = () => {
    waitingForOnline = !online();
    return waitingForOnline;
  };
  // Whether this tab may take over a save now: false when its own save path has the document.
  const mayTakeOver = () =>
    !stopped &&
    refs.ydocRef.current === ydoc &&
    !offlineAtCheck() &&
    !refs.externalWriteHoldRef.current &&
    refs.nextSaveAttemptAtRef.current !== Number.POSITIVE_INFINITY &&
    // This tab's own save carries the whole document.
    !refs.localDirtySinceLastSaveRef.current &&
    !refs.pendingServerSaveRef.current;

  const check = () => {
    timer = null;
    if (!mayTakeOver()) return;
    if (refs.saveInFlightRef.current) {
      arm();
      return;
    }
    const base = serverBaseOf(store, ydoc);
    if (!base || !mayTakeOver() || refs.saveInFlightRef.current) return;
    const local = store.stateOf(ydoc);
    const verdict = orphanSaveVerdict(base, local, [...peerTags.values()]);
    if (verdict === "peer-saved") noteServerHolds(ydoc, local);
    if (verdict !== "save") return;
    refs.localDirtySinceLastSaveRef.current = true;
    void persistToServer().then((again) => again && scheduleSave(), scheduleSave);
  };

  function arm() {
    if (timer !== null) clearTimeout(timer);
    const rank = orphanSaveRank(awareness.clientID, awareness.getStates().keys());
    timer = setTimeout(check, ORPHAN_SAVE_QUIET_MS + rank * ORPHAN_SAVE_STAGGER_MS);
  }

  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (isRemoteUpdate(origin, refs.persistenceRef.current)) arm();
  };
  // A peer that left can no longer save what it typed.
  const onAwarenessChange = ({
    added,
    updated,
    removed,
  }: {
    added: number[];
    updated: number[];
    removed: number[];
  }) => {
    noteTags([...added, ...updated]);
    if (removed.length > 0) arm();
  };
  ydoc.on("update", onUpdate);
  awareness.on("change", onAwarenessChange);
  const publishTag = (sent: DocState) => {
    if (awareness.getLocalState() !== null) {
      awareness.setLocalStateField(SAVED_TAG_FIELD, snapshotTag(sent));
    }
  };
  // A landed save: publish what it carried. A (re)load: the local copy may hold typing a
  // reload cut off before its save.
  const onFact = (input: ServerBaseInputs) => {
    const held = heldBySave(input);
    if (held) publishTag(held);
    else arm();
  };
  store.watchers.set(ydoc, onFact);
  // A save that landed before this module loaded still says what the server holds.
  const facts = store.facts.get(ydoc);
  const landed = facts && heldBySave(facts);
  if (landed) publishTag(landed);
  if (hasServerBase(store, ydoc)) arm();
  const offOnline = subscribeOnline(() => {
    if (waitingForOnline && online()) {
      waitingForOnline = false;
      arm();
    }
  });
  return () => {
    stopped = true;
    offOnline();
    if (timer !== null) clearTimeout(timer);
    ydoc.off("update", onUpdate);
    awareness.off("change", onAwarenessChange);
    if (store.watchers.get(ydoc) === onFact) store.watchers.delete(ydoc);
  };
}

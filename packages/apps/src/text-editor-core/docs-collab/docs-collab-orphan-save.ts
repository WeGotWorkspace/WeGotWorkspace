import { useEffect } from "react";
import * as Y from "yjs";
import type * as awarenessProtocol from "y-protocols/awareness";
import {
  hasServerBase,
  loadServerBaseMath,
  noteServerHolds,
  noteServerSeedOnly,
  noteServerStateRead,
  onServerSaveLanded,
  onServerStateRead,
  serverBaseOf,
} from "@/lib/collab/collab-server-base";
import { rememberSidecarEtag } from "@/lib/collab/docs-collab-etag";
import { isRemoteUpdateOrigin } from "@/lib/collab/docs-collab-utils";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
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

/** A snapshot read from the server: its entity tag, and its state as the server base. */
export function rememberServerSnapshot(
  room: string,
  ydoc: Y.Doc,
  snapshot: { etag: string | null; update?: Uint8Array | null },
): void {
  rememberSidecarEtag(room, snapshot.etag);
  if (snapshot.update) noteServerStateRead(ydoc, snapshot.update);
}

/**
 * The server has no stored state, only text: the base is that text's seed. Not when the text
 * failed to load, since then nobody knows what the server holds.
 */
export function rememberAbsentSnapshot(
  room: string,
  ydoc: Y.Doc,
  load: { markdown: string; markdownError?: unknown },
  seed: (target: Y.Doc, markdown: string) => void,
): void {
  rememberSidecarEtag(room, null);
  if (!load.markdownError) noteServerSeedOnly(ydoc, (target) => seed(target, load.markdown));
}

type OrphanSaveSession = { ydoc: Y.Doc; awareness: awarenessProtocol.Awareness } | null;

type OrphanSaveOptions = {
  refs: DocsCollabSessionRefs;
  session: OrphanSaveSession;
  persistToServer: () => Promise<boolean>;
  scheduleSave: () => void;
};

export function useDocsCollabOrphanSave({
  refs,
  session,
  persistToServer,
  scheduleSave,
}: OrphanSaveOptions): void {
  useEffect(() => {
    if (!session) return undefined;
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
    // Whether this tab may take over a save now: false when its own save path has the document.
    const mayTakeOver = () =>
      !stopped &&
      refs.ydocRef.current === ydoc &&
      getConnectivitySnapshot() &&
      !refs.externalWriteHoldRef.current &&
      refs.nextSaveAttemptAtRef.current !== Number.POSITIVE_INFINITY &&
      // This tab's own save carries the whole document.
      !refs.localDirtySinceLastSaveRef.current &&
      !refs.pendingServerSaveRef.current;

    const check = async () => {
      timer = null;
      if (!mayTakeOver()) return;
      if (refs.saveInFlightRef.current) {
        arm();
        return;
      }
      const [base, { orphanSaveVerdict }] = await Promise.all([
        serverBaseOf(ydoc),
        loadServerBaseMath(),
      ]);
      if (!base || !mayTakeOver() || refs.saveInFlightRef.current) return;
      const local = Y.snapshot(ydoc);
      const verdict = orphanSaveVerdict(base, local, [...peerTags.values()]);
      if (verdict === "peer-saved") noteServerHolds(ydoc, local);
      if (verdict !== "save") return;
      refs.localDirtySinceLastSaveRef.current = true;
      void persistToServer().then((again) => again && scheduleSave(), scheduleSave);
    };

    function arm() {
      if (timer !== null) clearTimeout(timer);
      const rank = orphanSaveRank(awareness.clientID, awareness.getStates().keys());
      timer = setTimeout(() => void check(), ORPHAN_SAVE_QUIET_MS + rank * ORPHAN_SAVE_STAGGER_MS);
    }

    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (isRemoteUpdateOrigin(origin, refs.persistenceRef.current)) arm();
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
    const offSaved = onServerSaveLanded(ydoc, (sent) => {
      void loadServerBaseMath().then(({ snapshotTag }) => {
        if (!stopped && awareness.getLocalState() !== null) {
          awareness.setLocalStateField(SAVED_TAG_FIELD, snapshotTag(sent));
        }
      });
    });
    // A (re)load: the local copy may hold typing a reload cut off before its save.
    const offRead = onServerStateRead(ydoc, arm);
    if (hasServerBase(ydoc)) arm();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      ydoc.off("update", onUpdate);
      awareness.off("change", onAwarenessChange);
      offSaved();
      offRead();
    };
  }, [persistToServer, refs, scheduleSave, session]);
}

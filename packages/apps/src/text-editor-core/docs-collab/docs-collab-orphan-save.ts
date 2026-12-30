import { useEffect } from "react";
import type * as Y from "yjs";
import type * as awarenessProtocol from "y-protocols/awareness";
import { noteServerBase, serverBaseStore } from "@/lib/collab/collab-server-base";
import { rememberSidecarEtag } from "@/lib/collab/docs-collab-etag";
import { isRemoteUpdateOrigin } from "@/lib/collab/docs-collab-utils";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import type { DocsCollabSessionRefs } from "./docs-collab-types";

/**
 * Saving typing whose author left before saving it (#3215). The eager part: recording what
 * the server holds as the join reads it. The watch itself, `docs-collab-orphan-save-watch`,
 * loads once a session has joined.
 */

/** A snapshot read from the server: its entity tag, and its state as the server base. */
export function rememberServerSnapshot(
  room: string,
  ydoc: Y.Doc,
  snapshot: { etag: string | null; update?: Uint8Array | null },
): void {
  rememberSidecarEtag(room, snapshot.etag);
  if (snapshot.update) noteServerBase(ydoc, { read: snapshot.update });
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
  if (!load.markdownError) {
    noteServerBase(ydoc, { seed: (target) => seed(target, load.markdown) });
  }
}

type OrphanSaveSession = { ydoc: Y.Doc; awareness: awarenessProtocol.Awareness } | null;

type OrphanSaveOptions = {
  refs: DocsCollabSessionRefs;
  session: OrphanSaveSession;
  persistToServer: () => Promise<boolean>;
  scheduleSave: () => void;
};

/** The longest wait between two tries to load the watch. */
const WATCH_RETRY_MAX_MS = 60_000;

/**
 * Starts the orphan-save watch for a joined, editable session (#3215). The watch is a lazy
 * chunk; when it does not load (offline, or a deploy removed the old file), the facts it
 * needs stay recorded and the load is tried again with backoff, on reconnect and on the next
 * peer update. Until it loads the tab just does not take over a peer's unsaved typing; its
 * own saves are not touched.
 */
export function useDocsCollabOrphanSave({
  refs,
  session,
  persistToServer,
  scheduleSave,
}: OrphanSaveOptions): void {
  useEffect(() => {
    if (!session) return undefined;
    let stop: (() => void) | null = null;
    let live = true;
    let loading = false;
    let failures = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      if (!live || stop || loading) return;
      loading = true;
      clearTimeout(retry);
      import("./docs-collab-orphan-save-watch").then(
        ({ watchOrphanSaves }) => {
          loading = false;
          if (!live) return;
          stop = watchOrphanSaves({
            refs,
            session,
            persistToServer,
            scheduleSave,
            store: serverBaseStore,
            isRemoteUpdate: isRemoteUpdateOrigin,
            online: getConnectivitySnapshot,
            subscribeOnline: subscribeBrowserOnline,
          });
        },
        () => {
          loading = false;
          retry = setTimeout(load, Math.min(WATCH_RETRY_MAX_MS, 2_000 * 2 ** failures++));
        },
      );
    };
    // A failed load is tried again at once on reconnect or on a peer's update.
    const retryNow = () => failures > 0 && getConnectivitySnapshot() && load();
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (isRemoteUpdateOrigin(origin, refs.persistenceRef.current)) retryNow();
    };
    load();
    const offOnline = subscribeBrowserOnline(retryNow);
    session.ydoc.on("update", onUpdate);
    return () => {
      live = false;
      clearTimeout(retry);
      offOnline();
      session.ydoc.off("update", onUpdate);
      stop?.();
    };
  }, [persistToServer, refs, scheduleSave, session]);
}

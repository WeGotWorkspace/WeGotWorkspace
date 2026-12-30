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
 * needs stay recorded and the load is tried again on the next trigger that can lead to
 * orphaned typing: reconnecting, a peer's update or a peer leaving. Tries back off (2 s
 * doubling to a minute) and never repeat on their own, so a quiet tab sends nothing. Until it
 * loads the tab only does not take over a peer's unsaved typing; its own saves are untouched.
 */
export function useDocsCollabOrphanSave({
  refs,
  session,
  persistToServer,
  scheduleSave,
}: OrphanSaveOptions): void {
  useEffect(() => {
    if (!session) return undefined;
    const { ydoc, awareness } = session;
    let stop: (() => void) | null = null;
    let live = true;
    let loading = false;
    let failures = 0;
    let missed = false;
    let nextTryAt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      retry = undefined;
      if (!live || stop || loading) return;
      loading = true;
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
          nextTryAt = Date.now() + Math.min(WATCH_RETRY_MAX_MS, 2_000 * 2 ** failures++);

          // A trigger that came during the import could not retry it: it does now.
          if (missed && live) {
            missed = false;
            retrySoon();
          }
        },
      );
    };
    // After a failed load: one try at the next backoff slot, once something happens.
    const retrySoon = () => {
      if (stop) return;
      if (loading) {
        missed = true;
        return;
      }
      if (failures === 0 || retry !== undefined) return;
      if (!getConnectivitySnapshot()) return;
      retry = setTimeout(load, Math.max(0, nextTryAt - Date.now()));
    };
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (isRemoteUpdateOrigin(origin, refs.persistenceRef.current)) retrySoon();
    };
    load();
    // The subscription calls back at once; that is no trigger.
    let subscribed = false;
    const offOnline = subscribeBrowserOnline(() => {
      if (subscribed) retrySoon();
    });
    subscribed = true;
    ydoc.on("update", onUpdate);
    awareness.on("change", retrySoon);
    return () => {
      live = false;
      clearTimeout(retry);
      offOnline();
      ydoc.off("update", onUpdate);
      awareness.off("change", retrySoon);
      stop?.();
    };
  }, [persistToServer, refs, scheduleSave, session]);
}

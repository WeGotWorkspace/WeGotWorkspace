import { useEffect } from "react";
import type * as Y from "yjs";
import type * as awarenessProtocol from "y-protocols/awareness";
import { noteServerBase, serverBaseInputs } from "@/lib/collab/collab-server-base";
import { rememberSidecarEtag } from "@/lib/collab/docs-collab-etag";
import { isRemoteUpdateOrigin } from "@/lib/collab/docs-collab-utils";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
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

/** Starts the orphan-save watch for a joined, editable session (#3215). */
export function useDocsCollabOrphanSave({
  refs,
  session,
  persistToServer,
  scheduleSave,
}: OrphanSaveOptions): void {
  useEffect(() => {
    if (!session) return undefined;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import("./docs-collab-orphan-save-watch").then(
      ({ watchOrphanSaves }) => {
        if (cancelled) return;
        stop = watchOrphanSaves({
          refs,
          session,
          persistToServer,
          scheduleSave,
          store: serverBaseInputs,
          isRemoteUpdate: (origin) => isRemoteUpdateOrigin(origin, refs.persistenceRef.current),
          online: getConnectivitySnapshot,
        });
      },
      // A chunk that fails to load (offline after a deploy) leaves the normal save path as is.
      () => undefined,
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [persistToServer, refs, scheduleSave, session]);
}

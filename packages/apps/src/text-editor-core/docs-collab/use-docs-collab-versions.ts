import { useCallback, useEffect } from "react";
import type * as awarenessProtocol from "y-protocols/awareness";
import {
  BC_TAB_ORIGIN,
  collabFormatForUrls,
  isRemoteUpdateOrigin,
  MESH_ORIGIN,
} from "@/lib/collab/docs-collab-utils";
import {
  useCollabRestoreNotices,
  type CollabRestoreNotices,
} from "@/lib/versions/use-collab-restore-notices";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { EXTERNAL_REBUILD_ORIGIN } from "./docs-collab-external-write";
import { createNamedFileVersion } from "@/lib/api/wgw/file-versions";
import {
  nameOfflineCollabVersion,
  prepareOfflineRestoreCheckpoint,
  readRestoreText,
  storedText,
} from "./docs-collab-offline-versions";
import { EXTERNAL_REPLACE_ORIGIN } from "./docs-collab-text-fields";
import type { DocsCollabSession, DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";
import { clearRestoredFrom, versionEditorsOf } from "./docs-collab-version-save";
import { restoreVersionInEditor, type VersionRestoreResult } from "./docs-collab-version-restore";

export type DocsCollabVersions = {
  /**
   * Restore a version into the open document (Epic #2399): fetches its text, applies the
   * identity restore as one undo step, and saves at once. No UI: the history panel calls it.
   */
  restoreVersion: (versionId: string) => Promise<VersionRestoreResult>;
  /** Restores by others, as data for the toasts and the offline notice. */
  restoreNotices: CollabRestoreNotices;
  /**
   * "Name version" on Current: online the server seals the head under `name`;
   * offline it becomes a named checkpoint. "unavailable" when neither can.
   */
  nameVersion: (name: string) => Promise<"named" | "unavailable">;
  /** The document's text in its stored form (what a version holds), for "Compare with now". */
  currentText: () => string;
};

/** Origins whose updates are someone's earlier save, or not a person's edit at all. */
const NOT_AN_EDIT = new Set<unknown>([EXTERNAL_REBUILD_ORIGIN, EXTERNAL_REPLACE_ORIGIN]);
const PEER_ORIGINS = new Set<unknown>([MESH_ORIGIN, BC_TAB_ORIGIN]);

/**
 * Version history in the collab session: who edited (`X-Wgw-Editors`, from update origins
 * and awareness), restore, and restore notices.
 */
export function useDocsCollabVersions({
  refs,
  room,
  urls,
  session,
  username,
  saveNow,
  rereadServer,
}: {
  refs: DocsCollabSessionRefs;
  room: string;
  urls: DocsCollabUrls;
  session: DocsCollabSession | null;
  username: string | undefined;
  saveNow: () => Promise<void>;
  rereadServer: () => Promise<boolean>;
}): DocsCollabVersions {
  const ydoc = session?.ydoc ?? null;
  const awareness = session?.awareness ?? null;
  const self = username ?? null;

  useEffect(() => {
    if (!ydoc || !awareness) return;
    return trackVersionEditors(ydoc, awareness, self, refs);
  }, [awareness, refs, self, ydoc]);

  const restoreNotices = useCollabRestoreNotices(ydoc);

  const restoreVersion = useCallback(
    async (versionId: string) => {
      const doc = refs.ydocRef.current;
      if (!doc || !self) throw new Error("The document is not open.");
      const text = await readRestoreText(urls, versionId, refs.authTokenRef.current);
      const offlineCheckpoint = await prepareOfflineRestoreCheckpoint(room, urls, refs);
      const result = await restoreVersionInEditor({
        ydoc: doc,
        versionId,
        text,
        by: self,
        format: collabFormatForUrls({ room, documentFormat: urls.documentFormat }),
        saveNow,
        reread: async () => {
          await rereadServer();
        },
        saveInFlight: () => refs.saveInFlightRef.current,
      });
      // Offline: the restore is its own checkpoint (spec § Offline), uploaded on sync.
      if (result === "pending" && !getConnectivitySnapshot()) {
        const captured = await offlineCheckpoint.afterPending(versionId);
        // The checkpoint carries the restore; the reconnect save must not record it again.
        if (captured === "captured") clearRestoredFrom(doc, versionId);
      }
      return result;
    },
    [refs, room, rereadServer, saveNow, self, urls],
  );

  useEffect(() => exposeForE2e(restoreVersion), [restoreVersion]);

  const nameVersion = useCallback(
    async (name: string) => {
      if (getConnectivitySnapshot() && urls.nodeId) {
        // Save pending edits first, so the named version holds what the person sees.
        await saveNow();
        await createNamedFileVersion(urls.nodeId, name);
        return "named" as const;
      }
      const captured = await nameOfflineCollabVersion(room, urls, refs, name);
      return captured === "captured" || captured === "unchanged" ? "named" : "unavailable";
    },
    [refs, room, saveNow, urls],
  );

  const currentText = useCallback(() => storedText(refs), [refs]);

  return { restoreVersion, restoreNotices, nameVersion, currentText };
}

type E2eWindow = { __wgwRestoreVersion?: DocsCollabVersions["restoreVersion"] };

/** Dev builds only: the live e2e drives a restore before the history panel exists. */
function exposeForE2e(restoreVersion: DocsCollabVersions["restoreVersion"]): (() => void) | void {
  if (!import.meta.env.DEV) return;
  const target = window as unknown as E2eWindow;
  target.__wgwRestoreVersion = restoreVersion;
  return () => {
    if (target.__wgwRestoreVersion === restoreVersion) delete target.__wgwRestoreVersion;
  };
}

function trackVersionEditors(
  ydoc: NonNullable<DocsCollabSession["ydoc"]>,
  awareness: awarenessProtocol.Awareness,
  self: string | null,
  refs: DocsCollabSessionRefs,
): () => void {
  const editors = versionEditorsOf(ydoc, self);
  const learnAll = () => {
    for (const [clientId, state] of awareness.getStates()) {
      const user = (state as { user?: { username?: unknown } }).user;
      if (typeof user?.username === "string") editors.learn(clientId, user.username);
    }
  };
  learnAll();
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (NOT_AN_EDIT.has(origin)) return;
    if (PEER_ORIGINS.has(origin)) editors.noteUpdate(update, false);
    else if (!isRemoteUpdateOrigin(origin, refs.persistenceRef.current))
      editors.noteUpdate(update, true);
  };
  awareness.on("change", learnAll);
  ydoc.on("update", onUpdate);
  return () => {
    awareness.off("change", learnAll);
    ydoc.off("update", onUpdate);
  };
}

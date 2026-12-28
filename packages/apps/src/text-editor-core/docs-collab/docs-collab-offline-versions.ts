import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import { noteCollabTextReady } from "@/lib/versions/offline-collab-base";
import {
  flushOfflineCollabEdits,
  noteOfflineCollabEdit,
} from "@/lib/versions/offline-checkpoint-edits";
import {
  nameOfflineCheckpoint,
  recordOfflineRestoreCheckpoint,
  type CaptureResult,
} from "@/lib/versions/offline-checkpoint-capture";
import {
  getConnectivitySnapshot,
  isServerUnreachableError,
} from "@/lib/offline/core/browser-online";
import { versionsDb } from "@/lib/versions/offline-checkpoint-store";
import { readCachedVersionContent } from "@/lib/versions/offline-version-cache";
import { fetchVersionContent } from "@/lib/versions/restore-content";
import { collabSaveBody } from "./docs-collab-save-body";
import type { DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";

/**
 * The collab save hook's side of offline checkpoints (Epic #2399, chunk C).
 * Kept out of `useDocsCollabSave` so the hook does not grow.
 */

/** The stored-text form a save would send (Markdown, or `.ycsv` for a sheet). */
export function storedText(refs: DocsCollabSessionRefs): string {
  return collabSaveBody(refs.ydocRef.current, refs)?.current() ?? "";
}

/**
 * Whether the room keeps offline checkpoints: a Drive file, by its FileNode id
 * or, opened by path offline, by its collab file name. The capture then takes
 * the node id from the room's base. A note or a task text keeps none.
 */
function keepsOfflineCheckpoints(room: string, urls: DocsCollabUrls): boolean {
  return Boolean(urls.nodeId) || isDocsCollabEditablePath(room);
}

/**
 * An edit while offline: marked unsaved as before, and captured as a
 * checkpoint when the room keeps them.
 */
export function markOfflineCollabEdit(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
  markPendingWhenUnsaved: () => Promise<void>,
): void {
  void markPendingWhenUnsaved();
  if (!keepsOfflineCheckpoints(room, urls)) return;
  noteOfflineCollabEdit({ room, nodeId: urls.nodeId, getText: () => storedText(refs) });
}

/** The editor bound its text: after a `?format=yjs` read, that text is the offline base. */
export function noteCollabEditorTextReady(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
): void {
  if (urls.nodeId) noteCollabTextReady(room, urls.nodeId, () => storedText(refs));
}

/**
 * Around a version restore (spec § Recording, Restore labels): pending edits
 * are captured first and the text before the restore is read. When the restore
 * stays pending (offline), `afterPending` records it as its own checkpoint with
 * `restoredFrom`, so it never rides on a later edit. Never fails the restore.
 */
export async function prepareOfflineRestoreCheckpoint(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
): Promise<{ afterPending: (versionId: string) => Promise<CaptureResult | null> }> {
  // Online, the restore reaches the server with its own save: no checkpoint.
  if (!keepsOfflineCheckpoints(room, urls) || getConnectivitySnapshot()) {
    return { afterPending: async () => null };
  }
  const nodeId = urls.nodeId;
  let textBefore: string | null = null;
  try {
    await flushOfflineCollabEdits(room);
    textBefore = storedText(refs);
  } catch (error) {
    console.warn("[versions] offline restore checkpoint unavailable", error);
  }
  return {
    afterPending: async (versionId) => {
      if (textBefore === null) return null;
      try {
        return await recordOfflineRestoreCheckpoint({
          room,
          nodeId,
          textBefore,
          textAfter: storedText(refs),
          restoredFrom: versionId,
        });
      } catch (error) {
        console.warn("[versions] offline restore checkpoint failed", error);
        return null;
      }
    },
  };
}

/**
 * "Name version" while offline (spec § UI behaviour, Offline): pending edits are
 * captured, then the current text is sealed under `name` as a named checkpoint.
 * Null when the room keeps no checkpoints.
 */
export async function nameOfflineCollabVersion(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
  name: string,
): Promise<CaptureResult | null> {
  if (!keepsOfflineCheckpoints(room, urls)) return null;
  await flushOfflineCollabEdits(room);
  return nameOfflineCheckpoint({ room, nodeId: urls.nodeId, text: storedText(refs), name });
}

/** Thrown when a version's text is only on the server and the browser is offline. */
export class VersionOnlyOnlineError extends Error {
  constructor() {
    super("This version is available when online.");
    this.name = "VersionOnlyOnlineError";
  }
}

/**
 * The text of a version to restore (spec § History cache): from the server
 * online, else from the offline version cache (also on a network error).
 */
export async function readRestoreText(
  urls: DocsCollabUrls,
  versionId: string,
  authToken: string | undefined,
): Promise<string> {
  if (getConnectivitySnapshot()) {
    try {
      return await fetchVersionContent(urls.documentUrl, versionId, authToken);
    } catch (error) {
      if (!isServerUnreachableError(error)) throw error;
    }
  }
  const db = versionsDb();
  const cached = db ? await readCachedVersionContent(db, versionId) : null;
  if (cached === null) throw new VersionOnlyOnlineError();
  return cached;
}

import type * as Y from "yjs";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { reportDocsSyncConflicts } from "@/lib/offline/docs/docs-sync-conflicts";
import { rememberSidecarEtag, sidecarPrecondition } from "@/lib/collab/docs-collab-etag";
import { loadYjsSnapshot, saveDocument } from "@/lib/collab/docs-collab-server-io";
import type { DocsCollabUrls } from "./docs-collab-types";
import { versionSaveHeaders } from "./docs-collab-version-save";
import { VERSION_HEADERS } from "@/lib/versions/types";
import {
  collabErrorStatus,
  isServerDivergenceError,
  SERVER_ORIGIN,
} from "@/lib/collab/docs-collab-utils";

export type CollabSaveAttempt = {
  urls: DocsCollabUrls;
  /** ETag map key. The hook's room, which is the same value as `urls.room`. */
  room: string;
  ydoc: Y.Doc;
  markdown: string;
  authToken?: string;
  /** Body to send after the server snapshot has been merged in. */
  markdownAfterMerge: () => string;
  /**
   * Markdown supplied for this save. Cleared when the attempt starts and put
   * back if the save fails, so a later retry still has it.
   */
  markdownOverrideRef?: { current: string | null };
  /** Entity tag of the outside text the person was shown, if any. */
  externalWriteSeen?: string | null;
};

export type CollabSaveAttemptResult = { status: "skipped" } | { status: "saved"; markdown: string };

/**
 * Reload-merge-save rounds one save may take. A collaborator who saves between
 * this browser's reload and its PUT costs one round; with several people typing
 * that race is normal, so one round was not enough.
 */
export const MAX_REMERGE_ROUNDS = 3;

/**
 * The shared save both apps use. One attempt, then on 409/412/428 reload the
 * snapshot, merge, and save again, up to MAX_REMERGE_ROUNDS times. Every save
 * starts with a full set of rounds: a refusal never carries over to the next
 * save, so the stored ETag is always refreshed (the old one-shot flag left the
 * save retrying a stale ETag for good). A room with no server id yet does not
 * touch the server. A divergence that survives every round is reported; a merge
 * that lands is not.
 */
export async function persistCollabSave(
  input: CollabSaveAttempt,
): Promise<CollabSaveAttemptResult> {
  if (input.urls.roomNotPersistent) return { status: "skipped" };

  const overrideRef = input.markdownOverrideRef;
  const heldOverride = overrideRef?.current ?? null;
  if (heldOverride !== null && overrideRef) overrideRef.current = null;

  // Version headers (Epic #2399): taken once, so a remerge resends the same ones.
  const version = versionSaveHeaders(input.ydoc);
  const sendOnce = async (body: string): Promise<void> => {
    const etag = await saveDocument(
      input.urls.documentUrl,
      body,
      input.ydoc,
      input.authToken,
      sidecarPrecondition(input.room),
      input.externalWriteSeen ?? null,
      version.headers,
    );
    rememberSidecarEtag(input.room, etag);
  };
  const attemptSave = async (body: string): Promise<void> => {
    try {
      await sendOnce(body);
    } catch (error) {
      // A refused restore header (`version_not_in_file`, a malformed id) rejects the PUT before
      // anything is written. Retrying it would block every later save: drop it, save the body.
      if (!(VERSION_HEADERS.restoredFrom in version.headers) || !refusesRestoredFrom(error))
        throw error;
      version.dropRestoredFrom();
      await sendOnce(body);
    }
  };

  let savedMarkdown = input.markdown;
  try {
    try {
      await attemptSave(savedMarkdown);
    } catch (firstError) {
      let refusal: unknown = firstError;
      for (let round = 0; ; round += 1) {
        const canRemerge =
          isServerDivergenceError(refusal) &&
          round < MAX_REMERGE_ROUNDS &&
          getConnectivitySnapshot();
        if (!canRemerge) throw refusal;

        const reload = await loadYjsSnapshot(
          input.urls.yjsUrl,
          input.ydoc,
          input.authToken,
          SERVER_ORIGIN,
        );
        rememberSidecarEtag(input.room, reload.etag);
        if (!reload.applied) throw refusal;
        savedMarkdown = input.markdownAfterMerge();
        try {
          await attemptSave(savedMarkdown);
          break;
        } catch (error) {
          refusal = error;
        }
      }
    }

    version.landed();
    return { status: "saved", markdown: savedMarkdown };
  } catch (error) {
    if (heldOverride !== null && overrideRef) overrideRef.current = heldOverride;
    if (isServerDivergenceError(error) && getConnectivitySnapshot()) {
      reportDocsSyncConflicts([input.room]);
    }
    throw error;
  }
}

/** The server refused the `X-Wgw-Restored-From` header itself (not some other 4xx). */
function refusesRestoredFrom(error: unknown): boolean {
  const status = collabErrorStatus(error);
  const code = (error as { code?: unknown } | null)?.code;
  return (status === 422 && code === "version_not_in_file") || status === 400;
}

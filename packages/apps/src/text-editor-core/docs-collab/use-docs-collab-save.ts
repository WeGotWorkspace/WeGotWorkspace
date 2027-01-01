import { useCallback, useEffect, useRef } from "react";
import type * as Y from "yjs";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { isWipedCollabPersistence } from "@/lib/collab/collab-room-persistence";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { setDocsCollabSyncState } from "./docs-collab-sync-registry";
import { setCollabRoomPendingServerSave } from "@/lib/collab/docs-collab-pending-registry";
import { clearDocsCollabPendingServerSave } from "@/lib/collab/docs-collab-persistence";
import { markRoomServerFailure, markRoomServerSuccess } from "./docs-collab-room-backoff";
import { persistCollabSave } from "./docs-collab-save-attempt";
import { collabSaveBody, pendingSignatureBody } from "./docs-collab-save-body";
import { armSaveTimer, cancelSaveTimer } from "./docs-collab-save-timer";
import {
  computeShouldPersist,
  SAVE_DELAY_MS,
  saveFailureState,
  saveSuccessState,
  shouldMarkPendingWhenUnsaved,
} from "./docs-collab-save-queue";
import {
  DOC_STATUS_ACCESS_LOST,
  DOC_STATUS_DOCUMENT_GONE,
  DOC_STATUS_NOTE_ARCHIVED,
  DOC_STATUS_NOTE_TOO_LARGE,
} from "./docs-collab-status";
import type {
  DocsCollabSaveTerminalKind,
  DocsCollabSessionRefs,
  DocsCollabUrls,
} from "./docs-collab-types";
import {
  collabErrorStatus,
  docSignature,
  isArchivedRefusal,
  isCollabDocumentGoneError,
  isCollabPayloadTooLarge,
  isExternalWriteRefusal,
} from "@/lib/collab/docs-collab-utils";
import { askAboutRefusedSave } from "./docs-collab-external-write-refusal";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { markOfflineCollabEdit, noteCollabEditorTextReady } from "./docs-collab-offline-versions";

type UseDocsCollabSaveOptions = {
  refs: DocsCollabSessionRefs;
  room: string;
  urls: DocsCollabUrls;
  setDocStatus: (status: string | ((prev: string) => string)) => void;
  setLastSavedAt: (iso: string | null) => void;
  setPendingSync: (pending: boolean) => void;
  setFailedSync: (failed: boolean) => void;
  /** The editor is locked (rights not known yet, or no edit right): a change starts no save. */
  readOnly?: boolean;
};

/**
 * Checked first, before the offline pending mark (persistCollabSave checks the
 * retry gate too). Signed out, or the room wiped by a sign-out in another tab:
 * the doc is discarded text.
 */
function isSaveBlocked(refs: DocsCollabSessionRefs): boolean {
  return (
    readLoggedOutMarker() ||
    isWipedCollabPersistence(refs.persistenceRef.current) ||
    refs.nextSaveAttemptAtRef.current === Number.POSITIVE_INFINITY
  );
}

export function useDocsCollabSave({
  refs,
  room,
  urls,
  setDocStatus,
  setLastSavedAt,
  setPendingSync,
  setFailedSync,
  readOnly = false,
}: UseDocsCollabSaveOptions) {
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);
  const updatePendingState = useCallback(
    async (pending: boolean, failed = false) => {
      setPendingSync(pending);
      setFailedSync(pending && failed && getConnectivitySnapshot());
      refs.pendingServerSaveRef.current = pending;
      setCollabRoomPendingServerSave(room, pending);
      setDocsCollabSyncState(room, {
        pendingServerSave: pending,
        failedSync: pending && failed && getConnectivitySnapshot(),
      });
      const persistence = refs.persistenceRef.current;
      if (pending) {
        if (persistence) await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
      } else if (persistence) {
        await persistence.del(PENDING_SERVER_SAVE_KEY);
      } else {
        await clearDocsCollabPendingServerSave(room);
      }
    },
    [refs, room, setFailedSync, setPendingSync],
  );

  const markPendingWhenUnsaved = useCallback(async (): Promise<void> => {
    if (unsavedSignature(refs) === null) return;
    await updatePendingState(true, false);
  }, [refs, updatePendingState]);

  /** True when it should run again: a save was busy, or the text changed while it saved. */
  const persistToServer = useCallback(async (): Promise<boolean> => {
    if (isSaveBlocked(refs)) return false;
    // Not on the server yet: keep the edit marked unsaved so it uploads once the
    // room is persistent (the note's create landed).
    if (urls.roomNotPersistent) {
      await markPendingWhenUnsaved();
      return false;
    }
    if (refs.externalWriteHoldRef.current) return false;
    if (refs.saveInFlightRef.current) return true;
    if (!getConnectivitySnapshot()) {
      await markPendingWhenUnsaved();
      return false;
    }
    const ydoc = refs.ydocRef.current;
    const body = collabSaveBody(ydoc, refs, urls.holdSave);
    if (!ydoc || !body) return false;
    const { markdown } = body;
    const signature = docSignature(markdown, ydoc);
    const decision = computeShouldPersist(markdown, signature, {
      localDirtySinceLastSave: refs.localDirtySinceLastSaveRef.current,
      pendingServerSave: refs.pendingServerSaveRef.current,
      lastSuccessfulSaveSignature: refs.lastSuccessfulSaveSignatureRef.current,
    });
    if (!decision.shouldPersist) {
      refs.localDirtySinceLastSaveRef.current = decision.clearLocalDirty
        ? false
        : refs.localDirtySinceLastSaveRef.current;
      if (decision.clearPendingWhenUnchanged) {
        await updatePendingState(false, false);
        setDocStatus("");
      }
      return false;
    }
    refs.saveInFlightRef.current = true;
    const baseCandidate = body.startSave();
    try {
      const persisted = await persistCollabSave({
        urls,
        room,
        ydoc,
        markdown,
        authToken: refs.authTokenRef.current,
        markdownAfterMerge: body.afterMerge,
        markdownOverrideRef: refs.markdownOverrideRef,
        externalWriteSeen: refs.externalWriteSeenRef.current ?? body.seenFallback(),
      });
      if (persisted.status === "skipped") return false;
      const savedMarkdown = persisted.markdown;
      refs.externalWriteSeenRef.current = null;
      markRoomServerSuccess(room);
      refs.saveFailedRef.current = false;
      const success = saveSuccessState(
        landedSignature(body.textFields, { markdown, signature }, savedMarkdown, ydoc),
      );
      // Typed while this save was on its way: still dirty, saved by the next round.
      await baseCandidate.landed(savedMarkdown);
      const editedSince = body.editedSince(savedMarkdown, refs.getMarkdownRef.current);
      noteSaveLanded(refs, editedSince, markdown);
      refs.lastSuccessfulSaveSignatureRef.current = success.lastSuccessfulSaveSignature ?? null;
      refs.saveTerminalKindRef.current = null;
      refs.saveRetryMsRef.current = success.saveRetryMs ?? 0;
      refs.nextSaveAttemptAtRef.current = success.nextSaveAttemptAt ?? 0;
      await updatePendingState(editedSince && body.textFields, false);
      setLastSavedAt(new Date().toISOString());
      setDocStatus("");
      urls.onPersistSuccess?.(savedMarkdown);
      return editedSince;
    } catch (err) {
      // Not a failure to retry: the save stays pending until a person chooses.
      if (isExternalWriteRefusal(err) && (await askAboutRefusedSave({ refs, urls }))) {
        await updatePendingState(true, false);
        setDocStatus("");
        throw err;
      }
      refs.saveFailedRef.current = true;
      const terminal = terminalSaveFailure(err);
      if (terminal) {
        refs.saveTerminalKindRef.current = terminal;
        refs.saveRetryMsRef.current = Number.POSITIVE_INFINITY;
        refs.nextSaveAttemptAtRef.current = Number.POSITIVE_INFINITY;
        // Archive wins (#1535): nothing stays pending for a later retry.
        await updatePendingState(terminal !== "archived", terminal !== "archived");
        if (terminal === "archived") {
          urls.onPersistArchived?.();
          setDocStatus(DOC_STATUS_NOTE_ARCHIVED);
        } else if (terminal === "gone") {
          urls.onDocumentGone?.();
          setDocStatus(DOC_STATUS_DOCUMENT_GONE);
        } else if (terminal === "forbidden") {
          urls.onPersistForbidden?.();
          setDocStatus(DOC_STATUS_ACCESS_LOST);
        } else {
          setDocStatus(DOC_STATUS_NOTE_TOO_LARGE);
        }
        throw err;
      }
      const failure = saveFailureState(refs.saveRetryMsRef.current);
      refs.saveRetryMsRef.current = failure.saveRetryMs ?? refs.saveRetryMsRef.current;
      refs.nextSaveAttemptAtRef.current =
        failure.nextSaveAttemptAt ?? refs.nextSaveAttemptAtRef.current;
      if (getConnectivitySnapshot()) {
        markRoomServerFailure(room);
      }
      await updatePendingState(true, true);
      setDocStatus(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    } finally {
      refs.saveInFlightRef.current = false;
    }
  }, [markPendingWhenUnsaved, refs, room, setDocStatus, setLastSavedAt, updatePendingState, urls]);

  // A failed save re-arms itself with the backoff already set. Without this a
  // transient 5xx left the body unsaved until the next keystroke or reload.
  // Terminal failures set the next attempt to infinity, so they stop here.
  const scheduleSave: () => void = useCallback(() => {
    if (refs.nextSaveAttemptAtRef.current === Number.POSITIVE_INFINITY) return;
    if (!refs.localDirtySinceLastSaveRef.current && !refs.pendingServerSaveRef.current) return;
    armSaveTimer(refs.saveTimerRef, refs.nextSaveAttemptAtRef.current, () => {
      void persistToServer().then((again) => again && scheduleSave(), scheduleSave);
    });
  }, [persistToServer, refs]);

  const flushPendingSaveIfReady = useCallback(() => {
    if (!refs.pendingServerSaveRef.current || !getConnectivitySnapshot()) return;
    const save = () =>
      void persistToServer().then((again) => again && scheduleSave(), scheduleSave);
    armSaveTimer(refs.saveTimerRef, 0, save, true);
  }, [persistToServer, refs, scheduleSave]);

  const registerMarkdownGetter = useCallback(
    (getMarkdown: () => string) => {
      refs.getMarkdownRef.current = getMarkdown;
      noteCollabEditorTextReady(room, urls, refs);
      flushPendingSaveIfReady();
      // A title edit can land before the editor binds its markdown getter.
      if (refs.localDirtySinceLastSaveRef.current) scheduleSave();
    },
    [flushPendingSaveIfReady, refs, room, scheduleSave, urls],
  );

  const saveNow = useCallback(async () => {
    cancelSaveTimer(refs.saveTimerRef);
    await persistToServer();
  }, [persistToServer, refs]);

  const onMarkdownChange = useCallback(
    (getMarkdown: () => string) => {
      if (readOnlyRef.current) return;
      refs.getMarkdownRef.current = getMarkdown;
      // The Y.Doc listener already marked this local edit dirty (the binding writes the Y.Doc
      // before the editor reports the change): the text is read when the save runs, not on
      // every key (#3266; a long document took tens of ms per key to serialise).
      if (refs.localDirtySinceLastSaveRef.current) {
        if (!getConnectivitySnapshot())
          markOfflineCollabEdit(room, urls, refs, markPendingWhenUnsaved);
        scheduleSave();
        return;
      }
      const nextMarkdown = getMarkdown();
      // An edit back to the last known text (a note opened offline and emptied) still saves.
      const changed = nextMarkdown !== refs.lastKnownMarkdownRef.current;
      if (!changed && !refs.localDirtySinceLastSaveRef.current) return;
      refs.lastKnownMarkdownRef.current = nextMarkdown;
      refs.localDirtySinceLastSaveRef.current = true;
      if (!getConnectivitySnapshot())
        markOfflineCollabEdit(room, urls, refs, markPendingWhenUnsaved);
      scheduleSave();
    },
    [markPendingWhenUnsaved, refs, room, scheduleSave, urls],
  );

  return {
    updatePendingState,
    markPendingWhenUnsaved,
    persistToServer,
    scheduleSave,
    flushPendingSaveIfReady,
    registerMarkdownGetter,
    saveNow,
    onMarkdownChange,
  };
}

export { SAVE_DELAY_MS };

function terminalSaveFailure(error: unknown): DocsCollabSaveTerminalKind | null {
  if (isArchivedRefusal(error)) return "archived";
  if (isCollabDocumentGoneError(error)) return "gone";
  if (collabErrorStatus(error) === 403) return "forbidden";
  if (isCollabPayloadTooLarge(error)) return "too-large";
  return null;
}

/** A text-fields save keeps the vector from the send: typing since is not in it. */
function landedSignature(
  textFields: boolean,
  sent: { markdown: string; signature: string },
  savedMarkdown: string,
  ydoc: Y.Doc,
): string {
  return textFields && savedMarkdown === sent.markdown
    ? sent.signature
    : docSignature(savedMarkdown, ydoc);
}

/** The document's signature when it holds edits the last save did not carry, else null. */
function unsavedSignature(refs: DocsCollabSessionRefs): string | null {
  const ydoc = refs.ydocRef.current;
  if (!ydoc || !refs.localDirtySinceLastSaveRef.current) return null;
  const body = pendingSignatureBody(ydoc, refs.getMarkdownRef.current);
  if (body === null) return null;
  const signature = docSignature(body, ydoc);
  const unsaved = shouldMarkPendingWhenUnsaved(
    refs.localDirtySinceLastSaveRef.current,
    signature,
    refs.lastSuccessfulSaveSignatureRef.current,
  );
  return unsaved ? signature : null;
}

/**
 * After a save lands: still dirty when the person typed since. Otherwise the editor shows what
 * was saved, so the known text moves too, also for a save the editor never reported as a
 * change (a version restore); else an undo back to the earlier text looked unchanged and was
 * not saved.
 */
function noteSaveLanded(
  refs: Pick<DocsCollabSessionRefs, "localDirtySinceLastSaveRef" | "lastKnownMarkdownRef">,
  editedSince: boolean,
  markdown: string,
): void {
  refs.localDirtySinceLastSaveRef.current = editedSince;
  if (!editedSince) refs.lastKnownMarkdownRef.current = markdown;
}

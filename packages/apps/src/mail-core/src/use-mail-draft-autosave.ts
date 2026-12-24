import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { MailAddress, MailThread } from "@/lib/models/mail-types";
import {
  composedMessage,
  draftHasContent,
  draftSendInput,
  nextMailLocalId,
  type MailComposeDraft,
} from "@/mail-core/src/mail-compose-model";
import type { MailComposeState } from "@/mail-core/src/use-mail-compose";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

const AUTOSAVE_DELAY_MS = 1200;
const SAVED_FLASH_MS = 1500;

/**
 * The open draft saves itself to Drafts a moment after the last change, and says "Saved"
 * briefly when it did. Save as draft stores it at once and closes the composer.
 */
export function useMailDraftAutosave({
  shell,
  compose,
  composeRef,
  setCompose,
  accountAddress,
}: {
  shell: MailShellState;
  compose: MailComposeState | null;
  composeRef: MutableRefObject<MailComposeState | null>;
  setCompose: Dispatch<SetStateAction<MailComposeState | null>>;
  accountAddress: (accountId: string) => MailAddress;
}) {
  const { L, operations, setThreads, clock, show, showMutationError } = shell;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  }, []);
  useEffect(() => clearSaveTimer, [clearSaveTimer]);

  /**
   * Writes the open draft to its Drafts thread (creating it the first time). Answers the
   * backend's store, or null when there is nothing to keep.
   */
  const persistDraft = useCallback((): Promise<void> | null => {
    const state = composeRef.current;
    if (!state || !draftHasContent(state.draft)) return null;
    const { draft } = state;
    const threadId = state.draftThreadId ?? nextMailLocalId();
    const stored: MailThread = {
      id: threadId,
      accountId: draft.accountId,
      mailboxId: `${draft.accountId}:drafts`,
      subject: draft.subject,
      messages: [
        composedMessage(draft, {
          id: `${threadId}-m`,
          from: accountAddress(draft.accountId),
          date: clock().toISOString(),
          isDraft: true,
        }),
      ],
      starred: false,
      tags: [],
      snoozedUntil: null,
    };
    setThreads((prev) =>
      prev.some((thread) => thread.id === threadId)
        ? prev.map((thread) => (thread.id === threadId ? stored : thread))
        : [stored, ...prev],
    );
    setCompose((prev) => (prev ? { ...prev, draftThreadId: threadId, saveState: "saved" } : prev));
    return Promise.resolve(
      operations?.saveDraft?.({ ...draftSendInput(draft), draftId: threadId }),
    );
  }, [accountAddress, clock, composeRef, operations, setCompose, setThreads]);

  /** An autosave or a close: a refusal is not shown, the next save tries again. */
  const persistQuietly = useCallback(() => {
    void persistDraft()?.catch(() => {});
  }, [persistDraft]);

  const changeDraft = useCallback(
    (draft: MailComposeDraft) => {
      setCompose((prev) => (prev ? { ...prev, draft, saveState: "saving" } : prev));
      clearSaveTimer();
      saveTimerRef.current = setTimeout(persistQuietly, AUTOSAVE_DELAY_MS);
    },
    [clearSaveTimer, persistQuietly, setCompose],
  );

  // "Saved" is shown briefly, then the field goes quiet again.
  const saveState = compose?.saveState;
  const draftThreadId = compose?.draftThreadId;
  useEffect(() => {
    if (saveState !== "saved") return;
    const timer = setTimeout(
      () =>
        setCompose((prev) =>
          prev && prev.saveState === "saved" ? { ...prev, saveState: "idle" } : prev,
        ),
      SAVED_FLASH_MS,
    );
    return () => clearTimeout(timer);
  }, [saveState, draftThreadId, setCompose]);

  /**
   * Save as draft: the pending autosave is stored now, then the composer closes. A refusal keeps
   * it open with what was written. Answers whether it closed.
   */
  const saveDraftAndClose = useCallback(async (): Promise<boolean> => {
    const state = composeRef.current;
    if (!state) return false;
    clearSaveTimer();
    const stored = persistDraft();
    if (stored) {
      try {
        await stored;
      } catch {
        // Not "Saved": the composer stays open with what was written.
        setCompose((prev) =>
          prev?.sessionKey === state.sessionKey ? { ...prev, saveState: "idle" } : prev,
        );
        showMutationError();
        return false;
      }
    }
    const current = composeRef.current;
    // Closed or replaced while it was stored: nothing left to close.
    if (current?.sessionKey !== state.sessionKey) return true;
    // Typed while it was stored: that goes along, as when the composer is closed.
    clearSaveTimer();
    if (current.draft !== state.draft) persistQuietly();
    setCompose(null);
    if (stored) show(L.toastSavedToDrafts);
    return true;
  }, [
    L.toastSavedToDrafts,
    clearSaveTimer,
    composeRef,
    persistDraft,
    persistQuietly,
    setCompose,
    show,
    showMutationError,
  ]);

  return { clearSaveTimer, persistQuietly, changeDraft, saveDraftAndClose };
}

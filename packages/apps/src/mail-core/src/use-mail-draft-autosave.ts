import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { MailAddress, MailThread } from "@/lib/models/mail-types";
import { MailError } from "@/lib/offline/mail/mail-error";
import {
  composedMessage,
  draftHasContent,
  draftSendInput,
  nextMailLocalId,
  type MailComposeDraft,
} from "@/mail-core/src/mail-compose-model";
import type { MailComposeStore } from "@/mail-core/src/mail-compose-store";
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
  composeRef,
  setCompose,
  accountAddress,
}: {
  shell: MailShellState;
  composeRef: MailComposeStore;
  setCompose: Dispatch<SetStateAction<MailComposeState | null>>;
  accountAddress: (accountId: string) => MailAddress;
}) {
  const { L, operations, setThreads, clock } = shell;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Counts changes, so a save that ends after a newer change does not say "Saved". */
  const changesRef = useRef(0);
  /** Why the last save failed, also when its composer was closed meanwhile (Save as draft). */
  const lastSaveErrorRef = useRef<string | null>(null);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  }, []);
  useEffect(() => clearSaveTimer, [clearSaveTimer]);

  /**
   * Writes the open draft to its Drafts thread (creating it the first time). Resolves to false
   * when the save failed: the compose window then says why, and a new draft leaves Drafts again.
   */
  const persistDraft = useCallback(async (): Promise<boolean> => {
    const state = composeRef.current;
    if (!state || !draftHasContent(state.draft)) return true;
    lastSaveErrorRef.current = null;
    const { draft, sessionKey } = state;
    const change = changesRef.current;
    const isNew = state.draftThreadId === null;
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
    const same = (prev: MailComposeState | null) => prev !== null && prev.sessionKey === sessionKey;
    setCompose((prev) => (same(prev) ? { ...prev!, draftThreadId: threadId } : prev));
    try {
      await operations?.saveDraft?.({ ...draftSendInput(draft), draftId: threadId });
    } catch (error) {
      if (isNew) {
        setThreads((prev) => prev.filter((thread) => thread.id !== threadId));
      }
      // A draft this device cannot keep says why; anything else gets the general sentence.
      const reason =
        error instanceof MailError && error.type === "offline" && error.description
          ? error.description
          : L.composeSaveFailed;
      lastSaveErrorRef.current = reason;
      setCompose((prev) =>
        same(prev)
          ? {
              ...prev!,
              draftThreadId: isNew ? null : prev!.draftThreadId,
              saveState: "failed",
              saveError: reason,
            }
          : prev,
      );
      return false;
    }
    // A newer change is saving already: it says "Saved" when it is done.
    setCompose((prev) =>
      same(prev) && changesRef.current === change
        ? { ...prev!, saveState: "saved", saveError: null }
        : prev,
    );
    return true;
  }, [L.composeSaveFailed, accountAddress, clock, composeRef, operations, setCompose, setThreads]);

  /** An autosave or a close: a refusal is not shown, the next save tries again. */
  const persistQuietly = useCallback(() => {
    void persistDraft()?.catch(() => {});
  }, [persistDraft]);

  const changeDraft = useCallback(
    (draft: MailComposeDraft) => {
      changesRef.current += 1;
      setCompose((prev) =>
        prev ? { ...prev, draft, saveState: "saving", saveError: null } : prev,
      );
      clearSaveTimer();
      saveTimerRef.current = setTimeout(() => void persistDraft(), AUTOSAVE_DELAY_MS);
    },
    [clearSaveTimer, persistQuietly, setCompose],
  );

  // "Saved" is shown briefly, then the field goes quiet again. Watched on the store, so it does
  // not re-render the workspace.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last: { saveState?: string; draftThreadId?: string | null } = {};
    const check = () => {
      const state = composeRef.current;
      const saveState = state?.saveState;
      const draftThreadId = state?.draftThreadId;
      if (saveState === last.saveState && draftThreadId === last.draftThreadId) return;
      last = { saveState, draftThreadId };
      if (timer) clearTimeout(timer);
      timer = null;
      if (saveState !== "saved") return;
      timer = setTimeout(
        () =>
          setCompose((prev) =>
            prev && prev.saveState === "saved" ? { ...prev, saveState: "idle" } : prev,
          ),
        SAVED_FLASH_MS,
      );
    };
    const unsubscribe = composeRef.subscribe(check);
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [composeRef, setCompose]);

  return { clearSaveTimer, persistDraft, changeDraft, lastSaveErrorRef };
}

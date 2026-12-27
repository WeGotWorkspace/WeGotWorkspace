import { useCallback, useEffect, useRef } from "react";
import { Trash2 } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { defaultMailAccountId, defaultSignatureFor } from "@/lib/mail-prefs";
import type { MailAccount, MailAddress, MailMessage, MailThread } from "@/lib/models/mail-types";
import {
  buildReplyDraft,
  draftFromSendInput,
  draftHasContent,
  emptyMailDraft,
  nextMailLocalId,
  paragraphsToHtml,
  withSignatureBlock,
  type MailComposeDraft,
  type MailComposeMode,
} from "@/mail-core/src/mail-compose-model";
import {
  useMailComposeSession,
  useMailComposeStoreInstance,
} from "@/mail-core/src/mail-compose-store";
import { addressLabel, lastMessage } from "@/mail-core/src/mail-thread-utils";
import { useMailDraftAutosave } from "@/mail-core/src/use-mail-draft-autosave";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import { useMailSend } from "@/mail-core/src/use-mail-send";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

/**
 * Saves the open draft until what was saved is what is on screen: text typed while a save ran
 * is not in it. Resolves to the saved state, or false when a save failed or something else was
 * opened meanwhile (that one stays).
 */
async function saveUntilSettled(
  composeRef: { current: MailComposeState | null },
  persistDraft: () => Promise<boolean>,
  clearSaveTimer: () => void,
): Promise<MailComposeState | null | false> {
  clearSaveTimer();
  const state = composeRef.current;
  let saved = state;
  for (;;) {
    if (!(await persistDraft())) return false;
    if (composeRef.current?.sessionKey !== state?.sessionKey) return false;
    const current = composeRef.current;
    if (!current || current.draft === saved?.draft) return saved;
    saved = current;
    clearSaveTimer();
  }
}

export type MailDraftSaveState = "idle" | "saving" | "saved" | "failed";

export type MailComposeState = {
  draft: MailComposeDraft;
  /** The Drafts thread that stores this draft, once it has been saved. */
  draftThreadId: string | null;
  saveState: MailDraftSaveState;
  /** Why the last save failed (shown in the compose window), or null. */
  saveError: string | null;
  /** New for each opened draft: the editor starts over from the draft when it changes. */
  sessionKey: string;
};

/** The From of a draft: a Team mailbox by its name, the personal one by the person's name. */
function fromAddress(
  accounts: readonly MailAccount[],
  accountId: string,
  displayName: string | undefined,
): MailAddress {
  const account = accounts.find((item) => item.id === accountId) ?? accounts[0];
  if (!account) return { email: "" };
  const name = account.kind === "team" ? account.name : displayName;
  return { name: name || undefined, email: account.address };
}

/** The accounts, or the last ones seen while a Team/Project filter keeps no mailbox (a draft may still save). */
function useKeptAccounts(accounts: readonly MailAccount[]): readonly MailAccount[] {
  const last = useRef(accounts);
  if (accounts.length > 0) last.current = accounts;
  return accounts.length > 0 ? accounts : last.current;
}

/** Compose, reply and forward: the open draft, autosave to Drafts, send with Undo, schedule. */
export function useMailCompose({ shell, list }: { shell: MailShellState; list: MailListState }) {
  const { L, prefs, data, session, setThreads, myEmails, show, operations } = shell;
  // The draft is kept in a store, not in state: typing re-renders the compose window only.
  const composeStore = useMailComposeStoreInstance();
  const composeRef = composeStore;
  const setCompose = composeStore.set;
  const compose = useMailComposeSession(composeStore);
  /** Opens a draft in the compose window: new mail, replies and forwards alike. */
  const startCompose = useCallback((draft: MailComposeDraft, draftThreadId: string | null) => {
    setCompose({
      draft,
      draftThreadId,
      saveState: "idle",
      saveError: null,
      sessionKey: nextMailLocalId(),
    });
  }, []);
  const endCompose = useCallback(() => setCompose(null), []);

  const fromAccounts = useKeptAccounts(data.accounts);
  const accountAddress = useCallback(
    (accountId: string) => fromAddress(fromAccounts, accountId, session.user.displayName),
    [fromAccounts, session.user.displayName],
  );

  const quoteLabels = {
    quoteHeader: L.quoteHeader,
    forwardedHeader: L.forwardedHeader,
    fromLine: L.quoteFrom,
    dateLine: L.quoteDate,
    subjectLine: L.quoteSubject,
    toLine: L.quoteTo,
  };

  /** New email starts from the default mailbox (Settings → Mail), else the personal one. */
  const defaultAccountId = useCallback(
    () => defaultMailAccountId(prefs, data.accounts),
    [prefs, data.accounts],
  );

  const { clearSaveTimer, persistDraft, changeDraft, lastSaveErrorRef } = useMailDraftAutosave({
    shell,
    composeRef,
    setCompose,
    accountAddress,
  });

  /** The mailbox's first signature goes under what you write; above the quoted text in replies. */
  const withSignature = useCallback(
    (draft: MailComposeDraft, enabled: boolean): MailComposeDraft => {
      const signature = enabled ? defaultSignatureFor(prefs, draft.accountId) : null;
      return {
        ...withSignatureBlock(draft, signature?.text ?? ""),
        signatureId: signature?.id ?? null,
      };
    },
    [prefs],
  );

  const openNew = useCallback(
    (accountId?: string) => {
      // No account is kept (the Team/Project filter keeps no mailbox): nothing to write from.
      const from = accountId ?? defaultAccountId();
      if (!from) return;
      clearSaveTimer();
      startCompose(withSignature(emptyMailDraft(from), true), null);
    },
    [clearSaveTimer, defaultAccountId, startCompose, withSignature],
  );

  const openAnswer = useCallback(
    (mode: Exclude<MailComposeMode, "new">, thread: MailThread, message?: MailMessage) => {
      const target =
        message ??
        [...thread.messages].reverse().find((item) => !item.draft) ??
        lastMessage(thread);
      clearSaveTimer();
      startCompose(
        withSignature(
          buildReplyDraft({
            thread,
            message: target,
            mode,
            myEmails,
            labels: quoteLabels,
            formatDate: formatListDateTime,
          }),
          prefs.signReplies,
        ),
        null,
      );
    },
    // `quoteLabels` is rebuilt from `L` each render; `L` is the real dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clearSaveTimer, myEmails, L, prefs.signReplies, startCompose, withSignature],
  );

  /** Opens a stored draft for editing. */
  const editDraft = useCallback(
    (thread: MailThread) => {
      const message = lastMessage(thread);
      clearSaveTimer();
      startCompose(
        {
          ...emptyMailDraft(thread.accountId),
          to: message.to,
          cc: message.cc,
          subject: thread.subject,
          html: message.html ?? paragraphsToHtml(message.body),
          text: message.body.join("\n\n"),
          attachments: message.attachments,
        },
        thread.id,
      );
    },
    [clearSaveTimer, startCompose],
  );

  /** Closing keeps what was typed as a draft; a failed save keeps the window open with why. */
  const closeCompose = useCallback(async () => {
    const saved = await saveUntilSettled(composeRef, persistDraft, clearSaveTimer);
    if (saved === false) return;
    if (saved && draftHasContent(saved.draft)) show(L.toastDraftSaved);
    endCompose();
  }, [L.toastDraftSaved, clearSaveTimer, endCompose, persistDraft, show]);

  /**
   * Save as draft: the window closes at once and the draft is kept behind it (on the device when
   * there is no connection). A save that cannot be kept opens the window again with why.
   */
  const saveDraftAndClose = useCallback(async (): Promise<boolean> => {
    const state = composeRef.current;
    if (!state) return false;
    clearSaveTimer();
    // `persistDraft` reads the open draft before it returns, so it can close right after.
    const stored = persistDraft();
    endCompose();
    if (await stored) {
      if (draftHasContent(state.draft)) show(L.toastSavedToDrafts);
      return true;
    }
    setCompose(
      (prev) =>
        prev ?? {
          ...state,
          saveState: "failed",
          saveError: lastSaveErrorRef.current ?? L.composeSaveFailed,
        },
    );
    return true;
  }, [
    L.composeSaveFailed,
    L.toastSavedToDrafts,
    clearSaveTimer,
    endCompose,
    lastSaveErrorRef,
    persistDraft,
    show,
  ]);

  const discard = useCallback(() => {
    clearSaveTimer();
    const state = composeRef.current;
    if (state?.draftThreadId) {
      const id = state.draftThreadId;
      setThreads((prev) => prev.filter((thread) => thread.id !== id));
      // The stored draft goes too: a scheduled one must not be sent after it was discarded.
      void operations?.deleteThreads?.([id]);
    }
    endCompose();
    show(L.toastDiscarded, { icon: <Trash2 className="size-4" /> });
  }, [L.toastDiscarded, clearSaveTimer, endCompose, operations, setThreads, show]);

  // A send or change that waited in the outbox and was refused for good: said once; what was
  // written comes back in the composer when it is not in Drafts.
  const { showError, showMutationError } = shell;
  useEffect(
    () =>
      operations?.subscribeNotices?.((notices) => {
        for (const notice of notices) {
          if (notice.kind === "notSent" && notice.savedAsDraft) {
            showError(L.toastSendFailed);
            continue;
          }
          showMutationError();
          if (notice.kind === "notSent" && notice.input) {
            startCompose(draftFromSendInput(notice.input), null);
          }
        }
      }),
    [L.toastSendFailed, operations, showError, showMutationError, startCompose],
  );

  const send = useMailSend({
    shell,
    list,
    composeRef,
    clearSaveTimer,
    startCompose,
    endCompose,
    accountAddress,
  });

  return {
    /** The open draft's session (null when closed); the draft itself is in `composeStore`. */
    compose,
    composeStore,
    openNew,
    openAnswer,
    editDraft,
    changeDraft,
    closeCompose,
    saveDraftAndClose,
    discard,
    send,
    accountAddress,
    describeAddress: addressLabel,
  };
}

export type MailComposeController = ReturnType<typeof useMailCompose>;

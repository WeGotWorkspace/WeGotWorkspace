import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { defaultSignatureFor } from "@/lib/mail-prefs";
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
import { addressLabel, lastMessage } from "@/mail-core/src/mail-thread-utils";
import { viewMailboxId } from "@/mail-core/src/mail-views";
import { useMailDraftAutosave } from "@/mail-core/src/use-mail-draft-autosave";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import { useMailSend } from "@/mail-core/src/use-mail-send";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

export type MailDraftSaveState = "idle" | "saving" | "saved";

export type MailComposeState = {
  draft: MailComposeDraft;
  /** The Drafts thread that stores this draft, once it has been saved. */
  draftThreadId: string | null;
  saveState: MailDraftSaveState;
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
  const { L, prefs, data, mailboxes, session, setThreads, myEmails, show, view, operations } =
    shell;
  const [compose, setCompose] = useState<MailComposeState | null>(null);
  const composeRef = useRef(compose);
  composeRef.current = compose;
  /** Opens a draft in the compose window: new mail, replies and forwards alike. */
  const startCompose = useCallback((draft: MailComposeDraft, draftThreadId: string | null) => {
    setCompose({
      draft,
      draftThreadId,
      saveState: "idle",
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

  /** New mail starts from the account of the mailbox you are looking at. */
  const defaultAccountId = useCallback(() => {
    const mailboxId = viewMailboxId(view);
    const mailbox = mailboxId ? mailboxes.find((item) => item.id === mailboxId) : null;
    return (
      mailbox?.accountId ??
      data.accounts.find((account) => account.kind === "personal")?.id ??
      data.accounts[0]?.id ??
      null
    );
  }, [view, mailboxes, data.accounts]);

  const { clearSaveTimer, persistQuietly, changeDraft, saveDraftAndClose } = useMailDraftAutosave({
    shell,
    compose,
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

  /** Closing keeps what was typed as a draft. */
  const closeCompose = useCallback(() => {
    clearSaveTimer();
    persistQuietly();
    const state = composeRef.current;
    if (state && draftHasContent(state.draft)) show(L.toastDraftSaved);
    endCompose();
  }, [L.toastDraftSaved, clearSaveTimer, endCompose, persistQuietly, show]);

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
    compose,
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

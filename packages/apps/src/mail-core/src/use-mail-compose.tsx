import { signatureBlock } from "@/lib/mail-prefs";
import { useCallback, useEffect, useRef, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type {
  MailAddress,
  MailDraftRoom,
  MailMessage,
  MailSendInput,
  MailThread,
} from "@/lib/models/mail-types";
import {
  bodyToParagraphs,
  buildReplyDraft,
  canSendDraft,
  draftHasContent,
  emptyMailDraft,
  paragraphsToBody,
  type MailComposeDraft,
  type MailComposeMode,
} from "@/mail-core/src/mail-compose-model";
import { addressLabel, lastMessage } from "@/mail-core/src/mail-thread-utils";
import { viewMailboxId } from "@/mail-core/src/mail-views";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

export type MailComposePlacement = "inline" | "dialog";
export type MailDraftSaveState = "idle" | "saving" | "saved";

export type MailComposeState = {
  draft: MailComposeDraft;
  placement: MailComposePlacement;
  /** The Drafts thread that stores this draft, once it has been saved. */
  draftThreadId: string | null;
  saveState: MailDraftSaveState;
  /** The live room of a draft in a Team mailbox (shared text and carets); null for a private draft. */
  room: MailDraftRoom | null;
};

const AUTOSAVE_DELAY_MS = 1200;
const SAVED_FLASH_MS = 1500;

let draftCounter = 0;
const nextDraftId = () => {
  draftCounter += 1;
  return `draft-${draftCounter}`;
};

/** Compose, reply and forward: the open draft, autosave to Drafts, send with Undo, schedule. */
export function useMailCompose({ shell, list }: { shell: MailShellState; list: MailListState }) {
  const {
    L,
    prefs,
    data,
    mailboxes,
    session,
    operations,
    threads,
    setThreads,
    clock,
    myEmails,
    show,
    view,
  } = shell;
  const { queueMutation } = list;
  const [compose, setCompose] = useState<MailComposeState | null>(null);
  const composeRef = useRef(compose);
  composeRef.current = compose;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Opens a draft; one in a Team mailbox joins its live room, and the room of the last draft is left. */
  const startCompose = useCallback(
    (draft: MailComposeDraft, placement: MailComposePlacement, draftThreadId: string | null) => {
      composeRef.current?.room?.destroy();
      const team = data.accounts.find((account) => account.id === draft.accountId)?.kind === "team";
      const room = team
        ? (operations?.openDraftRoom?.({
            accountId: draft.accountId,
            draftThreadId,
            subject: draft.subject,
            body: draft.body,
          }) ?? null)
        : null;
      setCompose({ draft, placement, draftThreadId, saveState: "idle", room });
    },
    [data.accounts, operations],
  );
  /** Ends the open draft's session: leaves its room. */
  const endCompose = useCallback(() => {
    composeRef.current?.room?.destroy();
    setCompose(null);
  }, []);

  const accountAddress = useCallback(
    (accountId: string): MailAddress => {
      const account = data.accounts.find((item) => item.id === accountId) ?? data.accounts[0];
      const name = account.kind === "team" ? account.name : session.user.displayName;
      return { name: name || undefined, email: account.address };
    },
    [data.accounts, session.user.displayName],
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
      data.accounts[0].id
    );
  }, [view, mailboxes, data.accounts]);

  const clearSaveTimer = () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  };
  useEffect(() => clearSaveTimer, []);
  useEffect(() => () => composeRef.current?.room?.destroy(), []);

  const draftMessage = useCallback(
    (draft: MailComposeDraft, id: string): MailMessage => ({
      id,
      from: accountAddress(draft.accountId),
      to: draft.to,
      cc: draft.cc,
      date: clock().toISOString(),
      body: bodyToParagraphs(draft.body),
      attachments: draft.attachments,
      unread: false,
      draft: true,
    }),
    [accountAddress, clock],
  );

  const toSendInput = (draft: MailComposeDraft, sendAt?: Date): MailSendInput => ({
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    body: draft.body,
    attachments: draft.attachments,
    threadId: draft.threadId,
    sendAt: sendAt?.toISOString(),
  });

  /** Writes the open draft to its Drafts thread (creating it the first time). */
  const persistDraft = useCallback(() => {
    const state = composeRef.current;
    if (!state || !draftHasContent(state.draft)) return;
    const { draft } = state;
    const threadId = state.draftThreadId ?? nextDraftId();
    const mailboxId = `${draft.accountId}:drafts`;
    const message = draftMessage(draft, `${threadId}-m`);
    const stored: MailThread = {
      id: threadId,
      accountId: draft.accountId,
      mailboxId,
      subject: draft.subject,
      messages: [message],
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
    void operations?.saveDraft?.(toSendInput(draft));
  }, [draftMessage, operations, setThreads]);

  const changeDraft = useCallback(
    (draft: MailComposeDraft) => {
      setCompose((prev) => (prev ? { ...prev, draft, saveState: "saving" } : prev));
      clearSaveTimer();
      saveTimerRef.current = setTimeout(persistDraft, AUTOSAVE_DELAY_MS);
    },
    [persistDraft],
  );

  // "Saved" is shown briefly, then the field goes quiet again.
  useEffect(() => {
    if (compose?.saveState !== "saved") return;
    const timer = setTimeout(
      () =>
        setCompose((prev) =>
          prev && prev.saveState === "saved" ? { ...prev, saveState: "idle" } : prev,
        ),
      SAVED_FLASH_MS,
    );
    return () => clearTimeout(timer);
  }, [compose?.saveState, compose?.draftThreadId]);

  /** The account's signature goes under what you write; above the quoted text in replies. */
  const withSignature = useCallback(
    (draft: MailComposeDraft, enabled: boolean): MailComposeDraft => {
      const signature = enabled ? signatureBlock(prefs, draft.accountId) : "";
      if (!signature) return draft;
      return { ...draft, body: `\n\n${signature}${draft.body}` };
    },
    [prefs],
  );

  const openNew = useCallback(
    (accountId?: string) => {
      clearSaveTimer();
      startCompose(
        withSignature(emptyMailDraft(accountId ?? defaultAccountId()), true),
        "dialog",
        null,
      );
    },
    [defaultAccountId, startCompose, withSignature],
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
        mode === "forward" ? "dialog" : "inline",
        null,
      );
    },
    // `quoteLabels` is rebuilt from `L` each render; `L` is the real dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myEmails, L, prefs.signReplies, startCompose, withSignature],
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
          body: paragraphsToBody(message.body),
          attachments: message.attachments,
        },
        "dialog",
        thread.id,
      );
    },
    [startCompose],
  );

  const popOut = useCallback(
    () => setCompose((prev) => (prev ? { ...prev, placement: "dialog" } : prev)),
    [],
  );

  /** Closing keeps what was typed as a draft. */
  const closeCompose = useCallback(() => {
    clearSaveTimer();
    persistDraft();
    const state = composeRef.current;
    if (state && draftHasContent(state.draft)) show(L.toastDraftSaved);
    endCompose();
  }, [L.toastDraftSaved, endCompose, persistDraft, show]);

  const discard = useCallback(() => {
    clearSaveTimer();
    const state = composeRef.current;
    if (state?.draftThreadId) {
      const id = state.draftThreadId;
      setThreads((prev) => prev.filter((thread) => thread.id !== id));
    }
    endCompose();
    show(L.toastDiscarded, { icon: <Trash2 className="size-4" /> });
  }, [L.toastDiscarded, endCompose, setThreads, show]);

  const send = useCallback(
    (sendAt?: Date): boolean => {
      const state = composeRef.current;
      if (!state || !canSendDraft(state.draft)) return false;
      clearSaveTimer();
      const { draft, draftThreadId } = state;
      if (sendAt) {
        persistDraft();
        endCompose();
        show(L.toastScheduled(formatListDateTime(sendAt.toISOString())), {
          icon: <Send className="size-4" />,
        });
        void operations?.sendMessage?.(toSendInput(draft, sendAt));
        return true;
      }
      const stamp = clock().toISOString();
      const sentId = nextDraftId();
      const message: MailMessage = {
        id: `${sentId}-m`,
        from: accountAddress(draft.accountId),
        to: draft.to,
        cc: draft.cc,
        date: stamp,
        body: bodyToParagraphs(draft.body),
        attachments: draft.attachments,
        unread: false,
      };
      const answered = draft.threadId
        ? threads.find((thread) => thread.id === draft.threadId)
        : null;
      const createdThread: MailThread | null = answered
        ? null
        : {
            id: sentId,
            accountId: draft.accountId,
            mailboxId: `${draft.accountId}:sent`,
            subject: draft.subject,
            messages: [message],
            starred: false,
            tags: [],
            snoozedUntil: null,
          };
      setThreads((prev) => {
        const withoutDraft = draftThreadId ? prev.filter((t) => t.id !== draftThreadId) : prev;
        if (createdThread) return [createdThread, ...withoutDraft];
        return withoutDraft.map((thread) =>
          thread.id === draft.threadId
            ? { ...thread, messages: [...thread.messages, message] }
            : thread,
        );
      });
      endCompose();
      // The send is held for the Undo window: Undo takes it back and reopens the draft.
      queueMutation({
        key: `mail:send:${sentId}`,
        irreversible: true,
        toastMessage: L.toastSent,
        icon: <Send className="size-4" />,
        execute: async () => {
          await operations?.sendMessage?.(toSendInput(draft));
        },
        undo: () => {
          setThreads((prev) => {
            const restored = createdThread
              ? prev.filter((t) => t.id !== sentId)
              : prev.map((thread) =>
                  thread.id === draft.threadId
                    ? { ...thread, messages: thread.messages.filter((m) => m.id !== message.id) }
                    : thread,
                );
            return restored;
          });
          startCompose(
            draft,
            draft.mode === "forward" || draft.mode === "new" ? "dialog" : "inline",
            null,
          );
        },
        undoToastMessage: L.toastUndone,
      });
      return true;
    },
    [
      L,
      accountAddress,
      clock,
      endCompose,
      operations,
      persistDraft,
      queueMutation,
      setThreads,
      show,
      startCompose,
      threads,
    ],
  );

  return {
    compose,
    openNew,
    openAnswer,
    editDraft,
    changeDraft,
    popOut,
    closeCompose,
    discard,
    send,
    accountAddress,
    describeAddress: addressLabel,
  };
}

export type MailComposeController = ReturnType<typeof useMailCompose>;

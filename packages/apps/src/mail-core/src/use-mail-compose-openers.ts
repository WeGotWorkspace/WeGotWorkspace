import { useCallback, useMemo } from "react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { defaultMailAccountId } from "@/lib/mail-prefs";
import { defaultSignatureFor, signatureInDraft } from "@/lib/mail/mail-signatures";
import type { MailMessage, MailThread } from "@/lib/models/mail-types";
import {
  buildReplyDraft,
  emptyMailDraft,
  paragraphsToHtml,
  withSignatureBlock,
  type MailComposeDraft,
  type MailComposeMode,
} from "@/mail-core/src/mail-compose-model";
import { lastMessage } from "@/mail-core/src/mail-thread-utils";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

/**
 * What opens the compose window: new mail from the default mailbox, a reply or forward with the
 * quote, and a stored draft. The mailbox's first signature goes under what you write.
 */
export function useMailComposeOpeners({
  shell,
  clearSaveTimer,
  startCompose,
}: {
  shell: MailShellState;
  clearSaveTimer: () => void;
  startCompose: (draft: MailComposeDraft, draftThreadId: string | null) => void;
}) {
  const { L, prefs, signatures, data, myEmails } = shell;

  const quoteLabels = useMemo(
    () => ({
      quoteHeader: L.quoteHeader,
      forwardedHeader: L.forwardedHeader,
      fromLine: L.quoteFrom,
      dateLine: L.quoteDate,
      subjectLine: L.quoteSubject,
      toLine: L.quoteTo,
    }),
    [L],
  );

  /** New email starts from the default mailbox (Settings → Mail), else the personal one. */
  const defaultAccountId = useCallback(
    () => defaultMailAccountId(prefs, data.accounts),
    [prefs, data.accounts],
  );

  /** The mailbox's first signature goes under what you write; above the quoted text in replies. */
  const withSignature = useCallback(
    (draft: MailComposeDraft, enabled: boolean): MailComposeDraft => {
      const signature = enabled ? defaultSignatureFor(signatures, draft.accountId) : null;
      return {
        ...withSignatureBlock(draft, signature?.text ?? ""),
        signatureId: signature?.id ?? null,
        // No signature yet (the list is unread, stale or empty): the form adds the default when
        // one arrives, unless the person has chosen otherwise by then.
        ...(enabled && !signature ? { signaturePending: true } : {}),
      };
    },
    [signatures],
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
    [clearSaveTimer, myEmails, quoteLabels, prefs.signReplies, startCompose, withSignature],
  );

  /** Opens a stored draft for editing, with the signature in its text still swappable. */
  const editDraft = useCallback(
    (thread: MailThread) => {
      const message = lastMessage(thread);
      const text = message.body.join("\n\n");
      clearSaveTimer();
      startCompose(
        {
          ...emptyMailDraft(thread.accountId),
          to: message.to,
          cc: message.cc,
          bcc: message.bcc ?? [],
          subject: thread.subject,
          html: message.html ?? paragraphsToHtml(message.body),
          text,
          attachments: message.attachments,
          signatureId: signatureInDraft(signatures, thread.accountId, text),
        },
        thread.id,
      );
    },
    [clearSaveTimer, signatures, startCompose],
  );

  return { openNew, openAnswer, editDraft };
}

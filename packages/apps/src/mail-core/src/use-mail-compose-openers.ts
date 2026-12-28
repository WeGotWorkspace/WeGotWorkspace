import { useCallback, useMemo } from "react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { defaultMailAccountId, defaultSignatureFor } from "@/lib/mail-prefs";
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
  const { L, prefs, data, myEmails } = shell;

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
    [clearSaveTimer, myEmails, quoteLabels, prefs.signReplies, startCompose, withSignature],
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
          bcc: message.bcc ?? [],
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

  return { openNew, openAnswer, editDraft };
}

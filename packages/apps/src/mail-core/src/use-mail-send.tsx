import { useCallback, type MutableRefObject } from "react";
import { Send } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { MailAddress, MailThread } from "@/lib/models/mail-types";
import {
  canSendDraft,
  composedMessage,
  draftSendInput,
  nextMailLocalId,
  type MailComposeDraft,
} from "@/mail-core/src/mail-compose-model";
import type { MailComposePlacement, MailComposeState } from "@/mail-core/src/use-mail-compose";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

/**
 * Send now (held for the Undo window; Undo takes it back and reopens the draft) or later
 * (stored in Drafts with its time; the server sends it then).
 */
export function useMailSend({
  shell,
  list,
  composeRef,
  clearSaveTimer,
  startCompose,
  endCompose,
  accountAddress,
}: {
  shell: MailShellState;
  list: MailListState;
  composeRef: MutableRefObject<MailComposeState | null>;
  clearSaveTimer: () => void;
  startCompose: (
    draft: MailComposeDraft,
    placement: MailComposePlacement,
    draftThreadId: string | null,
  ) => void;
  endCompose: () => void;
  accountAddress: (accountId: string) => MailAddress;
}) {
  const { L, operations, threads, setThreads, clock, show, showMutationError } = shell;
  const { queueMutation } = list;

  return useCallback(
    (sendAt?: Date): boolean => {
      const state = composeRef.current;
      if (!state || !canSendDraft(state.draft)) return false;
      clearSaveTimer();
      const { draft, draftThreadId } = state;
      if (sendAt) {
        // One message in Drafts: the server stores it with its time and replaces the autosaved draft.
        const draftThread = draftThreadId
          ? threads.find((thread) => thread.id === draftThreadId)
          : undefined;
        if (draftThreadId) setThreads((prev) => prev.filter((t) => t.id !== draftThreadId));
        endCompose();
        // Said only once the draft is stored; a refusal brings the composer back.
        void Promise.resolve(
          operations?.sendMessage?.({
            ...draftSendInput(draft, sendAt),
            ...(draftThreadId ? { draftId: draftThreadId } : {}),
          }),
        ).then(
          () =>
            show(L.toastScheduled(formatListDateTime(sendAt.toISOString())), {
              icon: <Send className="size-4" />,
            }),
          () => {
            showMutationError();
            if (draftThread) {
              setThreads((prev) =>
                prev.some((t) => t.id === draftThread.id) ? prev : [draftThread, ...prev],
              );
            }
            startCompose(
              draft,
              draft.mode === "forward" || draft.mode === "new" ? "dialog" : "inline",
              draftThreadId,
            );
          },
        );
        return true;
      }
      const sentId = nextMailLocalId();
      const message = composedMessage(draft, {
        id: `${sentId}-m`,
        from: accountAddress(draft.accountId),
        date: clock().toISOString(),
        isDraft: false,
      });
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
      const openedDraft = draftThreadId
        ? threads.find((thread) => thread.id === draftThreadId)
        : undefined;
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
      const input = {
        ...draftSendInput(draft),
        ...(draftThreadId ? { draftId: draftThreadId } : {}),
      };
      // Stored on the device now, held while Undo is offered: closing the page cannot lose it.
      const held = operations?.holdMessage?.(input);
      queueMutation({
        key: `mail:send:${sentId}`,
        irreversible: true,
        toastMessage: L.toastSent,
        icon: <Send className="size-4" />,
        execute: async () => {
          await (held ? held.release() : operations?.sendMessage?.(input));
        },
        undo: async () => {
          // Waited for: the composer comes back once a queued draft is back in the queue.
          await held?.cancel().catch(() => {});
          setThreads((prev) => {
            const restored = createdThread
              ? prev.filter((t) => t.id !== sentId)
              : prev.map((thread) =>
                  thread.id === draft.threadId
                    ? { ...thread, messages: thread.messages.filter((m) => m.id !== message.id) }
                    : thread,
                );
            // The stored draft stays on the server: the reopened composer replaces it on its next save.
            return openedDraft && !restored.some((t) => t.id === openedDraft.id)
              ? [openedDraft, ...restored]
              : restored;
          });
          startCompose(
            draft,
            draft.mode === "forward" || draft.mode === "new" ? "dialog" : "inline",
            draftThreadId,
          );
        },
        undoToastMessage: L.toastUndone,
      });
      return true;
    },
    [
      L,
      accountAddress,
      clearSaveTimer,
      clock,
      composeRef,
      endCompose,
      operations,
      queueMutation,
      setThreads,
      show,
      showMutationError,
      startCompose,
      threads,
    ],
  );
}

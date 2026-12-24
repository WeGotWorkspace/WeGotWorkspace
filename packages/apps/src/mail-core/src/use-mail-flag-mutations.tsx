import { useCallback } from "react";
import { Clock, Mail, MailOpen, Star, StarOff, Tag } from "lucide-react";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { baseThreadId, baseThreadIds } from "@/mail-core/src/mail-list-model";
import { applyThreadPatch, threadUnread } from "@/mail-core/src/mail-thread-utils";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";
import type { MailApplyChange } from "@/mail-core/src/use-mail-thread-change";

/** Star, read state, snooze and tags: changes on the conversation that keep it where it is. */
export function useMailFlagMutations({
  shell,
  applyChange,
  targetIds,
}: {
  shell: MailShellState;
  applyChange: MailApplyChange;
  /** The conversations an action applies to: the selection, else the open one. */
  targetIds: () => string[];
}) {
  const { L, operations, threads, setThreads } = shell;

  const toggleStar = useCallback(
    (rowId: string) => {
      const id = baseThreadId(rowId);
      const thread = threads.find((row) => row.id === id);
      if (!thread) return;
      const starred = !thread.starred;
      applyChange(
        [id],
        () => ({ starred }),
        "star",
        starred ? L.toastStarred : L.toastUnstarred,
        starred ? <Star className="size-4" fill="currentColor" /> : <StarOff className="size-4" />,
      );
    },
    [L.toastStarred, L.toastUnstarred, applyChange, threads],
  );
  const starSelection = useCallback(() => {
    const ids = targetIds();
    const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
    const starred = !rows.every((thread) => thread.starred);
    applyChange(
      ids,
      (thread) => (thread.starred === starred ? null : { starred }),
      "star",
      starred ? L.toastStarred : L.toastUnstarred,
      starred ? <Star className="size-4" fill="currentColor" /> : <StarOff className="size-4" />,
    );
  }, [L.toastStarred, L.toastUnstarred, applyChange, targetIds, threads]);

  const setRead = useCallback(
    (ids: string[], read: boolean) => {
      applyChange(
        ids,
        (thread) => (threadUnread(thread) === !read ? null : { read }),
        read ? "read" : "unread",
        read ? L.toastRead(ids.length) : L.toastUnread(ids.length),
        read ? <MailOpen className="size-4" /> : <Mail className="size-4" />,
      );
    },
    [L, applyChange],
  );
  const toggleRead = useCallback(
    (ids = targetIds()) => {
      const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      setRead(ids, rows.some(threadUnread));
    },
    [setRead, targetIds, threads],
  );

  const snooze = useCallback(
    (ids: string[], until: Date | null) => {
      applyChange(
        ids,
        (thread) => ({
          snoozedUntil: until ? until.toISOString() : null,
          mailboxId: thread.mailboxId,
        }),
        "snooze",
        until ? L.toastSnoozed(formatListDateTime(until.toISOString())) : L.toastSnoozeRemoved,
        <Clock className="size-4" />,
      );
    },
    [L, applyChange],
  );

  const toggleTag = useCallback(
    (ids: string[], tag: string) => {
      const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      const add = !rows.every((thread) => thread.tags.includes(tag));
      applyChange(
        ids,
        (thread) => {
          const has = thread.tags.includes(tag);
          if (has === add) return null;
          return { tags: add ? [...thread.tags, tag] : thread.tags.filter((item) => item !== tag) };
        },
        "tag",
        L.toastTagsChanged,
        <Tag className="size-4" />,
      );
    },
    [L.toastTagsChanged, applyChange, threads],
  );

  /** Opening a thread marks it read, without a toast. */
  const markOpenedRead = useCallback(
    (rowId: string) => {
      const id = baseThreadId(rowId);
      const before = threads.find((thread) => thread.id === id);
      if (!before || !threadUnread(before)) return;
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === id ? applyThreadPatch(thread, { read: true }) : thread,
        ),
      );
      void operations?.updateThreads?.([id], { read: true });
    },
    [operations, setThreads, threads],
  );

  return { toggleStar, starSelection, setRead, toggleRead, snooze, toggleTag, markOpenedRead };
}

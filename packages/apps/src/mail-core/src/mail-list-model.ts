import type { MailThread } from "@/lib/models/mail-types";
import { listDateGroup } from "@/lib/datetime/list-date-group";
import {
  threadHasAttachments,
  threadSortTime,
  threadUnread,
} from "@/mail-core/src/mail-thread-utils";

/** Quick filters of the list header; all off shows everything. */
export type MailListFilters = {
  unread: boolean;
  starred: boolean;
  attachments: boolean;
};

export const NO_MAIL_FILTERS: MailListFilters = {
  unread: false,
  starred: false,
  attachments: false,
};

export function mailFiltersActive(filters: MailListFilters): boolean {
  return filters.unread || filters.starred || filters.attachments;
}

export function applyMailFilters(threads: MailThread[], filters: MailListFilters): MailThread[] {
  if (!mailFiltersActive(filters)) return threads;
  return threads.filter(
    (thread) =>
      (!filters.unread || threadUnread(thread)) &&
      (!filters.starred || thread.starred) &&
      (!filters.attachments || threadHasAttachments(thread)),
  );
}

const SPLIT = "~";

/** The thread id behind a list row id (a row is a message when conversations are off). */
export function baseThreadId(rowId: string): string {
  const at = rowId.indexOf(SPLIT);
  return at === -1 ? rowId : rowId.slice(0, at);
}

/** Distinct thread ids behind a set of row ids. */
export function baseThreadIds(rowIds: readonly string[]): string[] {
  return [...new Set(rowIds.map(baseThreadId))];
}

/**
 * One row per message, newest first within the thread's place in the list. Each row is the
 * thread cut down to that message; its id is `<threadId>~<messageId>`, so rows stay unique while
 * every action still resolves to the thread through {@link baseThreadId}.
 */
export function messageRows(threads: MailThread[]): MailThread[] {
  const rows: MailThread[] = [];
  for (const thread of threads) {
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index];
      rows.push({ ...thread, id: `${thread.id}${SPLIT}${message.id}`, messages: [message] });
    }
  }
  return rows;
}

/** A row of the list: a date header ("Today", "November", "2024") or a conversation. */
export type MailListRowItem =
  | { kind: "header"; key: string; label: string }
  | { kind: "thread"; key: string; thread: MailThread };

/**
 * The list under sticky date headers, in the threads' own order (newest first). A header opens
 * each run of rows in one group, by the time the list sorts on (a woken snooze counts as new).
 */
export function mailListRows(threads: MailThread[], now = Date.now()): MailListRowItem[] {
  const rows: MailListRowItem[] = [];
  const today = new Date(now);
  const seen = new Map<string, number>();
  let current: string | null = null;
  for (const thread of threads) {
    const group = listDateGroup(threadSortTime(thread, now), today);
    if (group.key !== current) {
      current = group.key;
      // An out-of-order row may reopen a group: its header still needs a key of its own.
      const repeat = seen.get(group.key) ?? 0;
      seen.set(group.key, repeat + 1);
      const key = repeat ? `group:${group.key}:${repeat}` : `group:${group.key}`;
      rows.push({ kind: "header", key, label: group.label });
    }
    rows.push({ kind: "thread", key: thread.id, thread });
  }
  return rows;
}

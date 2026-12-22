import type { MailThread } from "@/lib/models/mail-types";
import { threadHasAttachments, threadUnread } from "@/mail-core/src/mail-thread-utils";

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

import { parseTimestamp } from "@/lib/datetime/format-list-date";
import type { MailMailbox, MailThread, MailUIData } from "@/lib/models/mail-types";
import { compareThreadsDesc, threadUnread } from "@/mail-core/src/mail-thread-utils";

/** Every account's Inbox in one list. */
export const MAIL_VIEW_ALL_INBOXES = "all-inboxes";
export const MAIL_VIEW_STARRED = "starred";
export const MAIL_VIEW_SNOOZED = "snoozed";

export const mailboxView = (mailboxId: string) => `mb:${mailboxId}`;
export const tagView = (tag: string) => `tag:${tag}`;

export function viewMailboxId(view: string): string | null {
  return view.startsWith("mb:") ? view.slice(3) : null;
}

export function viewTagId(view: string): string | null {
  return view.startsWith("tag:") ? view.slice(4) : null;
}

export function isSnoozed(thread: MailThread, now: Date): boolean {
  if (!thread.snoozedUntil) return false;
  const until = parseTimestamp(thread.snoozedUntil);
  return until !== null && until > now.getTime();
}

function roleOf(mailboxes: readonly MailMailbox[], thread: MailThread) {
  return mailboxes.find((mailbox) => mailbox.id === thread.mailboxId)?.role;
}

/** Threads in the view, newest first. A thread is in exactly one mailbox, so no view lists it twice. */
export function threadsForView(
  threads: readonly MailThread[],
  mailboxes: readonly MailMailbox[],
  view: string,
  now: Date,
): MailThread[] {
  const mailboxId = viewMailboxId(view);
  const tag = viewTagId(view);
  const visible = threads.filter((thread) => {
    const role = roleOf(mailboxes, thread);
    const hidden = role === "trash" || role === "spam";
    if (mailboxId) {
      if (thread.mailboxId !== mailboxId) return false;
      // A snoozed thread leaves the Inbox until it comes back.
      return !(role === "inbox" && isSnoozed(thread, now));
    }
    if (tag) return !hidden && thread.tags.includes(tag);
    if (view === MAIL_VIEW_STARRED) return !hidden && thread.starred;
    if (view === MAIL_VIEW_SNOOZED) return !hidden && isSnoozed(thread, now);
    // all-inboxes
    return role === "inbox" && !isSnoozed(thread, now);
  });
  return visible.sort((a, b) => compareThreadsDesc(a, b, now.getTime()));
}

/** The number next to a sidebar row: unread threads, or every draft in Drafts. */
export function viewBadgeCount(
  threads: readonly MailThread[],
  mailboxes: readonly MailMailbox[],
  view: string,
  now: Date,
): number {
  const mailboxId = viewMailboxId(view);
  const role = mailboxId ? mailboxes.find((mailbox) => mailbox.id === mailboxId)?.role : null;
  if (role === "drafts") return threadsForView(threads, mailboxes, view, now).length;
  if (role === "archive" || role === "sent" || role === "trash") return 0;
  if (view === MAIL_VIEW_STARRED || view === MAIL_VIEW_SNOOZED) return 0;
  return threadsForView(threads, mailboxes, view, now).filter(threadUnread).length;
}

export function viewTitle(
  view: string,
  data: Pick<MailUIData, "accounts" | "mailboxes">,
  titles: { allInboxes: string; starred: string; snoozed: string },
): string {
  if (view === MAIL_VIEW_STARRED) return titles.starred;
  if (view === MAIL_VIEW_SNOOZED) return titles.snoozed;
  const mailboxId = viewMailboxId(view);
  if (mailboxId) {
    const mailbox = data.mailboxes.find((item) => item.id === mailboxId);
    if (!mailbox) return titles.allInboxes;
    const account = data.accounts.find((item) => item.id === mailbox.accountId);
    // Another account's Inbox is told apart by account name.
    return mailbox.role === "inbox" && account && account.kind === "team"
      ? `${account.name} · ${mailbox.name}`
      : mailbox.name;
  }
  const tag = viewTagId(view);
  if (tag) return tag;
  return titles.allInboxes;
}

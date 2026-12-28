import { parseTimestamp } from "@/lib/datetime/format-list-date";
import type { MailMailbox, MailThread, MailUIData } from "@/lib/models/mail-types";
import { sortThreadsDesc, threadUnread } from "@/mail-core/src/mail-thread-utils";

/** Every account's Inbox in one list. */
export const MAIL_VIEW_ALL_INBOXES = "all-inboxes";
export const MAIL_VIEW_STARRED = "starred";
export const MAIL_VIEW_SNOOZED = "snoozed";
/** Unread mail of every mailbox, outside Trash, Spam and snoozed mail. */
export const MAIL_VIEW_UNREAD = "unread";

/** The folders that get a view across every mailbox, next to All inboxes. */
export const MAIL_UNIFIED_ROLES = ["drafts", "sent", "archive", "spam", "trash"] as const;
export type MailUnifiedRole = (typeof MAIL_UNIFIED_ROLES)[number];
/** Every mailbox's folder with this role in one list, e.g. `all:sent`. */
export const roleView = (role: MailUnifiedRole) => `all:${role}`;

export function viewRole(view: string): MailUnifiedRole | null {
  const role = view.startsWith("all:") ? view.slice(4) : "";
  return (MAIL_UNIFIED_ROLES as readonly string[]).includes(role)
    ? (role as MailUnifiedRole)
    : null;
}

/** A view that lists more than one mailbox, so each row says whose it is. */
export function isUnifiedView(view: string): boolean {
  return (
    view === MAIL_VIEW_ALL_INBOXES ||
    view === MAIL_VIEW_UNREAD ||
    view === MAIL_VIEW_STARRED ||
    view === MAIL_VIEW_SNOOZED ||
    viewRole(view) !== null
  );
}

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

type MailboxRoles = ReadonlyMap<string, MailMailbox["role"]>;

/** Each mailbox's role by id, so a thread's role is a lookup, not a scan of every mailbox. */
function mailboxRoles(mailboxes: readonly MailMailbox[]): MailboxRoles {
  return new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox.role]));
}

function roleOf(roles: MailboxRoles, thread: MailThread) {
  return roles.get(thread.mailboxId);
}

const NO_KEPT: ReadonlyMap<string, string> = new Map();

/** Threads in the view, newest first. A thread is in exactly one mailbox, so no view lists it twice. */
export function threadsForView(
  threads: readonly MailThread[],
  mailboxes: readonly MailMailbox[],
  view: string,
  now: Date,
  /** Threads that stay in Unread after they are read, while they stay in the mailbox they had: id to mailbox id. */
  keepUnread: ReadonlyMap<string, string> = NO_KEPT,
): MailThread[] {
  return sortThreadsDesc(threadsInView(threads, mailboxes, view, now, keepUnread), now.getTime());
}

/** The threads in the view, in no particular order (a count needs no sort). */
function threadsInView(
  threads: readonly MailThread[],
  mailboxes: readonly MailMailbox[],
  view: string,
  now: Date,
  keepUnread: ReadonlyMap<string, string> = NO_KEPT,
): MailThread[] {
  const roles = mailboxRoles(mailboxes);
  const mailboxId = viewMailboxId(view);
  const tag = viewTagId(view);
  const unified = viewRole(view);
  const visible = threads.filter((thread) => {
    const role = roleOf(roles, thread);
    const hidden = role === "trash" || role === "spam";
    if (mailboxId) {
      if (thread.mailboxId !== mailboxId) return false;
      // A snoozed thread leaves the Inbox until it comes back.
      return !(role === "inbox" && isSnoozed(thread, now));
    }
    if (tag) return !hidden && thread.tags.includes(tag);
    if (unified) return role === unified;
    if (view === MAIL_VIEW_UNREAD)
      return (
        !hidden &&
        !isSnoozed(thread, now) &&
        (threadUnread(thread) || keepUnread.get(thread.id) === thread.mailboxId)
      );
    if (view === MAIL_VIEW_STARRED) return !hidden && thread.starred;
    if (view === MAIL_VIEW_SNOOZED) return !hidden && isSnoozed(thread, now);
    // all-inboxes
    return role === "inbox" && !isSnoozed(thread, now);
  });
  return view === MAIL_VIEW_SNOOZED ? withoutCopies(visible, roles) : visible;
}

/**
 * The server snoozes a whole conversation, so its Sent and Drafts parts are snoozed too. They
 * already show inside the Inbox row (your own reply is part of it): leave out such a part
 * when another listed row holds every one of its messages.
 */
function withoutCopies(threads: MailThread[], roles: MailboxRoles): MailThread[] {
  const shownElsewhere = (thread: MailThread) =>
    threads.some(
      (other) =>
        other !== thread &&
        other.accountId === thread.accountId &&
        thread.messages.every((message) => other.messages.some((m) => m.id === message.id)),
    );
  return threads.filter((thread) => {
    const role = roleOf(roles, thread);
    return !((role === "sent" || role === "drafts") && shownElsewhere(thread));
  });
}

/** The number next to a sidebar row: unread threads, or every draft in Drafts. */
export function viewBadgeCount(
  threads: readonly MailThread[],
  mailboxes: readonly MailMailbox[],
  view: string,
  now: Date,
): number {
  const mailboxId = viewMailboxId(view);
  const role = mailboxId
    ? mailboxes.find((mailbox) => mailbox.id === mailboxId)?.role
    : viewRole(view);
  if (role === "drafts") return threadsInView(threads, mailboxes, view, now).length;
  if (role === "archive" || role === "sent" || role === "trash") return 0;
  if (view === MAIL_VIEW_STARRED || view === MAIL_VIEW_SNOOZED) return 0;
  return threadsInView(threads, mailboxes, view, now).filter(threadUnread).length;
}

export function viewTitle(
  view: string,
  data: Pick<MailUIData, "accounts" | "mailboxes">,
  titles: {
    allInboxes: string;
    starred: string;
    snoozed: string;
    unread: string;
    roles: Record<MailUnifiedRole, string>;
  },
): string {
  if (view === MAIL_VIEW_UNREAD) return titles.unread;
  const unified = viewRole(view);
  if (unified) return titles.roles[unified];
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

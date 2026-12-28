import { parseTimestamp } from "@/lib/datetime/format-list-date";
import type {
  MailAddress,
  MailMessage,
  MailThread,
  MailThreadPatch,
} from "@/lib/models/mail-types";

export function lastMessage(thread: MailThread): MailMessage {
  return thread.messages[thread.messages.length - 1];
}

/** The date the list shows and sorts by: the newest message. */
export function threadDate(thread: MailThread): string {
  return lastMessage(thread).date;
}

export function threadUnread(thread: MailThread): boolean {
  return thread.messages.some((message) => message.unread);
}

export function threadHasAttachments(thread: MailThread): boolean {
  return thread.messages.some((message) => message.attachments.length > 0);
}

export function threadIsDraft(thread: MailThread): boolean {
  return thread.messages.every((message) => message.draft === true);
}

/** When the thread counts as new: its last message, or the moment a snooze ran out if later. */
export function threadSortTime(thread: MailThread, now: number): number {
  const last = parseTimestamp(threadDate(thread)) ?? 0;
  const woke = thread.snoozedUntil ? (parseTimestamp(thread.snoozedUntil) ?? 0) : 0;
  return woke <= now && woke > last ? woke : last;
}

/** Newest first (a snoozed thread comes back at the top); ties break on id so the order is stable. */
export function compareThreadsDesc(a: MailThread, b: MailThread, now = Date.now()): number {
  const da = threadSortTime(a, now);
  const db = threadSortTime(b, now);
  if (da !== db) return db - da;
  return b.id.localeCompare(a.id);
}

/**
 * Sorts `threads` in place, newest first, the order `compareThreadsDesc` gives. Each thread's
 * time is read once, not on every comparison (a list of thousands has tens of thousands).
 */
export function sortThreadsDesc(threads: MailThread[], now = Date.now()): MailThread[] {
  const times = new Map<MailThread, number>();
  const timeOf = (thread: MailThread) => {
    let time = times.get(thread);
    if (time === undefined) {
      time = threadSortTime(thread, now);
      times.set(thread, time);
    }
    return time;
  };
  return threads.sort((a, b) => {
    const da = timeOf(a);
    const db = timeOf(b);
    if (da !== db) return db - da;
    return b.id.localeCompare(a.id);
  });
}

export function addressLabel(address: MailAddress): string {
  return address.name?.trim() || address.email;
}

export function firstName(address: MailAddress): string {
  return addressLabel(address).split(/\s+/)[0] ?? address.email;
}

export function isMe(address: MailAddress, myEmails: ReadonlySet<string>): boolean {
  return myEmails.has(address.email.toLowerCase());
}

/**
 * Who the row is about: the latest sender that is not you, or the first
 * recipient when you wrote every message (Sent, Drafts).
 */
export function threadCorrespondent(
  thread: MailThread,
  myEmails: ReadonlySet<string>,
): MailAddress {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const from = thread.messages[i].from;
    if (!isMe(from, myEmails)) return from;
  }
  return lastMessage(thread).to[0] ?? lastMessage(thread).from;
}

/** "Priya, me, Sam" — each person once, in order of first appearance. */
export function threadParticipantsLabel(
  thread: MailThread,
  myEmails: ReadonlySet<string>,
  meLabel: string,
): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const message of thread.messages) {
    const key = message.from.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(isMe(message.from, myEmails) ? meLabel : firstName(message.from));
  }
  return names.join(", ");
}

/** First line of the newest message, for the second line of a row. */
/** Runs of a decoration character (`*****`, `=====`, `-----`) that plain-text mail draws as rules. */
const PREVIEW_RULE = /([*=_~#+-])\1{2,}/g;

/** The list's one line of the newest message: its first words, without plain-text rules. */
export function threadPreview(thread: MailThread): string {
  const last = lastMessage(thread);
  // The server's preview first: the body's first paragraph is often a newsletter's title.
  const preview = last.preview?.replace(PREVIEW_RULE, " ").replace(/\s+/g, " ").trim();
  if (preview) return preview;
  for (const line of last.body) {
    const text = line.replace(PREVIEW_RULE, " ").replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return "";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Applies a thread-level change. Only the set fields of the patch apply. */
export function applyThreadPatch(thread: MailThread, patch: MailThreadPatch): MailThread {
  let next: MailThread = { ...thread };
  if (patch.mailboxId !== undefined) next.mailboxId = patch.mailboxId;
  if (patch.starred !== undefined) next.starred = patch.starred;
  if (patch.tags !== undefined) next.tags = patch.tags;
  if (patch.snoozedUntil !== undefined) next.snoozedUntil = patch.snoozedUntil;
  if (patch.read !== undefined) {
    const messages = thread.messages.map((message, index) => ({
      ...message,
      unread: patch.read ? false : index === thread.messages.length - 1,
    }));
    next = { ...next, messages };
  }
  return next;
}

/** The fields `patch` sets, read from `thread`: what Undo puts back. */
export function inversePatch(thread: MailThread, patch: MailThreadPatch): MailThreadPatch {
  const inverse: MailThreadPatch = {};
  if (patch.mailboxId !== undefined) inverse.mailboxId = thread.mailboxId;
  if (patch.starred !== undefined) inverse.starred = thread.starred;
  if (patch.tags !== undefined) inverse.tags = thread.tags;
  if (patch.snoozedUntil !== undefined) inverse.snoozedUntil = thread.snoozedUntil;
  if (patch.read !== undefined) inverse.read = !threadUnread(thread);
  return inverse;
}

/**
 * Puts `before` back for the fields `patch` set, on the thread as it is now, so a
 * message that arrived in between stays. Read state returns message by message.
 */
export function undoThreadPatch(
  current: MailThread,
  before: MailThread,
  patch: MailThreadPatch,
): MailThread {
  const undone = applyThreadPatch(current, inversePatch(before, patch));
  if (patch.read === undefined) return undone;
  return {
    ...undone,
    messages: undone.messages.map((message, index) => ({
      ...message,
      unread: before.messages[index]?.unread ?? message.unread,
    })),
  };
}

/** Every tag on any conversation, sorted. */
export function mailTagsInUse(threads: readonly MailThread[]): string[] {
  return [...new Set(threads.flatMap((thread) => thread.tags))].sort((a, b) => a.localeCompare(b));
}

/**
 * The loaded conversation's bodies, with what the user did here kept: the answer may have left
 * the server before the open marked it read (or before a star), and would bring the unread dot
 * back for a moment. Messages the list did not have yet come as the server has them.
 */
export function withLoadedBodies(local: MailThread, loaded: MailThread): MailThread {
  const unread = new Map(local.messages.map((message) => [message.id, message.unread]));
  return {
    ...loaded,
    starred: local.starred,
    tags: local.tags,
    mailboxId: local.mailboxId,
    snoozedUntil: local.snoozedUntil,
    messages: loaded.messages.map((message) => {
      const kept = unread.get(message.id);
      return kept === undefined || kept === message.unread ? message : { ...message, unread: kept };
    }),
  };
}

import type { MailThread } from "@/lib/models/mail-types";
import {
  addressLabel,
  threadHasAttachments,
  threadUnread,
} from "@/mail-core/src/mail-thread-utils";

export type MailSearchQuery = {
  terms: string[];
  from: string[];
  to: string[];
  subject: string[];
  tag: string[];
  isUnread: boolean;
  isStarred: boolean;
  hasAttachment: boolean;
};

/** Words and "quoted phrases", split on spaces. */
function tokens(query: string): string[] {
  return [...query.matchAll(/(?:[^\s"]+:)?"[^"]*"|\S+/g)].map((match) =>
    match[0].replace(/"/g, ""),
  );
}

/**
 * `from:priya`, `to:sam`, `subject:invoice`, `tag:travel`, `is:unread`,
 * `is:starred`, `has:attachment`. Anything else is a word that must appear in
 * the subject, the people or the text of some message.
 */
export function parseMailSearch(query: string): MailSearchQuery {
  const parsed: MailSearchQuery = {
    terms: [],
    from: [],
    to: [],
    subject: [],
    tag: [],
    isUnread: false,
    isStarred: false,
    hasAttachment: false,
  };
  for (const token of tokens(query.trim())) {
    const colon = token.indexOf(":");
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : "";
    const value = colon > 0 ? token.slice(colon + 1).toLowerCase() : token.toLowerCase();
    if (!value) continue;
    if (key === "from") parsed.from.push(value);
    else if (key === "to") parsed.to.push(value);
    else if (key === "subject") parsed.subject.push(value);
    else if (key === "tag") parsed.tag.push(value);
    else if (key === "is" && value === "unread") parsed.isUnread = true;
    else if (key === "is" && value === "starred") parsed.isStarred = true;
    else if (key === "has" && value === "attachment") parsed.hasAttachment = true;
    else parsed.terms.push(token.toLowerCase());
  }
  return parsed;
}

export function mailSearchIsEmpty(query: MailSearchQuery): boolean {
  return (
    query.terms.length === 0 &&
    query.from.length === 0 &&
    query.to.length === 0 &&
    query.subject.length === 0 &&
    query.tag.length === 0 &&
    !query.isUnread &&
    !query.isStarred &&
    !query.hasAttachment
  );
}

const includesAll = (haystack: string, needles: readonly string[]) =>
  needles.every((needle) => haystack.includes(needle));

type ThreadSearchText = {
  messages: MailThread["messages"];
  subject: string;
  /** Lowercased, as the query is. */
  lowerSubject: string;
  from: string;
  to: string;
  text: string;
};

/**
 * Each thread's searchable text, built once: a search runs on every key over every thread, and
 * rebuilding these strings each time was most of its cost. A thread that changes is a new
 * object (or at least new messages or subject), so its text is built again.
 */
const searchTexts = new WeakMap<MailThread, ThreadSearchText>();

function threadSearchText(thread: MailThread): ThreadSearchText {
  const cached = searchTexts.get(thread);
  if (cached && cached.messages === thread.messages && cached.subject === thread.subject) {
    return cached;
  }
  const people = (pick: "from" | "to") =>
    thread.messages
      .flatMap((message) => (pick === "from" ? [message.from] : [...message.to, ...message.cc]))
      .map((address) => `${addressLabel(address)} ${address.email}`.toLowerCase())
      .join(" ");
  const lowerSubject = thread.subject.toLowerCase();
  const from = people("from");
  const to = people("to");
  const text = [
    lowerSubject,
    from,
    to,
    ...thread.messages.flatMap((message) => message.body),
    ...thread.messages.flatMap((message) => message.attachments.map((file) => file.name)),
  ]
    .join(" ")
    .toLowerCase();
  const built = {
    messages: thread.messages,
    subject: thread.subject,
    lowerSubject,
    from,
    to,
    text,
  };
  searchTexts.set(thread, built);
  return built;
}

export function threadMatchesSearch(thread: MailThread, query: MailSearchQuery): boolean {
  if (query.isUnread && !threadUnread(thread)) return false;
  if (query.isStarred && !thread.starred) return false;
  if (query.hasAttachment && !threadHasAttachments(thread)) return false;

  const searchText = threadSearchText(thread);
  if (!includesAll(searchText.from, query.from)) return false;
  if (!includesAll(searchText.to, query.to)) return false;
  if (!includesAll(searchText.lowerSubject, query.subject)) return false;

  if (!threadMatchesTags(thread, query)) return false;

  if (query.terms.length === 0) return true;
  return includesAll(searchText.text, query.terms);
}

/** Tags are this device's own: the server cannot check them. */
export function threadMatchesTags(thread: MailThread, query: MailSearchQuery): boolean {
  return query.tag.every((wanted) => thread.tags.some((tag) => tag.includes(wanted)));
}

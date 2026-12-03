import type { MailAddress, MailAttachment, MailMessage, MailThread } from "@/lib/models/mail-types";
import { addressLabel, isMe } from "@/mail-core/src/mail-thread-utils";

export type MailComposeMode = "new" | "reply" | "replyAll" | "forward";

export type MailComposeDraft = {
  accountId: string;
  mode: MailComposeMode;
  /** The thread a reply or forward belongs to. */
  threadId?: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  body: string;
  attachments: MailAttachment[];
};

/** Stored messages are paragraphs; the compose field is one text. */
export function paragraphsToBody(paragraphs: readonly string[]): string {
  return paragraphs.join("\n\n");
}

export function bodyToParagraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

export function emptyMailDraft(accountId: string): MailComposeDraft {
  return {
    accountId,
    mode: "new",
    to: [],
    cc: [],
    bcc: [],
    subject: "",
    body: "",
    attachments: [],
  };
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** "Priya <priya@example.org>", "priya@example.org" → an address; null when there is no valid email. */
export function parseRecipient(text: string): MailAddress | null {
  const trimmed = text.trim().replace(/[,;]$/, "").trim();
  const angled = trimmed.match(/^(.*)<([^<>]+)>$/);
  if (angled) {
    const email = angled[2].trim();
    if (!isValidEmail(email)) return null;
    const name = angled[1].trim().replace(/^"|"$/g, "");
    return name ? { name, email } : { email };
  }
  return isValidEmail(trimmed) ? { email: trimmed } : null;
}

function dedupe(addresses: readonly MailAddress[]): MailAddress[] {
  const seen = new Set<string>();
  return addresses.filter((address) => {
    const key = address.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function canSendDraft(draft: MailComposeDraft): boolean {
  return draft.to.length + draft.cc.length + draft.bcc.length > 0;
}

export function draftHasContent(draft: MailComposeDraft): boolean {
  return (
    draft.to.length + draft.cc.length + draft.bcc.length > 0 ||
    draft.subject.trim().length > 0 ||
    draft.body.trim().length > 0 ||
    draft.attachments.length > 0
  );
}

function withPrefix(subject: string, prefix: "Re:" | "Fwd:"): string {
  const pattern = prefix === "Re:" ? /^re:\s*/i : /^(fwd?|fw):\s*/i;
  return pattern.test(subject) ? subject : `${prefix} ${subject}`;
}

export type MailQuoteLabels = {
  /** "On {date}, {who} wrote:" */
  quoteHeader: (who: string, date: string) => string;
  forwardedHeader: string;
  fromLine: string;
  dateLine: string;
  subjectLine: string;
  toLine: string;
};

function quoted(
  message: MailMessage,
  labels: MailQuoteLabels,
  formatDate: (iso: string) => string,
) {
  const header = labels.quoteHeader(addressLabel(message.from), formatDate(message.date));
  return `\n\n${header}\n${message.body.map((line) => `> ${line}`).join("\n> \n")}`;
}

/**
 * The compose draft for answering `message` of `thread`. A reply goes to the
 * sender (or to the recipients when you wrote it); reply-all adds the other
 * recipients and Cc, minus you; forward starts with no recipients and keeps
 * the attachments.
 */
export function buildReplyDraft(args: {
  thread: MailThread;
  message: MailMessage;
  mode: Exclude<MailComposeMode, "new">;
  myEmails: ReadonlySet<string>;
  labels: MailQuoteLabels;
  formatDate: (iso: string) => string;
}): MailComposeDraft {
  const { thread, message, mode, myEmails, labels, formatDate } = args;
  const base = emptyMailDraft(thread.accountId);
  if (mode === "forward") {
    const header = [
      labels.forwardedHeader,
      `${labels.fromLine}: ${addressLabel(message.from)} <${message.from.email}>`,
      `${labels.dateLine}: ${formatDate(message.date)}`,
      `${labels.subjectLine}: ${thread.subject}`,
      `${labels.toLine}: ${message.to.map(addressLabel).join(", ")}`,
    ].join("\n");
    return {
      ...base,
      mode,
      threadId: thread.id,
      subject: withPrefix(thread.subject, "Fwd:"),
      body: `\n\n${header}\n\n${message.body.join("\n\n")}`,
      attachments: message.attachments,
    };
  }
  const sender = isMe(message.from, myEmails) ? message.to : [message.from];
  const notMe = (address: MailAddress) => !isMe(address, myEmails);
  const to = dedupe(mode === "replyAll" ? [...sender, ...message.to.filter(notMe)] : sender);
  const toEmails = new Set(to.map((address) => address.email.toLowerCase()));
  const cc =
    mode === "replyAll"
      ? dedupe(message.cc.filter(notMe)).filter((a) => !toEmails.has(a.email.toLowerCase()))
      : [];
  return {
    ...base,
    mode,
    threadId: thread.id,
    to,
    cc,
    subject: withPrefix(thread.subject, "Re:"),
    body: quoted(message, labels, formatDate),
  };
}

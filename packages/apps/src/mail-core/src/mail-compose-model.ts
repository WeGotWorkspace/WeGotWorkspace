import type {
  MailAddress,
  MailAttachment,
  MailMessage,
  MailSendInput,
  MailThread,
} from "@/lib/models/mail-types";
import { mailHtmlForQuote } from "@/mail-core/src/mail-html-document";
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
  /** The text as HTML, from the shared rich-text editor. */
  html: string;
  /** The same text without markup: the plain-text part of the message. */
  text: string;
  attachments: MailAttachment[];
  /**
   * The signature in the text, from your signatures in Settings: null is none. Absent when not
   * known (a stored draft), so the picker changes nothing in the text until you choose one.
   */
  signatureId?: string | null;
  /**
   * Set when the draft opened before your signatures were read: the form puts the mailbox's
   * first one in once they arrive. Never stored.
   */
  signaturePending?: boolean;
};

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/** Plain paragraphs as editor HTML: one `<p>` each, line breaks kept. */
export function paragraphsToHtml(paragraphs: readonly string[]): string {
  return paragraphs
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** The plain-text part as stored paragraphs (blank lines split them). */
export function textToParagraphs(text: string): string[] {
  return text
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
    html: "",
    text: "",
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
    draft.text.trim().length > 0 ||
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

/** The original under a reply: its HTML part when it has one, else its text, in a blockquote. */
function quoted(
  message: MailMessage,
  labels: MailQuoteLabels,
  formatDate: (iso: string) => string,
): Pick<MailComposeDraft, "html" | "text"> {
  const header = labels.quoteHeader(addressLabel(message.from), formatDate(message.date));
  const inner = message.html ? mailHtmlForQuote(message.html) : paragraphsToHtml(message.body);
  return {
    html: `<p></p><p>${escapeHtml(header)}</p><blockquote>${inner}</blockquote>`,
    text: `\n\n${header}\n${message.body.map((line) => `> ${line}`).join("\n> \n")}`,
  };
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
    ];
    const original = message.html ? mailHtmlForQuote(message.html) : paragraphsToHtml(message.body);
    return {
      ...base,
      mode,
      threadId: thread.id,
      subject: withPrefix(thread.subject, "Fwd:"),
      html: `<p></p><p>${header.map(escapeHtml).join("<br>")}</p>${original}`,
      text: `\n\n${header.join("\n")}\n\n${message.body.join("\n\n")}`,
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
    ...quoted(message, labels, formatDate),
  };
}

let localIdCounter = 0;
/** An id for a draft or sent message made in this tab, until the server gives it one. */
export function nextMailLocalId(): string {
  localIdCounter += 1;
  return `draft-${localIdCounter}`;
}

/** The message a draft becomes: in Drafts while written (`draft`), in the thread once sent. */
export function composedMessage(
  draft: MailComposeDraft,
  { id, from, date, isDraft }: { id: string; from: MailAddress; date: string; isDraft: boolean },
): MailMessage {
  return {
    id,
    from,
    to: draft.to,
    cc: draft.cc,
    date,
    body: textToParagraphs(draft.text),
    html: draft.html,
    attachments: draft.attachments,
    unread: false,
    ...(isDraft ? { draft: true } : {}),
  };
}

/** What the backend gets for a send or a draft save. */
export function draftSendInput(draft: MailComposeDraft, sendAt?: Date): MailSendInput {
  return {
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    html: draft.html,
    text: draft.text,
    attachments: draft.attachments,
    threadId: draft.threadId,
    sendAt: sendAt?.toISOString(),
  };
}

/** What was written for a send, back in the composer (a send the server refused for good). */
export function draftFromSendInput(input: MailSendInput): MailComposeDraft {
  return {
    ...emptyMailDraft(input.accountId),
    mode: input.threadId ? "reply" : "new",
    ...(input.threadId ? { threadId: input.threadId } : {}),
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    html: input.html,
    text: input.text,
    attachments: input.attachments,
  };
}

/** A signature as it stands in a message: the dashes, then the text. */
export function signatureBlockText(text: string): string {
  return `-- \n${text.trim()}`;
}

/** A signature block as editor HTML: one paragraph, its lines kept. */
export function signatureBlockHtml(text: string): string {
  return `<p>${escapeHtml(signatureBlockText(text)).replace(/\n/g, "<br>")}</p>`;
}

/** The signature under what you write, above the quoted text of a reply. Empty leaves it as is. */
export function withSignatureBlock(draft: MailComposeDraft, signature: string): MailComposeDraft {
  if (!signature) return draft;
  return {
    ...draft,
    html: `<p></p>${signatureBlockHtml(signature)}${draft.html}`,
    text: `\n\n${signatureBlockText(signature)}${draft.text}`,
  };
}

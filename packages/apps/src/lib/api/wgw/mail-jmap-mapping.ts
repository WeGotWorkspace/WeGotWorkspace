import type {
  MailAccount,
  MailAddress,
  MailAttachment,
  MailMailbox,
  MailMailboxRole,
  MailInlineImage,
  MailMessage,
  MailThread,
} from "@/lib/models/mail-types";

/**
 * JMAP Mail (RFC 8621) to the Mail UI model (#401). JMAP ids are per account, so every UI id
 * carries its account: `<account>:<role>` for a system mailbox (the UI finds Drafts and Sent
 * that way), `<account>:<mailbox>` for a folder, `<account>:<thread>:<mailbox>` for a
 * conversation. A UI conversation is one JMAP thread in one mailbox; the user's own replies
 * from Sent are shown in it too, but actions apply only to the messages in that mailbox.
 */

export type JmapEmailAddress = { name?: string | null; email: string };

export type JmapEmailMeta = {
  id: string;
  blobId: string;
  threadId: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
  size: number;
  receivedAt: string;
  messageId: string[] | null;
  inReplyTo: string[] | null;
  references: string[] | null;
  from: JmapEmailAddress[] | null;
  to: JmapEmailAddress[] | null;
  cc: JmapEmailAddress[] | null;
  bcc?: JmapEmailAddress[] | null;
  subject: string | null;
  sentAt?: string | null;
  hasAttachment?: boolean;
  preview?: string;
  /** WGW: the thread is snoozed until then (the same on each Email of the thread). */
  snoozedUntil?: string | null;
  /** WGW: a draft in Drafts the server sends at this time. */
  sendAt?: string | null;
};

export type JmapBodyPart = {
  partId: string | null;
  blobId: string | null;
  size: number;
  name: string | null;
  type: string;
  disposition?: string | null;
  cid?: string | null;
};

export type JmapEmailBody = {
  id: string;
  bodyValues: Record<string, { value: string }>;
  textBody: JmapBodyPart[];
  htmlBody: JmapBodyPart[];
  attachments: JmapBodyPart[];
};

export type JmapMailboxRecord = {
  id: string;
  name: string;
  parentId: string | null;
  role: string | null;
  sortOrder?: number;
  totalEmails?: number;
  unreadEmails?: number;
};

/** What the UI needs of a message body: paragraphs, the HTML and the files. */
export type MailBodyView = {
  body: string[];
  html?: string;
  attachments: MailAttachment[];
  /** Parts the HTML shows by `cid:` (a `multipart/related` image, with or without a name). */
  inlineImages?: MailInlineImage[];
};

const ROLE_MAP: Record<string, MailMailboxRole> = {
  inbox: "inbox",
  drafts: "drafts",
  sent: "sent",
  archive: "archive",
  junk: "spam",
  trash: "trash",
};

export function uiRole(role: string | null): MailMailboxRole | null {
  return role ? (ROLE_MAP[role] ?? null) : null;
}

export function uiMailboxId(accountId: string, mailbox: JmapMailboxRecord): string {
  const role = uiRole(mailbox.role);
  return role ? `${accountId}:${role}` : `${accountId}:${mailbox.id}`;
}

export function uiThreadId(accountId: string, threadId: string, mailboxId: string): string {
  return `${accountId}:${threadId}:${mailboxId}`;
}

export function uiMessageId(accountId: string, emailId: string): string {
  return `${accountId}:${emailId}`;
}

export function uiAttachmentId(accountId: string, blobId: string): string {
  return `${accountId}:${blobId}`;
}

/** Splits `<account>:<rest>`; account ids never contain a colon. */
export function splitAccount(id: string): { accountId: string; rest: string } {
  const at = id.indexOf(":");
  return at < 0
    ? { accountId: "", rest: id }
    : { accountId: id.slice(0, at), rest: id.slice(at + 1) };
}

/**
 * Only the mailboxes the UI can show: one per system role (the first one when a server has two),
 * every folder of its own.
 */
export function mapMailboxes(accountId: string, list: readonly JmapMailboxRecord[]): MailMailbox[] {
  const seenRoles = new Set<MailMailboxRole>();
  const out: MailMailbox[] = [];
  for (const mailbox of list) {
    let role = uiRole(mailbox.role);
    if (role && seenRoles.has(role)) role = null;
    if (role) seenRoles.add(role);
    out.push({
      id: role ? `${accountId}:${role}` : `${accountId}:${mailbox.id}`,
      accountId,
      role,
      name: mailbox.name,
      parentId: mailbox.parentId ? `${accountId}:${mailbox.parentId}` : null,
    });
  }
  // A folder whose parent is a system mailbox points at that mailbox's role id.
  const byJmap = new Map(list.map((mailbox, index) => [mailbox.id, out[index].id]));
  for (const mailbox of out) {
    if (!mailbox.parentId) continue;
    const parent = byJmap.get(splitAccount(mailbox.parentId).rest);
    mailbox.parentId = parent ?? null;
  }
  return out;
}

function address(input: JmapEmailAddress | undefined | null): MailAddress {
  if (!input) return { email: "" };
  return input.name ? { name: input.name, email: input.email } : { email: input.email };
}

function addresses(list: JmapEmailAddress[] | null | undefined): MailAddress[] {
  return (list ?? []).map(address);
}

/** Lowercase a-z and hyphen, as the UI keeps tags; IMAP system flags are not tags. */
export function keywordTags(keywords: Record<string, boolean>): string[] {
  return Object.keys(keywords).filter((keyword) => /^[a-z][a-z-]*$/.test(keyword));
}

/** Paragraphs of a plain-text body: blank lines split them, blank entries are dropped. */
export function textParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

export function mapBody(accountId: string, body: JmapEmailBody): MailBodyView {
  const value = (parts: JmapBodyPart[], type: string) =>
    parts
      .filter((part) => part.type === type && part.partId && body.bodyValues[part.partId])
      .map((part) => body.bodyValues[part.partId as string].value)
      .join("\n");
  const text = value(body.textBody, "text/plain");
  const html = value(body.htmlBody, "text/html");
  const inlineImages = html
    ? body.attachments.flatMap((part) =>
        part.blobId && part.cid && /^image\//i.test(part.type) && !/^image\/svg/i.test(part.type)
          ? [{ cid: part.cid, attachmentId: uiAttachmentId(accountId, part.blobId) }]
          : [],
      )
    : [];
  return {
    body: textParagraphs(text),
    ...(html ? { html } : {}),
    ...(inlineImages.length > 0 ? { inlineImages } : {}),
    attachments: body.attachments
      .filter((part) => part.blobId && !(part.disposition === "inline" && part.cid))
      .map((part) => ({
        id: uiAttachmentId(accountId, part.blobId as string),
        name: part.name || "attachment",
        sizeBytes: part.size,
        contentType: part.type,
      })),
  };
}

export function mapMessage(
  accountId: string,
  email: JmapEmailMeta,
  body: MailBodyView | undefined,
): MailMessage {
  return {
    id: uiMessageId(accountId, email.id),
    from: address(email.from?.[0]),
    to: addresses(email.to),
    cc: addresses(email.cc),
    date: email.sentAt || email.receivedAt,
    // An HTML-only message has no text paragraphs: the server's preview stays its text, so
    // the list row keeps its line once the body is loaded.
    body: body && body.body.length > 0 ? body.body : email.preview ? [email.preview] : [],
    attachments: body ? body.attachments : [],
    ...(body?.html ? { html: body.html } : {}),
    ...(body?.inlineImages ? { inlineImages: body.inlineImages } : {}),
    unread: !email.keywords.$seen,
    ...(email.keywords.$draft ? { draft: true } : {}),
  };
}

/** One UI conversation: the JMAP thread's messages in one mailbox (and replies from Sent). */
export type MailThreadGroup = {
  uiId: string;
  accountId: string;
  mailboxJmapId: string;
  uiMailboxId: string;
  /** The messages actions apply to, oldest first. */
  emails: JmapEmailMeta[];
  /** Shown in the conversation only: the user's replies kept in Sent. */
  shown: JmapEmailMeta[];
};

const byDate = (a: JmapEmailMeta, b: JmapEmailMeta) => a.receivedAt.localeCompare(b.receivedAt);

export function groupThreads(
  accountId: string,
  mailboxes: readonly JmapMailboxRecord[],
  emails: readonly JmapEmailMeta[],
): MailThreadGroup[] {
  const mailboxById = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
  const mapped = mapMailboxes(accountId, mailboxes);
  const uiIdOf = new Map(mailboxes.map((mailbox, index) => [mailbox.id, mapped[index].id]));
  const sentIds = new Set(
    mailboxes.filter((_, index) => mapped[index].role === "sent").map((mailbox) => mailbox.id),
  );
  const groups = new Map<string, MailThreadGroup>();
  const sentByThread = new Map<string, JmapEmailMeta[]>();
  for (const email of emails) {
    for (const [mailboxId, on] of Object.entries(email.mailboxIds)) {
      if (!on) continue;
      const mailbox = mailboxById.get(mailboxId);
      if (!mailbox) continue;
      if (sentIds.has(mailboxId)) {
        const list = sentByThread.get(email.threadId) ?? [];
        list.push(email);
        sentByThread.set(email.threadId, list);
      }
      const uiId = uiThreadId(accountId, email.threadId, mailboxId);
      let group = groups.get(uiId);
      if (!group) {
        group = {
          uiId,
          accountId,
          mailboxJmapId: mailboxId,
          uiMailboxId: uiIdOf.get(mailbox.id) ?? `${accountId}:${mailbox.id}`,
          emails: [],
          shown: [],
        };
        groups.set(uiId, group);
      }
      group.emails.push(email);
    }
  }
  for (const group of groups.values()) {
    group.emails.sort(byDate);
    const role = mailboxById.get(group.mailboxJmapId)?.role ?? null;
    if (role === "sent" || role === "drafts" || role === "trash" || role === "junk") continue;
    const own = new Set(group.emails.map((email) => email.id));
    group.shown = (sentByThread.get(group.emails[0].threadId) ?? []).filter((e) => !own.has(e.id));
  }
  return [...groups.values()];
}

export function mapThread(
  group: MailThreadGroup,
  bodies: ReadonlyMap<string, MailBodyView>,
): MailThread {
  const all = [...group.emails, ...group.shown].sort(byDate);
  // The server keeps one snooze per thread; the newest Email carries what this device changed last.
  const snoozedUntil = group.emails[group.emails.length - 1]?.snoozedUntil ?? null;
  const tags = new Set<string>();
  for (const email of group.emails) for (const tag of keywordTags(email.keywords)) tags.add(tag);
  return {
    id: group.uiId,
    accountId: group.accountId,
    mailboxId: group.uiMailboxId,
    subject: group.emails[0].subject ?? "",
    messages: all.map((email) =>
      mapMessage(group.accountId, email, bodies.get(uiMessageId(group.accountId, email.id))),
    ),
    starred: group.emails.some((email) => email.keywords.$flagged),
    tags: [...tags].sort(),
    snoozedUntil,
  };
}

const ACCOUNT_COLORS = ["#0045ff", "#16853b", "#962fa8", "#d97706", "#0e7490", "#be123c"];

export function accountColor(index: number): string {
  return ACCOUNT_COLORS[index % ACCOUNT_COLORS.length];
}

export type MailSessionAccount = {
  id: string;
  kind: "personal" | "team";
  teamSlug: string | null;
  teamName: string | null;
  email: string;
  displayName: string;
};

export function mapAccount(account: MailSessionAccount, index: number): MailAccount {
  const base = {
    id: account.id,
    address: account.email,
    color: accountColor(index),
  };
  return account.kind === "team"
    ? {
        ...base,
        kind: "team",
        name: account.teamName || account.displayName,
        teamId: account.teamSlug ?? "",
      }
    : { ...base, kind: "personal", name: account.displayName || account.email };
}

import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { wgwFetch } from "@/lib/api/wgw/http";
import type { JmapEmailMeta, JmapMailboxRecord } from "@/lib/api/wgw/mail-jmap-mapping";
import { MAIL_IETF_CAPABILITY } from "@/lib/api/wgw/mail-session-accounts";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import { CORE_CAPABILITY } from "@/lib/jmap-client/core/types";
import type { MailAddress } from "@/lib/models/mail-types";
import {
  backgroundSyncPacer,
  isRateLimitedError,
  retryAfterMsFromError,
} from "@/lib/offline/core/background-sync-pacer";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { patchedEmail } from "@/lib/api/wgw/mail-jmap-writes";
import {
  onSuccessMove,
  type MailOutboxPayload,
  type PendingMailWrite,
} from "@/lib/offline/mail/mail-outbox";

export {
  MAIL_ACCOUNT_CAPABILITY,
  MAIL_IETF_CAPABILITY,
  sessionAccounts,
} from "@/lib/api/wgw/mail-session-accounts";
export const SUBMISSION_CAPABILITY = "urn:ietf:params:jmap:submission";
export const MAIL_USING = [CORE_CAPABILITY, MAIL_IETF_CAPABILITY, SUBMISSION_CAPABILITY];

export function mailboxOrder(a: JmapMailboxRecord, b: JmapMailboxRecord): number {
  const rank = (mailbox: JmapMailboxRecord) =>
    mailbox.role === "inbox" ? 0 : mailbox.role ? 1 : 2;
  return (
    rank(a) - rank(b) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
  );
}

/** Whether a failed connect means "no network" rather than "signed out" or a broken server. */
export function looksOffline(error: unknown): boolean {
  if (!readBrowserOnline()) return true;
  if (error instanceof JmapRequestError) return error.status === undefined;
  return error instanceof TypeError;
}

type Addresses = JmapEmailMeta["to"];

/**
 * A send waiting in the outbox as the list shows it after a reload: in Sent (or Drafts), in the
 * conversation it answers. Its id never reaches the server.
 */
export function queuedEmail(
  rowId: string,
  createdAt: number,
  payload: Extract<MailOutboxPayload, { kind: "send" }>,
): JmapEmailMeta | null {
  const holding = payload.sent ?? payload.drafts;
  if (!holding) return null;
  const create = payload.create as {
    messageId?: string[];
    inReplyTo?: string[];
    references?: string[];
    from?: Addresses;
    to?: Addresses;
    cc?: Addresses;
    bcc?: Addresses;
  };
  const id = `queued-${rowId}`;
  return {
    id,
    blobId: "",
    threadId: payload.threadId ?? id,
    mailboxIds: { [holding]: true },
    keywords: { $seen: true },
    size: 0,
    receivedAt: new Date(createdAt).toISOString(),
    messageId: create.messageId ?? null,
    inReplyTo: create.inReplyTo ?? null,
    references: create.references ?? null,
    from: create.from ?? null,
    to: create.to ?? null,
    cc: create.cc ?? null,
    bcc: create.bcc ?? null,
    subject: payload.subject,
    hasAttachment: payload.input.attachments.length > 0,
    preview: payload.input.text.slice(0, 256),
    sendAt: (payload.create as { sendAt?: string }).sendAt ?? null,
  };
}

/** The people mail was from or to, for recipient suggestions (at most 500). */
export function addMailContacts(
  contacts: Map<string, MailAddress>,
  emails: Iterable<JmapEmailMeta>,
): void {
  for (const email of emails) {
    for (const person of [...(email.from ?? []), ...(email.to ?? []), ...(email.cc ?? [])]) {
      const key = person.email.toLowerCase();
      if (contacts.has(key) || contacts.size >= 500) continue;
      contacts.set(
        key,
        person.name ? { name: person.name, email: person.email } : { email: person.email },
      );
    }
  }
}

/** One background request, paced browser-wide; a 429 slows every app down. */
export async function paced<T>(priority: "first" | "bulk", task: () => Promise<T>): Promise<T> {
  const pacer = backgroundSyncPacer();
  await pacer.acquire(undefined, priority);
  try {
    const out = await task();
    pacer.reportSuccess();
    return out;
  } catch (error) {
    if (isRateLimitedError(error)) pacer.reportRateLimited(retryAfterMsFromError(error));
    throw error;
  }
}

/** A queued write laid over what the server last said (memory only; the mirror keeps that). */
export function layOver(emails: Map<string, JmapEmailMeta>, write: PendingMailWrite) {
  const { payload } = write;
  if (payload.kind === "update") {
    for (const [emailId, changes] of Object.entries(payload.update)) {
      const email = emails.get(emailId);
      if (email) emails.set(emailId, patchedEmail(email, changes));
    }
  } else if (payload.kind === "destroy") {
    for (const id of payload.ids) emails.delete(id);
  } else if (payload.kind === "send") {
    const email = queuedEmail(write.id, write.createdAt, payload);
    if (email) emails.set(email.id, email);
  } else {
    // Stored in Drafts, submission still to do: shown where it goes.
    const email = emails.get(payload.emailId);
    if (email) emails.set(email.id, patchedEmail(email, onSuccessMove(payload)));
  }
}

/** The JMAP client of the mail page: the session and calls go through the API's fetch. */
export const mailJmapClient = () =>
  new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });

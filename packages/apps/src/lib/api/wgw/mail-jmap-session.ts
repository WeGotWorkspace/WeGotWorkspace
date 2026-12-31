import {
  textParagraphs,
  uiMessageId,
  type JmapEmailMeta,
  type JmapMailboxRecord,
  type MailBodyView,
} from "@/lib/api/wgw/mail-jmap-mapping";
import { toApiRelativePath } from "@/lib/api/wgw/wgw-jmap-client";
import { wgwFetch } from "@/lib/api/wgw/http";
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
  createdMessageId,
  onSuccessMove,
  type MailDraftPayload,
  type MailSendPayload,
  type PendingMailWrite,
} from "@/lib/offline/mail/mail-outbox";
import type { MailWindows } from "@/lib/offline/core/storage-policy";
import {
  prefetchMailBodies,
  type MailBodyBatch,
  type MailJmapCall,
} from "@/lib/offline/mail/mail-sync";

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
 * conversation it answers. A draft saved without a connection shows in Drafts, as a conversation
 * of its own. Its id never reaches the server.
 */
export function queuedEmail(
  rowId: string,
  createdAt: number,
  payload: MailSendPayload | MailDraftPayload,
): JmapEmailMeta | null {
  const draft = payload.kind === "draft";
  const holding = draft ? payload.drafts : (payload.sent ?? payload.drafts);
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
    threadId: (!draft && payload.threadId) || id,
    mailboxIds: { [holding]: true },
    keywords: draft ? { $seen: true, $draft: true } : { $seen: true },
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

/**
 * The body of a queued draft, so the composer opens it again with what was written; also of a
 * queued send, so a reply that waits in the conversation shows its text, not placeholder lines.
 */
export function queuedDraftBody(write: PendingMailWrite): [string, MailBodyView] | null {
  const { payload } = write;
  if (payload.kind !== "draft" && payload.kind !== "send") return null;
  if (payload.kind === "draft" && payload.discard) return null;
  const { input } = payload;
  const view = {
    body: textParagraphs(input.text),
    html: input.html,
    attachments: input.attachments,
  };
  return [uiMessageId(payload.accountId, `queued-${write.id}`), view];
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

/**
 * Background work paced browser-wide, one slot per request it sends (`requests`); a 429 slows
 * every app down.
 */
export async function paced<T>(
  priority: "first" | "bulk",
  task: () => Promise<T>,
  requests = 1,
): Promise<T> {
  const pacer = backgroundSyncPacer();
  for (let slot = 0; slot < requests; slot += 1) await pacer.acquire(undefined, priority);
  try {
    const out = await task();
    pacer.reportSuccess();
    return out;
  } catch (error) {
    if (isRateLimitedError(error)) pacer.reportRateLimited(retryAfterMsFromError(error));
    throw error;
  }
}

/**
 * Pacing for a run of background pages whose request count varies: each page first takes one
 * pacer slot per request the page before it sent. One slot per page sent three times the
 * budget (#3263: 80 requests a minute from one idle Mail tab).
 */
export function pacedByRequests(call: MailJmapCall, priority: "first" | "bulk") {
  let sent = 1;
  return <T>(task: (counted: MailJmapCall) => Promise<T>): Promise<T> => {
    const owed = sent;
    sent = 0;
    const counted: MailJmapCall = (calls) => {
      sent += 1;
      return call(calls);
    };
    return paced(priority, () => task(counted), owed);
  };
}

/** Bodies inside the full window, one paced batch at a time, each below the one before. */
export async function prefetchAllMailBodies(
  username: string,
  accountId: string,
  call: MailJmapCall,
  windows: MailWindows,
): Promise<void> {
  for (let before: string | null = null; ;) {
    const from: string | null = before;
    const batch: MailBodyBatch = await paced("bulk", () =>
      prefetchMailBodies(username, accountId, call, windows, from),
    );
    if (batch.fetched === 0) return;
    before = batch.next;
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
  } else if (payload.kind === "send" || payload.kind === "draft") {
    // The stored draft a queued save replaces is not shown beside it.
    // A queued send hides the draft it was written from the same way.
    if (payload.kind === "send" && payload.replaces) emails.delete(payload.replaces);
    if (payload.kind === "draft" && !payload.discard && payload.replaces) {
      emails.delete(payload.replaces);
    }
    // A create stored whose answer was lost: its Email, or an earlier copy, is not shown either,
    // also when the row was discarded or sent meanwhile and only its flush destroys the copy.
    if (payload.kind === "draft") {
      const hidden = new Set(payload.stale ?? []);
      const own = payload.create ? createdMessageId(payload.create) : undefined;
      if (own) hidden.add(own);
      for (const [id, email] of emails) {
        if (email.messageId?.some((messageId) => hidden.has(messageId))) emails.delete(id);
      }
      if (payload.discard) return;
    }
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

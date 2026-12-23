import { ConnectivitySyncRunnerRegistry } from "@/lib/offline/core/connectivity-sync-runner";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import {
  runOutboxFlush,
  parseOutboxPayload,
  type OutboxFlushCounts,
} from "@/lib/offline/core/outbox-flush";
import {
  enqueueOutboxMutation,
  listOutboxMutationsForDomain,
  putOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

/**
 * The Mail outbox (#401 chunk H). Flag changes, moves, deletes and sends are outbox rows, sent in
 * the order they were made when the connection allows. A send that reached Drafts but not the
 * recipients is retried as a submission of that draft, so it is never stored twice; a Team
 * mailbox whose password changed meanwhile sends with the new one, because the server reads
 * the secret at send time.
 */

export type MailUpdatePayload = {
  kind: "update";
  accountId: string;
  update: Record<string, Record<string, unknown>>;
};
export type MailDestroyPayload = { kind: "destroy"; accountId: string; ids: string[] };
type SendTarget = {
  accountId: string;
  drafts: string | null;
  sent: string | null;
  subject: string;
};
export type MailSendPayload = SendTarget & {
  kind: "send";
  create: Record<string, unknown>;
  /** A draft saved for this message before: removed in the same request. */
  replaces: string | null;
};
export type MailSubmitPayload = SendTarget & {
  kind: "submit";
  emailId: string;
  /** A draft saved for this message before: removed once the new draft is stored. */
  replaces?: string | null;
};
export type MailOutboxPayload =
  MailUpdatePayload | MailDestroyPayload | MailSendPayload | MailSubmitPayload;

/** What the user should hear about a queued change that did not go through. */
export type MailOutboxNotice =
  | {
      kind: "notSent";
      accountId: string;
      subject: string;
      savedAsDraft: boolean;
      reason: string;
      /** The outbox row of the send, so the screen that queued it can tell it apart. */
      rowId: string;
    }
  | { kind: "notApplied"; accountId: string; count: number; reason: string };

const NOTICES_KEY = "mail:notices";
const MAX_NOTICES = 50;

/** Submission errors that sending again will not fix: the message waits in Drafts. */
const PERMANENT_SEND_ERRORS = new Set([
  "invalidRecipients",
  "noRecipients",
  "tooManyRecipients",
  "invalidEmail",
  "invalidProperties",
  "tooLarge",
]);

/** A passing failure (offline, a server or SMTP hiccup, a password being changed): try later. */
export class MailOutboxRetry extends Error {
  readonly status = 503;
}

type SetResult = {
  created?: Record<string, { id: string }> | null;
  notCreated?: Record<string, { type: string; description?: string }> | null;
  notUpdated?: Record<string, { type: string; description?: string }> | null;
  notDestroyed?: Record<string, { type: string; description?: string }> | null;
};

function result(responses: Map<string, [string, unknown]>, id: string): SetResult {
  const entry = responses.get(id);
  if (!entry) throw new MailOutboxRetry(`No response for ${id}`);
  if (entry[0] === "error") {
    const type = (entry[1] as { type?: string }).type ?? "serverFail";
    throw new MailOutboxRetry(type);
  }
  return entry[1] as SetResult;
}

/** Queue one write; answers its row id. */
export async function queueMailWrite(
  username: string,
  payload: MailOutboxPayload,
): Promise<string> {
  const id = crypto.randomUUID();
  await enqueueOutboxMutation(username, {
    id,
    domain: MAIL_DOMAIN,
    op: payload.kind,
    payload: JSON.stringify(payload),
  });
  return id;
}

/** Queued writes of the mailbox, oldest first (to lay over freshly synced rows). */
export async function pendingMailWrites(username: string): Promise<MailOutboxPayload[]> {
  const rows = await listOutboxMutationsForDomain(username, MAIL_DOMAIN);
  return rows.flatMap((row) => parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN) ?? []);
}

/** Messages written and sent on this device that have not left it yet. */
export async function countQueuedMailSends(username: string): Promise<number> {
  return (await pendingMailWrites(username)).filter(
    (payload) => payload.kind === "send" || payload.kind === "submit",
  ).length;
}

export async function readMailOutboxNotices(username: string): Promise<MailOutboxNotice[]> {
  const raw = await readMeta(username, NOTICES_KEY, MAIL_DOMAIN);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as MailOutboxNotice[];
  } catch {
    return [];
  }
}

export async function clearMailOutboxNotices(username: string): Promise<void> {
  await writeMeta(username, NOTICES_KEY, "[]", MAIL_DOMAIN);
}

/** Forget the notice of one send (the screen that waited for it has shown it). */
export async function removeMailSendNotice(username: string, rowId: string): Promise<void> {
  const rest = (await readMailOutboxNotices(username)).filter(
    (notice) => !(notice.kind === "notSent" && notice.rowId === rowId),
  );
  await writeMeta(username, NOTICES_KEY, JSON.stringify(rest), MAIL_DOMAIN);
}

/** Take the notices, except those of sends a screen still waits for; they are not kept. */
export async function takeMailOutboxNotices(
  username: string,
  except: ReadonlySet<string>,
): Promise<MailOutboxNotice[]> {
  const all = await readMailOutboxNotices(username);
  const held = (notice: MailOutboxNotice) => notice.kind === "notSent" && except.has(notice.rowId);
  const taken = all.filter((notice) => !held(notice));
  if (taken.length > 0) {
    await writeMeta(username, NOTICES_KEY, JSON.stringify(all.filter(held)), MAIL_DOMAIN);
  }
  return taken;
}

async function addNotice(username: string, notice: MailOutboxNotice): Promise<void> {
  const list = [...(await readMailOutboxNotices(username)), notice].slice(-MAX_NOTICES);
  await writeMeta(username, NOTICES_KEY, JSON.stringify(list), MAIL_DOMAIN);
}

function onSuccessMove(target: SendTarget): Record<string, unknown> {
  return target.sent && target.drafts
    ? {
        [`mailboxIds/${target.drafts}`]: null,
        [`mailboxIds/${target.sent}`]: true,
        "keywords/$draft": null,
      }
    : { "keywords/$draft": null };
}

/** The identity every mail account has (`Identity/get`). */
const IDENTITY_ID = "i1";

/** The row stands for the submission of the stored draft from now on, not for the whole send. */
async function keepAsSubmit(
  username: string,
  rowId: string,
  createdAt: number,
  target: SendTarget,
  emailId: string,
  replaces: string | null,
): Promise<void> {
  const payload: MailSubmitPayload = {
    accountId: target.accountId,
    drafts: target.drafts,
    sent: target.sent,
    subject: target.subject,
    kind: "submit",
    emailId,
    replaces,
  };
  await putOutboxMutation(username, {
    id: rowId,
    domain: MAIL_DOMAIN,
    op: "submit",
    payload: JSON.stringify(payload),
    createdAt,
    retries: 0,
  });
}

/** Whether a message that was submitted before is still a draft in Drafts. */
async function stillADraft(
  call: MailJmapCall,
  target: SendTarget,
  emailId: string,
): Promise<boolean> {
  const responses = await call([
    [
      "Email/get",
      { accountId: target.accountId, ids: [emailId], properties: HELD_PROPERTIES },
      "h",
    ],
  ]);
  const list = (result(responses, "h") as unknown as { list?: HeldEmail[] }).list ?? [];
  const email = list[0];
  if (!email) return false;
  return isWaiting(email, target);
}

type HeldEmail = {
  id: string;
  messageId?: string[] | null;
  keywords?: Record<string, boolean> | null;
  mailboxIds?: Record<string, boolean> | null;
};
const HELD_PROPERTIES = ["id", "messageId", "keywords", "mailboxIds"];

/** A stored message that has not been sent: still a draft and not in Sent. */
function isWaiting(email: HeldEmail, target: SendTarget): boolean {
  if (target.sent && email.mailboxIds?.[target.sent]) return false;
  return Boolean(email.keywords?.$draft);
}

async function submit(
  username: string,
  call: MailJmapCall,
  target: SendTarget,
  emailId: string,
  rowId: string,
  createdAt: number,
  replaces: string | null,
  triedBefore: boolean,
): Promise<void> {
  // The answer to an earlier try may have been lost after the server sent it: never send twice.
  if (triedBefore && !(await stillADraft(call, target, emailId))) return;
  const responses = await call([
    ...(replaces
      ? [["Email/set", { accountId: target.accountId, destroy: [replaces] }, "d"] as JmapInvocation]
      : []),
    [
      "EmailSubmission/set",
      {
        accountId: target.accountId,
        create: { s: { identityId: IDENTITY_ID, emailId } },
        onSuccessUpdateEmail: { "#s": onSuccessMove(target) },
      },
      "u",
    ],
  ]);
  await settleSubmission(
    username,
    result(responses, "u"),
    target,
    emailId,
    rowId,
    createdAt,
    replaces,
  );
}

async function settleSubmission(
  username: string,
  submitted: SetResult,
  target: SendTarget,
  emailId: string,
  rowId: string,
  createdAt: number,
  replaces: string | null,
): Promise<void> {
  const failed = submitted.notCreated?.s;
  if (!failed) return;
  if (PERMANENT_SEND_ERRORS.has(failed.type)) {
    // The draft is gone when the server cannot find it; otherwise it waits in Drafts.
    const savedAsDraft = !(
      failed.type === "invalidProperties" && /emailId/.test(failed.description ?? "")
    );
    await addNotice(username, {
      kind: "notSent",
      accountId: target.accountId,
      subject: target.subject,
      savedAsDraft,
      reason: failed.type,
      rowId,
    });
    return;
  }
  // Retry the submission of the stored draft, not the whole message.
  await keepAsSubmit(username, rowId, createdAt, target, emailId, replaces);
  throw new MailOutboxRetry(failed.type);
}

/**
 * A send whose first try may have reached the server (the answer was lost): the message is found
 * again by the Message-ID the composer put on it, in Drafts or Sent. Answers its id and whether
 * it is still waiting to be sent, or null when it was never stored.
 */
async function findStored(
  call: MailJmapCall,
  payload: MailSendPayload,
  createdAt: number,
): Promise<{ id: string; waiting: boolean } | null> {
  const messageId = (payload.create.messageId as string[] | undefined)?.[0];
  if (!messageId) return null;
  const boxes = [payload.drafts, payload.sent].filter((id): id is string => id !== null);
  const after = new Date(createdAt - 60_000).toISOString();
  const calls: JmapInvocation[] = boxes.flatMap((box, index): JmapInvocation[] => [
    [
      "Email/query",
      {
        accountId: payload.accountId,
        filter: { inMailbox: box, after },
        sort: [{ property: "receivedAt", isAscending: false }],
        limit: 50,
      },
      `q${index}`,
    ],
    [
      "Email/get",
      {
        accountId: payload.accountId,
        "#ids": { resultOf: `q${index}`, name: "Email/query", path: "/ids" },
        properties: HELD_PROPERTIES,
      },
      `g${index}`,
    ],
  ]);
  const responses = await call(calls);
  for (let index = 0; index < boxes.length; index += 1) {
    const list = (result(responses, `g${index}`) as unknown as { list?: HeldEmail[] }).list ?? [];
    const found = list.find((email) => email.messageId?.includes(messageId));
    if (found) return { id: found.id, waiting: isWaiting(found, payload) };
  }
  return null;
}

async function sendPayload(
  username: string,
  call: MailJmapCall,
  payload: MailOutboxPayload,
  row: { id: string; createdAt: number; retries: number },
): Promise<void> {
  const { accountId } = payload;
  const rowId = row.id;
  const createdAt = row.createdAt;
  if (payload.kind === "update" || payload.kind === "destroy") {
    const args = payload.kind === "update" ? { update: payload.update } : { destroy: payload.ids };
    const set = result(await call([["Email/set", { accountId, ...args }, "s"]]), "s");
    const refused = Object.values({ ...set.notUpdated, ...set.notDestroyed });
    // Gone or moved by someone else: nothing to apply, the next sync shows where it is now.
    const others = refused.filter((error) => error.type !== "notFound");
    if (others.length > 0) {
      await addNotice(username, {
        kind: "notApplied",
        accountId,
        count: others.length,
        reason: others[0].type,
      });
    }
    return;
  }
  if (payload.kind === "submit") {
    await submit(
      username,
      call,
      payload,
      payload.emailId,
      rowId,
      createdAt,
      payload.replaces ?? null,
      row.retries > 0,
    );
    return;
  }
  const holding = payload.drafts ?? payload.sent;
  if (!holding) {
    await addNotice(username, {
      kind: "notSent",
      accountId,
      subject: payload.subject,
      savedAsDraft: false,
      reason: "notFound",
      rowId,
    });
    return;
  }
  let emailId: string | null = null;
  if (row.retries > 0) {
    const stored = await findStored(call, payload, createdAt);
    if (stored && !stored.waiting) return; // It went out before the answer was lost.
    emailId = stored?.id ?? null;
  }
  if (!emailId) {
    // Create first, alone: a refused create must not take the saved draft down with it.
    const created = result(
      await call([["Email/set", { accountId, create: { m: payload.create } }, "e"]]),
      "e",
    );
    emailId = created.created?.m?.id ?? null;
    if (!emailId) {
      const failed = created.notCreated?.m;
      if (failed && PERMANENT_SEND_ERRORS.has(failed.type)) {
        await addNotice(username, {
          kind: "notSent",
          accountId,
          subject: payload.subject,
          // The draft saved before stays where it was.
          savedAsDraft: payload.replaces !== null,
          reason: failed.type,
          rowId,
        });
        return;
      }
      throw new MailOutboxRetry(failed?.type ?? "serverFail");
    }
  }
  // From here on the row is the submission of that draft; a retry never creates it again.
  await keepAsSubmit(username, rowId, createdAt, payload, emailId, payload.replaces);
  await submit(username, call, payload, emailId, rowId, createdAt, payload.replaces, false);
}

const registry = new ConnectivitySyncRunnerRegistry<OutboxFlushCounts>(MAIL_DOMAIN);
const callers = new Map<string, MailJmapCall>();

/**
 * Send what is queued, oldest first, under the cross-tab outbox lock. A row that fails for a
 * passing reason stays and is tried again (the runner's retry ladder, the next connection or
 * the next doorbell); one the server refuses for good leaves a notice.
 */
export function flushMailOutbox(
  username: string,
  call: MailJmapCall,
): Promise<OutboxFlushCounts | undefined> {
  callers.set(username, call);
  const runner = registry.getOrCreate(username, () =>
    runOutboxFlush<MailOutboxPayload>(username, {
      domain: MAIL_DOMAIN,
      parse: (row) => parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN),
      send: (payload, row) => sendPayload(username, callers.get(username) ?? call, payload, row),
    }),
  );
  return runner.flush();
}

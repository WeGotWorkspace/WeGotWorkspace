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
export type MailSubmitPayload = SendTarget & { kind: "submit"; emailId: string };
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

async function submit(
  username: string,
  call: MailJmapCall,
  target: SendTarget,
  emailId: string,
  rowId: string,
  createdAt: number,
): Promise<void> {
  const responses = await call([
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
  await settleSubmission(username, result(responses, "u"), target, emailId, rowId, createdAt);
}

async function settleSubmission(
  username: string,
  submitted: SetResult,
  target: SendTarget,
  emailId: string,
  rowId: string,
  createdAt: number,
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
  const payload: MailSubmitPayload = { ...target, kind: "submit", emailId };
  await putOutboxMutation(username, {
    id: rowId,
    domain: MAIL_DOMAIN,
    op: "submit",
    payload: JSON.stringify(payload),
    createdAt,
    retries: 0,
  });
  throw new MailOutboxRetry(failed.type);
}

async function sendPayload(
  username: string,
  call: MailJmapCall,
  payload: MailOutboxPayload,
  rowId: string,
  createdAt: number,
): Promise<void> {
  const { accountId } = payload;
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
    await submit(username, call, payload, payload.emailId, rowId, createdAt);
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
  const responses = await call([
    [
      "Email/set",
      {
        accountId,
        create: { m: payload.create },
        ...(payload.replaces ? { destroy: [payload.replaces] } : {}),
      },
      "e",
    ],
    [
      "EmailSubmission/set",
      {
        accountId,
        create: { s: { identityId: IDENTITY_ID, emailId: "#m" } },
        onSuccessUpdateEmail: { "#s": onSuccessMove(payload) },
      },
      "u",
    ],
  ]);
  const created = result(responses, "e");
  const emailId = created.created?.m?.id;
  if (!emailId) {
    const failed = created.notCreated?.m;
    if (failed && PERMANENT_SEND_ERRORS.has(failed.type)) {
      await addNotice(username, {
        kind: "notSent",
        accountId,
        subject: payload.subject,
        savedAsDraft: false,
        reason: failed.type,
        rowId,
      });
      return;
    }
    throw new MailOutboxRetry(failed?.type ?? "serverFail");
  }
  const submitted = responses.get("u");
  const target: SendTarget = payload;
  if (!submitted || submitted[0] === "error") {
    // The message is in Drafts; only its submission is still to do.
    await settleSubmission(
      username,
      { notCreated: { s: { type: "serverFail" } } },
      target,
      emailId,
      rowId,
      createdAt,
    );
    return;
  }
  await settleSubmission(username, submitted[1] as SetResult, target, emailId, rowId, createdAt);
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
      send: (payload, row) =>
        sendPayload(username, callers.get(username) ?? call, payload, row.id, row.createdAt),
    }),
  );
  return runner.flush();
}

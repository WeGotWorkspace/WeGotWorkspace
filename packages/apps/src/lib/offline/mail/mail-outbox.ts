import { ConnectivitySyncRunnerRegistry } from "@/lib/offline/core/connectivity-sync-runner";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import {
  runOutboxFlush,
  parseOutboxPayload,
  type OutboxFlushCounts,
} from "@/lib/offline/core/outbox-flush";
import {
  enqueueOutboxMutation,
  getOutboxMutation,
  listOutboxMutationsForDomain,
  putOutboxMutation,
  updateOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import type { MailHeldSend, MailSendInput } from "@/lib/models/mail-types";
import { MailError } from "@/lib/offline/mail/mail-error";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

/**
 * The Mail outbox (#401 chunk H). Flag changes, moves, deletes and sends are outbox rows, sent in
 * the order they were made when the connection allows.
 *
 * A send goes in two steps, so a replay never reaches the recipients twice: the message is
 * stored in Drafts under a Message-ID this device chose (a create replayed with it answers the
 * message stored the first time), the row then becomes a submission of that draft, and a
 * submission tried before first checks whether the draft already left. A send later (`sendAt` in
 * the create) stops after the first step: the server sends the draft at that time. A draft saved earlier for
 * the same message is removed only once the message is sent. A Team mailbox whose password
 * changed meanwhile sends with the new one, because the server reads the secret at send time.
 *
 * A send is written to the outbox once its message is built (noted in localStorage at Send until
 * then, see `mail-pending-sends`), held (`holdUntil`) while Undo is offered: Undo removes the row,
 * the page releases it when Undo ends. A page closed before that leaves the row, and the next
 * flush after the hold (in any tab, or the next load) sends it.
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
  /** A draft saved for this message before: removed once the message is sent. */
  replaces: string | null;
  /** The conversation (JMAP thread id) a reply belongs to, to show it there while it waits. */
  threadId: string | null;
  /** What was written, to open it again if the server refuses it for good. */
  input: MailSendInput;
  /** While Undo is offered: no flush sends it before this time (ms), unless the page releases it. */
  holdUntil?: number;
  /** Stored from a Send note (`mail-pending-sends`): checked before it submits, as a replay. */
  noteId?: string;
};
export type MailSendPayload = SendTarget & { kind: "send"; create: Record<string, unknown> };
export type MailSubmitPayload = SendTarget & { kind: "submit"; emailId: string };
export type MailOutboxPayload =
  MailUpdatePayload | MailDestroyPayload | MailSendPayload | MailSubmitPayload;

/** A queued write as the list lays it over what the server last said. */
export type PendingMailWrite = { id: string; createdAt: number; payload: MailOutboxPayload };

/** What the user should hear about a queued change that did not go through. */
export type MailOutboxNotice =
  | {
      kind: "notSent";
      accountId: string;
      subject: string;
      /** The message waits in Drafts; when false, `input` holds what was written. */
      savedAsDraft: boolean;
      input: MailSendInput | null;
      reason: string;
      /** The outbox row of the send, so the screen that queued it can tell it apart. */
      rowId: string;
    }
  | { kind: "notApplied"; accountId: string; count: number; reason: string };

const NOTICES_KEY = "mail:notices";
const MAX_NOTICES = 50;

/** Refusals that sending again will not fix. */
const PERMANENT_SEND_ERRORS = new Set([
  "invalidRecipients",
  "noRecipients",
  "tooManyRecipients",
  "invalidEmail",
  "invalidProperties",
  "tooLarge",
]);

type SetError = { type: string; description?: string };
type SetResult = {
  created?: Record<string, { id: string }> | null;
  notCreated?: Record<string, SetError> | null;
  notUpdated?: Record<string, SetError> | null;
  notDestroyed?: Record<string, SetError> | null;
};

function result<T = SetResult>(responses: Map<string, [string, unknown]>, id: string): T {
  const entry = responses.get(id);
  if (!entry) throw new MailError("serverFail", `No response for ${id}`);
  if (entry[0] === "error")
    throw new MailError((entry[1] as { type?: string }).type ?? "serverFail");
  return entry[1] as T;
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

/** Queued writes of every mailbox, oldest first. */
export async function pendingMailWrites(username: string): Promise<PendingMailWrite[]> {
  const rows = await listOutboxMutationsForDomain(username, MAIL_DOMAIN);
  return rows.flatMap((row) => {
    const payload = parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN);
    return payload ? [{ id: row.id, createdAt: row.createdAt, payload }] : [];
  });
}

/** A send still held for Undo: its hold, else null. */
function holdOf(payload: MailOutboxPayload | null): number | null {
  if (!payload || (payload.kind !== "send" && payload.kind !== "submit")) return null;
  return payload.holdUntil ?? null;
}

/** The send in this row while Undo can still take it back: `holdUntil` is set and not yet past. */
function heldSend(row: OfflineOutboxRow, now: number): MailSendPayload | null {
  const payload = parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN);
  if (!payload || payload.kind !== "send") return null;
  return payload.holdUntil !== undefined && payload.holdUntil > now ? payload : null;
}

/**
 * Undo ended: the send may go now. Answers false when the row is gone (Undo, or another tab).
 * The row is re-read and rewritten in one transaction, so a row removed meanwhile is not put back.
 */
export async function releaseMailSend(username: string, rowId: string): Promise<boolean> {
  const released = await updateOutboxMutation(username, rowId, (row) => {
    const payload = parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN);
    if (!payload || payload.kind !== "send" || payload.holdUntil === undefined) return null;
    const { holdUntil: _hold, ...rest } = payload;
    return { ...row, payload: JSON.stringify(rest) };
  });
  return released || (await getOutboxMutation(username, rowId)) !== undefined;
}

/**
 * Undo: the held send is removed, in the transaction that checks it is still held. A released
 * one, or one whose hold has passed, is on its way and is left alone.
 */
export async function cancelHeldMailSend(username: string, rowId: string): Promise<boolean> {
  const now = Date.now();
  return updateOutboxMutation(username, rowId, (row) => (heldSend(row, now) ? "remove" : null));
}

/** How long a send waits for Undo in other tabs and after a reload: past the page's Undo window. */
export const MAIL_SEND_HOLD_MS = 15_000;

/**
 * A send held for Undo: `stored` resolves with its outbox row. `release` lets it go and runs
 * `finish` (the send as without Undo); `cancel` removes it while it is still held, then runs
 * `cancelled` (the list drops the waiting message).
 */
export function heldMailSend(
  username: string,
  stored: Promise<string>,
  finish: (rowId: string) => Promise<void>,
  cancelled: () => Promise<void>,
): MailHeldSend {
  stored.catch(() => {});
  return {
    release: async () => {
      const rowId = await stored;
      if (await releaseMailSend(username, rowId)) await finish(rowId);
    },
    cancel: async () => {
      if (await cancelHeldMailSend(username, await stored)) await cancelled();
    },
  };
}

async function readNotices(username: string): Promise<MailOutboxNotice[]> {
  const raw = await readMeta(username, NOTICES_KEY, MAIL_DOMAIN);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as MailOutboxNotice[];
  } catch {
    return [];
  }
}

/** The notices not shown yet, which are then cleared (`keep` stays for a later take). */
export async function takeMailOutboxNotices(
  username: string,
  keep: (notice: MailOutboxNotice) => boolean = () => false,
): Promise<MailOutboxNotice[]> {
  const all = await readNotices(username);
  if (all.length === 0) return [];
  const kept = all.filter(keep);
  await writeMeta(username, NOTICES_KEY, JSON.stringify(kept), MAIL_DOMAIN);
  return all.filter((notice) => !keep(notice));
}

async function addNotice(username: string, notice: MailOutboxNotice): Promise<void> {
  const list = [...(await readNotices(username)), notice].slice(-MAX_NOTICES);
  await writeMeta(username, NOTICES_KEY, JSON.stringify(list), MAIL_DOMAIN);
}

/** A send that could not be stored for good (from a Send note): the user gets the message back. */
export async function addUnstoredMailSendNotice(
  username: string,
  input: MailSendInput,
  rowId: string,
  reason: string,
): Promise<void> {
  await addNotice(
    username,
    notSent(
      { accountId: input.accountId, subject: input.subject, input } as SendTarget,
      rowId,
      reason,
      false,
    ),
  );
}

function notSent(target: SendTarget, rowId: string, reason: string, savedAsDraft: boolean) {
  return {
    kind: "notSent" as const,
    accountId: target.accountId,
    subject: target.subject,
    savedAsDraft,
    input: savedAsDraft ? null : target.input,
    reason,
    rowId,
  };
}

/** Drafts → Sent once a message is sent; the list shows a queued submission that way too. */
export function onSuccessMove(
  target: Pick<SendTarget, "drafts" | "sent">,
): Record<string, unknown> {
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

/** The draft saved before for a message that is now sent. Gone already is fine. */
async function dropReplaced(call: MailJmapCall, target: SendTarget): Promise<void> {
  if (!target.replaces) return;
  const set = result(
    await call([["Email/set", { accountId: target.accountId, destroy: [target.replaces] }, "r"]]),
    "r",
  );
  // Still there (not just gone already): the send is not done, so it is tried again.
  const failed = Object.values(set.notDestroyed ?? {}).find((error) => error.type !== "notFound");
  if (failed) throw new MailError(failed.type);
}

/**
 * Submit a stored draft. When an earlier try may have gone through (`verify`), the draft is
 * looked at first: one that left Drafts was sent already.
 */
async function submitStored(
  username: string,
  call: MailJmapCall,
  payload: MailSubmitPayload,
  rowId: string,
  verify: boolean,
): Promise<void> {
  const { accountId, emailId } = payload;
  if (verify) {
    const got = result<{ list: { keywords?: Record<string, boolean> }[] }>(
      await call([
        ["Email/get", { accountId, ids: [emailId], properties: ["keywords", "mailboxIds"] }, "g"],
      ]),
      "g",
    );
    const stored = got.list[0];
    if (!stored) {
      await addNotice(username, notSent(payload, rowId, "notFound", false));
      return;
    }
    if (!stored.keywords?.$draft) {
      await dropReplaced(call, payload);
      return;
    }
  }
  const responses = await call([
    [
      "EmailSubmission/set",
      {
        accountId,
        create: { s: { identityId: IDENTITY_ID, emailId } },
        onSuccessUpdateEmail: { "#s": onSuccessMove(payload) },
      },
      "u",
    ],
  ]);
  const failed = result(responses, "u").notCreated?.s;
  if (!failed) {
    // Sent; the server files it in Sent later when the move failed, and the user hears of it.
    const moved = responses.get("u:Email/set")?.[1] as SetResult | undefined;
    const reason = moved?.notUpdated?.[emailId]?.type;
    if (reason && reason !== "notFound") {
      await addNotice(username, { kind: "notApplied", accountId, count: 1, reason });
    }
    await dropReplaced(call, payload);
    return;
  }
  if (!PERMANENT_SEND_ERRORS.has(failed.type)) throw new MailError(failed.type);
  // The draft is gone when the server cannot find it; otherwise it waits in Drafts.
  const gone = failed.type === "invalidProperties" && /emailId/.test(failed.description ?? "");
  await addNotice(username, notSent(payload, rowId, failed.type, !gone));
}

async function sendPayload(
  username: string,
  call: MailJmapCall,
  payload: MailOutboxPayload,
  row: OfflineOutboxRow,
): Promise<void> {
  const { accountId } = payload;
  if (payload.kind === "update" || payload.kind === "destroy") {
    const args = payload.kind === "update" ? { update: payload.update } : { destroy: payload.ids };
    const set = result(await call([["Email/set", { accountId, ...args }, "s"]]), "s");
    // Gone or moved by someone else (`notFound`): the sync after the flush shows where it is.
    const others = Object.values({ ...set.notUpdated, ...set.notDestroyed }).filter(
      (error) => error.type !== "notFound",
    );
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
    await submitStored(username, call, payload, row.id, verifies(payload, row));
    return;
  }
  if (!(payload.drafts ?? payload.sent)) {
    await addNotice(username, notSent(payload, row.id, "notFound", false));
    return;
  }
  const set = result(
    await call([["Email/set", { accountId, create: { m: payload.create } }, "e"]]),
    "e",
  );
  const emailId = set.created?.m?.id;
  if (!emailId) {
    const failed = set.notCreated?.m;
    if (!failed || !PERMANENT_SEND_ERRORS.has(failed.type)) {
      throw new MailError(failed?.type ?? "serverFail");
    }
    // Nothing new was stored; a draft saved before is still there.
    await addNotice(username, notSent(payload, row.id, failed.type, payload.replaces !== null));
    return;
  }
  if (typeof payload.create.sendAt === "string") {
    // Sent later: the server sends it at that time; the draft saved before is replaced.
    try {
      await dropReplaced(call, payload);
    } catch (error) {
      // Take the new copy back, so a retry does not leave two scheduled sends.
      await call([["Email/set", { accountId, destroy: [emailId] }, "u"]]);
      throw error;
    }
    return;
  }
  // Stored: from here on only the submission is left, so a replay never stores it again.
  const { create: _create, holdUntil: _hold, ...target } = payload;
  const next: MailSubmitPayload = { ...target, kind: "submit", emailId };
  await putOutboxMutation(username, { ...row, op: "submit", payload: JSON.stringify(next) });
  // A send tried before may have been stored and sent already: the create answered that message.
  await submitStored(username, call, next, row.id, verifies(next, row));
}

/**
 * A try before may have sent it, or another row from the same Send note did. A send is stored with
 * `$draft` wherever it is held (Drafts, or Sent without a Drafts folder) and the submission clears
 * it, so a missing `$draft` means sent.
 */
const verifies = (payload: MailSubmitPayload, row: OfflineOutboxRow) =>
  row.retries > 0 || payload.noteId !== undefined;

const registry = new ConnectivitySyncRunnerRegistry<OutboxFlushCounts>(MAIL_DOMAIN);
const callers = new Map<string, MailJmapCall>();
/** One wake-up per user for the earliest held send a flush passed over. */
const wakeUps = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();

function wakeAt(username: string, at: number) {
  const current = wakeUps.get(username);
  if (current && current.at <= at) return;
  if (current) clearTimeout(current.timer);
  const timer = setTimeout(
    () => {
      wakeUps.delete(username);
      const call = callers.get(username);
      if (call) void flushMailOutbox(username, call);
    },
    Math.max(0, at - Date.now()) + 50,
  );
  wakeUps.set(username, { at, timer });
}

/**
 * Send what is queued, oldest first, under the cross-tab outbox lock. A row that fails for a
 * passing reason stays and is tried again (the runner's retry ladder, the next connection or
 * the next doorbell); one the server refuses for good leaves a notice.
 */
export function flushMailOutbox(
  username: string,
  call: MailJmapCall,
  /** Right after a write: a flush that runs listed its rows already, so one more follows it. */
  afterWrite = false,
): Promise<OutboxFlushCounts | undefined> {
  callers.set(username, call);
  const runner = registry.getOrCreate(username, () =>
    runOutboxFlush<MailOutboxPayload>(username, {
      domain: MAIL_DOMAIN,
      // A send held for Undo waits; the flush after its hold sends it.
      prepare: async (row) => {
        const hold = holdOf(parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN));
        if (hold === null || hold <= Date.now()) return row;
        wakeAt(username, hold);
        return null;
      },
      parse: (row) => parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN),
      send: (payload, row) => sendPayload(username, callers.get(username) ?? call, payload, row),
    }),
  );
  return afterWrite ? runner.flushAfterWrite() : runner.flush();
}

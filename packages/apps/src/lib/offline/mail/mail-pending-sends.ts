import type { MailHeldSend, MailSendInput } from "@/lib/models/mail-types";
import { holdCrossTabLock, withCrossTabLockIfFree } from "@/lib/offline/core/cross-tab-lock";
import { MailError } from "@/lib/offline/mail/mail-error";
import {
  addUnstoredMailSendNotice,
  heldMailSend,
  pendingMailWrites,
} from "@/lib/offline/mail/mail-outbox";

/**
 * The belt under a held send (`heldMailSend`). The outbox row is written after the message is
 * built, which takes a moment; a page that closes in that moment would lose the send. So at Send,
 * before any await, the compose state also goes to localStorage, which writes synchronously. The
 * row carries the entry's id (`noteId`, also its Message-ID) and the entry is dropped once the row
 * is written.
 *
 * At most one send per entry:
 * - The page that is writing the row holds a Web Lock named for the entry until it is written; a
 *   later load (this tab or another) stores a leftover only when that lock is free, so only once
 *   that page has gone, and only one tab at a time.
 * - No row is written for an entry that already has one, whether it still sends or submits.
 * - A row from an entry checks before it submits whether its message was sent already (the
 *   server answers a repeated create with the message it stored the first time), which covers a
 *   page that closed between writing its row and dropping the entry.
 * An import stores outside the draft queue and without the entry's draft id: that id belongs to
 * the closed page, and may name another draft open here.
 * An entry that can never be stored (an attachment picked in the closed page, a mailbox gone) is
 * dropped and the user is told, with what was written. A shared device (`off`) keeps nothing.
 */
export type PendingMailSend = {
  id: string;
  input: MailSendInput;
  /** The draft it replaces, as known at Send (a reload forgets it). */
  replaces: string | null;
  holdUntil: number;
};

/** Under `wgw.offline.`, so it goes with the rest of this device's offline data. */
const key = (username: string) => `wgw.offline.mail-pending-sends:${username}`;
const lockName = (id: string) => `wgw-mail-send-note:${id}`;
/** Entries this page is writing now: never imported here. */
const storing = new Set<string>();

function read(username: string): PendingMailSend[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(username)) ?? "[]");
    return Array.isArray(list) ? (list as PendingMailSend[]) : [];
  } catch {
    return [];
  }
}

function write(username: string, list: PendingMailSend[]): void {
  try {
    if (list.length > 0) localStorage.setItem(key(username), JSON.stringify(list));
    else localStorage.removeItem(key(username));
  } catch {
    // No storage (quota, private mode): the outbox row is the only copy, as without the belt.
  }
}

/** The Message-ID a send stored from this entry carries. */
export const pendingMessageId = (pending: PendingMailSend, domain: string) =>
  `${pending.id}@${domain}`;

/** Whether any send is noted for this user (cheap: one localStorage read). */
export const pendingMailSendsNoted = (username: string) => read(username).length > 0;

/** Notes a send at Send, synchronously. */
export function notePendingMailSend(
  username: string,
  entry: Omit<PendingMailSend, "id">,
): PendingMailSend {
  const pending = { ...entry, id: crypto.randomUUID() };
  write(username, [...read(username), pending]);
  return pending;
}

/**
 * The draft a send replaces: `current`, as its page finds it once an autosave still running is
 * done, kept in the note for an import; else what the note says.
 */
export function replacedDraft(
  username: string,
  pending: PendingMailSend | undefined,
  current: { emailId: string } | undefined,
): string | null | undefined {
  if (!pending || !current) return current?.emailId ?? pending?.replaces;
  pending.replaces = current.emailId;
  write(
    username,
    read(username).map((entry) => (entry.id === pending.id ? { ...pending } : entry)),
  );
  return current.emailId;
}

export function dropPendingMailSend(username: string, id: string): void {
  const list = read(username);
  if (list.some((entry) => entry.id === id)) {
    write(
      username,
      list.filter((entry) => entry.id !== id),
    );
  }
}

/**
 * A held send with its belt: noted (unless `note` is off), stored by `store`, released or
 * cancelled as `heldMailSend`. A store that fails, and Undo, drop the note at once.
 */
export function heldMailSendWithBelt(options: {
  username: string;
  note: boolean;
  input: MailSendInput;
  replaces: string | null;
  holdUntil: number;
  store: (pending: PendingMailSend | undefined) => Promise<string>;
  finish: (rowId: string) => Promise<void>;
  cancelled: () => Promise<void>;
}): MailHeldSend {
  const { username, input, replaces, holdUntil } = options;
  const pending = options.note
    ? notePendingMailSend(username, { input, replaces, holdUntil })
    : undefined;
  const release = pending ? holdCrossTabLock(lockName(pending.id)) : () => undefined;
  if (pending) storing.add(pending.id);
  const done = () => {
    if (pending) storing.delete(pending.id);
    release();
  };
  const drop = () => pending && dropPendingMailSend(username, pending.id);
  const stored = options.store(pending).then(
    (rowId) => {
      done();
      return rowId;
    },
    (error: unknown) => {
      drop();
      done();
      throw error;
    },
  );
  const held = heldMailSend(username, stored, options.finish, options.cancelled);
  return {
    release: held.release,
    cancel: () => {
      drop();
      return held.cancel();
    },
  };
}

/**
 * Failures that stay: the picked file is gone with the page that held it, or the mailbox or its
 * folders are. Anything else (no connection, a server failure) is tried again on the next flush.
 */
const LASTING = new Set([
  "invalidProperties",
  "notFound",
  "accountNotFound",
  "forbidden",
  "overQuota",
  "tooLarge",
  "invalidRecipients",
  "noRecipients",
  "tooManyRecipients",
  "invalidEmail",
]);
const passes = (error: unknown) => !(error instanceof MailError) || !LASTING.has(error.type);

const wake = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<number>>();

/**
 * Stores each leftover whose hold is over and that no live page is writing (`store` writes its
 * outbox row), unless a row from it is already there; wakes again for the ones still held. One
 * that cannot be stored now (no connection) stays; one that never can is dropped with a `notSent`
 * notice that holds what was written, so the composer can open it again.
 * Runs one at a time per user in this tab.
 */
export function importPendingMailSends(
  username: string,
  store: (pending: PendingMailSend) => Promise<unknown>,
): Promise<number> {
  const next = (running.get(username) ?? Promise.resolve(0))
    .catch(() => 0)
    .then(() => importDue(username, store, Date.now()))
    // A failed read of the outbox: the notes stay for the next call.
    .catch(() => 0);
  running.set(username, next);
  return next;
}

/** The entries that already have a row, as a send or as the submission it became. */
async function rowNotes(username: string): Promise<Set<string>> {
  const rows = await pendingMailWrites(username);
  return new Set(
    rows.flatMap((row) =>
      row.payload.kind === "send" || row.payload.kind === "submit"
        ? (row.payload.noteId ?? [])
        : [],
    ),
  );
}

async function importOne(
  username: string,
  pending: PendingMailSend,
  store: (pending: PendingMailSend) => Promise<unknown>,
): Promise<boolean> {
  // Still noted (another tab may have stored it meanwhile) and without a row of its own.
  if (!read(username).some((entry) => entry.id === pending.id)) return false;
  if ((await rowNotes(username)).has(pending.id)) {
    dropPendingMailSend(username, pending.id);
    return false;
  }
  try {
    await store(pending);
  } catch (error) {
    if (passes(error)) return false;
    dropPendingMailSend(username, pending.id);
    const reason = (error as MailError).type;
    await addUnstoredMailSendNotice(username, pending.input, `note:${pending.id}`, reason);
    return false;
  }
  dropPendingMailSend(username, pending.id);
  return true;
}

async function importDue(
  username: string,
  store: (pending: PendingMailSend) => Promise<unknown>,
  now: number,
): Promise<number> {
  const due = read(username).filter((entry) => entry.holdUntil <= now && !storing.has(entry.id));
  let stored = 0;
  for (const pending of due) {
    const done = await withCrossTabLockIfFree(lockName(pending.id), () =>
      importOne(username, pending, store),
    ).catch(() => false);
    if (done) stored += 1;
  }
  clearTimeout(wake.get(username));
  const next = Math.min(
    ...read(username)
      .map((entry) => entry.holdUntil)
      .filter((at) => at > now),
  );
  if (Number.isFinite(next)) {
    const at = next - Date.now() + 250;
    wake.set(
      username,
      setTimeout(() => void importPendingMailSends(username, store), Math.max(0, at)),
    );
  }
  return stored;
}

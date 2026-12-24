import type { MailHeldSend, MailSendInput } from "@/lib/models/mail-types";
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
 * row's Message-ID comes from the same id, and the entry is dropped once the row is written.
 *
 * A later load (this tab or another) stores a leftover once its hold is over. A page still writing
 * its own row (a slow upload) may write a second one for the same note; both carry `fromNote`, so
 * the submit checks `$draft` and the replayed message goes out once.
 * A shared device (`off`) keeps nothing, so it has no belt.
 */
export type PendingMailSend = {
  id: string;
  input: MailSendInput;
  /** The draft it replaces, as known at Send (a reload forgets it). */
  replaces: string | null;
  holdUntil: number;
};

const key = (username: string) => `wgw-mail-pending-sends:${username}`;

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

/** Failures a retry will not fix: the note is dropped and the user gets the message back. */
const PERMANENT_TYPES = new Set([
  "invalidProperties",
  "accountNotFound",
  "notFound",
  "invalidRecipients",
  "noRecipients",
  "tooManyRecipients",
  "invalidEmail",
  "tooLarge",
]);

/** The Message-ID a send stored from this entry carries. */
export const pendingMessageId = (pending: PendingMailSend, domain: string) =>
  `${pending.id}@${domain}`;

/** Notes a send at Send, synchronously. */
export function notePendingMailSend(
  username: string,
  entry: Omit<PendingMailSend, "id">,
): PendingMailSend {
  const pending = { ...entry, id: crypto.randomUUID() };
  write(username, [...read(username), pending]);
  return pending;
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
  const drop = () => pending && dropPendingMailSend(username, pending.id);
  const stored = options.store(pending).catch((error: unknown) => {
    drop();
    throw error;
  });
  const held = heldMailSend(username, stored, options.finish, options.cancelled);
  return {
    release: held.release,
    cancel: () => {
      drop();
      return held.cancel();
    },
  };
}

const wake = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<number>>();

/**
 * Stores each leftover whose hold is over (`store` writes its outbox row), unless a row with its
 * Message-ID is already there; wakes again for the ones still held. One that cannot be stored now
 * (no connection for an upload) stays for the next call. Runs one at a time per user.
 */
export function importPendingMailSends(
  username: string,
  store: (pending: PendingMailSend) => Promise<unknown>,
): Promise<number> {
  const next = (running.get(username) ?? Promise.resolve(0))
    .catch(() => 0)
    .then(() => importDue(username, store, Date.now()));
  running.set(username, next);
  return next;
}

async function importDue(
  username: string,
  store: (pending: PendingMailSend) => Promise<unknown>,
  now: number,
): Promise<number> {
  const due = read(username).filter((entry) => entry.holdUntil <= now);
  let stored = 0;
  if (due.length > 0) {
    const rows = await pendingMailWrites(username);
    const ids = new Set(
      rows.flatMap((row) =>
        row.payload.kind === "send" && Array.isArray(row.payload.create.messageId)
          ? (row.payload.create.messageId as string[])
          : [],
      ),
    );
    for (const pending of due) {
      const prefix = `${pending.id}@`;
      try {
        if (![...ids].some((id) => id.startsWith(prefix))) {
          await store(pending);
          stored += 1;
        }
        dropPendingMailSend(username, pending.id);
      } catch (error) {
        if (error instanceof MailError && PERMANENT_TYPES.has(error.type)) {
          dropPendingMailSend(username, pending.id);
          await addUnstoredMailSendNotice(username, pending.input, pending.id, error.type).catch(
            () => {},
          );
        }
        // Otherwise kept: stored on the next load or flush.
      }
    }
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

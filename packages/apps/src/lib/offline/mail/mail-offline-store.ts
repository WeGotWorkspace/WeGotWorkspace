import type {
  JmapEmailBody,
  JmapEmailMeta,
  JmapMailboxRecord,
  MailSessionAccount,
} from "@/lib/api/wgw/mail-jmap-mapping";
import type { Collection } from "dexie";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import type {
  MailFullWindow,
  MailPreviewWindow,
  MailWindows,
} from "@/lib/offline/core/storage-policy";
import {
  MAIL_DOMAIN,
  mailAccountsTable,
  mailBodiesTable,
  mailEmailsTable,
  mailMailboxesTable,
  mailRowId,
  type OfflineMailAccountRow,
} from "@/lib/offline/mail/mail-schema";

/**
 * Reads and writes of the Mail mirror (#401 chunk H). Every write goes through
 * `offlineDbForAccount(…, "mail")`, so the storage policy picks the backend: on a shared device
 * (`off`) the mirror lives in this tab's memory only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PREVIEW_DAYS: Record<MailPreviewWindow, number | null> = {
  "1y": 365,
  "2y": 730,
  "5y": 1826,
  "10y": 3652,
  all: null,
};
const FULL_DAYS: Record<MailFullWindow, number | null> = {
  "1m": 31,
  "3m": 92,
  "1y": 365,
  all: null,
};

/** The oldest `receivedAt` (ISO) each window keeps; null keeps everything. */
export function mailWindowCutoffs(
  windows: MailWindows,
  now = Date.now(),
): { previews: string | null; full: string | null } {
  const iso = (days: number | null) =>
    days === null ? null : new Date(now - days * DAY_MS).toISOString();
  const previews = iso(PREVIEW_DAYS[windows.previews]);
  const full = iso(FULL_DAYS[windows.full]);
  // Whole messages never reach further back than their previews.
  const fullCut = previews !== null && (full === null || full < previews) ? previews : full;
  return { previews, full: fullCut };
}

function mailDb(username: string): WgwOfflineDatabase {
  return offlineDbForAccount(offlineAccountKeyFromUsername(username), MAIL_DOMAIN);
}

/** The folder pass of a fill: the folder being filled (by id, null before the next is picked) and those done. */
export type MailFolderCursor = {
  id: string | null;
  position: number;
  indexed: number;
  done: string[];
};

export type MailAccountState = {
  account: MailSessionAccount;
  /** The preview window the stored previews were filled for (a wider one fills again). */
  previews?: MailPreviewWindow;
  emailState: string | null;
  complete: boolean;
  /**
   * Where an unfinished first fill goes on: the last stored id and how many came before. Once the
   * account-wide pages are done, `folder` is the folder being filled, the position in its list and
   * how much of it the server had indexed at the last page.
   */
  fill: {
    state: string;
    anchor: string | null;
    position: number;
    folder?: MailFolderCursor;
  } | null;
};

function parseAccountRow(row: OfflineMailAccountRow): MailAccountState | null {
  try {
    const parsed = JSON.parse(row.data) as {
      account: MailSessionAccount;
      fill?: MailAccountState["fill"];
      previews?: MailPreviewWindow;
    };
    return {
      account: parsed.account,
      ...(parsed.previews ? { previews: parsed.previews } : {}),
      emailState: row.emailState,
      complete: row.complete,
      fill: parsed.fill ?? null,
    };
  } catch {
    return null;
  }
}

export async function readMailAccounts(username: string): Promise<MailAccountState[]> {
  const rows = await mailAccountsTable(mailDb(username)).toArray();
  return rows.flatMap((row) => parseAccountRow(row) ?? []);
}

export async function readMailAccount(
  username: string,
  accountId: string,
): Promise<MailAccountState | null> {
  const row = await mailAccountsTable(mailDb(username)).get(accountId);
  return row ? parseAccountRow(row) : null;
}

export async function writeMailAccount(username: string, state: MailAccountState): Promise<void> {
  await mailAccountsTable(mailDb(username)).put({
    id: state.account.id,
    data: JSON.stringify({ account: state.account, fill: state.fill, previews: state.previews }),
    emailState: state.emailState,
    complete: state.complete,
  });
}

export async function readMailMailboxes(
  username: string,
  accountId: string,
): Promise<JmapMailboxRecord[]> {
  const rows = await mailMailboxesTable(mailDb(username))
    .where("accountId")
    .equals(accountId)
    .toArray();
  return rows.map((row) => JSON.parse(row.data) as JmapMailboxRecord);
}

/** The folder list of a mailbox, replaced whole (it is small and always read whole). */
export async function replaceMailMailboxes(
  username: string,
  accountId: string,
  mailboxes: readonly JmapMailboxRecord[],
): Promise<void> {
  const db = mailDb(username);
  const table = mailMailboxesTable(db);
  await db.transaction("rw", table, async () => {
    await table.where("accountId").equals(accountId).delete();
    await table.bulkPut(
      mailboxes.map((mailbox) => ({
        id: mailRowId(accountId, mailbox.id),
        accountId,
        data: JSON.stringify(mailbox),
      })),
    );
  });
}

export async function readMailEmails(
  username: string,
  accountId: string,
): Promise<JmapEmailMeta[]> {
  const rows = await mailEmailsTable(mailDb(username))
    .where("accountId")
    .equals(accountId)
    .toArray();
  return rows.map((row) => JSON.parse(row.data) as JmapEmailMeta);
}

/** Store previews; those older than `cutoff` (the preview window) are left out. */
export async function putMailEmails(
  username: string,
  accountId: string,
  emails: readonly JmapEmailMeta[],
  cutoff: string | null,
): Promise<number> {
  const kept = cutoff === null ? emails : emails.filter((email) => email.receivedAt >= cutoff);
  await mailEmailsTable(mailDb(username)).bulkPut(
    kept.map((email) => ({
      id: mailRowId(accountId, email.id),
      accountId,
      receivedAt: email.receivedAt,
      data: JSON.stringify(email),
    })),
  );
  return kept.length;
}

/** Remove messages (and their stored bodies) the server no longer has. */
export async function removeMailEmails(
  username: string,
  accountId: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const db = mailDb(username);
  const keys = ids.map((id) => mailRowId(accountId, id));
  await db.transaction("rw", mailEmailsTable(db), mailBodiesTable(db), async () => {
    await mailEmailsTable(db).bulkDelete(keys);
    await mailBodiesTable(db).bulkDelete(keys);
  });
}

/** A stored body; `tooLarge` marks one that is only fetched when opened. */
export type StoredMailBody = { body: JmapEmailBody | null; tooLarge: boolean };

export async function putMailBodies(
  username: string,
  accountId: string,
  bodies: readonly { id: string; receivedAt: string; body: JmapEmailBody | null }[],
): Promise<void> {
  await mailBodiesTable(mailDb(username)).bulkPut(
    bodies.map((entry) => ({
      id: mailRowId(accountId, entry.id),
      accountId,
      receivedAt: entry.receivedAt,
      data: JSON.stringify(entry.body === null ? { tooLarge: true } : { body: entry.body }),
    })),
  );
}

export async function readMailBodies(
  username: string,
  accountId: string,
  ids: readonly string[],
): Promise<Map<string, StoredMailBody>> {
  const rows = await mailBodiesTable(mailDb(username)).bulkGet(
    ids.map((id) => mailRowId(accountId, id)),
  );
  const out = new Map<string, StoredMailBody>();
  rows.forEach((row, index) => {
    if (!row) return;
    const parsed = JSON.parse(row.data) as { body?: JmapEmailBody; tooLarge?: boolean };
    out.set(ids[index], { body: parsed.body ?? null, tooLarge: parsed.tooLarge === true });
  });
  return out;
}

/**
 * Messages in the full window that have no stored body yet, newest first, received at or before
 * `before`. Only the keys of stored bodies in that range are read, and the scan stops at `limit`.
 */
export async function mailIdsWithoutBody(
  username: string,
  accountId: string,
  fullCutoff: string | null,
  limit: number,
  before: string | null = null,
): Promise<{ id: string; receivedAt: string }[]> {
  const db = mailDb(username);
  const lower = [accountId, fullCutoff ?? ""];
  const upper = [accountId, before ?? "\uffff"];
  const have = new Set(
    (await mailBodiesTable(db)
      .where("[accountId+receivedAt]")
      .between(lower, upper, true, true)
      .primaryKeys()) as string[],
  );
  const rows = await mailEmailsTable(db)
    .where("[accountId+receivedAt]")
    .between(lower, upper, true, true)
    .reverse()
    .filter((row) => !have.has(row.id))
    .limit(limit)
    .toArray();
  return rows.map((row) => ({
    id: row.id.slice(accountId.length + 1),
    receivedAt: row.receivedAt,
  }));
}

export type MailWindowCounts = { previews: number; full: number };

/**
 * Previews and bodies of one mailbox older than its windows, counted or deleted. Whole messages
 * never reach further back than previews (`mailWindowCutoffs`), so the body cut-off covers the
 * bodies of every preview that goes.
 */
async function outsideMailWindows(
  username: string,
  accountId: string,
  windows: MailWindows,
  now: number,
  act: (rows: Collection) => Promise<number>,
): Promise<MailWindowCounts> {
  const db = mailDb(username);
  const cut = mailWindowCutoffs(windows, now);
  const older = (table: typeof mailEmailsTable | typeof mailBodiesTable, cutoff: string | null) =>
    cutoff === null
      ? Promise.resolve(0)
      : act(
          table(db)
            .where("[accountId+receivedAt]")
            .between([accountId, ""], [accountId, cutoff], true, false),
        );
  const full = await older(mailBodiesTable, cut.full);
  return { previews: await older(mailEmailsTable, cut.previews), full };
}

/** Exactly what `pruneMailWindows` deletes for these windows. */
export function countOutsideMailWindows(
  username: string,
  accountId: string,
  windows: MailWindows,
  now = Date.now(),
): Promise<MailWindowCounts> {
  return outsideMailWindows(username, accountId, windows, now, (rows) => rows.count());
}

/** Delete what lies outside the windows of one mailbox; answers what was deleted. */
export function pruneMailWindows(
  username: string,
  accountId: string,
  windows: MailWindows,
  now = Date.now(),
): Promise<MailWindowCounts> {
  return outsideMailWindows(username, accountId, windows, now, (rows) => rows.delete());
}

export type MailStoredSize = { previews: number; bodies: number; bytes: number };

/** What one mailbox holds on this device now, with a byte estimate from the stored JSON. */
export async function measureMailStore(
  username: string,
  accountId: string,
): Promise<MailStoredSize> {
  const db = mailDb(username);
  let bytes = 0;
  let previews = 0;
  let bodies = 0;
  await mailEmailsTable(db)
    .where("accountId")
    .equals(accountId)
    .each((row) => {
      previews += 1;
      bytes += row.data.length * 2;
    });
  await mailBodiesTable(db)
    .where("accountId")
    .equals(accountId)
    .each((row) => {
      bodies += 1;
      bytes += row.data.length * 2;
    });
  return { previews, bodies, bytes };
}

/** Everything of one mailbox: its rows here and its queued changes (access to it ended). */
export async function wipeMailMailbox(username: string, accountId: string): Promise<void> {
  const db = mailDb(username);
  await db.transaction(
    "rw",
    [
      mailAccountsTable(db),
      mailMailboxesTable(db),
      mailEmailsTable(db),
      mailBodiesTable(db),
      db.outbox,
    ],
    async () => {
      await mailAccountsTable(db).delete(accountId);
      await mailMailboxesTable(db).where("accountId").equals(accountId).delete();
      await mailEmailsTable(db).where("accountId").equals(accountId).delete();
      await mailBodiesTable(db).where("accountId").equals(accountId).delete();
      await db.outbox
        .where("domain")
        .equals(MAIL_DOMAIN)
        .filter((row) => {
          try {
            return (JSON.parse(row.payload) as { accountId?: string }).accountId === accountId;
          } catch {
            return false;
          }
        })
        .delete();
    },
  );
}

/** Previews of one mailbox, dropped so the next sync fills it again (its state was lost). */
export async function clearMailEmails(username: string, accountId: string): Promise<void> {
  const db = mailDb(username);
  await db.transaction("rw", mailEmailsTable(db), mailBodiesTable(db), async () => {
    await mailEmailsTable(db).where("accountId").equals(accountId).delete();
    await mailBodiesTable(db).where("accountId").equals(accountId).delete();
  });
}

import type {
  JmapEmailBody,
  JmapEmailMeta,
  JmapMailboxRecord,
  MailSessionAccount,
} from "@/lib/api/wgw/mail-jmap-mapping";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import {
  forgetMailWindows,
  MAIL_PREVIEW_WINDOWS,
  type MailWindows,
} from "@/lib/offline/core/storage-policy";
import {
  clearMailEmails,
  mailIdsWithoutBody,
  mailWindowCutoffs,
  putMailBodies,
  putMailEmails,
  readMailAccount,
  readMailAccounts,
  removeMailEmails,
  replaceMailMailboxes,
  wipeMailMailbox,
  writeMailAccount,
  type MailAccountState,
} from "@/lib/offline/mail/mail-offline-store";

/**
 * Inbound sync of the Mail mirror (#401 chunk H). A mailbox fills once, newest first and a page
 * at a time, back to the edge of its preview window; after that only `Email/changes` is asked
 * (the doorbell says when). Bodies inside the full-message window follow in the background,
 * paced, one small batch per request. Attachments are never fetched.
 */

/** One JMAP request; answers the responses by call id (an `error` response stays in the map). */
export type MailJmapCall = (calls: JmapInvocation[]) => Promise<Map<string, [string, unknown]>>;

export const MAIL_FILL_PAGE = 500;
export const MAIL_CHANGES_PAGE = 500;
export const MAIL_BODY_BATCH = 25;
/** A body bigger than this is shown when opened but not stored on the device. */
export const MAIL_BODY_MAX_BYTES = 256 * 1024;

export const MAIL_META_PROPERTIES = [
  "id",
  "blobId",
  "threadId",
  "mailboxIds",
  "keywords",
  "size",
  "receivedAt",
  "messageId",
  "inReplyTo",
  "references",
  "from",
  "to",
  "cc",
  "bcc",
  "subject",
  "sentAt",
  "hasAttachment",
  "preview",
];

const BODY_PROPERTIES = ["id", "receivedAt", "bodyValues", "textBody", "htmlBody", "attachments"];

export class MailSyncError extends Error {
  readonly type: string;

  constructor(type: string, description?: string) {
    super(description ? `${type}: ${description}` : type);
    this.type = type;
  }
}

function answer<T>(responses: Map<string, [string, unknown]>, id: string): T {
  const entry = responses.get(id);
  if (!entry) throw new MailSyncError("serverFail", `No response for ${id}`);
  if (entry[0] === "error") {
    const args = entry[1] as { type?: string; description?: string };
    throw new MailSyncError(args.type ?? "serverFail", args.description);
  }
  return entry[1] as T;
}

export type MailSyncOptions = {
  windows: MailWindows;
  now?: number;
  /** Fill pages this call may fetch; the next call goes on where this one stopped. */
  maxPages?: number;
};

export type MailSyncResult = {
  /** Something in the mirror changed. */
  changed: boolean;
  /** The preview window is complete and in step with the server. */
  done: boolean;
};

/** Bring one mailbox's folders and previews in step with the server. */
export async function syncMailAccount(
  username: string,
  account: MailSessionAccount,
  call: MailJmapCall,
  options: MailSyncOptions,
): Promise<MailSyncResult> {
  const accountId = account.id;
  const folders = await call([["Mailbox/get", { accountId, ids: null }, "m"]]);
  const folderList = answer<{ list: JmapMailboxRecord[] }>(folders, "m").list;
  await replaceMailMailboxes(username, accountId, folderList);
  const folderIds = folderList.map((folder) => folder.id).sort();

  const stored = await readMailAccount(username, accountId);
  const previews = options.windows.previews;
  let state: MailAccountState = stored
    ? { ...stored, account, previews }
    : { account, previews, emailState: null, complete: false, fill: null };
  if (stored && wider(previews, stored.previews)) {
    // The window grew: fill again back to its new edge (stored rows are simply written again).
    state = { account, previews, emailState: null, complete: false, fill: null };
  }
  const cutoff = mailWindowCutoffs(options.windows, options.now).previews;
  let changed = false;

  if (state.complete && state.emailState) {
    const result = await applyChanges(username, accountId, call, state.emailState, cutoff);
    if (result !== null) {
      await writeMailAccount(username, { ...state, emailState: result.state });
      return { changed: result.changed, done: true };
    }
    // The server cannot say what changed since our state: fill again from the start.
    await clearMailEmails(username, accountId);
    state = { account, previews, emailState: null, complete: false, fill: null };
    changed = true;
  }

  let pages = options.maxPages ?? Number.POSITIVE_INFINITY;
  while (pages > 0) {
    pages -= 1;
    if (!state.fill) {
      const first = await call([["Email/get", { accountId, ids: [] }, "s"]]);
      state = {
        ...state,
        fill: { state: answer<{ state: string }>(first, "s").state, anchor: null, position: 0 },
      };
    }
    const fill = state.fill!;
    const inFolder = fill.folder ? (folderIds[fill.folder.index] ?? null) : null;
    const page = await fillPage(
      accountId,
      call,
      fill.folder ? { anchor: null, position: fill.folder.position } : fill,
      cutoff,
      inFolder,
    );
    const kept = await putMailEmails(username, accountId, page.emails, cutoff);
    changed = changed || kept > 0;
    const last = page.ids[page.ids.length - 1];
    if (page.ids.length < MAIL_FILL_PAGE) {
      // The server indexes the newest part of each folder first and goes further back only when
      // a query names the folder and asks past its end: ask that way, folder by folder.
      const nextFolder = fill.folder ? fill.folder.index + 1 : 0;
      if (nextFolder < folderIds.length) {
        state = { ...state, fill: { ...fill, folder: { index: nextFolder, position: 0 } } };
        await writeMailAccount(username, state);
        continue;
      }
      // The window is full. Changes made during the fill come from the state it started at.
      const result = await applyChanges(username, accountId, call, fill.state, cutoff);
      if (result === null) {
        await clearMailEmails(username, accountId);
        state = { account, previews, emailState: null, complete: false, fill: null };
        await writeMailAccount(username, state);
        continue;
      }
      state = { account, previews, emailState: result.state, complete: true, fill: null };
      await writeMailAccount(username, state);
      return { changed: changed || result.changed, done: true };
    }
    state = {
      ...state,
      fill: fill.folder
        ? {
            ...fill,
            folder: { index: fill.folder.index, position: fill.folder.position + page.ids.length },
          }
        : {
            state: fill.state,
            anchor: last ?? fill.anchor,
            position: fill.position + page.ids.length,
          },
    };
    await writeMailAccount(username, state);
  }
  return { changed, done: false };
}

function wider(
  next: MailWindows["previews"],
  before: MailWindows["previews"] | undefined,
): boolean {
  if (before === undefined) return false;
  return MAIL_PREVIEW_WINDOWS.indexOf(next) > MAIL_PREVIEW_WINDOWS.indexOf(before);
}

async function fillPage(
  accountId: string,
  call: MailJmapCall,
  fill: { anchor: string | null; position: number },
  cutoff: string | null,
  inMailbox: string | null,
): Promise<{ ids: string[]; emails: JmapEmailMeta[] }> {
  const filter = {
    ...(cutoff ? { after: cutoff } : {}),
    ...(inMailbox ? { inMailbox } : {}),
  };
  const query = (from: Record<string, unknown>): JmapInvocation[] => [
    [
      "Email/query",
      {
        accountId,
        filter: Object.keys(filter).length > 0 ? filter : null,
        sort: [{ property: "receivedAt", isAscending: false }],
        limit: MAIL_FILL_PAGE,
        ...from,
      },
      "q",
    ],
    [
      "Email/get",
      {
        accountId,
        "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
        properties: MAIL_META_PROPERTIES,
      },
      "g",
    ],
  ];
  // The last stored id keeps the place even when new mail arrives during the fill; when that
  // message went away, a few positions back (stored twice is harmless) find the place again.
  let responses = await call(
    query(fill.anchor ? { anchor: fill.anchor, anchorOffset: 1 } : { position: fill.position }),
  );
  const queried = responses.get("q");
  if (queried?.[0] === "error" && (queried[1] as { type?: string }).type === "anchorNotFound") {
    responses = await call(query({ position: Math.max(0, fill.position - 20) }));
  }
  const ids = answer<{ ids: string[] }>(responses, "q").ids;
  const emails = answer<{ list: JmapEmailMeta[] }>(responses, "g").list;
  return { ids, emails };
}

/** Apply `Email/changes` since `since`; null when the server cannot calculate them. */
async function applyChanges(
  username: string,
  accountId: string,
  call: MailJmapCall,
  since: string,
  cutoff: string | null,
): Promise<{ state: string; changed: boolean } | null> {
  let state = since;
  let changed = false;
  for (;;) {
    const responses = await call([
      ["Email/changes", { accountId, sinceState: state, maxChanges: MAIL_CHANGES_PAGE }, "c"],
    ]);
    const entry = responses.get("c");
    if (
      entry?.[0] === "error" &&
      (entry[1] as { type?: string }).type === "cannotCalculateChanges"
    ) {
      return null;
    }
    const changes = answer<{
      newState: string;
      hasMoreChanges: boolean;
      created: string[];
      updated: string[];
      destroyed: string[];
    }>(responses, "c");
    const wanted = [...changes.created, ...changes.updated];
    if (wanted.length > 0) {
      const got = await call([
        ["Email/get", { accountId, ids: wanted, properties: MAIL_META_PROPERTIES }, "g"],
      ]);
      const result = answer<{ list: JmapEmailMeta[]; notFound?: string[] }>(got, "g");
      await putMailEmails(username, accountId, result.list, cutoff);
      // Older than the window now (or gone again): not kept.
      const kept = new Set(
        result.list
          .filter((email) => cutoff === null || email.receivedAt >= cutoff)
          .map((email) => email.id),
      );
      await removeMailEmails(
        username,
        accountId,
        wanted.filter((id) => !kept.has(id)),
      );
    }
    await removeMailEmails(username, accountId, changes.destroyed);
    changed = changed || wanted.length > 0 || changes.destroyed.length > 0;
    state = changes.newState;
    if (!changes.hasMoreChanges) return { state, changed };
  }
}

/**
 * Fetch one batch of bodies inside the full-message window that are not stored yet. Answers how
 * many were asked; 0 means the window is complete.
 */
export async function prefetchMailBodies(
  username: string,
  accountId: string,
  call: MailJmapCall,
  windows: MailWindows,
  now = Date.now(),
): Promise<number> {
  const cutoff = mailWindowCutoffs(windows, now).full;
  const missing = await mailIdsWithoutBody(username, accountId, cutoff, MAIL_BODY_BATCH);
  if (missing.length === 0) return 0;
  const responses = await call([
    [
      "Email/get",
      {
        accountId,
        ids: missing.map((entry) => entry.id),
        properties: BODY_PROPERTIES,
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: MAIL_BODY_MAX_BYTES,
      },
      "b",
    ],
  ]);
  const result = answer<{ list: (JmapEmailBody & { receivedAt?: string })[]; notFound?: string[] }>(
    responses,
    "b",
  );
  const byId = new Map(result.list.map((body) => [body.id, body]));
  await putMailBodies(
    username,
    accountId,
    missing.map((entry) => {
      const body = byId.get(entry.id);
      const truncated =
        !body ||
        Object.values(body.bodyValues as Record<string, { isTruncated?: boolean }>).some(
          (value) => value.isTruncated === true,
        );
      return {
        id: entry.id,
        receivedAt: entry.receivedAt,
        body: truncated ? null : (body ?? null),
      };
    }),
  );
  return missing.length;
}

/**
 * The mailboxes this user may no longer use (removed from the Team, mailbox disconnected): their
 * local copy, queued changes and windows go, at the first connection that shows it.
 */
export async function dropLostMailboxes(
  username: string,
  sessionAccountIds: readonly string[],
): Promise<string[]> {
  const keep = new Set(sessionAccountIds);
  const lost = (await readMailAccounts(username)).filter((state) => !keep.has(state.account.id));
  for (const state of lost) {
    await wipeMailMailbox(username, state.account.id);
    forgetMailWindows(state.account.id);
  }
  return lost.map((state) => state.account.id);
}

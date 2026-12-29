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
import { MailError } from "@/lib/offline/mail/mail-error";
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
  type MailFolderCursor,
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
const MAIL_NEWEST_PAGE = 25;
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
  "snoozedUntil",
  "sendAt",
];

const BODY_PROPERTIES = [
  "id",
  "receivedAt",
  "bodyValues",
  "textBody",
  "htmlBody",
  "attachments",
  "remoteImages",
];

function answer<T>(responses: Map<string, [string, unknown]>, id: string): T {
  const entry = responses.get(id);
  if (!entry) throw new MailError("serverFail", `No response for ${id}`);
  if (entry[0] === "error") {
    const args = entry[1] as { type?: string; description?: string };
    throw new MailError(args.type ?? "serverFail", args.description);
  }
  return entry[1] as T;
}

export type MailSyncOptions = {
  windows: MailWindows;
  now?: number;
  /** Fill pages this call may fetch; the next call goes on where this one stopped. */
  maxPages?: number;
  /**
   * The folders a call just before this one fetched, so a paced fill does not ask
   * `Mailbox/get` again for every page (a page would cost three requests instead of two).
   */
  mailboxes?: JmapMailboxRecord[];
};

export type MailSyncResult = {
  /** Something in the mirror changed. */
  changed: boolean;
  /** Nothing more to do now: the preview window is complete, or the server has to index more first. */
  done: boolean;
  /** The folders this call worked with, to hand to the next call of the same fill. */
  mailboxes: JmapMailboxRecord[];
};

/** Bring one mailbox's folders and previews in step with the server. */
export async function syncMailAccount(
  username: string,
  account: MailSessionAccount,
  call: MailJmapCall,
  options: MailSyncOptions,
): Promise<MailSyncResult> {
  const accountId = account.id;
  let mailboxes = options.mailboxes;
  if (!mailboxes) {
    const folders = await call([["Mailbox/get", { accountId, ids: null }, "m"]]);
    mailboxes = answer<{ list: JmapMailboxRecord[] }>(folders, "m").list;
    await replaceMailMailboxes(username, accountId, mailboxes);
  }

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
      return { changed: result.changed, done: true, mailboxes };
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
    if (fill.folder) {
      // Changes come in on every call, so a slow or stalled folder pass never holds new mail back.
      const result = await applyChanges(username, accountId, call, fill.state, cutoff);
      if (result === null) {
        await clearMailEmails(username, accountId);
        state = { account, previews, emailState: null, complete: false, fill: null };
        await writeMailAccount(username, state);
        changed = true;
        continue;
      }
      changed = changed || result.changed;
      let cursor = fill.folder;
      // Each message gone or moved out shifts the positions after it down by one: step back that far.
      if (result.removed > 0 && cursor.id) {
        cursor = { ...cursor, position: Math.max(0, cursor.position - result.removed) };
      }
      const pick = pickFolder(mailboxes, cursor);
      if (!pick) {
        // Every folder is filled.
        state = { account, previews, emailState: result.state, complete: true, fill: null };
        await writeMailAccount(username, state);
        return { changed, done: true, mailboxes };
      }
      const step = await fillFolderPage(accountId, call, pick, cutoff);
      const kept = await putMailEmails(username, accountId, step.emails, cutoff);
      changed = changed || kept > 0;
      state = { ...state, fill: { ...fill, state: result.state, folder: step.folder } };
      await writeMailAccount(username, state);
      // The server did not index more mail and still has some: go on at the next sync.
      if (step.stalled) return { changed, done: true, mailboxes };
      continue;
    }
    const page = await fillPage(accountId, call, fill, cutoff);
    const kept = await putMailEmails(username, accountId, page.emails, cutoff);
    changed = changed || kept > 0;
    const last = page.ids[page.ids.length - 1];
    if (page.ids.length < MAIL_FILL_PAGE) {
      // The account-wide pages only reach what the server indexed first; each folder goes on
      // from its own list, which makes the server index older mail. One page a call.
      state = {
        ...state,
        fill: { ...fill, folder: { id: null, position: 0, indexed: 0, done: [] } },
      };
      await writeMailAccount(username, state);
      continue;
    }
    state = {
      ...state,
      fill: {
        state: fill.state,
        anchor: last ?? fill.anchor,
        position: fill.position + page.ids.length,
      },
    };
    await writeMailAccount(username, state);
  }
  return { changed, done: false, mailboxes };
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
  fill: NonNullable<MailAccountState["fill"]>,
  cutoff: string | null,
): Promise<{ ids: string[]; emails: JmapEmailMeta[] }> {
  const query = (from: Record<string, unknown>): JmapInvocation[] => [
    [
      "Email/query",
      {
        accountId,
        filter: cutoff ? { after: cutoff } : null,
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

/**
 * The folder to fill next: the one the cursor names, else (none yet, or it is gone) the first
 * not done, from its start. Null when every folder is done.
 */
function pickFolder(
  mailboxes: JmapMailboxRecord[],
  cursor: MailFolderCursor,
): { id: string; at: MailFolderCursor } | null {
  const done = cursor.done ?? [];
  const current = cursor.id ? mailboxes.find((box) => box.id === cursor.id) : undefined;
  if (current) return { id: current.id, at: { ...cursor, done } };
  const next = mailboxes.find((box) => !done.includes(box.id));
  if (!next) return null;
  return { id: next.id, at: { id: next.id, position: 0, indexed: 0, done } };
}

/**
 * One page of one folder: position paging over its list, so mail sharing an arrival second is not
 * dropped. A page reaching the end of the index makes the server index older mail (by UID, not by
 * date), so the folder is done only when the server says all of it is indexed: a `{inMailbox}`
 * query with a total answers `max(indexed, totalEmails)` until then. Mail the server indexes
 * meanwhile arrives with the closing `Email/changes`.
 */
async function fillFolderPage(
  accountId: string,
  call: MailJmapCall,
  pick: { id: string; at: MailFolderCursor },
  cutoff: string | null,
): Promise<{
  emails: JmapEmailMeta[];
  folder: MailFolderCursor;
  stalled: boolean;
}> {
  const folderId = pick.id;
  const at = pick.at;
  const responses = await call([
    [
      "Email/query",
      {
        accountId,
        filter: { inMailbox: folderId, ...(cutoff ? { after: cutoff } : {}) },
        sort: [{ property: "receivedAt", isAscending: false }],
        position: at.position,
        limit: MAIL_FILL_PAGE,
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
    [
      "Email/query",
      {
        accountId,
        filter: { inMailbox: folderId },
        sort: [{ property: "receivedAt", isAscending: false }],
        position: -1,
        limit: 1,
        calculateTotal: true,
      },
      "t",
    ],
  ]);
  const ids = answer<{ ids: string[] }>(responses, "q").ids;
  const emails = answer<{ list: JmapEmailMeta[] }>(responses, "g").list;
  if (ids.length >= MAIL_FILL_PAGE) {
    return {
      emails,
      folder: { ...at, id: folderId, position: at.position + ids.length },
      stalled: false,
    };
  }
  const probe = answer<{ ids: string[]; position: number; total?: number }>(responses, "t");
  const indexed = probe.position + probe.ids.length;
  if ((probe.total ?? indexed) <= indexed) {
    return {
      emails,
      folder: { id: null, position: 0, indexed: 0, done: [...at.done, folderId] },
      stalled: false,
    };
  }
  // Not all indexed: go on while each round makes the server index more; else try again later.
  return {
    emails,
    folder: { ...at, id: folderId, position: at.position + ids.length, indexed },
    stalled: indexed <= at.indexed,
  };
}

/**
 * Bring written emails in step with the server: `ids` are fetched again (the ones gone are
 * removed), and with `newest` the newest page too (a message just created has no known id).
 */
export async function refreshMailEmails(
  username: string,
  accountId: string,
  call: MailJmapCall,
  windows: MailWindows,
  request: { ids: string[]; newest: boolean },
  now?: number,
): Promise<void> {
  const cutoff = mailWindowCutoffs(windows, now).previews;
  const wanted = [...new Set(request.ids)];
  if (wanted.length > 0) {
    const got = answer<{ list: JmapEmailMeta[]; notFound?: string[] }>(
      await call([
        ["Email/get", { accountId, ids: wanted, properties: MAIL_META_PROPERTIES }, "g"],
      ]),
      "g",
    );
    await putMailEmails(username, accountId, got.list, cutoff);
    const kept = new Set(
      got.list
        .filter((email) => cutoff === null || email.receivedAt >= cutoff)
        .map((email) => email.id),
    );
    await removeMailEmails(
      username,
      accountId,
      wanted.filter((id) => !kept.has(id)),
    );
  }
  if (request.newest) {
    const responses = await call([
      [
        "Email/query",
        {
          accountId,
          sort: [{ property: "receivedAt", isAscending: false }],
          position: 0,
          limit: MAIL_NEWEST_PAGE,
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
    ]);
    await putMailEmails(
      username,
      accountId,
      answer<{ list: JmapEmailMeta[] }>(responses, "g").list,
      cutoff,
    );
  }
}

/** Apply `Email/changes` since `since`; null when the server cannot calculate them. */
async function applyChanges(
  username: string,
  accountId: string,
  call: MailJmapCall,
  since: string,
  cutoff: string | null,
): Promise<{ state: string; changed: boolean; removed: number } | null> {
  let state = since;
  let changed = false;
  let removed = 0;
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
    // A delete, or an update that moves a message out of a folder, shifts the positions after it by one.
    removed += changes.destroyed.length + changes.updated.length;
    state = changes.newState;
    if (!changes.hasMoreChanges) return { state, changed, removed };
  }
}

export type MailBodyBatch = {
  /** Bodies asked in this batch; 0 means the window holds every body (at or below `before`). */
  fetched: number;
  /** Where the next batch goes on: the arrival time of the oldest message of this one. */
  next: string | null;
};

/**
 * Fetch one batch of bodies inside the full-message window that are not stored yet, newest
 * first, at or before `before` (the `next` of the batch before), so a whole run reads each
 * preview about once.
 */
export async function prefetchMailBodies(
  username: string,
  accountId: string,
  call: MailJmapCall,
  windows: MailWindows,
  before: string | null = null,
  now = Date.now(),
): Promise<MailBodyBatch> {
  const cutoff = mailWindowCutoffs(windows, now).full;
  const missing = await mailIdsWithoutBody(username, accountId, cutoff, MAIL_BODY_BATCH, before);
  if (missing.length === 0) return { fetched: 0, next: null };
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
  return { fetched: missing.length, next: missing[missing.length - 1].receivedAt };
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

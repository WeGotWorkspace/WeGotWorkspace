import {
  groupThreads,
  mapAccount,
  mapBody,
  mapMailboxes,
  mapThread,
  uiMessageId,
  type JmapEmailBody,
  type JmapEmailMeta,
  type JmapMailboxRecord,
  type MailBodyView,
  type MailSessionAccount,
  type MailThreadGroup,
} from "@/lib/api/wgw/mail-jmap-mapping";
import {
  attachmentFiles,
  bodiesInWindow,
  emailCreateBody,
  firstNotCreated,
  mailboxInAccounts,
  needsUpload,
  threadPatches,
  type SetAnswer,
} from "@/lib/api/wgw/mail-jmap-writes";
import {
  addMailContacts,
  looksOffline,
  mailboxOrder,
  paced,
  MAIL_USING,
  layOver,
  mailJmapClient,
  queuedDraftBody,
  sessionAccounts,
} from "@/lib/api/wgw/mail-jmap-session";
import { mailAttachmentOperations, sessionDownloadUrl } from "@/lib/api/wgw/mail-jmap-attachments";
import { mailDraftSaves } from "@/lib/api/wgw/mail-jmap-draft-saves";
import { mailSends } from "@/lib/api/wgw/mail-jmap-sends";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import { wgwSignedInUsername } from "@/lib/api/wgw/http";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import type {
  MailAPIOperations,
  MailAddress,
  MailMailbox,
  MailNotice,
  MailSendInput,
  MailThread,
  MailThreadPatch,
  MailUIData,
} from "@/lib/models/mail-types";
import { foundMailOperations } from "@/lib/api/wgw/mail-jmap-search";
import { mailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { readOfflineUsername, rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import { mailWindows, storagePolicy } from "@/lib/offline/core/storage-policy";
import { draftQueue, type StoredDraft } from "@/lib/api/wgw/mail-jmap-drafts";
import { MailError } from "@/lib/offline/mail/mail-error";
import {
  mailWindowCutoffs,
  pruneMailWindows,
  putMailBodies,
  readMailAccounts,
  readMailBodies,
  readMailEmails,
  readMailMailboxes,
} from "@/lib/offline/mail/mail-offline-store";
import {
  flushMailOutbox,
  pendingMailWrites,
  queueMailWrite,
  takeMailOutboxNotices,
  type MailOutboxNotice,
  type MailOutboxPayload,
  type PendingMailWrite,
} from "@/lib/offline/mail/mail-outbox";
import { pendingMailSendsNoted } from "@/lib/offline/mail/mail-pending-sends";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import {
  dropLostMailboxes,
  prefetchMailBodies,
  refreshMailEmails,
  syncMailAccount,
  type MailBodyBatch,
  type MailJmapCall,
} from "@/lib/offline/mail/mail-sync";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

export {
  MAIL_ACCOUNT_CAPABILITY,
  MAIL_IETF_CAPABILITY,
  SUBMISSION_CAPABILITY,
} from "@/lib/api/wgw/mail-jmap-session";

/** Fill pages one load waits for; the rest arrive in the background. */
const FIRST_LOAD_PAGES = 1;

/**
 * While a first fill runs in the background, the list is shown again at most this often, and
 * once when a mailbox is complete. Each showing reads the whole mirror and rebuilds every thread,
 * so showing every page made a big first fill grow with the square of its size.
 */
const FILL_SHOW_EVERY_MS = 10_000;

type AccountState = {
  account: MailSessionAccount;
  mailboxes: JmapMailboxRecord[];
  emails: Map<string, JmapEmailMeta>;
};

export type MailLiveData = MailUIData & { session: WorkspaceSession };

export type MailJmapSource = {
  /** Every mail account the user may use, from the device first and then the server. */
  load: () => Promise<MailLiveData>;
  /** Data that arrives after a load (more of a first fill). Answers the unsubscribe. */
  subscribe: (listener: (data: MailLiveData) => void) => () => void;
  operations: MailAPIOperations;
};

/**
 * Mail over JMAP (#401) with a mirror on the device (chunk H): the server speaks IMAP and SMTP to
 * the user's mail provider; this device keeps each mailbox's previews and recent bodies as its
 * storage policy allows, and queues writes in the outbox. One instance per page; ids it hands
 * the UI carry their account.
 */
export type MailJmapSourceOptions = {
  /**
   * Who is signed in (the session's token by default). A warm start shows this device's mirror
   * only when it belongs to this user, so a shared computer never shows someone else's mail.
   */
  signedInUsername?: () => string | null;
  /** How often a first fill shows what it has so far (see `FILL_SHOW_EVERY_MS`). */
  fillShowEveryMs?: number;
};

export function createMailJmapSource(
  client: JmapClient = mailJmapClient(),
  {
    signedInUsername = wgwSignedInUsername,
    fillShowEveryMs = FILL_SHOW_EVERY_MS,
  }: MailJmapSourceOptions = {},
): MailJmapSource {
  let username: string | null = null;
  let online = false;
  let order: string[] = [];
  const accounts = new Map<string, AccountState>();
  /** Mail older than the preview window, read while scrolling; this page only. */
  const older = new Map<string, Map<string, JmapEmailMeta>>();
  const bodies = new Map<string, MailBodyView>();
  const attachments = new Map<
    string,
    { accountId: string; blobId: string; name: string; type: string }
  >();
  /**
   * Files this composer uploaded: reused only for a save kept offline. Upload blobs expire, so an
   * online save uploads the held file again (the blob id is a content hash; the expiry is fresh).
   */
  const uploaded = new Map<
    string,
    { accountId: string; blobId: string; name: string; type: string }
  >();
  const knownAttachments = (online: boolean) => {
    const known = new Map(attachments);
    for (const [id, file] of uploaded) {
      if (!known.has(id) && (!online || !mailAttachmentFile(id))) known.set(id, file);
    }
    return known;
  };
  let groups = new Map<string, MailThreadGroup>();
  /** Local draft id → the server's Email id of the stored draft. */
  const storedDrafts = new Map<string, StoredDraft>();
  /** Saves and sends of one draft run one after another. */
  const inDraftQueue = draftQueue();
  const listeners = new Set<(data: MailLiveData) => void>();
  const noticeListeners = new Set<(notices: MailNotice[]) => void>();
  /** Sends a `sendMessage` call waits on: their notices go to that call, not the listeners. */
  const awaited = new Set<string>();
  /** One sync per account at a time (a load and the background fill share it). */
  const syncing = new Map<string, Promise<unknown>>();
  let background: Promise<void> | null = null;

  const call: MailJmapCall = async (calls: JmapInvocation[]) => {
    const response = await client.request(calls, MAIL_USING);
    const out = new Map<string, [string, unknown]>();
    // An implicit answer shares its call's id: it is kept as `id:Method` (`u:Email/set`).
    for (const [name, args, id] of response.methodResponses) {
      out.set(out.has(id) ? `${id}:${name}` : id, [name, args]);
    }
    return out;
  };
  const expect = <T>(responses: Map<string, [string, unknown]>, id: string): T => {
    const entry = responses.get(id);
    if (!entry) throw new JmapRequestError(`No response for ${id}`);
    if (entry[0] === "error") {
      const args = entry[1] as { type?: string; description?: string };
      throw new MailError(args.type ?? "serverFail", args.description);
    }
    return entry[1] as T;
  };
  const user = (): string => {
    if (!username) throw new MailError("accountNotFound");
    return username;
  };
  const windowsOf = (account: MailSessionAccount) => mailWindows(account.id);

  /**
   * A queued write laid over its mailbox. A queued draft also brings its body, and its files,
   * which are uploaded already: a save after a reload keeps them without a new upload.
   */
  const showWrite = (write: PendingMailWrite, states: Map<string, AccountState>) => {
    const { payload } = write;
    const state = states.get(payload.accountId);
    if (state) layOver(state.emails, write);
    const body = queuedDraftBody(write);
    if (body) bodies.set(...body);
    if (payload.kind !== "draft" || payload.discard) return;
    const parts = (payload.create.attachments ?? []) as {
      blobId?: string;
      name?: string;
      type?: string;
    }[];
    payload.input.attachments.forEach((attachment, index) => {
      const part = parts[index];
      if (!part?.blobId) return;
      const { accountId } = payload;
      const file = {
        accountId,
        blobId: part.blobId,
        name: part.name || attachment.name,
        type: part.type || attachment.contentType,
      };
      attachments.set(attachment.id, file);
    });
  };

  /** Read the mirror into memory, with queued writes laid over what the server last said. */
  const readStore = async (): Promise<void> => {
    const name = user();
    const stored = new Map(
      (await readMailAccounts(name)).map((state) => [state.account.id, state.account]),
    );
    const ids = order.length > 0 ? order : [...stored.values()].map((account) => account.id);
    const next = new Map<string, AccountState>();
    for (const id of ids) {
      const account = stored.get(id) ?? accounts.get(id)?.account;
      if (!account) continue;
      const emails = new Map((await readMailEmails(name, id)).map((email) => [email.id, email]));
      for (const [emailId, email] of older.get(id) ?? []) {
        if (!emails.has(emailId)) emails.set(emailId, email);
      }
      const mailboxes = (await readMailMailboxes(name, id)).sort(mailboxOrder);
      next.set(id, { account, mailboxes, emails });
    }
    for (const write of await pendingMailWrites(name)) showWrite(write, next);
    accounts.clear();
    for (const [id, state] of next) accounts.set(id, state);
  };

  const rebuild = (): MailUIData => {
    const uiAccounts = [];
    const uiMailboxes: MailMailbox[] = [];
    const threads: MailThread[] = [];
    const contacts = new Map<string, MailAddress>();
    const nextGroups = new Map<string, MailThreadGroup>();
    let index = 0;
    for (const state of accounts.values()) {
      const accountId = state.account.id;
      uiAccounts.push(mapAccount(state.account, index));
      index += 1;
      uiMailboxes.push(...mapMailboxes(accountId, state.mailboxes));
      for (const group of groupThreads(accountId, state.mailboxes, [...state.emails.values()])) {
        nextGroups.set(group.uiId, group);
        threads.push(mapThread(group, bodies));
      }
      addMailContacts(contacts, state.emails.values());
    }
    groups = nextGroups;
    return {
      accounts: uiAccounts,
      mailboxes: uiMailboxes,
      threads,
      contacts: [...contacts.values()],
    };
  };

  const liveData = (): MailLiveData => {
    const data = rebuild();
    const personal = [...accounts.values()].find(
      (state) => state.account.kind === "personal",
    )?.account;
    return {
      ...data,
      session: {
        user: {
          displayName: personal?.displayName || (username ?? ""),
          email: personal?.email,
          username: username ?? "",
        },
      },
    };
  };

  const notify = () => {
    if (listeners.size === 0) return;
    const data = liveData();
    for (const listener of listeners) listener(data);
  };

  const syncAccount = (
    account: MailSessionAccount,
    maxPages: number,
    fill: { call?: MailJmapCall; mailboxes?: JmapMailboxRecord[] } = {},
  ) => {
    const name = user();
    const previous = syncing.get(account.id) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() =>
        syncMailAccount(name, account, fill.call ?? call, {
          windows: windowsOf(account),
          maxPages,
          mailboxes: fill.mailboxes,
        }),
      );
    syncing.set(account.id, next);
    return next;
  };

  const deliverNotices = async () => {
    if (!username || noticeListeners.size === 0) return;
    const waited = (notice: MailOutboxNotice) =>
      notice.kind === "notSent" && awaited.has(notice.rowId);
    const notices = await takeMailOutboxNotices(username, waited);
    if (notices.length === 0) return;
    for (const listener of noticeListeners) listener(notices);
  };

  /**
   * Send what is queued. The mirror holds what the server said before, and a first fill still
   * running does not ask `Email/changes`, so the emails the finished rows touched are fetched
   * again; `accountOf` finds the mailbox a row belongs to.
   */
  const sendQueued = async (
    afterWrite: boolean,
    accountOf: (accountId: string) => MailSessionAccount | undefined,
  ): Promise<{ flushed: number; failed: number } | undefined> => {
    const name = username!;
    const before = await pendingMailWrites(name);
    const counts = await flushMailOutbox(name, call, afterWrite).catch(() => undefined);
    if (counts && counts.flushed + counts.failed > 0 && online) {
      const after = new Map(
        (await pendingMailWrites(name)).map((write) => [write.id, write.payload]),
      );
      const touched = new Map<string, { ids: string[]; newest: boolean }>();
      for (const write of before) {
        const now = after.get(write.id);
        if (now?.kind === write.payload.kind) continue;
        const { payload } = write;
        const entry = touched.get(payload.accountId) ?? { ids: [], newest: false };
        if (payload.kind === "update") entry.ids.push(...Object.keys(payload.update));
        else if (payload.kind === "destroy") entry.ids.push(...payload.ids);
        else if (payload.kind === "submit") entry.ids.push(payload.emailId);
        else if (now?.kind === "submit") entry.ids.push(now.emailId);
        else entry.newest = true;
        touched.set(payload.accountId, entry);
      }
      await Promise.all(
        [...touched].map(([accountId, request]) => {
          const account = accountOf(accountId);
          if (!account) return Promise.resolve();
          return refreshMailEmails(name, accountId, call, windowsOf(account), request).catch(
            () => {},
          );
        }),
      );
    }
    return counts;
  };

  /**
   * Send what is queued; then sync, so a write the server refused or found moved elsewhere shows
   * as the server has it, and tell what was refused for good.
   */
  const flush = async (afterWrite = false): Promise<void> => {
    if (!username) return;
    await importPending();
    const counts = await sendQueued(afterWrite, (id) => accounts.get(id)?.account);
    if (counts && counts.flushed + counts.failed > 0 && online) {
      await Promise.all(
        [...accounts.values()].map((state) => syncAccount(state.account, 1).catch(() => {})),
      );
      await readStore();
      notify();
    }
    await deliverNotices();
  };

  /** The rest of a first fill, then bodies inside the full window; paced, one run at a time. */
  const runBackground = () => {
    if (background || !online) return;
    background = (async () => {
      const name = user();
      let shownAt = Date.now();
      let unshown = false;
      const show = async () => {
        unshown = false;
        await readStore();
        notify();
        shownAt = Date.now();
      };
      try {
        for (const state of [...accounts.values()]) {
          // The folders once per run, not once per page: a page is then two requests, three
          // when changes came in. The pacer counts requests, so each page first pays for what
          // the page before it sent; one slot per page sent three times the budget (#3263: 80
          // requests a minute from one idle tab).
          let mailboxes: JmapMailboxRecord[] | undefined;
          let sent = 1;
          for (let done = false; !done;) {
            const owed = sent;
            sent = 0;
            const counted: MailJmapCall = (calls) => {
              sent += 1;
              return call(calls);
            };
            const result = await paced(
              "first",
              () => syncAccount(state.account, 1, { call: counted, mailboxes }),
              owed,
            );
            mailboxes = result.mailboxes;
            done = result.done;
            unshown ||= result.changed;
            if (unshown && (done || Date.now() - shownAt >= fillShowEveryMs)) await show();
          }
        }
      } finally {
        // A fill that stopped (offline again) still shows the pages it stored.
        if (unshown) await show().catch(() => {});
      }
      if (storagePolicy("mail").mode !== "full") return;
      for (const state of [...accounts.values()]) {
        // One batch per paced turn, each going on below the one before, until the window holds
        // every body.
        let before: string | null = null;
        for (;;) {
          const from = before;
          const batch: MailBodyBatch = await paced("bulk", () =>
            prefetchMailBodies(name, state.account.id, call, windowsOf(state.account), from),
          );
          if (batch.fetched === 0) break;
          before = batch.next;
        }
      }
    })()
      .catch(() => {
        // Offline again or a server hiccup: the next load goes on where this one stopped.
      })
      .finally(() => {
        background = null;
      });
  };

  /**
   * A warm device: the mirror this user's last visit left is read into memory, so the first load
   * can answer at once. False when there is none (a first visit, another user, no offline copy).
   */
  const readWarmMirror = async (): Promise<boolean> => {
    const cached = readOfflineUsername(MAIL_DOMAIN);
    if (!cached || cached !== signedInUsername()) return false;
    username = cached;
    try {
      await readStore();
    } catch {
      accounts.clear();
    }
    if (accounts.size > 0) return true;
    username = null;
    return false;
  };

  /** The server part of a load runs once at a time; a load during it waits for that one. */
  let connecting: Promise<MailLiveData> | null = null;

  /**
   * Offline first: this page's first load on a warm device shows the mirror at once, and the
   * server catches up behind it (its mail reaches the listeners). Otherwise a load connects, sends
   * what is queued and syncs the first page before it answers.
   */
  const load = async (): Promise<MailLiveData> => {
    if (connecting) return connecting;
    const firstLoad = username === null && accounts.size === 0;
    if (firstLoad && (await readWarmMirror())) {
      void loadFromServer().then(
        (data) => {
          for (const listener of listeners) listener(data);
        },
        () => {
          // Offline or the server is down: the mirror stays; the next load tries again.
        },
      );
      return liveData();
    }
    return loadFromServer();
  };

  const loadFromServer = (): Promise<MailLiveData> => {
    connecting ??= connectAndSync().finally(() => {
      connecting = null;
    });
    return connecting;
  };

  const connectAndSync = async (): Promise<MailLiveData> => {
    try {
      await client.connect();
      username = client.session.username;
      online = true;
      rememberOfflineUsername(MAIL_DOMAIN, username);
    } catch (error) {
      const cached = readOfflineUsername(MAIL_DOMAIN);
      if (!cached || !looksOffline(error)) throw error;
      // No network: the mailboxes as this device last saw them.
      username = cached;
      online = false;
      await readStore();
      await importPending();
      return liveData();
    }
    const name = username;
    const found = sessionAccounts(client);
    order = found.map((account) => account.id);
    await dropLostMailboxes(name, order);
    for (const id of [...older.keys()]) if (!order.includes(id)) older.delete(id);
    // Leftover Send notes first (they need the mailboxes), so their rows go out with this flush.
    if (pendingMailSendsNoted(name)) await readStore().then(importPending, () => 0);
    await sendQueued(false, (id) => found.find((account) => account.id === id));
    await Promise.all(
      found.map(async (account) => {
        try {
          await pruneMailWindows(name, account.id, windowsOf(account));
          await syncAccount(account, FIRST_LOAD_PAGES);
        } catch {
          // A mailbox that cannot be read right now still shows, with what this device has.
        }
      }),
    );
    await readStore();
    for (const account of found) {
      if (!accounts.has(account.id)) {
        accounts.set(account.id, { account, mailboxes: [], emails: new Map() });
      }
    }
    runBackground();
    void deliverNotices();
    return liveData();
  };

  const subscribe = (listener: (data: MailLiveData) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const subscribeNotices = (listener: (notices: MailNotice[]) => void) => {
    noticeListeners.add(listener);
    void deliverNotices();
    return () => {
      noticeListeners.delete(listener);
    };
  };

  const jmapMailboxOf = (uiMailboxId: string) => mailboxInAccounts(accounts, uiMailboxId);

  const roleMailbox = (accountId: string, role: string): string | null =>
    accounts.get(accountId)?.mailboxes.find((mailbox) => mailbox.role === role)?.id ?? null;

  /**
   * Queue a write and show it at once. The mirror keeps what the server said; the write is laid
   * over it until it is sent, so a refused one simply goes away.
   */
  const queue = async (payload: MailOutboxPayload): Promise<string> => {
    const id = await queueMailWrite(user(), payload);
    const write: PendingMailWrite = { id, createdAt: Date.now(), payload };
    showWrite(write, accounts);
    const scrolled = older.get(payload.accountId);
    if (scrolled && (payload.kind === "update" || payload.kind === "destroy")) {
      layOver(scrolled, write);
    }
    rebuild();
    return id;
  };

  const flushSoon = () => {
    if (!username || !readBrowserOnline()) return;
    void flush(true);
  };

  const updateThreads = async (ids: string[], patch: MailThreadPatch) => {
    for (const [accountId, update] of threadPatches(ids, patch, groups, jmapMailboxOf)) {
      if (Object.keys(update).length > 0) await queue({ kind: "update", accountId, update });
    }
    flushSoon();
  };

  const deleteThreads = async (ids: string[]) => {
    const perAccount = new Map<string, Set<string>>();
    const add = (accountId: string, emailIds: string[]) =>
      perAccount.set(accountId, new Set([...(perAccount.get(accountId) ?? []), ...emailIds]));
    for (const id of ids) {
      // After a pending save of the same draft: its stored Email is the one to remove.
      await inDraftQueue(id, async () => {
        const group = groups.get(id);
        if (group) {
          const stored = group.emails.filter((email) => !email.id.startsWith("queued-"));
          add(
            group.accountId,
            stored.map((email) => email.id),
          );
        }
        for (const saved of await draftSaves.discard(id)) add(saved.accountId, [saved.emailId]);
      });
    }
    for (const [accountId, destroy] of perAccount) {
      await queue({ kind: "destroy", accountId, ids: [...destroy] });
    }
    flushSoon();
  };

  const createMailbox: NonNullable<MailAPIOperations["createMailbox"]> = async ({
    accountId,
    parentId,
    name,
  }) => {
    const parent = parentId ? jmapMailboxOf(parentId) : null;
    const responses = await call([
      [
        "Mailbox/set",
        { accountId, create: { m: { name, parentId: parent?.mailboxId ?? null } } },
        "s",
      ],
    ]);
    const result = expect<SetAnswer>(responses, "s");
    const created = result.created?.m;
    if (!created) throw firstNotCreated(result);
    accounts.get(accountId)?.mailboxes.push({
      id: created.id,
      name,
      parentId: parent?.mailboxId ?? null,
      role: null,
    });
    return {
      id: `${accountId}:${created.id}`,
      accountId,
      role: null,
      name,
      parentId: parentId ?? null,
    };
  };

  const createBody = async (input: MailSendInput, mailboxId: string, draft: boolean) => {
    const state = accounts.get(input.accountId);
    if (!state) throw new MailError("accountNotFound");
    const answered = input.threadId ? groups.get(input.threadId) : undefined;
    // Only new attachments upload (they need the connection); after a load without the server
    // there is no session, and a message without them is still queued.
    const known = knownAttachments(readBrowserOnline());
    const uploadUrl = needsUpload(input, known) ? client.session.uploadUrl : "";
    const body = await emailCreateBody(
      state.account,
      input,
      mailboxId,
      draft,
      answered,
      uploadUrl,
      known,
    );
    // A file uploaded now is known to this composer by the id it holds: a later save keeps it
    // without a connection. The parts are in the order of the input.
    const parts = (body.attachments ?? []) as { blobId: string; name: string; type: string }[];
    input.attachments.forEach((attachment, index) => {
      const part = parts[index];
      if (part && !attachments.has(attachment.id)) {
        uploaded.set(attachment.id, { accountId: input.accountId, ...part });
      }
    });
    return body;
  };

  const domainOf = (accountId: string) =>
    accounts.get(accountId)?.account.email.split("@")[1] || "wgw.invalid";
  // Saved whole each time; without a connection a save waits in the outbox (a draft keeps its time).
  const draftSaves = mailDraftSaves({
    user,
    call,
    expect,
    storedDrafts,
    groups: () => groups,
    roleMailbox,
    domainOf,
    createBody,
    needsUpload: (input) => needsUpload(input, knownAttachments(false)),
    show: (write) => {
      showWrite(write, accounts);
      rebuild();
    },
    hide: (accountId, rowId) => {
      accounts.get(accountId)?.emails.delete(`queued-${rowId}`);
      rebuild();
    },
    flush: () => flush(true),
    inDraftQueue,
  });
  const { saveDraft, storedDraftOf } = draftSaves;

  const { sendMessage, holdMessage, importPending } = mailSends({
    user,
    needsUpload: (input) => needsUpload(input, knownAttachments(false)),
    roleMailbox,
    takeOver: draftSaves.takeOver,
    storedDraftOf,
    createBody,
    domainOf,
    answered: (threadId) => groups.get(threadId),
    queue,
    storedDrafts,
    awaited,
    flush: () => flush(true),
    flushSoon,
    inDraftQueue,
    cancelled: async () => {
      await readStore();
      notify();
    },
    deliverNotices,
  });

  const rememberAttachments = (accountId: string, body: JmapEmailBody) =>
    attachmentFiles(accountId, body).forEach(([key, file]) => attachments.set(key, file));

  /** Bodies read while open are kept when they fall inside the full-message window. */
  const keepBodies = async (
    accountId: string,
    list: JmapEmailBody[],
    received: Map<string, string>,
  ) => {
    const state = accounts.get(accountId);
    if (!state || !username) return;
    const cutoff = mailWindowCutoffs(windowsOf(state.account)).full;
    const kept = bodiesInWindow(list, received, cutoff);
    if (kept.length > 0) await putMailBodies(username, accountId, kept);
  };

  /** Bodies from the device first, then (online) from the server; offline a thread shows previews. */
  const loadThread = async (threadId: string): Promise<MailThread | null> => {
    const group = groups.get(threadId);
    if (!group) return null;
    const accountId = group.accountId;
    const received = new Map(
      [...group.emails, ...group.shown].map((email) => [email.id, email.receivedAt]),
    );
    let missing = [...received.keys()].filter(
      (id) => !id.startsWith("queued-") && !bodies.has(uiMessageId(accountId, id)),
    );
    if (missing.length > 0 && username) {
      for (const [id, entry] of await readMailBodies(username, accountId, missing)) {
        if (!entry.body) continue;
        bodies.set(uiMessageId(accountId, id), mapBody(accountId, entry.body));
        rememberAttachments(accountId, entry.body);
      }
      missing = missing.filter((id) => !bodies.has(uiMessageId(accountId, id)));
    }
    if (missing.length > 0 && readBrowserOnline()) {
      const responses = await call([
        [
          "Email/get",
          {
            accountId,
            ids: missing,
            properties: ["id", "bodyValues", "textBody", "htmlBody", "attachments", "remoteImages"],
            fetchTextBodyValues: true,
            fetchHTMLBodyValues: true,
          },
          "b",
        ],
      ]);
      const list = expect<{ list: JmapEmailBody[] }>(responses, "b").list;
      for (const body of list) {
        bodies.set(uiMessageId(accountId, body.id), mapBody(accountId, body));
        rememberAttachments(accountId, body);
      }
      await keepBodies(accountId, list, received);
    }
    const current = groups.get(threadId);
    return current ? mapThread(current, bodies) : null;
  };

  const { loadOlder, searchMail } = foundMailOperations({
    call,
    expect,
    accounts,
    older,
    notify,
    jmapMailboxOf,
  });

  return {
    load,
    subscribe,
    operations: {
      createMailbox,
      updateThreads,
      deleteThreads,
      sendMessage,
      holdMessage,
      saveDraft,
      loadThread,
      loadOlder,
      searchMail,
      ...mailAttachmentOperations({ attachments, call, downloadUrl: sessionDownloadUrl(client) }),
      subscribeNotices,
    },
  };
}

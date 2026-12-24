import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { wgwFetch } from "@/lib/api/wgw/http";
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
  attachmentDownloadUrl,
  attachmentFiles,
  bodiesInWindow,
  emailCreateBody,
  firstNotCreated,
  mailboxInAccounts,
  needsUpload,
  patchedEmail,
  threadPatches,
  type SetAnswer,
} from "@/lib/api/wgw/mail-jmap-writes";
import {
  addMailContacts,
  looksOffline,
  mailboxOrder,
  paced,
  MAIL_USING,
  queuedEmail,
  sessionAccounts,
} from "@/lib/api/wgw/mail-jmap-session";
import { saveBlob } from "@/lib/files/save-blob";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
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
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { readOfflineUsername, rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import {
  listOutboxMutationsForDomain,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import { mailWindows, storagePolicy } from "@/lib/offline/core/storage-policy";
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
  onSuccessMove,
  pendingMailWrites,
  queueMailWrite,
  takeMailOutboxNotices,
  type MailOutboxNotice,
  type MailOutboxPayload,
  type PendingMailWrite,
} from "@/lib/offline/mail/mail-outbox";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import {
  dropLostMailboxes,
  MAIL_META_PROPERTIES,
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

/** Older mail past the preview window, read on demand while scrolling (not kept on the device). */
const OLDER_PAGE = 100;
/** Fill pages one load waits for; the rest arrive in the background. */
const FIRST_LOAD_PAGES = 1;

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
export function createMailJmapSource(
  client: JmapClient = new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  }),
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
  let groups = new Map<string, MailThreadGroup>();
  /** Local draft id → the server's Email id of the stored draft. */
  const storedDrafts = new Map<
    string,
    { accountId: string; emailId: string; sendAt: string | null }
  >();
  /** Saves and sends of one draft run one after another. */
  const draftQueues = new Map<string, Promise<unknown>>();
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
    for (const [name, args, id] of response.methodResponses) out.set(id, [name, args]);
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
  const windowsOf = (account: MailSessionAccount) => mailWindows(account.id, account.kind);

  /** A queued write laid over what the server last said (memory only; the mirror keeps that). */
  const layOver = (emails: Map<string, JmapEmailMeta>, write: PendingMailWrite) => {
    const { payload } = write;
    if (payload.kind === "update") {
      for (const [emailId, changes] of Object.entries(payload.update)) {
        const email = emails.get(emailId);
        if (email) emails.set(emailId, patchedEmail(email, changes));
      }
    } else if (payload.kind === "destroy") {
      for (const id of payload.ids) emails.delete(id);
    } else if (payload.kind === "send") {
      const email = queuedEmail(write.id, write.createdAt, payload);
      if (email) emails.set(email.id, email);
    } else {
      // Stored in Drafts, submission still to do: shown where it goes.
      const email = emails.get(payload.emailId);
      if (email) emails.set(email.id, patchedEmail(email, onSuccessMove(payload)));
    }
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
    for (const write of await pendingMailWrites(name)) {
      const state = next.get(write.payload.accountId);
      if (state) layOver(state.emails, write);
    }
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

  const syncAccount = (account: MailSessionAccount, maxPages: number) => {
    const name = user();
    const previous = syncing.get(account.id) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => syncMailAccount(name, account, call, { windows: windowsOf(account), maxPages }));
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
      for (const state of [...accounts.values()]) {
        for (let done = false; !done;) {
          const result = await paced("first", () => syncAccount(state.account, 1));
          done = result.done;
          if (result.changed) {
            await readStore();
            notify();
          }
        }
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

  const load = async (): Promise<MailLiveData> => {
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
      return liveData();
    }
    const name = username;
    const found = sessionAccounts(client);
    order = found.map((account) => account.id);
    await dropLostMailboxes(name, order);
    for (const id of [...older.keys()]) if (!order.includes(id)) older.delete(id);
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
    const state = accounts.get(payload.accountId);
    if (state) layOver(state.emails, write);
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
    const perAccount = new Map<string, string[]>();
    for (const id of ids) {
      const group = groups.get(id);
      if (!group) continue;
      const list = perAccount.get(group.accountId) ?? [];
      list.push(...group.emails.map((email) => email.id));
      perAccount.set(group.accountId, list);
    }
    for (const [accountId, destroy] of perAccount) {
      await queue({ kind: "destroy", accountId, ids: destroy });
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

  const createBody = (input: MailSendInput, mailboxId: string, draft: boolean) => {
    const state = accounts.get(input.accountId);
    if (!state) throw new MailError("accountNotFound");
    const answered = input.threadId ? groups.get(input.threadId) : undefined;
    // Only new attachments upload (they need the connection); after a load without the server
    // there is no session, and a message without them is still queued.
    const uploadUrl = needsUpload(input, attachments) ? client.session.uploadUrl : "";
    return emailCreateBody(
      state.account,
      input,
      mailboxId,
      draft,
      answered,
      uploadUrl,
      attachments,
    );
  };

  const inDraftQueue = <T>(draftId: string | undefined, task: () => Promise<T>): Promise<T> => {
    if (!draftId) return task();
    const previous = draftQueues.get(draftId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    draftQueues.set(draftId, next);
    return next;
  };

  /** The stored Email an open draft stands for: saved this session, or opened from Drafts. */
  const storedDraftOf = (draftId: string | undefined, accountId: string) => {
    if (!draftId) return undefined;
    const saved = storedDrafts.get(draftId);
    if (saved) {
      return saved.accountId === accountId
        ? { emailId: saved.emailId, sendAt: saved.sendAt }
        : undefined;
    }
    const group = groups.get(draftId);
    if (!group || group.accountId !== accountId) return undefined;
    const email = [...group.emails].reverse().find((entry) => entry.keywords.$draft);
    return email ? { emailId: email.id, sendAt: email.sendAt ?? null } : undefined;
  };

  /** Drafts are stored whole each time (online): the new one replaces the one saved before. */
  const saveDraft = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      const drafts = roleMailbox(input.accountId, "drafts");
      if (!drafts) return;
      const previous = storedDraftOf(input.draftId, input.accountId);
      const body = await createBody(input, drafts, true);
      // A draft waiting to go out keeps its time when it is edited.
      const domain = accounts.get(input.accountId)?.account.email.split("@")[1] || "wgw.invalid";
      const create = previous?.sendAt
        ? { ...body, messageId: [`${crypto.randomUUID()}@${domain}`], sendAt: previous.sendAt }
        : body;
      const responses = await call([
        [
          "Email/set",
          {
            accountId: input.accountId,
            create: { d: create },
          },
          "s",
        ],
      ]);
      const result = expect<SetAnswer>(responses, "s");
      const created = result.created?.d;
      if (!created) throw firstNotCreated(result);
      if (previous) {
        // The old one goes only once the new one exists; one that is still there is an error.
        const dropped = expect<SetAnswer>(
          await call([
            ["Email/set", { accountId: input.accountId, destroy: [previous.emailId] }, "r"],
          ]),
          "r",
        );
        const failed = Object.values(dropped.notDestroyed ?? {}).find(
          (error) => error.type !== "notFound",
        );
        if (failed) {
          // Take the new copy back: two drafts could mean two scheduled sends.
          await call([["Email/set", { accountId: input.accountId, destroy: [created.id] }, "u"]]);
          throw new MailError(failed.type, failed.description);
        }
      }
      if (input.draftId) {
        storedDrafts.set(input.draftId, {
          accountId: input.accountId,
          emailId: created.id,
          sendAt: previous?.sendAt ?? null,
        });
      }
    });

  const queuedRow = async (rowId: string): Promise<MailOutboxPayload | null> => {
    const rows = await listOutboxMutationsForDomain(user(), MAIL_DOMAIN);
    const row = rows.find((entry) => entry.id === rowId);
    return row ? (JSON.parse(row.payload) as MailOutboxPayload) : null;
  };

  /**
   * A send is an outbox row (see `mail-outbox`). Online it is sent at once and a refusal throws,
   * so the composer comes back with what was written. Without a connection it waits on an own
   * device; on a shared device (`off`) nothing is kept, so a send needs the connection there.
   * Send later (`sendAt`) stores the message in Drafts with that time; the server sends it then,
   * with no browser open. It goes through the outbox like a send.
   */
  const sendMessage = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      const later = input.sendAt ?? null;
      const shared = storagePolicy("mail").mode === "off";
      if (!readBrowserOnline() && (shared || needsUpload(input, attachments))) {
        throw new MailError(
          "offline",
          shared
            ? "Sending needs a connection on a shared device."
            : "Attachments are uploaded when you send; that needs a connection.",
        );
      }
      const accountId = input.accountId;
      const drafts = roleMailbox(accountId, "drafts");
      const sent = roleMailbox(accountId, "sent");
      const holding = later ? drafts : (drafts ?? sent);
      if (!holding) {
        throw new MailError(
          "notFound",
          later
            ? "This mailbox has no Drafts folder."
            : "This mailbox has no Drafts or Sent folder.",
        );
      }
      const previous = storedDraftOf(input.draftId, accountId);
      const body = await createBody(input, holding, drafts !== null);
      const domain = accounts.get(accountId)?.account.email.split("@")[1] || "wgw.invalid";
      // Chosen here, so a replay finds the message stored the first time.
      const create = {
        ...body,
        messageId: [`${crypto.randomUUID()}@${domain}`],
        ...(later ? { sendAt: later } : {}),
      };
      const answered = input.threadId ? groups.get(input.threadId) : undefined;
      const rowId = await queue({
        kind: "send",
        accountId,
        drafts,
        // Sent later: it waits in Drafts, where the list shows it until the server sends it.
        sent: later ? null : sent,
        subject: input.subject,
        create,
        replaces: previous?.emailId ?? null,
        threadId: answered?.emails[0]?.threadId ?? null,
        input: { ...input, draftId: undefined },
      });
      // Kept until the send is stored or queued, so a refused one is retried over the same draft.
      if (!readBrowserOnline()) {
        if (input.draftId) storedDrafts.delete(input.draftId);
        return;
      }
      awaited.add(rowId);
      try {
        await flush(true);
        const mine = (notice: MailOutboxNotice) =>
          notice.kind === "notSent" && notice.rowId === rowId;
        const [notice] = await takeMailOutboxNotices(user(), (entry) => !mine(entry));
        if (notice?.kind === "notSent") {
          throw new MailError(
            notice.savedAsDraft ? "notSentSavedAsDraft" : "notSent",
            notice.reason,
          );
        }
        const pending = shared ? await queuedRow(rowId) : null;
        if (pending) {
          // Nothing waits on a shared device: the message is in Drafts or was never stored.
          await removeOutboxMutation(user(), rowId);
          throw new MailError(pending.kind === "submit" ? "notSentSavedAsDraft" : "notSent");
        }
        if (input.draftId) storedDrafts.delete(input.draftId);
      } finally {
        awaited.delete(rowId);
      }
    });

  const rememberAttachments = (accountId: string, body: JmapEmailBody) => {
    for (const [key, file] of attachmentFiles(accountId, body)) attachments.set(key, file);
  };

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
            properties: ["id", "bodyValues", "textBody", "htmlBody", "attachments"],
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

  /**
   * One page of mail older than what the list holds for a folder (past the preview window), read
   * from the server while scrolling. False when there is nothing older or no connection.
   */
  const loadOlder = async (uiMailboxId: string): Promise<boolean> => {
    const target = jmapMailboxOf(uiMailboxId);
    if (!target || !readBrowserOnline()) return false;
    const state = accounts.get(target.accountId);
    if (!state) return false;
    let oldest: string | null = null;
    for (const email of state.emails.values()) {
      if (!email.mailboxIds[target.mailboxId]) continue;
      if (oldest === null || email.receivedAt < oldest) oldest = email.receivedAt;
    }
    const filter = oldest
      ? { inMailbox: target.mailboxId, before: oldest }
      : { inMailbox: target.mailboxId };
    const responses = await call([
      [
        "Email/query",
        {
          accountId: target.accountId,
          filter,
          sort: [{ property: "receivedAt", isAscending: false }],
          limit: OLDER_PAGE,
        },
        "q",
      ],
      [
        "Email/get",
        {
          accountId: target.accountId,
          "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
          properties: MAIL_META_PROPERTIES,
        },
        "g",
      ],
    ]);
    const list = expect<{ list: JmapEmailMeta[] }>(responses, "g").list.filter(
      (email) => !state.emails.has(email.id),
    );
    if (list.length === 0) return false;
    const extra = older.get(target.accountId) ?? new Map<string, JmapEmailMeta>();
    for (const email of list) {
      extra.set(email.id, email);
      state.emails.set(email.id, email);
    }
    older.set(target.accountId, extra);
    notify();
    return true;
  };

  const downloadAttachment = async (attachmentId: string) => {
    const known = attachments.get(attachmentId);
    if (!known) throw new MailError("notFound");
    const url = attachmentDownloadUrl(client.session.downloadUrl, known);
    const res = await wgwFetch(toApiRelativePath(url));
    if (!res.ok) throw new MailError("serverFail");
    saveBlob(await res.blob(), known.name);
  };

  return {
    load,
    subscribe,
    operations: {
      createMailbox,
      updateThreads,
      deleteThreads,
      sendMessage,
      saveDraft,
      loadThread,
      loadOlder,
      downloadAttachment,
      subscribeNotices,
    },
  };
}

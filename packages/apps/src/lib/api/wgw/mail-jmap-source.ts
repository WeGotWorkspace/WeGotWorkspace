import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { wgwFetch } from "@/lib/api/wgw/http";
import {
  groupThreads,
  mapAccount,
  mapBody,
  mapMailboxes,
  mapThread,
  splitAccount,
  uiMessageId,
  type JmapEmailBody,
  type JmapEmailMeta,
  type JmapMailboxRecord,
  type MailBodyView,
  type MailSessionAccount,
  type MailThreadGroup,
} from "@/lib/api/wgw/mail-jmap-mapping";
import {
  emailCreateBody,
  MailSetError,
  needsUpload,
  patchedEmail,
  threadPatches,
} from "@/lib/api/wgw/mail-jmap-writes";
import { saveBlob } from "@/lib/files/save-blob";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import { CORE_CAPABILITY, type JmapInvocation } from "@/lib/jmap-client/core/types";
import type {
  MailAPIOperations,
  MailAddress,
  MailMailbox,
  MailSendInput,
  MailThread,
  MailThreadPatch,
  MailUIData,
} from "@/lib/models/mail-types";
import {
  backgroundSyncPacer,
  isRateLimitedError,
  retryAfterMsFromError,
} from "@/lib/offline/core/background-sync-pacer";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { readOfflineUsername, rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import {
  listOutboxMutationsForDomain,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import { mailWindows, storagePolicy } from "@/lib/offline/core/storage-policy";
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
  readMailOutboxNotices,
  removeMailSendNotice,
  takeMailOutboxNotices,
  type MailOutboxNotice,
  type MailOutboxPayload,
} from "@/lib/offline/mail/mail-outbox";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import {
  dropLostMailboxes,
  MAIL_BODY_MAX_BYTES,
  MAIL_META_PROPERTIES,
  prefetchMailBodies,
  syncMailAccount,
  type MailJmapCall,
} from "@/lib/offline/mail/mail-sync";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

export { MailSetError } from "@/lib/api/wgw/mail-jmap-writes";

export const MAIL_IETF_CAPABILITY = "urn:ietf:params:jmap:mail";
export const SUBMISSION_CAPABILITY = "urn:ietf:params:jmap:submission";
export const MAIL_ACCOUNT_CAPABILITY = "https://wegotworkspace.org/jmap/mail-account";
const USING = [CORE_CAPABILITY, MAIL_IETF_CAPABILITY, SUBMISSION_CAPABILITY];

/** Older mail past the preview window, read on demand while scrolling (not kept on the device). */
const OLDER_PAGE = 100;
/** Fill pages one load waits for; the rest arrive in the background. */
const FIRST_LOAD_PAGES = 1;

type AccountState = {
  account: MailSessionAccount;
  mailboxes: JmapMailboxRecord[];
  emails: Map<string, JmapEmailMeta>;
};

type SetAnswer = {
  created?: Record<string, { id: string }> | null;
  notCreated?: Record<string, { type: string; description?: string }> | null;
};

export type MailLiveData = MailUIData & { session: WorkspaceSession };

export type MailJmapSource = {
  /** Every mail account the user may use, from the device first and then the server. */
  load: () => Promise<MailLiveData>;
  /** Data that arrives after a load (more of a first fill). Answers the unsubscribe. */
  subscribe: (listener: (data: MailLiveData) => void) => () => void;
  /**
   * Queued changes the server refused after they left the screen that made them (an offline send,
   * a flag): heard once, then forgotten. Answers the unsubscribe.
   */
  subscribeNotices?: (listener: (notices: MailOutboxNotice[]) => void) => () => void;
  operations: MailAPIOperations;
};

function sessionAccounts(client: JmapClient): MailSessionAccount[] {
  const out: MailSessionAccount[] = [];
  for (const [id, account] of Object.entries(client.session.accounts)) {
    if (!(MAIL_IETF_CAPABILITY in account.accountCapabilities)) continue;
    const meta = (account.accountCapabilities[MAIL_ACCOUNT_CAPABILITY] ?? {}) as Partial<{
      kind: "personal" | "team";
      teamSlug: string | null;
      teamName: string | null;
      email: string;
      displayName: string;
    }>;
    out.push({
      id,
      kind: meta.kind ?? (account.isPersonal ? "personal" : "team"),
      teamSlug: meta.teamSlug ?? null,
      teamName: meta.teamName ?? null,
      email: meta.email ?? account.name,
      displayName: meta.displayName ?? account.name,
    });
  }
  // The personal mailbox first, then the Teams by name.
  return out.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === "personal"
        ? -1
        : 1
      : (a.teamName ?? "").localeCompare(b.teamName ?? ""),
  );
}

function mailboxOrder(a: JmapMailboxRecord, b: JmapMailboxRecord): number {
  const rank = (mailbox: JmapMailboxRecord) =>
    mailbox.role === "inbox" ? 0 : mailbox.role ? 1 : 2;
  return (
    rank(a) - rank(b) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
  );
}

/** Whether a failed connect means "no network" rather than "signed out" or a broken server. */
function looksOffline(error: unknown): boolean {
  if (!readBrowserOnline()) return true;
  if (error instanceof JmapRequestError) return error.status === undefined;
  return error instanceof TypeError;
}

/** The preview of a message that waits in the outbox, from the `Email/set` create it will send. */
function pendingEmail(payload: Extract<MailOutboxPayload, { kind: "send" }>): JmapEmailMeta {
  const create = payload.create as Partial<JmapEmailMeta> & {
    bodyValues?: Record<string, { value?: string }>;
  };
  const messageId = create.messageId?.[0] ?? payload.subject;
  const id = `outbox:${messageId}`;
  const box = payload.sent ?? payload.drafts ?? "";
  return {
    id,
    blobId: "",
    threadId: id,
    mailboxIds: box ? { [box]: true } : {},
    keywords: { $seen: true },
    size: 0,
    receivedAt: create.sentAt ?? new Date().toISOString(),
    messageId: create.messageId ?? null,
    inReplyTo: create.inReplyTo ?? null,
    references: create.references ?? null,
    from: create.from ?? null,
    to: create.to ?? null,
    cc: create.cc ?? null,
    subject: payload.subject,
    preview: (create.bodyValues?.text?.value ?? "").slice(0, 200),
  };
}

function firstNotCreated(answer: SetAnswer): MailSetError {
  const failed = answer.notCreated ? Object.values(answer.notCreated)[0] : undefined;
  return new MailSetError(failed?.type ?? "serverFail", failed?.description);
}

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
  const storedDrafts = new Map<string, { accountId: string; emailId: string }>();
  /** Saves and sends of one draft run one after another. */
  const draftQueues = new Map<string, Promise<unknown>>();
  /** Snoozing is kept on this device only: IMAP has no place for it. */
  const snoozes = new Map<string, string>();
  const listeners = new Set<(data: MailLiveData) => void>();
  const noticeListeners = new Set<(notices: MailOutboxNotice[]) => void>();
  /** Outbox rows a send is waiting on: their notice is that send's to report. */
  const awaited = new Set<string>();
  let background: Promise<void> | null = null;

  const call: MailJmapCall = async (calls: JmapInvocation[]) => {
    const response = await client.request(calls, USING);
    const out = new Map<string, [string, unknown]>();
    for (const [name, args, id] of response.methodResponses) out.set(id, [name, args]);
    return out;
  };
  const expect = <T>(responses: Map<string, [string, unknown]>, id: string): T => {
    const entry = responses.get(id);
    if (!entry) throw new JmapRequestError(`No response for ${id}`);
    if (entry[0] === "error") {
      const args = entry[1] as { type?: string; description?: string };
      throw new MailSetError(args.type ?? "serverFail", args.description);
    }
    return entry[1] as T;
  };
  const user = (): string => {
    if (!username) throw new MailSetError("accountNotFound");
    return username;
  };
  const windowsOf = (account: MailSessionAccount) => mailWindows(account.id, account.kind);

  const layPending = (states: Map<string, AccountState>, payload: MailOutboxPayload) => {
    const state = states.get(payload.accountId);
    if (!state) return;
    if (payload.kind === "update") {
      for (const [emailId, changes] of Object.entries(payload.update)) {
        const email = state.emails.get(emailId);
        if (email) state.emails.set(emailId, patchedEmail(email, changes));
      }
    } else if (payload.kind === "destroy") {
      for (const id of payload.ids) state.emails.delete(id);
    } else if (payload.kind === "send") {
      // Written here and not sent yet: it shows where it will land, so a reload does not lose it.
      const pending = pendingEmail(payload);
      state.emails.set(pending.id, pending);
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
    for (const payload of await pendingMailWrites(name)) layPending(next, payload);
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
        threads.push(mapThread(group, bodies, snoozes.get(group.uiId) ?? null));
      }
      for (const email of state.emails.values()) {
        for (const person of [...(email.from ?? []), ...(email.to ?? []), ...(email.cc ?? [])]) {
          const key = person.email.toLowerCase();
          if (!contacts.has(key) && contacts.size < 500) {
            contacts.set(
              key,
              person.name ? { name: person.name, email: person.email } : { email: person.email },
            );
          }
        }
      }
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

  /** The rest of a first fill, then bodies inside the full window; paced, one run at a time. */
  const runBackground = () => {
    if (background || !online) return;
    const pacer = backgroundSyncPacer();
    const paced = async <T>(priority: "first" | "bulk", task: () => Promise<T>): Promise<T> => {
      await pacer.acquire(undefined, priority);
      try {
        const out = await task();
        pacer.reportSuccess();
        return out;
      } catch (error) {
        if (isRateLimitedError(error)) pacer.reportRateLimited(retryAfterMsFromError(error));
        throw error;
      }
    };
    background = (async () => {
      const name = user();
      for (const state of [...accounts.values()]) {
        for (let done = false; !done;) {
          const result = await paced("first", () =>
            syncMailAccount(name, state.account, call, {
              windows: windowsOf(state.account),
              maxPages: 1,
            }),
          );
          done = result.done;
          if (result.changed) {
            await readStore();
            notify();
          }
        }
      }
      if (storagePolicy("mail").mode !== "full") return;
      for (const state of [...accounts.values()]) {
        const batch = () =>
          prefetchMailBodies(name, state.account.id, call, windowsOf(state.account));
        // One batch per paced turn until the window holds every body.
        while ((await paced("bulk", batch)) > 0);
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
    await flushMailOutbox(name, call).catch(() => {});
    await deliverNotices().catch(() => {});
    await Promise.all(
      found.map(async (account) => {
        try {
          await pruneMailWindows(name, account.id, windowsOf(account));
          await syncMailAccount(name, account, call, {
            windows: windowsOf(account),
            maxPages: FIRST_LOAD_PAGES,
          });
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
    return liveData();
  };

  const subscribe = (listener: (data: MailLiveData) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const subscribeNotices = (listener: (notices: MailOutboxNotice[]) => void) => {
    noticeListeners.add(listener);
    void deliverNotices().catch(() => {});
    return () => {
      noticeListeners.delete(listener);
    };
  };

  const jmapMailboxOf = (uiMailboxId: string): { accountId: string; mailboxId: string } | null => {
    const { accountId, rest } = splitAccount(uiMailboxId);
    const state = accounts.get(accountId);
    if (!state) return null;
    const mapped = mapMailboxes(accountId, state.mailboxes);
    const index = mapped.findIndex((mailbox) => mailbox.id === uiMailboxId);
    if (index >= 0) return { accountId, mailboxId: state.mailboxes[index].id };
    return state.mailboxes.some((mailbox) => mailbox.id === rest)
      ? { accountId, mailboxId: rest }
      : null;
  };

  const roleMailbox = (accountId: string, role: string): string | null =>
    accounts.get(accountId)?.mailboxes.find((mailbox) => mailbox.role === role)?.id ?? null;

  /**
   * Queue a write and show it at once (memory only: the mirror keeps what the server said, and a
   * reload lays the queued writes over it again, so a refused write leaves no trace), then send
   * it when the connection allows.
   */
  const queue = async (payload: MailOutboxPayload): Promise<string> => {
    const name = user();
    const state = accounts.get(payload.accountId);
    const extra = older.get(payload.accountId);
    if (state && payload.kind === "update") {
      for (const [emailId, changes] of Object.entries(payload.update)) {
        const email = state.emails.get(emailId);
        if (!email) continue;
        const next = patchedEmail(email, changes);
        state.emails.set(emailId, next);
        if (extra?.has(emailId)) extra.set(emailId, next);
      }
    } else if (state && payload.kind === "destroy") {
      for (const id of payload.ids) {
        state.emails.delete(id);
        extra?.delete(id);
      }
    }
    const rowId = await queueMailWrite(name, payload);
    rebuild();
    return rowId;
  };

  /** Hand the notices nobody waits for to whoever listens; they stay stored until someone does. */
  const deliverNotices = async () => {
    if (!username || noticeListeners.size === 0) return;
    const taken = await takeMailOutboxNotices(username, awaited);
    if (taken.length === 0) return;
    for (const listener of noticeListeners) listener(taken);
  };

  /** After a flush that sent something: bring the device in step with the server, then tell. */
  const settleFlush = async (counts: { flushed: number; failed: number } | undefined) => {
    if (counts && counts.flushed > 0 && username && !background) {
      const name = username;
      await Promise.all(
        [...accounts.values()].map((state) =>
          syncMailAccount(name, state.account, call, {
            windows: windowsOf(state.account),
            maxPages: FIRST_LOAD_PAGES,
          }).catch(() => undefined),
        ),
      );
    }
    if (counts && counts.flushed > 0) {
      await readStore();
      notify();
    }
    await deliverNotices();
  };

  const flushSoon = () => {
    if (!username || !readBrowserOnline()) return;
    void flushMailOutbox(username, call)
      .then(settleFlush)
      .catch(() => {});
  };

  const updateThreads = async (ids: string[], patch: MailThreadPatch) => {
    for (const id of ids) {
      if (patch.snoozedUntil === undefined || !groups.has(id)) continue;
      if (patch.snoozedUntil) snoozes.set(id, patch.snoozedUntil);
      else snoozes.delete(id);
    }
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
    if (!state) throw new MailSetError("accountNotFound");
    const answered = input.threadId ? groups.get(input.threadId) : undefined;
    const uploadUrl = client.session.uploadUrl;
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

  /** Drafts are stored whole each time (online): the new one replaces the one saved before. */
  const saveDraft = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      const drafts = roleMailbox(input.accountId, "drafts");
      if (!drafts) return;
      const previous = input.draftId ? storedDrafts.get(input.draftId) : undefined;
      const create = await createBody(input, drafts, true);
      const responses = await call([
        [
          "Email/set",
          {
            accountId: input.accountId,
            create: { d: create },
            ...(previous && previous.accountId === input.accountId
              ? { destroy: [previous.emailId] }
              : {}),
          },
          "s",
        ],
      ]);
      const result = expect<SetAnswer>(responses, "s");
      const created = result.created?.d;
      if (!created) throw firstNotCreated(result);
      if (input.draftId) {
        storedDrafts.set(input.draftId, { accountId: input.accountId, emailId: created.id });
      }
    });

  const queuedRow = async (rowId: string): Promise<MailOutboxPayload | null> => {
    const rows = await listOutboxMutationsForDomain(user(), MAIL_DOMAIN);
    const row = rows.find((entry) => entry.id === rowId);
    return row ? (JSON.parse(row.payload) as MailOutboxPayload) : null;
  };

  /**
   * A send is an outbox row: stored in Drafts, submitted, and on success moved to Sent. On an own
   * device it waits for the connection when there is none. On a shared device (`off`) nothing is
   * kept, so a send needs the connection and fails at once without one; a send that did not go
   * through there says whether it is in Drafts. Send later is not offered by the server: such a
   * message stays in Drafts (#401 gap).
   */
  const sendMessage = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      if (input.sendAt) {
        await saveDraft({ ...input, draftId: undefined });
        return;
      }
      const shared = storagePolicy("mail").mode === "off";
      if (!readBrowserOnline() && (shared || needsUpload(input, attachments))) {
        throw new MailSetError(
          "offline",
          shared
            ? "Sending needs a connection on a shared device."
            : "Attachments are uploaded when you send; that needs a connection.",
        );
      }
      const accountId = input.accountId;
      const drafts = roleMailbox(accountId, "drafts");
      const sent = roleMailbox(accountId, "sent");
      const holding = drafts ?? sent;
      if (!holding) {
        throw new MailSetError("notFound", "This mailbox has no Drafts or Sent folder.");
      }
      const previous = input.draftId ? storedDrafts.get(input.draftId) : undefined;
      const body = await createBody(input, holding, drafts !== null);
      // The message names itself, so a send whose answer was lost can be found again, not repeated.
      const domain = accounts.get(accountId)?.account.email.split("@")[1] ?? "wgw.invalid";
      const create = { ...body, messageId: [`${crypto.randomUUID()}@${domain}`] };
      if (input.draftId) storedDrafts.delete(input.draftId);
      const rowId = await queue({
        kind: "send",
        accountId,
        drafts,
        sent,
        subject: input.subject,
        create,
        replaces: previous && previous.accountId === accountId ? previous.emailId : null,
      });
      // Without a connection an own device keeps the message and sends it later.
      if (!shared && !readBrowserOnline()) return;
      awaited.add(rowId);
      let counts: Awaited<ReturnType<typeof flushMailOutbox>>;
      try {
        counts = await flushMailOutbox(user(), call).catch(() => undefined);
        const pending = await queuedRow(rowId);
        if (pending && shared) {
          // Nothing waits on a shared device: the message is in Drafts or was never stored.
          await removeOutboxMutation(user(), rowId);
          throw new MailSetError(pending.kind === "submit" ? "notSentSavedAsDraft" : "notSent");
        }
        // A refusal for good brings the composer back with the text, as an online send always did.
        const notice = (await readMailOutboxNotices(user())).find(
          (entry) => entry.kind === "notSent" && entry.rowId === rowId,
        );
        if (notice?.kind === "notSent") {
          await removeMailSendNotice(user(), rowId);
          throw new MailSetError(
            notice.savedAsDraft ? "notSentSavedAsDraft" : "notSent",
            notice.reason,
          );
        }
      } finally {
        awaited.delete(rowId);
      }
      void settleFlush(counts).catch(() => {});
    });

  const rememberAttachments = (accountId: string, body: JmapEmailBody) => {
    for (const part of body.attachments) {
      if (!part.blobId) continue;
      attachments.set(`${accountId}:${part.blobId}`, {
        accountId,
        blobId: part.blobId,
        name: part.name || "attachment",
        type: part.type,
      });
    }
  };

  /** Keep what a thread fetched on the device when the message is inside the full-message window. */
  const keepBodies = async (accountId: string, fetched: JmapEmailBody[]) => {
    const state = accounts.get(accountId);
    if (!state || !username || storagePolicy("mail").mode !== "full") return;
    const cutoff = mailWindowCutoffs(windowsOf(state.account)).full;
    const rows = fetched.flatMap((body) => {
      const email = state.emails.get(body.id);
      if (!email || (cutoff !== null && email.receivedAt < cutoff)) return [];
      const size = JSON.stringify(body).length;
      return size > MAIL_BODY_MAX_BYTES
        ? []
        : [{ id: body.id, receivedAt: email.receivedAt, body }];
    });
    if (rows.length > 0) await putMailBodies(username, accountId, rows).catch(() => {});
  };

  /** Bodies from the device first, then (online) from the server; offline a thread shows previews. */
  const loadThread = async (threadId: string): Promise<MailThread | null> => {
    const group = groups.get(threadId);
    if (!group) return null;
    const accountId = group.accountId;
    let missing = [...group.emails, ...group.shown]
      .map((email) => email.id)
      // A message still in the outbox has no body on the server yet.
      .filter((id) => !id.startsWith("outbox:") && !bodies.has(uiMessageId(accountId, id)));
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
      const fetched = expect<{ list: JmapEmailBody[] }>(responses, "b").list;
      for (const body of fetched) {
        bodies.set(uiMessageId(accountId, body.id), mapBody(accountId, body));
        rememberAttachments(accountId, body);
      }
      await keepBodies(accountId, fetched);
    }
    const current = groups.get(threadId);
    return current ? mapThread(current, bodies, snoozes.get(threadId) ?? null) : null;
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
    if (!known) throw new MailSetError("notFound");
    const url = client.session.downloadUrl
      .replace(/\{accountId\}/g, encodeURIComponent(known.accountId))
      .replace(/\{blobId\}/g, encodeURIComponent(known.blobId))
      .replace(/\{name\}/g, encodeURIComponent(known.name))
      .replace(/\{type\}/g, encodeURIComponent(known.type));
    const res = await wgwFetch(toApiRelativePath(url));
    if (!res.ok) throw new MailSetError("serverFail");
    saveBlob(await res.blob(), known.name);
  };

  return {
    load,
    subscribe,
    subscribeNotices,
    operations: {
      createMailbox,
      updateThreads,
      deleteThreads,
      sendMessage,
      saveDraft,
      loadThread,
      loadOlder,
      downloadAttachment,
    },
  };
}

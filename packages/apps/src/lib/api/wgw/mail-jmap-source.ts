import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { wgwFetch } from "@/lib/api/wgw/http";
import {
  groupThreads,
  keywordTags,
  mapAccount,
  mapBody,
  mapMailboxes,
  mapThread,
  splitAccount,
  type JmapEmailBody,
  type JmapEmailMeta,
  type JmapMailboxRecord,
  type MailBodyView,
  type MailSessionAccount,
  type MailThreadGroup,
} from "@/lib/api/wgw/mail-jmap-mapping";
import { saveBlob } from "@/lib/files/save-blob";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import { CORE_CAPABILITY, type JmapInvocation } from "@/lib/jmap-client/core/types";
import { mailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import type {
  MailAPIOperations,
  MailAddress,
  MailAttachment,
  MailMailbox,
  MailSendInput,
  MailThread,
  MailThreadPatch,
  MailUIData,
} from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

export const MAIL_IETF_CAPABILITY = "urn:ietf:params:jmap:mail";
export const SUBMISSION_CAPABILITY = "urn:ietf:params:jmap:submission";
export const MAIL_ACCOUNT_CAPABILITY = "https://wegotworkspace.org/jmap/mail-account";
const USING = [CORE_CAPABILITY, MAIL_IETF_CAPABILITY, SUBMISSION_CAPABILITY];

/** Newest messages read per mailbox. Older mail is not listed yet (a known gap of #401). */
const PER_MAILBOX = 100;
/** Folders read on a load; the server logs in to IMAP for each stale one. */
const MAX_MAILBOXES = 40;

const META_PROPERTIES = [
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

type AccountState = {
  account: MailSessionAccount;
  mailboxes: JmapMailboxRecord[];
  emails: Map<string, JmapEmailMeta>;
};

export type MailLiveData = MailUIData & { session: WorkspaceSession };

export type MailJmapSource = {
  /** Every mail account the user may use, with the newest mail of each mailbox. */
  load: () => Promise<MailLiveData>;
  operations: MailAPIOperations;
};

export class MailSetError extends Error {
  readonly type: string;

  constructor(type: string, description?: string) {
    super(description ? `${type}: ${description}` : type);
    this.type = type;
  }
}

type SetResult = {
  created?: Record<string, { id: string } & Record<string, unknown>> | null;
  notCreated?: Record<string, { type: string; description?: string }> | null;
  notUpdated?: Record<string, { type: string; description?: string }> | null;
  notDestroyed?: Record<string, { type: string; description?: string }> | null;
};

function firstSetError(result: SetResult): MailSetError | null {
  for (const bucket of [result.notCreated, result.notUpdated, result.notDestroyed]) {
    const first = bucket ? Object.values(bucket)[0] : undefined;
    if (first) return new MailSetError(first.type, first.description);
  }
  return null;
}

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

/**
 * Mail over JMAP (#401): the server speaks IMAP and SMTP to the user's mail provider and keeps
 * only a small index. One instance per page; ids it hands the UI carry their account.
 */
export function createMailJmapSource(
  client: JmapClient = new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  }),
): MailJmapSource {
  const accounts = new Map<string, AccountState>();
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

  const call = async <T>(calls: JmapInvocation[]): Promise<Map<string, [string, T]>> => {
    const response = await client.request(calls, USING);
    const out = new Map<string, [string, T]>();
    for (const [name, args, id] of response.methodResponses) out.set(id, [name, args as T]);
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

  const loadAccount = async (account: MailSessionAccount): Promise<AccountState> => {
    const accountId = account.id;
    const first = await call<{ list: JmapMailboxRecord[] }>([
      ["Mailbox/get", { accountId, ids: null }, "m"],
    ]);
    const mailboxes = expect<{ list: JmapMailboxRecord[] }>(first, "m").list.sort(mailboxOrder);
    const read = mailboxes.slice(0, MAX_MAILBOXES);
    const calls: JmapInvocation[] = [];
    read.forEach((mailbox, index) => {
      calls.push([
        "Email/query",
        {
          accountId,
          filter: { inMailbox: mailbox.id },
          sort: [{ property: "receivedAt", isAscending: false }],
          limit: PER_MAILBOX,
        },
        `q${index}`,
      ]);
      calls.push([
        "Email/get",
        {
          accountId,
          "#ids": { resultOf: `q${index}`, name: "Email/query", path: "/ids" },
          properties: META_PROPERTIES,
        },
        `g${index}`,
      ]);
    });
    const emails = new Map<string, JmapEmailMeta>();
    if (calls.length > 0) {
      const responses = await call<{ list?: JmapEmailMeta[] }>(calls);
      read.forEach((_, index) => {
        const entry = responses.get(`g${index}`);
        // One folder that fails (gone, or the server cannot read it) leaves the others.
        if (!entry || entry[0] === "error") return;
        for (const email of entry[1].list ?? []) emails.set(email.id, email);
      });
    }
    return { account, mailboxes, emails };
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

  const load = async (): Promise<MailLiveData> => {
    await client.connect();
    const found = sessionAccounts(client);
    const loaded = await Promise.all(
      found.map(async (account) => {
        try {
          return await loadAccount(account);
        } catch {
          // A mailbox that cannot be read right now still shows, without mail.
          return { account, mailboxes: [], emails: new Map<string, JmapEmailMeta>() };
        }
      }),
    );
    accounts.clear();
    for (const state of loaded) accounts.set(state.account.id, state);
    const data = rebuild();
    const personal = found.find((account) => account.kind === "personal");
    return {
      ...data,
      session: {
        user: {
          displayName: personal?.displayName || client.session.username,
          email: personal?.email,
          username: client.session.username,
        },
      },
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

  /** One Email/set per account; throws the first item that failed. */
  const emailSet = async (
    accountId: string,
    args: { update?: Record<string, Record<string, unknown>>; destroy?: string[] },
  ) => {
    if (!args.update && !args.destroy?.length) return;
    const responses = await call<SetResult>([["Email/set", { accountId, ...args }, "s"]]);
    const result = expect<SetResult>(responses, "s");
    const failed = firstSetError(result);
    if (failed) throw failed;
  };

  const updateThreads = async (ids: string[], patch: MailThreadPatch) => {
    const perAccount = new Map<string, Record<string, Record<string, unknown>>>();
    const patchFor = (accountId: string, emailId: string) => {
      const update = perAccount.get(accountId) ?? {};
      perAccount.set(accountId, update);
      return (update[emailId] ??= {});
    };
    for (const id of ids) {
      const group = groups.get(id);
      if (!group) continue;
      if (patch.snoozedUntil !== undefined) {
        if (patch.snoozedUntil) snoozes.set(id, patch.snoozedUntil);
        else snoozes.delete(id);
      }
      if (patch.mailboxId && patch.mailboxId !== group.uiMailboxId) {
        const target = jmapMailboxOf(patch.mailboxId);
        if (!target || target.accountId !== group.accountId) throw new MailSetError("notFound");
        for (const email of group.emails) {
          patchFor(group.accountId, email.id).mailboxIds = { [target.mailboxId]: true };
        }
      }
      if (patch.starred !== undefined) {
        for (const email of group.emails) {
          patchFor(group.accountId, email.id)["keywords/$flagged"] = patch.starred ? true : null;
        }
      }
      if (patch.read === true) {
        for (const email of group.emails) {
          if (!email.keywords.$seen) patchFor(group.accountId, email.id)["keywords/$seen"] = true;
        }
      } else if (patch.read === false) {
        const latest = group.emails[group.emails.length - 1];
        if (latest) patchFor(group.accountId, latest.id)["keywords/$seen"] = null;
      }
      if (patch.tags) {
        const wanted = new Set(patch.tags);
        for (const email of group.emails) {
          const current = new Set(keywordTags(email.keywords));
          for (const tag of wanted) {
            if (!current.has(tag)) patchFor(group.accountId, email.id)[`keywords/${tag}`] = true;
          }
          for (const tag of current) {
            if (!wanted.has(tag)) patchFor(group.accountId, email.id)[`keywords/${tag}`] = null;
          }
        }
      }
    }
    for (const [accountId, update] of perAccount) {
      if (Object.keys(update).length === 0) continue;
      await emailSet(accountId, { update });
      applyLocally(accountId, update);
    }
  };

  /** Keeps the cache in step with a write that worked, until the next load. */
  const applyLocally = (accountId: string, update: Record<string, Record<string, unknown>>) => {
    const state = accounts.get(accountId);
    if (!state) return;
    for (const [emailId, changes] of Object.entries(update)) {
      const email = state.emails.get(emailId);
      if (!email) continue;
      const next: JmapEmailMeta = { ...email, keywords: { ...email.keywords } };
      for (const [path, value] of Object.entries(changes)) {
        if (path === "mailboxIds") next.mailboxIds = value as Record<string, boolean>;
        if (path.startsWith("keywords/")) {
          const keyword = path.slice("keywords/".length);
          if (value) next.keywords[keyword] = true;
          else delete next.keywords[keyword];
        }
      }
      state.emails.set(emailId, next);
    }
    rebuild();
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
      await emailSet(accountId, { destroy });
      const state = accounts.get(accountId);
      for (const id of destroy) state?.emails.delete(id);
    }
    rebuild();
  };

  const createMailbox: NonNullable<MailAPIOperations["createMailbox"]> = async ({
    accountId,
    parentId,
    name,
  }) => {
    const parent = parentId ? jmapMailboxOf(parentId) : null;
    const responses = await call<SetResult>([
      [
        "Mailbox/set",
        { accountId, create: { m: { name, parentId: parent?.mailboxId ?? null } } },
        "s",
      ],
    ]);
    const result = expect<SetResult>(responses, "s");
    const failed = firstSetError(result);
    if (failed) throw failed;
    const created = result.created?.m;
    if (!created) throw new MailSetError("serverFail");
    const record: JmapMailboxRecord = {
      id: created.id,
      name,
      parentId: parent?.mailboxId ?? null,
      role: null,
    };
    accounts.get(accountId)?.mailboxes.push(record);
    return {
      id: `${accountId}:${created.id}`,
      accountId,
      role: null,
      name,
      parentId: parentId ?? null,
    };
  };

  const uploadFile = async (accountId: string, file: File): Promise<string> => {
    const url = client.session.uploadUrl.replace(/\{accountId\}/g, encodeURIComponent(accountId));
    const res = await wgwFetch(toApiRelativePath(url), {
      method: "POST",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) throw new MailSetError(res.status === 413 ? "tooLarge" : "serverFail");
    const payload = (await res.json()) as { blobId?: string };
    if (!payload.blobId) throw new MailSetError("serverFail");
    return payload.blobId;
  };

  /** Attachments as JMAP parts: picked files are uploaded, forwarded ones keep their blob. */
  const attachmentParts = async (accountId: string, list: readonly MailAttachment[]) => {
    const parts = [];
    for (const attachment of list) {
      const known = attachments.get(attachment.id);
      if (known) {
        parts.push({
          blobId: known.blobId,
          name: known.name,
          type: known.type,
          disposition: "attachment",
        });
        continue;
      }
      const file = mailAttachmentFile(attachment.id);
      if (!file)
        throw new MailSetError("invalidProperties", "An attachment is no longer available.");
      parts.push({
        blobId: await uploadFile(accountId, file),
        name: attachment.name,
        type: attachment.contentType,
        disposition: "attachment",
      });
    }
    return parts;
  };

  const emailCreate = async (input: MailSendInput, mailboxId: string, draft: boolean) => {
    const state = accounts.get(input.accountId);
    if (!state) throw new MailSetError("accountNotFound");
    const answered = input.threadId ? groups.get(input.threadId) : undefined;
    const last = answered ? answered.emails[answered.emails.length - 1] : undefined;
    const references = last
      ? [...(last.references ?? []), ...(last.messageId ?? [])].slice(-20)
      : null;
    const recipients = (list: MailAddress[]) =>
      list.map((person) =>
        person.name ? { name: person.name, email: person.email } : { email: person.email },
      );
    return {
      mailboxIds: { [mailboxId]: true },
      keywords: draft ? { $draft: true, $seen: true } : { $seen: true },
      from: [{ name: state.account.displayName, email: state.account.email }],
      to: recipients(input.to),
      cc: recipients(input.cc),
      bcc: recipients(input.bcc),
      subject: input.subject,
      ...(last?.messageId ? { inReplyTo: last.messageId } : {}),
      ...(references && references.length ? { references } : {}),
      htmlBody: [{ partId: "html", type: "text/html" }],
      textBody: [{ partId: "text", type: "text/plain" }],
      bodyValues: { html: { value: input.html || "<p></p>" }, text: { value: input.text } },
      attachments: await attachmentParts(input.accountId, input.attachments),
    };
  };

  const inDraftQueue = <T>(draftId: string | undefined, task: () => Promise<T>): Promise<T> => {
    if (!draftId) return task();
    const previous = draftQueues.get(draftId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    draftQueues.set(draftId, next);
    return next;
  };

  /** Drafts are stored whole each time: the new one replaces the one saved before. */
  const saveDraft = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      const drafts = roleMailbox(input.accountId, "drafts");
      if (!drafts) return;
      const previous = input.draftId ? storedDrafts.get(input.draftId) : undefined;
      const create = await emailCreate(input, drafts, true);
      const responses = await call<SetResult>([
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
      const result = expect<SetResult>(responses, "s");
      const created = result.created?.d;
      if (!created) throw firstSetError(result) ?? new MailSetError("serverFail");
      if (input.draftId)
        storedDrafts.set(input.draftId, { accountId: input.accountId, emailId: created.id });
    });

  /**
   * Stores the message in Drafts, submits it, and on success moves it to Sent (RFC 8621
   * `onSuccessUpdateEmail`). The draft saved for it before is removed in the same request.
   * Send later is not offered by the server: such a message stays in Drafts (#401 gap).
   */
  const sendMessage = (input: MailSendInput) =>
    inDraftQueue(input.draftId, async () => {
      if (input.sendAt) {
        await saveDraft({ ...input, draftId: undefined });
        return;
      }
      const accountId = input.accountId;
      const drafts = roleMailbox(accountId, "drafts");
      const sent = roleMailbox(accountId, "sent");
      const holding = drafts ?? sent;
      if (!holding)
        throw new MailSetError("notFound", "This mailbox has no Drafts or Sent folder.");
      const previous = input.draftId ? storedDrafts.get(input.draftId) : undefined;
      const create = await emailCreate(input, holding, drafts !== null);
      const onSuccess: Record<string, unknown> =
        sent && drafts
          ? {
              [`mailboxIds/${drafts}`]: null,
              [`mailboxIds/${sent}`]: true,
              "keywords/$draft": null,
            }
          : { "keywords/$draft": null };
      const responses = await call<SetResult>([
        [
          "Email/set",
          {
            accountId,
            create: { m: create },
            ...(previous && previous.accountId === accountId
              ? { destroy: [previous.emailId] }
              : {}),
          },
          "e",
        ],
        [
          "EmailSubmission/set",
          {
            accountId,
            create: { s: { identityId: "i1", emailId: "#m" } },
            onSuccessUpdateEmail: { "#s": onSuccess },
          },
          "u",
        ],
      ]);
      const created = expect<SetResult>(responses, "e");
      if (!created.created?.m) throw firstSetError(created) ?? new MailSetError("serverFail");
      if (input.draftId) storedDrafts.delete(input.draftId);
      const submitted = expect<SetResult>(responses, "u");
      const failed = firstSetError(submitted);
      if (failed) {
        // Not sent: the message waits in Drafts, so nothing typed is lost.
        if (input.draftId) {
          storedDrafts.set(input.draftId, { accountId, emailId: created.created.m.id });
        }
        throw failed;
      }
    });

  const loadThread = async (threadId: string): Promise<MailThread | null> => {
    const group = groups.get(threadId);
    if (!group) return null;
    const accountId = group.accountId;
    const missing = [...group.emails, ...group.shown]
      .map((email) => email.id)
      .filter((id) => !bodies.has(`${accountId}:${id}`));
    if (missing.length > 0) {
      const responses = await call<{ list: JmapEmailBody[] }>([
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
      for (const body of expect<{ list: JmapEmailBody[] }>(responses, "b").list) {
        const view = mapBody(accountId, body);
        bodies.set(`${accountId}:${body.id}`, view);
        for (const part of body.attachments) {
          if (!part.blobId) continue;
          attachments.set(`${accountId}:${part.blobId}`, {
            accountId,
            blobId: part.blobId,
            name: part.name || "attachment",
            type: part.type,
          });
        }
      }
    }
    const current = groups.get(threadId);
    return current ? mapThread(current, bodies, snoozes.get(threadId) ?? null) : null;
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
    operations: {
      createMailbox,
      updateThreads,
      deleteThreads,
      sendMessage,
      saveDraft,
      loadThread,
      downloadAttachment,
    },
  };
}

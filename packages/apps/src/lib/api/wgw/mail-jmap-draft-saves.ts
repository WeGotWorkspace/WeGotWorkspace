import type { MailThreadGroup } from "@/lib/api/wgw/mail-jmap-mapping";
import {
  storedDraftOf as storedDraftIn,
  storeReplacingDraft,
  type StoredDraft,
} from "@/lib/api/wgw/mail-jmap-drafts";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import type { MailSendInput } from "@/lib/models/mail-types";
import { isFetchNetworkError, readBrowserOnline } from "@/lib/offline/core/browser-online";
import { storagePolicy } from "@/lib/offline/core/storage-policy";
import {
  keepMailDraft,
  queuedMailDraft,
  restoreTakenMailDraft,
  takeFlushedMailDraft,
  takeOverQueuedMailDraft,
  type QueuedMailDraft,
} from "@/lib/offline/mail/mail-draft-queue";
import { MailError } from "@/lib/offline/mail/mail-error";
import { listenForFlushedMailDrafts, type PendingMailWrite } from "@/lib/offline/mail/mail-outbox";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

type Responses = Map<string, [string, unknown]>;

/** What the draft saves need from the mail source. */
export type MailDraftSaveContext = {
  user: () => string;
  call: MailJmapCall;
  expect: <T>(responses: Responses, id: string) => T;
  /** Local draft id → the server's Email id of the stored draft. */
  storedDrafts: Map<string, StoredDraft>;
  groups: () => ReadonlyMap<string, MailThreadGroup>;
  roleMailbox: (accountId: string, role: string) => string | null;
  /** The domain of the mailbox's address, for Message-IDs this device chooses. */
  domainOf: (accountId: string) => string;
  createBody: (
    input: MailSendInput,
    mailboxId: string,
    draft: boolean,
  ) => Promise<Record<string, unknown>>;
  /** A file picked but not uploaded yet: it needs the connection. */
  needsUpload: (input: MailSendInput) => boolean;
  /** Lays a queued save over the list at once. */
  show: (write: PendingMailWrite) => void;
  /** Takes a queued save the send or discard took over off the list. */
  hide: (accountId: string, rowId: string) => void;
  /** Sends what is queued, now. */
  flush: () => Promise<void>;
  inDraftQueue: <T>(draftId: string | undefined, task: () => Promise<T>) => Promise<T>;
};

/** A draft that cannot wait on this device: the save needs the connection. */
export const offlineDraftError = (shared: boolean) =>
  new MailError(
    "offline",
    shared
      ? "Saving a draft needs a connection on a shared device."
      : "Attachments are uploaded when you save; that needs a connection.",
  );

/** The request never reached the server, or its answer never came back. */
const lostConnection = (error: unknown) =>
  !readBrowserOnline() ||
  isFetchNetworkError(error) ||
  (error instanceof JmapRequestError && error.status === undefined);

/**
 * Draft saves (#401). Online a draft is stored whole and replaces the one stored before. Without
 * a connection, or when the connection drops during the save, it waits in the outbox
 * (`mail-draft-queue`): one row per draft, stored by the next flush. A shared device keeps
 * nothing, and a file not uploaded yet needs the connection: there the save stays an error.
 */
export function mailDraftSaves(ctx: MailDraftSaveContext) {
  const { user } = ctx;
  // A draft open here may be stored by another tab's flush: its next save must replace that copy.
  listenForFlushedMailDrafts();

  /** The stored Email a draft stands for (never a queued one); learns what a flush here stored. */
  const storedDraftOf = (draftId: string | undefined, accountId: string) => {
    const flushed = takeFlushedMailDraft(user(), draftId);
    if (flushed && draftId) {
      const { emailId, sendAt } = flushed;
      ctx.storedDrafts.set(draftId, { accountId: flushed.accountId, emailId, sendAt });
    }
    const found = storedDraftIn(ctx.storedDrafts, ctx.groups(), draftId, accountId);
    return found && !found.emailId.startsWith("queued-") ? found : undefined;
  };

  const cannotKeep = (input: MailSendInput) => {
    const shared = storagePolicy("mail").mode === "off";
    return shared || ctx.needsUpload(input) ? offlineDraftError(shared) : null;
  };

  const keep = async (
    input: MailSendInput,
    drafts: string,
    queued: QueuedMailDraft | null,
    create: Record<string, unknown>,
    replaces: string | null,
    tried: boolean,
  ) => {
    const { accountId, subject } = input;
    const draftId = input.draftId ?? crypto.randomUUID();
    const content = { accountId, draftId, drafts, subject, input, create };
    const kept = await keepMailDraft(user(), queued, content, replaces, tried);
    ctx.show({ id: kept.id, createdAt: Date.now(), payload: kept.payload });
  };

  const saveDraft = (input: MailSendInput) =>
    ctx.inDraftQueue(input.draftId, async () => {
      const { accountId } = input;
      const drafts = ctx.roleMailbox(accountId, "drafts");
      if (!drafts) return;
      let queued = await queuedMailDraft(user(), input.draftId);
      // Online with a save still waiting: it goes first, so this one replaces what it stored.
      if (queued && readBrowserOnline()) {
        await ctx.flush();
        queued = await queuedMailDraft(user(), input.draftId);
      }
      const previous = queued ? undefined : storedDraftOf(input.draftId, accountId);
      const queuedAt = queued?.payload.create.sendAt as string | undefined;
      const sendAt = queuedAt ?? previous?.sendAt ?? null;
      const offline = queued !== null || !readBrowserOnline();
      const refused = offline ? cannotKeep(input) : null;
      if (refused) throw refused;
      const body = await ctx.createBody(input, drafts, true);
      // Chosen here, so a save replayed after a lost answer finds the message stored the first time.
      const create = {
        ...body,
        messageId: [`${crypto.randomUUID()}@${ctx.domainOf(accountId)}`],
        ...(sendAt ? { sendAt } : {}),
      };
      const replaces = previous?.emailId ?? null;
      if (offline) return keep(input, drafts, queued, create, replaces, false);
      try {
        const emailId = await storeReplacingDraft(
          ctx.call,
          ctx.expect,
          accountId,
          create,
          previous,
        );
        if (input.draftId) ctx.storedDrafts.set(input.draftId, { accountId, emailId, sendAt });
      } catch (error) {
        // A refusal stays an error; a lost connection keeps the save, which may be stored already.
        if (!lostConnection(error) || cannotKeep(input)) throw error;
        await keep(input, drafts, null, create, replaces, true);
      }
    });

  /**
   * Before a send: a queued save of the draft goes (the send wins); answers what it replaces.
   * `onTaken` gets a way to put that save back, for a send that is undone.
   */
  const takeOver = async (
    draftId: string | undefined,
    accountId: string,
    onTaken?: (restore: () => Promise<void>) => void,
  ) => {
    const taken = await takeOverQueuedMailDraft(user(), draftId);
    if (!taken) return storedDraftOf(draftId, accountId);
    ctx.hide(taken.accountId, taken.rowId);
    onTaken?.(async () => {
      const kept = await restoreTakenMailDraft(user(), taken, draftId);
      ctx.show({ id: kept.id, createdAt: Date.now(), payload: kept.payload });
    });
    return taken.replaces && taken.accountId === accountId
      ? { emailId: taken.replaces, sendAt: null }
      : undefined;
  };

  /** A discarded draft: its queued save goes; answers the stored Emails to remove. */
  const discard = async (draftId: string) => {
    const taken = await takeOverQueuedMailDraft(user(), draftId);
    if (taken) ctx.hide(taken.accountId, taken.rowId);
    const flushed = takeFlushedMailDraft(user(), draftId);
    const saved = ctx.storedDrafts.get(draftId);
    ctx.storedDrafts.delete(draftId);
    return [
      ...(taken?.replaces ? [{ accountId: taken.accountId, emailId: taken.replaces }] : []),
      ...[flushed, saved].flatMap((entry) => (entry ? [entry] : [])),
    ];
  };

  return { saveDraft, storedDraftOf, takeOver, discard };
}

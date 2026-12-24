import type { MailThreadGroup } from "@/lib/api/wgw/mail-jmap-mapping";
import type { StoredDraft } from "@/lib/api/wgw/mail-jmap-drafts";
import { offlineSendError } from "@/lib/api/wgw/mail-jmap-writes";
import type { MailHeldSend, MailSendInput } from "@/lib/models/mail-types";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { removeOutboxMutation } from "@/lib/offline/core/outbox-store";
import { storagePolicy } from "@/lib/offline/core/storage-policy";
import { MailError } from "@/lib/offline/mail/mail-error";
import {
  MAIL_SEND_HOLD_MS,
  pendingMailWrites,
  takeMailOutboxNotices,
  type MailOutboxNotice,
  type MailOutboxPayload,
} from "@/lib/offline/mail/mail-outbox";
import {
  dropPendingMailSend,
  heldMailSendWithBelt,
  importPendingMailSends,
  pendingMessageId,
  replacedDraft,
  type PendingMailSend,
} from "@/lib/offline/mail/mail-pending-sends";

type Restore = () => Promise<void>;

/** What the sends need from the mail source. */
export type MailSendContext = {
  user: () => string;
  /** A file picked but not uploaded yet: it needs the connection. */
  needsUpload: (input: MailSendInput) => boolean;
  roleMailbox: (accountId: string, role: string) => string | null;
  /** A queued save of the draft goes (the send wins); answers the stored draft it replaces. */
  takeOver: (
    draftId: string | undefined,
    accountId: string,
    onTaken?: (restore: Restore) => void,
  ) => Promise<Pick<StoredDraft, "emailId"> | undefined>;
  storedDraftOf: (
    draftId: string | undefined,
    accountId: string,
  ) => Pick<StoredDraft, "emailId"> | undefined;
  createBody: (
    input: MailSendInput,
    mailboxId: string,
    draft: boolean,
  ) => Promise<Record<string, unknown>>;
  domainOf: (accountId: string) => string;
  /** The conversation a reply answers. */
  answered: (threadId: string) => MailThreadGroup | undefined;
  queue: (payload: MailOutboxPayload) => Promise<string>;
  /** Local draft id → the server's Email id of the stored draft. */
  storedDrafts: Map<string, StoredDraft>;
  /** Sends a `sendMessage` call waits on: their notices go to that call, not the listeners. */
  awaited: Set<string>;
  flush: () => Promise<void>;
  flushSoon: () => void;
  inDraftQueue: <T>(draftId: string | undefined, task: () => Promise<T>) => Promise<T>;
  /** After Undo: the list is read again from the device. */
  cancelled: () => Promise<void>;
  deliverNotices: () => Promise<void>;
};

/**
 * Sends (#401). A send is an outbox row (see `mail-outbox`). Online it is sent at once and a
 * refusal throws, so the composer comes back with what was written. Without a connection it waits
 * on an own device; on a shared device (`off`) nothing is kept, so a send needs the connection
 * there. Send later (`sendAt`) stores it in Drafts with that time; the server sends it then.
 */
export function mailSends(ctx: MailSendContext) {
  const { user } = ctx;

  /** Writes the row (held `holdMs`; `pending`: from a Send note) and answers its id. */
  const storeSend = async (
    input: MailSendInput,
    holdMs?: number,
    pending?: PendingMailSend,
    onTaken?: (restore: Restore) => void,
  ) => {
    const later = input.sendAt ?? null;
    const shared = storagePolicy("mail").mode === "off";
    if (!readBrowserOnline() && (shared || ctx.needsUpload(input))) {
      throw offlineSendError(shared);
    }
    const accountId = input.accountId;
    const drafts = ctx.roleMailbox(accountId, "drafts");
    const sent = ctx.roleMailbox(accountId, "sent");
    const holding = later ? drafts : (drafts ?? sent);
    const folder = later ? "Drafts folder." : "Drafts or Sent folder.";
    if (!holding) throw new MailError("notFound", `This mailbox has no ${folder}`);
    // Read in the draft queue, after an autosave still running; an imported note keeps its own. A
    // save of the draft still queued goes: the send wins, and replaces what that save replaced.
    const current = await ctx.takeOver(input.draftId, accountId, onTaken);
    const replaces = replacedDraft(user(), pending, current);
    const body = await ctx.createBody(input, holding, true); // `$draft` until sent, also in Sent
    const domain = ctx.domainOf(accountId);
    // Chosen here, so a replay finds the message stored the first time.
    const create = {
      ...body,
      messageId: [pending ? pendingMessageId(pending, domain) : `${crypto.randomUUID()}@${domain}`],
      ...(later ? { sendAt: later } : {}),
    };
    const answered = input.threadId ? ctx.answered(input.threadId) : undefined;
    const rowId = await ctx.queue({
      kind: "send",
      accountId,
      drafts,
      // Sent later: it waits in Drafts, where the list shows it until the server sends it.
      sent: later ? null : sent,
      subject: input.subject,
      create,
      replaces: replaces ?? null,
      threadId: answered?.emails[0]?.threadId ?? null,
      input: { ...input, draftId: undefined },
      // Stamped after `createBody`, so a slow attachment upload does not eat the Undo window.
      ...(holdMs ? { holdUntil: Date.now() + holdMs } : {}),
      ...(pending ? { noteId: pending.id } : {}),
    });
    if (pending) dropPendingMailSend(user(), pending.id);
    return rowId;
  };

  /** Sends a stored row now, when online; a refusal throws so the composer comes back. */
  const finishSend = async (input: MailSendInput, rowId: string) => {
    const shared = storagePolicy("mail").mode === "off";
    // Kept until the send is stored or queued, so a refused one is retried over the same draft.
    if (!readBrowserOnline()) {
      if (input.draftId) ctx.storedDrafts.delete(input.draftId);
      return;
    }
    ctx.awaited.add(rowId);
    try {
      await ctx.flush();
      const mine = (notice: MailOutboxNotice) =>
        notice.kind === "notSent" && notice.rowId === rowId;
      const [notice] = await takeMailOutboxNotices(user(), (entry) => !mine(entry));
      if (notice?.kind === "notSent") {
        throw new MailError(notice.savedAsDraft ? "notSentSavedAsDraft" : "notSent", notice.reason);
      }
      const pending = shared
        ? (await pendingMailWrites(user())).find((write) => write.id === rowId)?.payload
        : null;
      if (pending) {
        // Nothing waits on a shared device: the message is in Drafts or was never stored.
        await removeOutboxMutation(user(), rowId);
        throw new MailError(pending.kind === "submit" ? "notSentSavedAsDraft" : "notSent");
      }
      if (input.draftId) ctx.storedDrafts.delete(input.draftId);
    } finally {
      ctx.awaited.delete(rowId);
    }
  };

  const sendMessage = (input: MailSendInput) =>
    ctx.inDraftQueue(input.draftId, async () => finishSend(input, await storeSend(input)));

  // Held for Undo past the page's Undo window; noted before any await (`mail-pending-sends`). Undo
  // puts back a queued save of the draft the send took over, so its text is not lost.
  const holdMessage = (input: MailSendInput): MailHeldSend => {
    let restoreDraft: Restore | null = null;
    return heldMailSendWithBelt({
      username: user(),
      note: storagePolicy("mail").mode !== "off",
      input,
      replaces: ctx.storedDraftOf(input.draftId, input.accountId)?.emailId ?? null,
      holdUntil: Date.now() + MAIL_SEND_HOLD_MS,
      store: (pending) =>
        ctx.inDraftQueue(input.draftId, () =>
          storeSend(input, MAIL_SEND_HOLD_MS, pending, (restore) => {
            restoreDraft = restore;
          }),
        ),
      finish: (rowId) => finishSend(input, rowId),
      cancelled: async () => {
        await ctx.inDraftQueue(input.draftId, async () => restoreDraft?.());
        await ctx.cancelled();
      },
    });
  };

  const importPending = () =>
    importPendingMailSends(user(), async (pending) => {
      await storeSend({ ...pending.input, draftId: undefined }, 0, pending);
      ctx.flushSoon();
    }).finally(() => void ctx.deliverNotices());

  return { sendMessage, holdMessage, importPending };
}

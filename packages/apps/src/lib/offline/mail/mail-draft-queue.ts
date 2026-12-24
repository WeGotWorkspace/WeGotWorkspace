import { uiThreadId } from "@/lib/api/wgw/mail-jmap-mapping";
import { parseOutboxPayload } from "@/lib/offline/core/outbox-flush";
import { updateOutboxMutation } from "@/lib/offline/core/outbox-store";
import {
  createdMessageId,
  flushedMailDrafts,
  pendingMailWrites,
  queueMailWrite,
  type FlushedMailDraft,
  type MailDraftPayload,
  type MailOutboxPayload,
} from "@/lib/offline/mail/mail-outbox";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

/**
 * Drafts saved without a connection (#401): one outbox row per draft, stored in Drafts by the
 * next flush (`mail-outbox`). A newer save replaces the queued content of the same row; a send or
 * discard of the draft takes the row back first, so the message never leaves a draft behind.
 *
 * A row is found by the draft id it was queued with, or by the thread id the list shows it under
 * (`queued-<row>` in Drafts), which is the id a composer opened from the list after a reload has.
 */
export type QueuedMailDraft = { id: string; payload: MailDraftPayload };

/** The UI thread a queued draft shows as, in Drafts. */
export const queuedDraftThreadId = (
  rowId: string,
  draft: Pick<MailDraftPayload, "accountId" | "drafts">,
) => uiThreadId(draft.accountId, `queued-${rowId}`, draft.drafts);

const names = (
  rowId: string,
  draft: Pick<MailDraftPayload, "accountId" | "drafts" | "draftId">,
  draftId: string,
) => draft.draftId === draftId || queuedDraftThreadId(rowId, draft) === draftId;

const asDraft = (payload: MailOutboxPayload | null) =>
  payload?.kind === "draft" && !payload.discard ? payload : null;

/** The queued save of a draft, if one waits. */
export async function queuedMailDraft(
  username: string,
  draftId: string | undefined,
): Promise<QueuedMailDraft | null> {
  if (!draftId) return null;
  for (const write of await pendingMailWrites(username)) {
    const payload = asDraft(write.payload);
    if (payload && names(write.id, payload, draftId)) return { id: write.id, payload };
  }
  return null;
}

/** What a flush in this tab stored for a draft, taken once: the page then knows its Email id. */
export function takeFlushedMailDraft(
  username: string,
  draftId: string | undefined,
): FlushedMailDraft | undefined {
  if (!draftId) return undefined;
  const list = flushedMailDrafts(username);
  const index = list.findIndex((entry) => names(entry.rowId, entry, draftId));
  return index < 0 ? undefined : list.splice(index, 1)[0];
}

type DraftContent = Omit<MailDraftPayload, "kind" | "replaces" | "tried" | "stale" | "discard">;

/**
 * Keeps a save on the device. A row already queued for the draft takes the new content (in one
 * transaction, so a flush settling it sends it again); content a create went out with becomes
 * stale, to be removed. Otherwise a new row replaces `replaces`. `tried`: this content may be
 * stored already (an online save whose answer was lost). Answers the row.
 */
export async function keepMailDraft(
  username: string,
  queued: QueuedMailDraft | null,
  content: DraftContent,
  replaces: string | null,
  tried = false,
): Promise<QueuedMailDraft> {
  if (queued) {
    const box: { payload: MailDraftPayload | null } = { payload: null };
    await updateOutboxMutation(username, queued.id, (row) => {
      const current = asDraft(parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN));
      if (!current) return null;
      const earlier = current.tried ? createdMessageId(current.create) : null;
      const stale = [...(current.stale ?? []), ...(earlier ? [earlier] : [])];
      box.payload = {
        ...content,
        kind: "draft",
        draftId: current.draftId,
        replaces: current.replaces,
        ...(stale.length > 0 ? { stale } : {}),
        ...(tried ? { tried } : {}),
      };
      return { ...row, payload: JSON.stringify(box.payload) };
    });
    if (box.payload) return { id: queued.id, payload: box.payload };
  }
  // The row went (another tab's flush stored it): the new one replaces that copy.
  const flushed = queued ? takeFlushedMailDraft(username, content.draftId) : undefined;
  const payload: MailDraftPayload = {
    ...content,
    kind: "draft",
    replaces: flushed?.emailId ?? replaces,
    ...(tried ? { tried } : {}),
  };
  return { id: await queueMailWrite(username, payload), payload };
}

/**
 * A send or discard of a draft whose save still waits: the save is dropped (or, when a copy may
 * be stored already, left to remove that copy only). Answers the stored draft it was to replace,
 * which the send or discard removes; null when no save was queued.
 */
export type TakenMailDraft = {
  /** The outbox row the save was queued in. */
  rowId: string;
  accountId: string;
  replaces: string | null;
  /** The save as it was queued, to put back when the send is undone. */
  payload: MailDraftPayload;
};

export async function takeOverQueuedMailDraft(
  username: string,
  draftId: string | undefined,
): Promise<TakenMailDraft | null> {
  const queued = await queuedMailDraft(username, draftId);
  if (!queued) return null;
  const box: { taken: TakenMailDraft | null } = { taken: null };
  await updateOutboxMutation(username, queued.id, (row) => {
    const current = asDraft(parseOutboxPayload<MailOutboxPayload>(row, MAIL_DOMAIN));
    if (!current) return null;
    box.taken = {
      rowId: queued.id,
      accountId: current.accountId,
      replaces: current.replaces,
      payload: current,
    };
    const stored = current.tried ? createdMessageId(current.create) : null;
    const stale = [...(current.stale ?? []), ...(stored ? [stored] : [])];
    if (stale.length === 0) return "remove";
    const next: MailDraftPayload = { ...current, stale, discard: true, replaces: null };
    return { ...row, payload: JSON.stringify(next) };
  });
  return box.taken;
}

/**
 * A send that took a queued save over was undone: the save goes back in the queue, so the text
 * written offline is not lost with the cancelled send. It gets a new Message-ID: a copy the old
 * one may have stored is removed by the row the take-over left behind.
 */
export async function restoreTakenMailDraft(
  username: string,
  taken: TakenMailDraft,
  draftId?: string,
): Promise<QueuedMailDraft> {
  const { tried: _tried, stale: _stale, discard: _discard, ...content } = taken.payload;
  const old = createdMessageId(content.create);
  const domain = old?.slice(old.lastIndexOf("@") + 1) || "wgw.invalid";
  // Under the id the send used: a composer opened from the list after a reload has that one.
  const payload: MailDraftPayload = {
    ...content,
    ...(draftId ? { draftId } : {}),
    create: { ...content.create, messageId: [`${crypto.randomUUID()}@${domain}`] },
  };
  return { id: await queueMailWrite(username, payload), payload };
}

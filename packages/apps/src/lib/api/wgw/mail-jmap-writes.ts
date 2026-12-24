import { toApiRelativePath } from "@/lib/api/wgw/drive-jmap";
import { wgwFetch } from "@/lib/api/wgw/http";
import {
  keywordTags,
  mapMailboxes,
  splitAccount,
  type JmapEmailBody,
  type JmapEmailMeta,
  type JmapMailboxRecord,
  type MailSessionAccount,
  type MailThreadGroup,
} from "@/lib/api/wgw/mail-jmap-mapping";
import { saveBlob } from "@/lib/files/save-blob";
import { mailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import type {
  MailAddress,
  MailAttachment,
  MailSendInput,
  MailThreadPatch,
} from "@/lib/models/mail-types";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { MailError } from "@/lib/offline/mail/mail-error";

/**
 * What a write in the Mail UI becomes in JMAP (#401): `Email/set` patches per account for a
 * thread change, and the `Email/set` create of a message to send or keep as a draft.
 */

export type EmailUpdates = Map<string, Record<string, Record<string, unknown>>>;

/**
 * The `Email/set` update per account for `patch` on the conversations `ids`. `targetOf` maps a
 * UI folder id to its account and JMAP mailbox; a move to another account is refused.
 */
export function threadPatches(
  ids: readonly string[],
  patch: MailThreadPatch,
  groups: ReadonlyMap<string, MailThreadGroup>,
  targetOf: (uiMailboxId: string) => { accountId: string; mailboxId: string } | null,
): EmailUpdates {
  const perAccount: EmailUpdates = new Map();
  const patchFor = (accountId: string, emailId: string) => {
    const update = perAccount.get(accountId) ?? {};
    perAccount.set(accountId, update);
    return (update[emailId] ??= {});
  };
  for (const id of ids) {
    const group = groups.get(id);
    if (!group) continue;
    if (patch.mailboxId && patch.mailboxId !== group.uiMailboxId) {
      const target = targetOf(patch.mailboxId);
      if (!target || target.accountId !== group.accountId) throw new MailError("notFound");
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
    if (patch.snoozedUntil !== undefined) {
      // The server snoozes the whole thread from any one of its Emails.
      const latest = group.emails[group.emails.length - 1];
      if (latest) patchFor(group.accountId, latest.id).snoozedUntil = patch.snoozedUntil;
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
  return perAccount;
}

/** `email` with an `Email/set` update applied, as the server would answer it. */
export function patchedEmail(
  email: JmapEmailMeta,
  changes: Record<string, unknown>,
): JmapEmailMeta {
  const next: JmapEmailMeta = { ...email, keywords: { ...email.keywords } };
  for (const [path, value] of Object.entries(changes)) {
    if (path === "snoozedUntil") next.snoozedUntil = (value as string | null) ?? null;
    if (path === "sendAt") next.sendAt = (value as string | null) ?? null;
    if (path === "mailboxIds") next.mailboxIds = value as Record<string, boolean>;
    if (path.startsWith("mailboxIds/")) {
      const mailboxId = path.slice("mailboxIds/".length);
      const ids = { ...next.mailboxIds };
      if (value) ids[mailboxId] = true;
      else delete ids[mailboxId];
      next.mailboxIds = ids;
    }
    if (path.startsWith("keywords/")) {
      const keyword = path.slice("keywords/".length);
      if (value) next.keywords[keyword] = true;
      else delete next.keywords[keyword];
    }
  }
  return next;
}

type KnownAttachment = { accountId: string; blobId: string; name: string; type: string };

async function uploadFile(uploadUrl: string, accountId: string, file: File): Promise<string> {
  const url = uploadUrl.replace(/\{accountId\}/g, encodeURIComponent(accountId));
  const res = await wgwFetch(toApiRelativePath(url), {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw new MailError(res.status === 413 ? "tooLarge" : "serverFail");
  const payload = (await res.json()) as { blobId?: string };
  if (!payload.blobId) throw new MailError("serverFail");
  return payload.blobId;
}

/**
 * Attachments as JMAP parts: picked files are uploaded (that needs a connection; files are never
 * queued on the device), forwarded ones keep their blob.
 */
async function attachmentParts(
  uploadUrl: string,
  accountId: string,
  list: readonly MailAttachment[],
  known: ReadonlyMap<string, KnownAttachment>,
) {
  const parts = [];
  for (const attachment of list) {
    const forwarded = known.get(attachment.id);
    if (forwarded) {
      parts.push({
        blobId: forwarded.blobId,
        name: forwarded.name,
        type: forwarded.type,
        disposition: "attachment",
      });
      continue;
    }
    const file = mailAttachmentFile(attachment.id);
    if (!file) throw new MailError("invalidProperties", "An attachment is no longer available.");
    parts.push({
      blobId: await uploadFile(uploadUrl, accountId, file),
      name: attachment.name,
      type: attachment.contentType,
      disposition: "attachment",
    });
  }
  return parts;
}

/** True when sending `input` needs a connection now: it has files picked on this device. */
export function needsUpload(
  input: MailSendInput,
  known: ReadonlyMap<string, KnownAttachment>,
): boolean {
  return input.attachments.some((attachment) => !known.has(attachment.id));
}

/** The `Email/set` create of `input`, in `mailboxId`; a reply carries the thread's references. */
export async function emailCreateBody(
  account: MailSessionAccount,
  input: MailSendInput,
  mailboxId: string,
  draft: boolean,
  answered: MailThreadGroup | undefined,
  uploadUrl: string,
  known: ReadonlyMap<string, KnownAttachment>,
): Promise<Record<string, unknown>> {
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
    from: [{ name: account.displayName, email: account.email }],
    to: recipients(input.to),
    cc: recipients(input.cc),
    bcc: recipients(input.bcc),
    subject: input.subject,
    ...(last?.messageId ? { inReplyTo: last.messageId } : {}),
    ...(references && references.length ? { references } : {}),
    htmlBody: [{ partId: "html", type: "text/html" }],
    textBody: [{ partId: "text", type: "text/plain" }],
    bodyValues: { html: { value: input.html || "<p></p>" }, text: { value: input.text } },
    attachments: await attachmentParts(uploadUrl, input.accountId, input.attachments, known),
  };
}

export type SetAnswer = {
  created?: Record<string, { id: string }> | null;
  notCreated?: Record<string, { type: string; description?: string }> | null;
  notDestroyed?: Record<string, { type: string; description?: string }> | null;
};

export function firstNotCreated(answer: SetAnswer): MailError {
  const failed = answer.notCreated ? Object.values(answer.notCreated)[0] : undefined;
  return new MailError(failed?.type ?? "serverFail", failed?.description);
}

/** The account and JMAP mailbox behind a UI folder id (mapped id, or a raw JMAP id). */
export function mailboxInAccounts(
  accounts: ReadonlyMap<string, { mailboxes: JmapMailboxRecord[] }>,
  uiMailboxId: string,
): { accountId: string; mailboxId: string } | null {
  const { accountId, rest } = splitAccount(uiMailboxId);
  const state = accounts.get(accountId);
  if (!state) return null;
  const mapped = mapMailboxes(accountId, state.mailboxes);
  const index = mapped.findIndex((mailbox) => mailbox.id === uiMailboxId);
  if (index >= 0) return { accountId, mailboxId: state.mailboxes[index].id };
  return state.mailboxes.some((mailbox) => mailbox.id === rest)
    ? { accountId, mailboxId: rest }
    : null;
}

export function attachmentDownloadUrl(
  template: string,
  known: { accountId: string; blobId: string; name: string; type: string },
): string {
  return template
    .replace(/\{accountId\}/g, encodeURIComponent(known.accountId))
    .replace(/\{blobId\}/g, encodeURIComponent(known.blobId))
    .replace(/\{name\}/g, encodeURIComponent(known.name))
    .replace(/\{type\}/g, encodeURIComponent(known.type));
}

/** Why a send cannot be stored without a connection. */
export const offlineSendError = (shared: boolean) =>
  new MailError(
    "offline",
    shared
      ? "Sending needs a connection on a shared device."
      : "Attachments are uploaded when you send; that needs a connection.",
  );

/** A part of a message this page has seen, enough to fetch it with the session. */
type KnownPart = { accountId: string; blobId: string; name: string; type: string };

/**
 * Saving a file of a message, and a `blob:` URL of an image its HTML shows by `cid:` (the caller
 * revokes it). Both fetch the part with the session.
 */
export function attachmentOperations(
  client: Pick<JmapClient, "isConnected" | "connect" | "session">,
  find: (attachmentId: string) => KnownPart | undefined,
) {
  const fetchPart = async (attachmentId: string) => {
    const known = find(attachmentId);
    if (!known) throw new MailError("notFound");
    // A reload that could not reach the session leaves the client unconnected.
    if (!client.isConnected) await client.connect();
    const res = await wgwFetch(
      toApiRelativePath(attachmentDownloadUrl(client.session.downloadUrl, known)),
    );
    if (!res.ok) throw new MailError("serverFail");
    return { blob: await res.blob(), name: known.name };
  };
  return {
    downloadAttachment: async (attachmentId: string) => {
      const { blob, name } = await fetchPart(attachmentId);
      saveBlob(blob, name);
    },
    inlineImageUrl: async (attachmentId: string) =>
      URL.createObjectURL((await fetchPart(attachmentId)).blob),
  };
}

/** The bodies received inside the window (`null` cutoff: all), shaped for the device store. */
export function bodiesInWindow(
  list: JmapEmailBody[],
  received: Map<string, string>,
  cutoff: string | null,
) {
  return list.flatMap((body) => {
    const receivedAt = received.get(body.id);
    return receivedAt && (cutoff === null || receivedAt >= cutoff)
      ? [{ id: body.id, receivedAt, body }]
      : [];
  });
}

/** The downloadable parts of a body, keyed by the id the UI hands out. */
export function attachmentFiles(accountId: string, body: JmapEmailBody) {
  return body.attachments.flatMap((part) =>
    part.blobId
      ? [
          [
            `${accountId}:${part.blobId}`,
            { accountId, blobId: part.blobId, name: part.name || "attachment", type: part.type },
          ] as const,
        ]
      : [],
  );
}

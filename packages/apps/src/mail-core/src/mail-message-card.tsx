import { useMailPrefs } from "@/lib/mail-prefs";
import { useState } from "react";
import { ChevronDown, ChevronUp, Download, Pencil } from "lucide-react";
import { Button } from "@/button/src/button";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { MailAddress, MailImageSenders, MailMessage } from "@/lib/models/mail-types";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import { MailAttachmentsAllButton } from "@/mail-core/src/mail-attachments-all-button";
import { MailMessageBody } from "@/mail-core/src/mail-message-body";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { addressLabel, firstName, isMe } from "@/mail-core/src/mail-thread-utils";
import { Tag } from "@/tag/src/tag";
import { cn } from "@/lib/utils";

export type MailMessageCardProps = {
  message: MailMessage;
  L: MailUILabels;
  myEmails: ReadonlySet<string>;
  expanded: boolean;
  onToggle: () => void;
  /** Only for a draft: opens it in the compose window. */
  onEditDraft?: () => void;
  onDownload?: (attachmentId: string) => void;
  /** Senders whose remote images always load (Always from this sender). */
  imageSenders?: MailImageSenders;
  /** A `blob:` URL of an image the HTML shows by `cid:`. */
  inlineImageUrl?: (attachmentId: string) => Promise<string>;
  /** The menu beside Download (Save to Drive) for these files of the message. */
  attachmentMenu?: (attachmentIds: string[]) => DropdownMenuEntry[];
};

function recipientsSummary(message: MailMessage, myEmails: ReadonlySet<string>, L: MailUILabels) {
  const names = [...message.to, ...message.cc].map((address) =>
    isMe(address, myEmails) ? L.meLabel : firstName(address),
  );
  return `${L.to} ${names.join(", ")}`;
}

function AddressRow({ label, addresses }: { label: string; addresses: readonly MailAddress[] }) {
  if (addresses.length === 0) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {addresses.map((address) => `${addressLabel(address)} <${address.email}>`).join(", ")}
      </dd>
    </>
  );
}

/** One message of a conversation: a quiet row when folded, the full message when open. */
export function MailMessageCard({
  message,
  L,
  myEmails,
  expanded,
  onToggle,
  onEditDraft,
  onDownload,
  imageSenders,
  inlineImageUrl,
  attachmentMenu,
}: MailMessageCardProps) {
  const prefs = useMailPrefs();
  const [details, setDetails] = useState(false);
  const sender = isMe(message.from, myEmails)
    ? `${addressLabel(message.from)} (${L.meLabel})`
    : addressLabel(message.from);
  const date = formatListDateTime(message.date);

  if (!expanded) {
    return (
      <article className="mail-message mail-message--folded" data-unread={message.unread}>
        <button
          type="button"
          className="mail-message__fold"
          onClick={onToggle}
          aria-expanded={false}
        >
          <UserAvatar displayName={addressLabel(message.from)} compact size="sm" />
          <span className="mail-message__fold-name">{sender}</span>
          <span className="mail-message__fold-snippet">{message.body[0] ?? ""}</span>
          <span className="mail-message__date">{date}</span>
        </button>
      </article>
    );
  }

  return (
    <article className="mail-message" data-unread={message.unread} data-draft={message.draft}>
      <header className="mail-message__header">
        <button type="button" className="mail-message__collapse" onClick={onToggle} aria-expanded>
          <UserAvatar displayName={addressLabel(message.from)} compact size="lg" />
          <span className="mail-message__who">
            <span className="mail-message__name">
              {sender}
              {message.draft ? <Tag label={L.draftBadge} tone="pending" size="md" /> : null}
            </span>
            <span className="mail-message__to">{recipientsSummary(message, myEmails, L)}</span>
          </span>
        </button>
        <span className="mail-message__date">{date}</span>
        <span className="mail-message__actions">
          {message.draft && onEditDraft ? (
            <Button
              type="button"
              variant="outline"
              label={L.editDraft}
              icon={<Pencil />}
              onClick={onEditDraft}
              disabled={message.bodyPending}
            />
          ) : null}
        </span>
      </header>

      <button
        type="button"
        className="mail-message__details-toggle"
        onClick={() => setDetails((open) => !open)}
        aria-expanded={details}
      >
        {details ? L.hideDetails : L.showDetails}
        {details ? (
          <ChevronUp className="size-3.5" aria-hidden />
        ) : (
          <ChevronDown className="size-3.5" aria-hidden />
        )}
      </button>
      <dl className={cn("mail-message__details", !details && "mail-message__details--hidden")}>
        <AddressRow label={L.from} addresses={[message.from]} />
        <AddressRow label={L.to} addresses={message.to} />
        <AddressRow label={L.cc} addresses={message.cc} />
        <dt>{L.date}</dt>
        <dd>{new Date(message.date).toLocaleString()}</dd>
      </dl>

      <MailMessageBody
        pending={message.bodyPending}
        paragraphs={message.body}
        html={message.html}
        remoteImages={prefs.remoteImages}
        L={L}
        images={{
          messageId: message.id,
          images: message.remoteImages,
          sender: message.from.email,
          imageSenders,
          inlineImages: message.inlineImages,
          inlineImageUrl,
        }}
      />

      {message.attachments.length > 0 ? (
        <section
          className="mail-message__attachments"
          aria-label={L.attachments(message.attachments.length)}
        >
          {message.attachments.map((attachment) => (
            <MailAttachmentChip
              key={attachment.id}
              attachment={attachment}
              downloadLabel={L.download}
              onOpen={() => onDownload?.(attachment.id)}
              menu={withDownload(attachmentMenu?.([attachment.id]), L.download, () =>
                onDownload?.(attachment.id),
              )}
              menuLabel={L.attachmentMore(attachment.name)}
            />
          ))}
          {message.attachments.length > 1 && onDownload ? (
            <MailAttachmentsAllButton
              L={L}
              onDownloadAll={() => {
                for (const attachment of message.attachments) onDownload(attachment.id);
              }}
              menu={withDownload(
                attachmentMenu?.(message.attachments.map((attachment) => attachment.id)),
                L.downloadAll,
                () => {
                  for (const attachment of message.attachments) onDownload(attachment.id);
                },
              )}
            />
          ) : null}
        </section>
      ) : null}
    </article>
  );
}

/** A file menu ends with Download (Save to Drive, Save as…, Download), as the tile's click does. */
function withDownload(
  entries: DropdownMenuEntry[] | undefined,
  label: string,
  onClick: () => void,
): DropdownMenuEntry[] {
  return [...(entries ?? []), { id: "download", label, icon: <Download aria-hidden />, onClick }];
}

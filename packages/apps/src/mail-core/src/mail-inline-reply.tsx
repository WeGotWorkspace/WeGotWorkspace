import { useState } from "react";
import { ExternalLink, Trash2 } from "lucide-react";
import { IconButton } from "@/button/src/button";
import type { MailAccount, MailAddress, MailDraftRoom } from "@/lib/models/mail-types";
import { Tag } from "@/tag/src/tag";
import { MailDraftPresence } from "@/mail-core/src/mail-draft-presence";
import { MailComposeForm } from "@/mail-core/src/mail-compose-form";
import { canSendDraft, type MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailSendButton } from "@/mail-core/src/mail-send-button";
import type { MailDraftSaveState } from "@/mail-core/src/use-mail-compose";
import { addressLabel } from "@/mail-core/src/mail-thread-utils";

export type MailInlineReplyProps = {
  draft: MailComposeDraft;
  saveState?: MailDraftSaveState;
  accounts: readonly MailAccount[];
  contacts: readonly MailAddress[];
  L: MailUILabels;
  now: Date;
  onChange: (draft: MailComposeDraft) => void;
  onDiscard: () => void;
  onPopOut: () => void;
  onSend: (sendAt?: Date) => boolean;
  /** The live room of a Team draft. */
  room?: MailDraftRoom | null;
};

/** The reply box at the foot of a conversation. */
export function MailInlineReply({
  draft,
  saveState = "idle",
  accounts,
  contacts,
  L,
  now,
  onChange,
  onDiscard,
  onPopOut,
  onSend,
  room,
}: MailInlineReplyProps) {
  const [error, setError] = useState<string | null>(null);
  const attempt = (sendAt?: Date) => {
    if (!canSendDraft(draft)) {
      setError(L.composeMissingRecipient);
      return;
    }
    onSend(sendAt);
  };
  const saveTag =
    saveState === "saving" ? (
      <Tag label={L.composeSaving} tone="pending" dot />
    ) : saveState === "saved" ? (
      <Tag label={L.composeDraftSaved} tone="success" dot />
    ) : null;
  const who = draft.to.map(addressLabel).join(", ");
  return (
    <section className="mail-inline-reply" aria-label={who ? L.quickReplyTo(who) : L.reply}>
      <MailComposeForm
        draft={draft}
        onChange={(next) => {
          setError(null);
          onChange(next);
        }}
        accounts={accounts}
        contacts={contacts}
        L={L}
        variant="inline"
        error={error}
        autoFocusBody
        room={room}
        status={room ? <MailDraftPresence room={room} status={saveTag} /> : saveTag}
      />
      <div className="mail-inline-reply__footer">
        <IconButton
          label={L.composeDiscard}
          icon={<Trash2 />}
          variant="outline"
          severity="danger"
          onClick={onDiscard}
        />
        <IconButton label={L.openInWindow} icon={<ExternalLink />} onClick={onPopOut} />
        <span className="mail-inline-reply__spacer" />
        <MailSendButton
          L={L}
          now={now}
          onSend={() => attempt()}
          onSendLater={(at) => attempt(at)}
        />
      </div>
    </section>
  );
}

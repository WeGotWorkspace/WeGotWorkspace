import { useRef, useState, type ReactNode } from "react";
import { Paperclip } from "lucide-react";
import { IconButton } from "@/button/src/button";
import type {
  MailAccount,
  MailAddress,
  MailAttachment,
  MailDraftRoom,
} from "@/lib/models/mail-types";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailRecipientField } from "@/mail-core/src/mail-recipient-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { CollabTextarea } from "@/note-detail-view/src/collab-text-field";
import { NoteCollabYDocProvider } from "@/note-detail-view/src/use-note-title-field";
import {
  MAIL_BODY_FIELD,
  MAIL_SUBJECT_FIELD,
  useMailDraftRoomSync,
} from "@/mail-core/src/use-mail-draft-room";

export type MailComposeFormProps = {
  draft: MailComposeDraft;
  onChange: (draft: MailComposeDraft) => void;
  accounts: readonly MailAccount[];
  contacts: readonly MailAddress[];
  L: MailUILabels;
  /** `inline` is the reply box under a thread: no From and no Subject row. */
  variant?: "dialog" | "inline";
  /** The send was refused: shown under the recipients. */
  error?: string | null;
  autoFocusBody?: boolean;
  /** Beside the attach button, e.g. who else is writing this draft. */
  status?: ReactNode;
  /** A live room (a Team draft): the subject and the text are shared, with live carets. */
  room?: MailDraftRoom | null;
};

let attachmentCounter = 0;

function attachmentsFromFiles(files: FileList): MailAttachment[] {
  return Array.from(files).map((file) => {
    attachmentCounter += 1;
    return {
      id: `upload-${attachmentCounter}`,
      name: file.name,
      sizeBytes: file.size,
      contentType: file.type || "application/octet-stream",
    };
  });
}

/** The fields of a message being written: From, recipients, subject, text and files. */
export function MailComposeForm({
  draft,
  onChange,
  accounts,
  contacts,
  L,
  variant = "dialog",
  error,
  autoFocusBody = false,
  status,
  room,
}: MailComposeFormProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [showCc, setShowCc] = useState(draft.cc.length > 0);
  const [showBcc, setShowBcc] = useState(draft.bcc.length > 0);
  // Fast typing can fire two changes before the parent re-renders; each merges into the latest draft.
  const latest = useRef(draft);
  latest.current = draft;
  const patch = (next: Partial<MailComposeDraft>) => {
    latest.current = { ...latest.current, ...next };
    onChange(latest.current);
  };
  const inline = variant === "inline";
  useMailDraftRoomSync(room, draft, onChange);

  return (
    <NoteCollabYDocProvider
      ydoc={room?.ydoc ?? null}
      awareness={room?.awareness ?? null}
      localUserName={room?.user.name}
    >
      <div className="mail-compose" data-variant={variant}>
        {!inline && accounts.length > 1 ? (
          <div className="mail-compose__row">
            <span className="mail-compose__label" id="mail-compose-from-label">
              {L.composeFrom}
            </span>
            <Select value={draft.accountId} onValueChange={(accountId) => patch({ accountId })}>
              <SelectTrigger size="sm" aria-labelledby="mail-compose-from-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.name} &lt;{account.address}&gt;
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="mail-compose__recipients">
          <MailRecipientField
            label={L.to}
            value={draft.to}
            onChange={(to) => patch({ to })}
            suggestions={contacts}
            placeholder={L.composeToPlaceholder}
            removeLabel={L.composeRemoveRecipient}
            invalidMessage={L.composeInvalidRecipient}
            autoFocus={!autoFocusBody && !inline && draft.to.length === 0}
          />
          <span className="mail-compose__toggles">
            {!showCc ? (
              <button
                type="button"
                className="mail-compose__toggle"
                onClick={() => setShowCc(true)}
              >
                {L.composeShowCc}
              </button>
            ) : null}
            {!showBcc ? (
              <button
                type="button"
                className="mail-compose__toggle"
                onClick={() => setShowBcc(true)}
              >
                {L.composeShowBcc}
              </button>
            ) : null}
          </span>
        </div>
        {showCc ? (
          <MailRecipientField
            label={L.cc}
            value={draft.cc}
            onChange={(cc) => patch({ cc })}
            suggestions={contacts}
            removeLabel={L.composeRemoveRecipient}
            invalidMessage={L.composeInvalidRecipient}
          />
        ) : null}
        {showBcc ? (
          <MailRecipientField
            label={L.bcc}
            value={draft.bcc}
            onChange={(bcc) => patch({ bcc })}
            suggestions={contacts}
            removeLabel={L.composeRemoveRecipient}
            invalidMessage={L.composeInvalidRecipient}
          />
        ) : null}
        {error ? (
          <p className="mail-compose__error" role="alert">
            {error}
          </p>
        ) : null}

        {!inline ? (
          <div className="mail-compose__row">
            <label className="mail-compose__label" htmlFor="mail-compose-subject">
              {L.subject}
            </label>
            <CollabTextarea
              id="mail-compose-subject"
              field={MAIL_SUBJECT_FIELD}
              wrapperClassName="mail-compose__field"
              className="mail-compose__subject"
              singleLine
              value={draft.subject}
              placeholder={L.composeSubjectPlaceholder}
              autoComplete="off"
              minRows={1}
              maxRows={3}
              onChange={(subject) => patch({ subject })}
            />
          </div>
        ) : null}

        <CollabTextarea
          field={MAIL_BODY_FIELD}
          wrapperClassName="mail-compose__field mail-compose__field--body"
          className="mail-compose__body"
          aria-label={L.composeBodyPlaceholder}
          placeholder={L.composeBodyPlaceholder}
          value={draft.body}
          minRows={inline ? 4 : 10}
          maxRows={inline ? 12 : 18}
          autoFocus={autoFocusBody}
          onChange={(body) => patch({ body })}
        />

        {draft.attachments.length > 0 ? (
          <div className="mail-compose__attachments">
            {draft.attachments.map((attachment) => (
              <MailAttachmentChip
                key={attachment.id}
                attachment={attachment}
                removeLabel={L.composeRemoveAttachment(attachment.name)}
                onRemove={() =>
                  patch({
                    attachments: draft.attachments.filter((item) => item.id !== attachment.id),
                  })
                }
              />
            ))}
          </div>
        ) : null}

        <div className="mail-compose__tools">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="mail-compose-file-input"
            onChange={(event) => {
              if (event.target.files?.length) {
                patch({
                  attachments: [...draft.attachments, ...attachmentsFromFiles(event.target.files)],
                });
              }
              event.target.value = "";
            }}
          />
          <IconButton
            label={L.composeAttach}
            icon={<Paperclip />}
            variant="outline"
            onClick={() => fileInput.current?.click()}
          />
          {status}
        </div>
      </div>
    </NoteCollabYDocProvider>
  );
}

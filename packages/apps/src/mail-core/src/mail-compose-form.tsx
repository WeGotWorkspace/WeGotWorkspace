import { useCallback, useRef, useState, type ReactNode } from "react";
import { Paperclip } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { rememberMailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import type { MailAccount, MailAddress, MailAttachment } from "@/lib/models/mail-types";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailRecipientField } from "@/mail-core/src/mail-recipient-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Input } from "@/ui/input";
import { TextEditor, type Editor } from "@/text-editor-core/src/text-editor";
import type { TextEditorFormatBarGroup } from "@/text-editor-core/src/text-editor-format-bar-config";
import { plainTextFromEditor } from "@/text-editor-core/src/text-editor-plain-content";

/** Mail formatting: what survives in other mail programs (no tables, no task lists). */
const MAIL_FORMAT_BAR_GROUPS: readonly TextEditorFormatBarGroup[] = [
  "history",
  "marksBasic",
  "blocksBasic",
  "link",
];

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
  /** Beside the attach button, e.g. the draft's save state. */
  status?: ReactNode;
};

let attachmentCounter = 0;

function attachmentsFromFiles(files: FileList): MailAttachment[] {
  return Array.from(files).map((file) => {
    attachmentCounter += 1;
    const id = `upload-${Date.now().toString(36)}-${attachmentCounter}`;
    rememberMailAttachmentFile(id, file);
    return {
      id,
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
  autoFocusBody: autoFocusBodyProp = false,
  status,
}: MailComposeFormProps) {
  // Decided when the form opens: adding the first recipient must not move the caret into the body.
  const [autoFocusBody] = useState(autoFocusBodyProp);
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
  // The editor holds the text; the draft follows it as HTML plus the plain-text part.
  const onBodyUpdate = useCallback(
    ({ editor, content }: { editor: Editor; content: string }) => {
      latest.current = { ...latest.current, html: content, text: plainTextFromEditor(editor) };
      onChange(latest.current);
    },
    [onChange],
  );
  const onEditorReady = useCallback(
    (editor: Editor | null) => {
      if (editor && autoFocusBody) editor.commands.focus("start");
    },
    [autoFocusBody],
  );

  return (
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
            <button type="button" className="mail-compose__toggle" onClick={() => setShowCc(true)}>
              {L.composeShowCc}
            </button>
          ) : null}
          {!showBcc ? (
            <button type="button" className="mail-compose__toggle" onClick={() => setShowBcc(true)}>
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
          <Input
            id="mail-compose-subject"
            size="sm"
            className="mail-compose__subject"
            value={draft.subject}
            placeholder={L.composeSubjectPlaceholder}
            autoComplete="off"
            onChange={(event) => patch({ subject: event.target.value })}
          />
        </div>
      ) : null}

      <TextEditor
        className="mail-compose__body"
        format="html"
        content={draft.html}
        sheetVariant="inline"
        placeholder={L.composeBodyPlaceholder}
        ariaLabel={L.composeBodyLabel}
        formatBar={{ groups: MAIL_FORMAT_BAR_GROUPS, showPrint: false }}
        onUpdate={onBodyUpdate}
        onEditorReady={onEditorReady}
        // The body never takes the caret by itself: a reply asks for it in `onEditorReady`, and a
        // new message keeps it in To, where the person may already be typing (#3102).
        autofocus={false}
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
  );
}

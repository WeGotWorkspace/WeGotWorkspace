import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { FormatBarIconButton } from "@/format-bar/src/format-bar";
import { rememberMailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import type { MailAccount, MailAddress, MailAttachment } from "@/lib/models/mail-types";
import { defaultSignatureFor, signaturesFor, type MailSignature } from "@/lib/mail/mail-signatures";
import { MailAttachmentChip } from "@/mail-core/src/mail-attachment-chip";
import { swapComposeSignature } from "@/mail-core/src/mail-compose-signature";
import type { MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailRecipientField } from "@/mail-core/src/mail-recipient-field";
import { Select, SelectContent, SelectItem } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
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
  /**
   * The draft as it is now. Given when `draft` is not rendered again for each keystroke in the
   * text (the compose window), so a change to another field keeps the latest text.
   */
  latestDraft?: () => MailComposeDraft | null;
  onChange: (draft: MailComposeDraft) => void;
  accounts: readonly MailAccount[];
  /** Your signatures (Settings → Mail): the picker offers those for the From mailbox. */
  signatures?: readonly MailSignature[];
  /** Device id => server id of signatures created meanwhile: a draft holding the device id follows. */
  signatureRenames?: Readonly<Record<string, string>>;
  contacts: readonly MailAddress[];
  L: MailUILabels;
  /** The send was refused: shown under the recipients. */
  error?: string | null;
  autoFocusBody?: boolean;
};

/** The picker's value for no signature (Select items need a non-empty value). */
const NO_SIGNATURE = "__none";

const NO_SIGNATURES: readonly MailSignature[] = [];
const NO_RENAMES: Readonly<Record<string, string>> = {};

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
  latestDraft,
  onChange,
  accounts,
  signatures = NO_SIGNATURES,
  signatureRenames = NO_RENAMES,
  contacts,
  L,
  error,
  autoFocusBody: autoFocusBodyProp = false,
}: MailComposeFormProps) {
  // Decided when the form opens: adding the first recipient must not move the caret into the body.
  const [autoFocusBody] = useState(autoFocusBodyProp);
  const fileInput = useRef<HTMLInputElement>(null);
  const [showCc, setShowCc] = useState(draft.cc.length > 0);
  const [showBcc, setShowBcc] = useState(draft.bcc.length > 0);
  // Fast typing can fire two changes before the parent re-renders; each merges into the latest draft.
  const latest = useRef(draft);
  latest.current = draft;
  const latestDraftRef = useRef(latestDraft);
  latestDraftRef.current = latestDraft;
  const current = useCallback(
    (): MailComposeDraft => latestDraftRef.current?.() ?? latest.current,
    [],
  );
  const patch = (next: Partial<MailComposeDraft>) => {
    latest.current = { ...current(), ...next };
    onChange(latest.current);
  };
  // The editor holds the text; the draft follows it as HTML plus the plain-text part.
  const onBodyUpdate = useCallback(
    ({ editor, content }: { editor: Editor; content: string }) => {
      latest.current = { ...current(), html: content, text: plainTextFromEditor(editor) };
      onChange(latest.current);
    },
    [current, onChange],
  );
  const editorRef = useRef<Editor | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const onEditorReady = useCallback(
    (editor: Editor | null) => {
      editorRef.current = editor;
      setEditorReady(editor !== null);
      if (editor && autoFocusBody) editor.commands.focus("start");
    },
    [autoFocusBody],
  );

  // Your signatures (Settings → Mail): the picker offers those for the From mailbox.
  const resolveSignatureId = <T extends string | null | undefined>(id: T): T | string =>
    id ? (signatureRenames[id] ?? id) : id;
  const signatureText = (id: string | null | undefined) =>
    signatures.find((signature) => signature.id === id)?.text ?? null;
  const chooseSignature = (id: string | null) => {
    const from = signatureText(resolveSignatureId(current().signatureId));
    patch({ signatureId: id, signaturePending: false });
    if (editorRef.current) swapComposeSignature(editorRef.current, from, signatureText(id));
  };
  const changeFrom = (accountId: string) => {
    const signatureId = resolveSignatureId(current().signatureId);
    patch({ accountId });
    // A signature that is not for the new mailbox gives way to that mailbox's first one.
    if (signatureId === undefined) return;
    const fits = signaturesFor(signatures, accountId).some(
      (signature) => signature.id === signatureId,
    );
    if (!fits) chooseSignature(defaultSignatureFor(signatures, accountId)?.id ?? null);
  };
  const offered = signaturesFor(signatures, draft.accountId);
  // Opened before the list arrived: the mailbox's first signature goes in once it does.
  const pendingDefault = draft.signaturePending
    ? defaultSignatureFor(signatures, draft.accountId)
    : null;
  useEffect(() => {
    if (!pendingDefault || !editorReady || !editorRef.current) return;
    if (current().signatureId === null) {
      swapComposeSignature(editorRef.current, null, pendingDefault.text);
      patch({ signatureId: pendingDefault.id, signaturePending: false });
    } else {
      patch({ signaturePending: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDefault, editorReady]);
  const draftSignatureId = resolveSignatureId(draft.signatureId);
  // A create the server has named since the draft took its signature: the draft follows.
  useEffect(() => {
    const id = current().signatureId;
    const resolved = resolveSignatureId(id);
    if (id && resolved !== id) patch({ signatureId: resolved });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signatureRenames, draft.signatureId]);
  const from = accounts.find((account) => account.id === draft.accountId);
  const fromLabel = from ? `${from.name} <${from.address}>` : "";
  const signatureLabel =
    offered.find((signature) => signature.id === draftSignatureId)?.name ?? L.composeNoSignature;

  // The editor is made once per session: typing re-renders neither it nor its format bar.
  const attachLabel = L.composeAttach;
  const formatBar = useMemo(
    () => ({
      groups: MAIL_FORMAT_BAR_GROUPS,
      showPrint: false,
      // The Docs pill over the scrolling message, the fields above it stay put.
      floating: true,
      // In the bar, after Link behind a separator: attaching is part of writing the message.
      after: (
        <FormatBarIconButton
          size="md"
          label={attachLabel}
          icon={<Paperclip />}
          onClick={() => fileInput.current?.click()}
        />
      ),
    }),
    [attachLabel],
  );
  const { composeBodyPlaceholder, composeBodyLabel } = L;
  const editorElement = useMemo(
    () => (
      <TextEditor
        className="mail-compose__body"
        format="html"
        // Read when the editor starts; it holds the text from then on.
        content={current().html}
        sheetVariant="inline"
        placeholder={composeBodyPlaceholder}
        ariaLabel={composeBodyLabel}
        formatBar={formatBar}
        onUpdate={onBodyUpdate}
        onEditorReady={onEditorReady}
        // The body never takes the caret by itself: a reply asks for it in `onEditorReady`, and a
        // new message keeps it in To, where the person may already be typing (#3102).
        autofocus={false}
      />
    ),
    [composeBodyLabel, composeBodyPlaceholder, current, formatBar, onBodyUpdate, onEditorReady],
  );

  return (
    <div className="mail-compose">
      {accounts.length > 1 ? (
        <div className="mail-compose__row">
          <span className="mail-compose__label" id="mail-compose-from-label">
            {L.composeFrom}
          </span>
          <Select value={draft.accountId} onValueChange={changeFrom}>
            <CollectionGhostSelectTrigger
              className="mail-compose__choice"
              aria-labelledby="mail-compose-from-label"
              label={fromLabel}
            />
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
      {offered.length > 0 ? (
        <div className="mail-compose__row">
          <span className="mail-compose__label" id="mail-compose-signature-label">
            {L.composeSignature}
          </span>
          <Select
            value={draftSignatureId ?? NO_SIGNATURE}
            onValueChange={(id) => chooseSignature(id === NO_SIGNATURE ? null : id)}
          >
            <CollectionGhostSelectTrigger
              className="mail-compose__choice"
              aria-labelledby="mail-compose-signature-label"
              label={signatureLabel}
            />
            <SelectContent>
              <SelectItem value={NO_SIGNATURE}>{L.composeNoSignature}</SelectItem>
              {offered.map((signature) => (
                <SelectItem key={signature.id} value={signature.id}>
                  {signature.name}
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
          autoFocus={!autoFocusBody && draft.to.length === 0}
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

      <div className="mail-compose__row">
        <label className="mail-compose__label" htmlFor="mail-compose-subject">
          {L.subject}
        </label>
        <Input
          id="mail-compose-subject"
          variant="ghost"
          size="sm"
          className="mail-compose__subject"
          value={draft.subject}
          placeholder={L.composeSubjectPlaceholder}
          autoComplete="off"
          onChange={(event) => patch({ subject: event.target.value })}
        />
      </div>

      {editorElement}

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
    </div>
  );
}

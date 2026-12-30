import type { MailSignature } from "@/lib/mail/mail-signatures";
import { Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import {
  LazyMailComposeForm,
  loadedMailComposeForm,
  loadMailComposeForm,
} from "@/mail-core/src/mail-compose-form-loader";
import type { MailAccount, MailAddress } from "@/lib/models/mail-types";
import { Tag } from "@/tag/src/tag";
import { useMailComposeView, type MailComposeStore } from "@/mail-core/src/mail-compose-store";
import { canSendDraft, type MailComposeDraft } from "@/mail-core/src/mail-compose-model";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailSendButton } from "@/mail-core/src/mail-send-button";
import type { MailDraftSaveState } from "@/mail-core/src/use-mail-compose";
import { DialogDangerButton } from "@/ui/dialog-danger-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";

/** Fetches the compose form (and its editor) in the background; see `MailComposeWindow`. */
function preloadMailComposeForm(): void {
  void loadMailComposeForm().catch(() => {
    // Offline before it was cached: opening compose tries again.
  });
}

export type MailComposeDialogProps = {
  /** Open while a draft is set. */
  draft: MailComposeDraft | null;
  /** The draft as it is now, when `draft` may be behind on the text (see `MailComposeWindow`). */
  latestDraft?: () => MailComposeDraft | null;
  saveState?: MailDraftSaveState;
  /** Why the last save failed, shown with the form. */
  saveError?: string | null;
  accounts: readonly MailAccount[];
  /** Your signatures: the picker offers those for the From mailbox. */
  signatures?: readonly MailSignature[];
  /** Device id => server id of signatures created meanwhile. */
  signatureRenames?: Readonly<Record<string, string>>;
  contacts: readonly MailAddress[];
  L: MailUILabels;
  now: Date;
  onChange: (draft: MailComposeDraft) => void;
  /** Escape or the close button: the draft is kept. */
  onClose: () => void;
  onDiscard: () => void;
  onSend: (sendAt?: Date) => boolean;
  /** Save as draft (menu or Cmd/Ctrl+S): stores it and closes; answers whether it closed. */
  onSaveDraft?: () => Promise<boolean>;
};

function titleFor(draft: MailComposeDraft, L: MailUILabels): string {
  if (draft.mode === "forward") return L.composeForwardTitle;
  if (draft.mode === "reply" || draft.mode === "replyAll") return L.composeReplyTitle;
  return L.composeTitle;
}

/** True for Cmd+S (Mac) or Ctrl+S, the save shortcut. */
function isSaveShortcut(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s";
}

/** The compose window: new messages, replies and forwards. */
export function MailComposeDialog({
  draft,
  latestDraft,
  saveState = "idle",
  saveError = null,
  accounts,
  signatures,
  signatureRenames,
  contacts,
  L,
  now,
  onChange,
  onClose,
  onDiscard,
  onSend,
  onSaveDraft,
}: MailComposeDialogProps) {
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  // Once loaded, the form renders directly: going through Suspense again would hold it back
  // (React shows suspended content in steps of up to 300 ms). Chosen once per compose window,
  // so a form that was still loading is not swapped (and remounted) mid-edit.
  const [MailComposeForm] = useState(() => loadedMailComposeForm() ?? LazyMailComposeForm);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  // The form's changes go up through one stable callback, so the editor is not rendered again.
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const onFormChange = useCallback((next: MailComposeDraft) => {
    setError(null);
    changeRef.current(next);
  }, []);

  const saveDraft = () => {
    if (!onSaveDraft || saving.current) return;
    saving.current = true;
    void onSaveDraft().finally(() => {
      saving.current = false;
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!onSaveDraft || !isSaveShortcut(event)) return;
    // Not the browser's Save page dialog.
    event.preventDefault();
    saveDraft();
  };

  const attemptSend = (sendAt?: Date) => {
    if (!draft) return;
    if (!canSendDraft(draft)) {
      setError(L.composeMissingRecipient);
      return;
    }
    setError(null);
    if (draft.subject.trim() === "" && draft.mode === "new") {
      requestConfirm({
        title: L.composeSubjectEmptyTitle,
        description: L.composeSubjectEmptyDescription,
        confirmLabel: L.composeSendAnyway,
        cancelLabel: L.dialogCancel,
        onConfirm: () => onSend(sendAt),
      });
      return;
    }
    onSend(sendAt);
  };

  const status =
    saveState === "saving" ? (
      <Tag label={L.composeSaving} tone="pending" dot />
    ) : saveState === "saved" ? (
      <Tag label={L.composeDraftSaved} tone="success" dot />
    ) : saveState === "failed" ? (
      <Tag label={L.composeNotSaved} tone="danger" dot />
    ) : null;

  return (
    <>
      <Dialog open={draft !== null} onOpenChange={(next) => !next && onClose()}>
        <DialogContent className="mail-dialog-surface mail-compose-dialog" onKeyDown={onKeyDown}>
          {draft ? (
            <>
              <DialogHeader end={status}>
                <DialogTitle>{titleFor(draft, L)}</DialogTitle>
                <DialogDescription className="sr-only">
                  {L.composeBodyPlaceholder}
                </DialogDescription>
              </DialogHeader>
              <Suspense fallback={<div className="mail-compose__loading" />}>
                <MailComposeForm
                  draft={draft}
                  latestDraft={latestDraft}
                  onChange={onFormChange}
                  accounts={accounts}
                  signatures={signatures}
                  signatureRenames={signatureRenames}
                  contacts={contacts}
                  L={L}
                  error={error ?? saveError}
                  // A reply starts in the text, a new message or a forward at its recipients.
                  autoFocusBody={
                    draft.mode === "reply" || draft.mode === "replyAll" || draft.to.length > 0
                  }
                />
              </Suspense>
              <DialogFooter
                start={
                  <DialogDangerButton
                    label={L.composeDiscard}
                    onClick={() =>
                      requestConfirm({
                        title: L.composeDiscardTitle,
                        description: L.composeDiscardDescription,
                        confirmLabel: L.composeDiscard,
                        cancelLabel: L.dialogCancel,
                        variant: "destructive",
                        onConfirm: onDiscard,
                      })
                    }
                  />
                }
              >
                <MailSendButton
                  L={L}
                  now={now}
                  onSend={() => attemptSend()}
                  onSendLater={(at) => attemptSend(at)}
                  onSaveDraft={onSaveDraft ? saveDraft : undefined}
                />
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
}

export type MailComposeWindowProps = Omit<
  MailComposeDialogProps,
  "draft" | "latestDraft" | "saveState" | "saveError"
> & {
  store: MailComposeStore;
};

/** The compose window on the open draft's store: a keystroke re-renders this window, never the workspace around it. */
export function MailComposeWindow({ store, ...props }: MailComposeWindowProps) {
  const compose = useMailComposeView(store);
  useEffect(() => {
    // After the list is on screen: fetch the form while nothing else is going on.
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(preloadMailComposeForm, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(preloadMailComposeForm, 1500);
    return () => window.clearTimeout(timer);
  }, []);
  const latestDraft = useCallback(() => store.current?.draft ?? null, [store]);
  return (
    <MailComposeDialog
      key={compose?.sessionKey ?? "closed"}
      draft={compose?.draft ?? null}
      latestDraft={latestDraft}
      saveState={compose?.saveState}
      saveError={compose?.saveError}
      {...props}
    />
  );
}

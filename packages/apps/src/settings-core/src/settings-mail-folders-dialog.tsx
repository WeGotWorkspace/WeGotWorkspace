import { useCallback, useEffect, useState } from "react";
import { Button } from "@/button/src/button";
import {
  MAIL_FOLDER_ROLES,
  mailFolderRoleOperations,
  type MailFolder,
  type MailFolderRole,
  type MailFolderRoleOperations,
} from "@/lib/api/wgw/mail-folder-roles";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectValue } from "@/ui/select";
import { mailFolderLabels } from "@/settings-core/src/settings-mail-folders-labels";

const CREATE = "__create__";
const NONE = "__none__";

type FolderState = { folders: MailFolder[] | null; failed: boolean; reload: () => void };

function useMailFolders(operations: MailFolderRoleOperations, open: boolean): FolderState {
  const [folders, setFolders] = useState<MailFolder[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(false);
    operations.list().then(
      (list) => live && setFolders(list),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [operations, open, round]);
  return { folders, failed, reload };
}

function RoleRow({
  role,
  state,
  operations,
  onError,
}: {
  role: MailFolderRole;
  state: FolderState;
  operations: MailFolderRoleOperations;
  onError: (failed: boolean) => void;
}) {
  const track = useTrackAutosave();
  const label = mailFolderLabels.roles[role];
  const folders = state.folders ?? [];
  const current = folders.find((folder) => folder.role === role);
  const exists = folders.some((folder) => folder.path.toLowerCase() === label.toLowerCase());
  const pick = (value: string) => {
    if (value === NONE || value === current?.id) return;
    onError(false);
    void track(() =>
      value === CREATE ? operations.create(label, role) : operations.choose(value, role),
    ).then(state.reload, () => onError(true));
  };
  return (
    <FieldLabelRow layout="inline" label={label}>
      <Select value={current?.id ?? NONE} onValueChange={pick}>
        <CollectionGhostSelectTrigger aria-label={label} label={<SelectValue />} />
        <SelectContent align="end">
          {current ? null : <SelectItem value={NONE}>{mailFolderLabels.none}</SelectItem>}
          {folders
            .filter((folder) => folder.role !== "inbox")
            .map((folder) => (
              <SelectItem key={folder.id} value={folder.id}>
                {folder.path}
              </SelectItem>
            ))}
          {exists ? null : (
            <>
              <SelectSeparator />
              <SelectItem value={CREATE}>{mailFolderLabels.create(label)}</SelectItem>
            </>
          )}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}

/**
 * Which folder is Sent, Drafts, Trash, Spam and Archive for one mailbox (#401), from the
 * mailbox's menu in Settings → Mail. Each choice is saved as it is made; Done closes.
 */
export function SettingsMailFoldersDialog({
  open,
  onOpenChange,
  title,
  accountId,
  operations: given,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  accountId: string;
  /** Stories and tests; the app talks JMAP. */
  operations?: MailFolderRoleOperations;
}) {
  // Kept from the first render: a new object each render would load the folders again and again.
  const [operations] = useState(() => given ?? mailFolderRoleOperations(accountId));
  const state = useMailFolders(operations, open);
  const [saveFailed, setSaveFailed] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <AutosaveStatusProvider>
          <DialogHeader end={<AutosaveStatusTag />}>
            <DialogTitle>{mailFolderLabels.title(title)}</DialogTitle>
            <DialogDescription>{mailFolderLabels.description}</DialogDescription>
          </DialogHeader>
          {state.failed ? (
            <FieldLabelRow layout="inline" label={mailFolderLabels.loadError}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                label={mailFolderLabels.retry}
                onClick={state.reload}
              />
            </FieldLabelRow>
          ) : state.folders === null ? (
            <p role="status">{mailFolderLabels.loading}</p>
          ) : (
            MAIL_FOLDER_ROLES.map((role) => (
              <RoleRow
                key={role}
                role={role}
                state={state}
                operations={operations}
                onError={setSaveFailed}
              />
            ))
          )}
          {saveFailed ? <p role="alert">{mailFolderLabels.saveError}</p> : null}
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              {mailFolderLabels.done}
            </Button>
          </DialogFooter>
        </AutosaveStatusProvider>
      </DialogContent>
    </Dialog>
  );
}

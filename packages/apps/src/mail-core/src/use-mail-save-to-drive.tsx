import { lazy, Suspense, useCallback, useState } from "react";
import { FolderInput, HardDriveDownload } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type {
  MailAccount,
  MailAPIOperations,
  MailDriveAccess,
  MailSavedToDrive,
} from "@/lib/models/mail-types";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import {
  isInMailDriveRoot,
  mailDriveRoot,
  saveToDriveErrorMessage,
  type MailDriveRoot,
} from "@/mail-core/src/mail-save-to-drive";

/** Its own chunk: Drive's folder picker loads when "Save to Drive…" is first chosen. */
const MailDriveFolderPicker = lazy(() =>
  import("@/mail-core/src/mail-drive-folder-picker").then((m) => ({
    default: m.MailDriveFolderPicker,
  })),
);

/** How long the "Saved to Drive" toast stays, so there is time for Open in Drive. */
const SAVED_TOAST_MS = 8000;

type Picking = {
  account: MailAccount;
  root: MailDriveRoot;
  attachmentIds: string[];
  operations: DriveAPIOperations;
};

export type UseMailSaveToDriveInput = {
  L: MailUILabels;
  accounts: readonly MailAccount[];
  operations?: MailAPIOperations;
  drive?: MailDriveAccess;
  username: string;
};

/**
 * Save to Drive for the files of a message (#401 item 6): the menu beside each Download (and
 * beside Download all), the default folder ("Mail attachments" in the owner's Drive) or a folder
 * picked in Drive's picker, then a toast with Open in Drive. Off, with a hint, while offline.
 */
export function useMailSaveToDrive({
  L,
  accounts,
  operations,
  drive,
  username,
}: UseMailSaveToDriveInput) {
  const { online } = useConnectivity();
  const { showSuccess, showError } = useAppToast();
  const [picking, setPicking] = useState<Picking | null>(null);
  const save = operations?.saveAttachmentToDrive;

  const saveFiles = useCallback(
    async (root: MailDriveRoot, attachmentIds: readonly string[], folderId: string | null) => {
      if (!save) return;
      const saved: MailSavedToDrive[] = [];
      let failure: { error: unknown } | null = null;
      try {
        for (const attachmentId of attachmentIds)
          saved.push(await save({ attachmentId, folderId }));
      } catch (error) {
        failure = { error };
      }
      // Files that landed before a failure are reported too, so a retry does not copy them again.
      const first = saved[0];
      if (first) {
        showSuccess(
          saved.length === 1 ? L.savedToDrive(first.name) : L.savedManyToDrive(saved.length),
          {
            duration: SAVED_TOAST_MS,
            ...(drive
              ? {
                  canRetry: true,
                  onRetry: () =>
                    void drive
                      .openFile(first.fileNodeId)
                      .catch(() => showError(L.openInDriveFailed)),
                  retryLabel: L.openInDrive,
                }
              : {}),
          },
        );
      }
      if (failure) showError(saveToDriveErrorMessage(L, failure.error, root));
    },
    [L, drive, save, showError, showSuccess],
  );

  const startPick = useCallback(
    async (account: MailAccount, root: MailDriveRoot, attachmentIds: string[]) => {
      if (!drive) return;
      try {
        setPicking({ account, root, attachmentIds, operations: await drive.loadOperations() });
      } catch (error) {
        showError(saveToDriveErrorMessage(L, error, root));
      }
    },
    [L, drive, showError],
  );

  const confirmPick = useCallback(
    async (apiPath: string) => {
      const target = picking;
      setPicking(null);
      if (!target || !drive) return;
      if (!isInMailDriveRoot(apiPath, target.root)) {
        showError(L.saveToDriveWrongDrive(target.root.name));
        return;
      }
      let folderId: string;
      try {
        folderId = await drive.folderId(apiPath);
      } catch (error) {
        showError(saveToDriveErrorMessage(L, error, target.root));
        return;
      }
      await saveFiles(target.root, target.attachmentIds, folderId);
    },
    [L, drive, picking, saveFiles, showError],
  );

  const menuFor = useCallback(
    (accountId: string) =>
      (attachmentIds: string[]): DropdownMenuEntry[] => {
        const account = accounts.find((candidate) => candidate.id === accountId);
        if (!account) return [];
        const root = mailDriveRoot(account, username, L);
        const many = attachmentIds.length > 1;
        const offline = {
          disabled: !online,
          description: online ? undefined : L.saveToDriveNeedsConnection,
        };
        const entries: DropdownMenuEntry[] = [
          {
            id: "save-to-drive",
            label: many ? L.saveAllToDrive : L.saveToDrive,
            icon: <HardDriveDownload aria-hidden />,
            ...offline,
            onClick: () => void saveFiles(root, attachmentIds, null),
          },
        ];
        if (drive) {
          entries.push({
            id: "save-to-drive-pick",
            label: many ? L.saveAllToDrivePick : L.saveToDrivePick,
            icon: <FolderInput aria-hidden />,
            ...offline,
            onClick: () => void startPick(account, root, attachmentIds),
          });
        }
        return entries;
      },
    [L, accounts, drive, online, saveFiles, startPick, username],
  );

  const picker = picking ? (
    <Suspense fallback={null}>
      <MailDriveFolderPicker
        L={L}
        account={picking.account}
        root={picking.root}
        username={username}
        operations={picking.operations}
        onClose={() => setPicking(null)}
        onConfirm={(apiPath) => void confirmPick(apiPath)}
      />
    </Suspense>
  ) : null;

  return { attachmentMenuFor: save ? menuFor : undefined, picker };
}

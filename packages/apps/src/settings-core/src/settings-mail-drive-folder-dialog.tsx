import { lazy, Suspense, useState, type ComponentType } from "react";
import { Button } from "@/button/src/button";
import { fetchDriveFolderNodeId } from "@/lib/api/wgw/drive-folder-node";
import type { MailAccountRecord } from "@/lib/api/wgw/mail-account";
import { incomingEmailLabels } from "@/settings-core/src/settings-incoming-email-labels";
import { mailDriveFolderLabels as labels } from "@/settings-core/src/settings-mail-drive-folder-labels";
import type { SettingsMailDriveFolderPickerProps } from "@/settings-core/src/settings-mail-drive-folder-picker";
import type { MailAccountController } from "@/settings-core/src/use-settings-mail-account";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";

const DrivePicker = lazy(() => import("@/settings-core/src/settings-mail-drive-folder-picker"));

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The mailbox's name in Settings ("Your mailbox", "Team inbox"). */
  title: string;
  account: MailAccountRecord;
  /** The Team's name for a Team mailbox, shown as its Drive. */
  teamName?: string;
  username: string;
  controller: Pick<MailAccountController, "chooseDriveFolder" | "busy">;
  /** Stories and tests: the folder picker, and how a picked path becomes a folder id. */
  picker?: ComponentType<SettingsMailDriveFolderPickerProps>;
  folderIdOf?: (apiPath: string, username: string) => Promise<string>;
};

/**
 * Which Drive folder Save to Drive uses for one mailbox (#401), from the mailbox's menu in
 * Settings → Mail. A choice is saved as it is made; Done closes. Only the mailbox's own Drive is
 * offered: My Drive for the personal mailbox, the Team's Drive for a Team mailbox.
 */
export function SettingsMailDriveFolderDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <AutosaveStatusProvider>
          <DriveFolderBody {...props} />
        </AutosaveStatusProvider>
      </DialogContent>
    </Dialog>
  );
}

function DriveFolderBody({
  onOpenChange,
  title,
  account,
  teamName,
  username,
  controller,
  picker: Picker = DrivePicker,
  folderIdOf = (apiPath, user) => fetchDriveFolderNodeId(apiPath, user),
}: Props) {
  const track = useTrackAutosave();
  const [picking, setPicking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const teamSlug = account.kind === "team" ? account.teamSlug : null;
  const driveName = teamSlug ? labels.teamDrive(teamName ?? teamSlug) : labels.myDrive;
  const chosen = account.driveFolder;

  const choose = (folderId: () => Promise<string | null>) => {
    setFailure(null);
    void track(async () => {
      const failed = await controller.chooseDriveFolder(await folderId());
      if (failed) throw new Error(failed);
    }).catch((error: unknown) => {
      const sentence = error instanceof Error ? error.message : "";
      setFailure(sentence === incomingEmailLabels.offline ? sentence : labels.failed);
    });
  };

  return (
    <>
      <DialogHeader end={<AutosaveStatusTag />}>
        <DialogTitle>{labels.title(title)}</DialogTitle>
        <DialogDescription>{labels.description}</DialogDescription>
      </DialogHeader>
      <FieldLabelRow
        layout="inline"
        label={labels.label}
        description={
          chosen
            ? chosen.path
              ? `${driveName} / ${chosen.path}`
              : labels.top(driveName)
            : labels.defaultFolder
        }
      >
        <span className="settings-incoming-email__row-actions">
          {chosen ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              label={labels.useDefault}
              disabled={controller.busy !== null}
              onClick={() => choose(async () => null)}
            />
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            label={labels.choose}
            disabled={controller.busy !== null}
            onClick={() => setPicking(true)}
          />
        </span>
      </FieldLabelRow>
      {failure ? <p role="alert">{failure}</p> : null}
      <DialogFooter>
        <Button type="button" onClick={() => onOpenChange(false)}>
          {labels.done}
        </Button>
      </DialogFooter>
      {picking ? (
        <Suspense fallback={null}>
          <Picker
            teamSlug={teamSlug}
            driveName={driveName}
            username={username}
            onClose={() => setPicking(false)}
            onConfirm={(apiPath) => {
              setPicking(false);
              choose(() => folderIdOf(apiPath, username));
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}

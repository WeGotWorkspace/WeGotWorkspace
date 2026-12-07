import type { ReactNode } from "react";
import type { ChatComposerFilePicker } from "@/chat-ui/src/use-chat-composer-files";
import { DriveImagePickerDialog } from "@/drive-core/src/drive-image-picker-dialog";
import { filesBrowserSidebarLabels } from "@/drive-core/src/files-browser-sidebar";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { driveGroupUiPath } from "@/lib/files/drive-path-utils";
import { DRIVE_UI_PERSONAL_PATH } from "@/drive-core/src/drive-group-roots";
import { meetLabels } from "@/meet-core/src/meet-labels";

const MEET_CHAT_FILE_PICKER_LABELS = {
  title: meetLabels.chatFilePickerTitle,
  description: meetLabels.chatFilePickerDescription,
  select: meetLabels.chatFilePickerSelect,
  personalDrive: filesBrowserSidebarLabels.personalDrive,
};

/**
 * The chat composer's "Attach file" dialog: Drive's file picker on the viewer's own and Team
 * drives, every file type, no upload. It opens on the channel's Team drive in a Team channel
 * and on the personal Drive otherwise.
 */
export function renderMeetChatFilePicker({
  drive,
  currentUsername,
  groupSlug,
  onNotice,
}: {
  drive: DriveAPIOperations;
  currentUsername: string;
  groupSlug?: string | null;
  onNotice?: (message: string) => void;
}): (picker: ChatComposerFilePicker) => ReactNode {
  const startPath = groupSlug ? driveGroupUiPath(groupSlug) : DRIVE_UI_PERSONAL_PATH;
  return function MeetChatFilePicker({ open, onClose, onPick }) {
    return (
      <DriveImagePickerDialog
        open={open}
        operations={drive}
        currentUsername={currentUsername}
        labels={MEET_CHAT_FILE_PICKER_LABELS}
        fileKinds="any"
        startPath={startPath}
        onClose={onClose}
        onSelectFile={(file) => {
          if (!file.nodeId) {
            onNotice?.(meetLabels.chatFilePickerFailed);
            return;
          }
          onPick(file.nodeId, { name: file.title, size: file.sizeBytes });
        }}
      />
    );
  };
}

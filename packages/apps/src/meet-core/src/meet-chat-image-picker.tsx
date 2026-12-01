import type { ReactNode } from "react";
import type { ChatComposerImagePicker } from "@/chat-ui/src/chat-composer";
import { DriveImagePickerDialog } from "@/drive-core/src/drive-image-picker-dialog";
import { filesBrowserSidebarLabels } from "@/drive-core/src/files-browser-sidebar";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { DriveFile } from "@/lib/files/drive-models";
import { meetLabels } from "@/meet-core/src/meet-labels";

const MEET_CHAT_IMAGE_PICKER_LABELS = {
  title: meetLabels.chatImagePickerTitle,
  description: meetLabels.chatImagePickerDescription,
  upload: meetLabels.chatImagePickerUpload,
  personalDrive: filesBrowserSidebarLabels.personalDrive,
};

const IMAGE_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * A Drive image as a file for the composer tray: the tray uploads it into the channel's
 * hidden folder like any other, so the message never points at the original in Drive.
 */
export async function meetChatImageFromDrive(
  drive: Pick<DriveAPIOperations, "readFileBlob">,
  file: DriveFile,
): Promise<File> {
  const path = file.apiPath;
  if (!path) throw new Error("Drive file has no path");
  const blob = await drive.readFileBlob(path);
  const name = file.title || path.split("/").pop() || "image";
  // A download may come back untyped; the name's extension then says what it is.
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const type = blob.type || IMAGE_TYPE_BY_EXTENSION[extension] || "";
  return new File([blob], name, { type });
}

/** The chat composer's image dialog: Docs' Drive picker, uploading several at once. */
export function renderMeetChatImagePicker({
  drive,
  currentUsername,
  onNotice,
}: {
  drive: DriveAPIOperations;
  currentUsername: string;
  onNotice?: (message: string) => void;
}): (picker: ChatComposerImagePicker) => ReactNode {
  return function MeetChatImagePicker({ open, onClose, onFiles }) {
    return (
      <DriveImagePickerDialog
        open={open}
        operations={drive}
        currentUsername={currentUsername}
        labels={MEET_CHAT_IMAGE_PICKER_LABELS}
        multiple
        onClose={onClose}
        onUploadFiles={onFiles}
        onSelectFile={(file) => {
          onClose();
          void meetChatImageFromDrive(drive, file).then(
            (image) => onFiles([image]),
            () => onNotice?.(meetLabels.chatImagePickerFailed),
          );
        }}
      />
    );
  };
}

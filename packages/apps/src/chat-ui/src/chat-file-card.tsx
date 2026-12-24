import { FileX2 } from "lucide-react";
import { DialogCloseButton } from "@/ui/dialog-close-button";
import { DriveFileAvatar } from "@/drive-core/src/drive-file-avatar";
import { DriveTileMeta } from "@/drive-core/src/drive-browser-indicators";
import type { DriveFile } from "@/lib/files/drive-models";
import type { ChatFileRef } from "@/lib/models/chat-types";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { chatFileHref, openChatFileInDrive } from "@/lib/files/chat-file-open";
import { chatFileKindFromName } from "@/chat-ui/src/chat-file-kind";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { cn } from "@/lib/utils";
import "@/drive-core/src/drive-browser.css";
import "@/chat-ui/src/chat-file-card.css";

export type ChatFileCardProps = {
  file: ChatFileRef;
  /** The viewer's username: files without an editor open in their Drive folder. */
  currentUserId?: string;
  /** A failed open (the file moved out of reach, say); the card shows nothing itself. */
  onOpenError?: (error: unknown) => void;
  /** Composer only: drops the file before sending. */
  onRemove?: () => void;
  className?: string;
};

/** What the Drive tile needs to draw an open file: its name, kind and size, nothing else. */
function asDriveFile(file: Extract<ChatFileRef, { state: "open" }>): DriveFile {
  return {
    id: file.nodeId,
    nodeId: file.nodeId,
    title: file.name,
    kind: chatFileKindFromName(file.name),
    size: formatBytesCompact(file.size),
    parent: "",
    category: "",
    date: "",
    excerpt: "",
    body: [],
    notebook: "",
    tags: [],
    wordCount: 0,
  };
}

/**
 * A Drive file in a message or in the composer, drawn as the Drive / Docs grid tile (suite
 * file norm): extension avatar, name over size. `unavailable` shows no name, type or size.
 */
export function ChatFileCard({
  file,
  currentUserId,
  onOpenError,
  onRemove,
  className,
}: ChatFileCardProps) {
  if (file.state === "unavailable") {
    return (
      <div
        className={cn("drive-file-tile chat-file-card chat-file-card--unavailable", className)}
        data-file-state="unavailable"
      >
        <span className="drive-file-tile__avatar">
          <span className="drive-file-avatar drive-file-avatar--kind" aria-hidden="true">
            <FileX2 />
          </span>
        </span>
        <div className="drive-file-tile__footer">
          <div className="drive-file-tile__text min-w-0 flex-1">
            <span className="drive-file-tile__title">{chatUiLabels.fileUnavailable}</span>
          </div>
        </div>
      </div>
    );
  }

  const driveFile = asDriveFile(file);
  const content = (
    <>
      <span className="drive-file-tile__avatar">
        <DriveFileAvatar file={driveFile} />
      </span>
      <div className="drive-file-tile__footer">
        <div className="drive-file-tile__text min-w-0 flex-1">
          <span className="drive-file-tile__title-row">
            <span className="drive-file-tile__title">{file.name}</span>
          </span>
          <DriveTileMeta file={driveFile} />
        </div>
      </div>
    </>
  );

  if (onRemove) {
    // The close button sits in the tile's top right corner; the tile keeps room for it.
    return (
      <div
        className={cn("drive-file-tile chat-file-card chat-file-card--removable", className)}
        data-file-state="open"
        data-removable="true"
      >
        {content}
        <DialogCloseButton
          className="chat-file-card__remove"
          label={`${chatUiLabels.removeFile} ${file.name}`}
          size="md"
          variant="ghost"
          onClick={onRemove}
        />
      </div>
    );
  }

  // Docs and Sheets formats open by node id; other files open in Drive after a lookup.
  const href = file.href ?? chatFileHref(file.nodeId, file.name);
  return (
    <a
      className={cn("drive-file-tile chat-file-card", className)}
      data-file-state="open"
      href={href ?? "/drive"}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={chatUiLabels.fileOpen(file.name)}
      onClick={
        href || !currentUserId
          ? undefined
          : (event) => {
              event.preventDefault();
              openChatFileInDrive(file.nodeId, currentUserId).catch(onOpenError);
            }
      }
    >
      {content}
    </a>
  );
}

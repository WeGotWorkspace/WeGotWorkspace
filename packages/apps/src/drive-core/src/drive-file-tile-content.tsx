import { DriveFileAvatar } from "@/drive-core/src/drive-file-avatar";
import { DriveTileMeta } from "@/drive-core/src/drive-browser-indicators";
import type { DriveFile } from "@/lib/files/drive-models";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { chatFileKindFromName } from "@/chat-ui/src/chat-file-kind";
import "@/drive-core/src/drive-browser.css";

/** What the Drive tile needs to draw a file: its name, kind and size, nothing else. */
function asDriveFile(id: string, name: string, sizeBytes: number): DriveFile {
  return {
    id,
    nodeId: id,
    title: name,
    kind: chatFileKindFromName(name),
    size: formatBytesCompact(sizeBytes),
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

export type FileTileContentProps = {
  id: string;
  name: string;
  sizeBytes: number;
};

/**
 * The inside of the suite file tile (the Drive / Docs grid tile): extension avatar, name over
 * size. Put it in an element with `drive-file-tile` inside a Drive, chat or `file-tile-host`
 * scope; chat files and mail attachments both use it.
 */
export function FileTileContent({ id, name, sizeBytes }: FileTileContentProps) {
  const file = asDriveFile(id, name, sizeBytes);
  return (
    <>
      <span className="drive-file-tile__avatar">
        <DriveFileAvatar file={file} />
      </span>
      <div className="drive-file-tile__footer">
        <div className="drive-file-tile__text min-w-0 flex-1">
          <span className="drive-file-tile__title-row">
            <span className="drive-file-tile__title">{name}</span>
          </span>
          <DriveTileMeta file={file} />
        </div>
      </div>
    </>
  );
}

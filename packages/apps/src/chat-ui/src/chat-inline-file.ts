import type { ChatFileRef } from "@/lib/models/chat-types";
import { driveFileAvatarVariant } from "@/drive-core/src/drive-file-avatar-variant";
import { chatFileKindFromName } from "@/chat-ui/src/chat-file-kind";
import "@/drive-core/src/drive-file-avatar.css";

export type ChatOpenFile = Extract<ChatFileRef, { state: "open" }>;

/** Open files by node id. A file the reader cannot open never gets a name. */
export function chatOpenFileMap(files: readonly ChatFileRef[]): Map<string, ChatOpenFile> {
  const map = new Map<string, ChatOpenFile>();
  for (const file of files) {
    if (file.state === "open") map.set(file.nodeId.toLowerCase(), file);
  }
  return map;
}

/** How Drive draws this file's icon (suite app icon, extension on its own colour, or kind). */
export function chatInlineFileAvatarVariant(file: ChatOpenFile) {
  return driveFileAvatarVariant(file.name, chatFileKindFromName(file.name));
}

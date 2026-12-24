import type { ChatFileRef, ChatSendFile } from "@/lib/models/chat-types";

/** The sender sees a file they just sent as open until the server's read says otherwise. */
export function openChatFileRefs(files: readonly ChatSendFile[]): ChatFileRef[] {
  return files.map(({ nodeId, name, size, type }) => ({
    nodeId,
    state: "open",
    name,
    size,
    ...(type ? { type } : {}),
  }));
}

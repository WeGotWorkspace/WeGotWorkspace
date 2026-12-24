import type { ChatFileRef } from "@/lib/models/chat-types";
import { ChatFileCard } from "@/chat-ui/src/chat-file-card";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import "@/chat-ui/src/chat-file-card.css";

export type ChatComposerFileTrayProps = {
  files: readonly ChatFileRef[];
  onRemove: (nodeId: string) => void;
};

/** Attached Drive files above the text, inside the frosted card, like link-preview cards. */
export function ChatComposerFileTray({ files, onRemove }: ChatComposerFileTrayProps) {
  if (files.length === 0) return null;
  return (
    <ul className="chat-composer__files" aria-label={chatUiLabels.attachFile}>
      {files.map((file) => (
        <li key={file.nodeId} className="min-w-0">
          <ChatFileCard file={file} onRemove={() => onRemove(file.nodeId)} />
        </li>
      ))}
    </ul>
  );
}

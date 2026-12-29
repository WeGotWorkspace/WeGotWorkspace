import { useState, type CSSProperties } from "react";
import type { ChatLinkPreview } from "@/lib/models/chat-types";
import { kindIcon } from "@/lib/files/file-kind-icons";
import { workspaceAppIconUiSrc } from "@/lib/workspace-app-icons";
import { chatInlineFileAvatarVariant, type ChatOpenFile } from "@/chat-ui/src/chat-inline-file";

/**
 * The icon Drive gives this file: the same `drive-file-avatar` classes at the small size,
 * scaled to the text line.
 */
function ChatInlineFileAvatar({ file }: { file: ChatOpenFile }) {
  const variant = chatInlineFileAvatarVariant(file);
  const base = "drive-file-avatar drive-file-avatar--sm chat-inline-file__avatar";
  if (variant.type === "app") {
    return (
      <span aria-hidden="true" className={`${base} drive-file-avatar--app`} data-app={variant.app}>
        <img
          src={workspaceAppIconUiSrc(variant.app)}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
        />
      </span>
    );
  }
  if (variant.type === "kind") {
    return (
      <span aria-hidden="true" className={`${base} drive-file-avatar--kind`}>
        {kindIcon[variant.kind]}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${base} drive-file-avatar--extension${variant.long ? " drive-file-avatar--long" : ""}`}
      style={{ "--file-avatar-hue": String(variant.hue) } as CSSProperties}
      data-extension={variant.extension}
    >
      <span className="chat-inline-file__label">{variant.label}</span>
    </span>
  );
}

/** Before a file link: the file's icon and name, from the reader's own view of the file. */
export function ChatInlineFileName({ file }: { file: ChatOpenFile }) {
  return (
    <span className="chat-inline-file">
      <ChatInlineFileAvatar file={file} />
      <span className="chat-inline-file__name">{file.name}</span>
    </span>
  );
}

/** Before a previewed link: the site icon, or a neutral link glyph without one. */
export function ChatInlineLinkIcon({ preview }: { preview: ChatLinkPreview }) {
  const [broken, setBroken] = useState(false);
  if (preview.iconSrc && !broken) {
    return (
      <img
        className="chat-inline-link__icon"
        src={preview.iconSrc}
        alt=""
        loading="lazy"
        decoding="async"
        // A broken icon falls back to the neutral glyph, never the browser's broken-image box.
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="chat-inline-link__icon chat-inline-link__icon--glyph" aria-hidden="true" />
  );
}

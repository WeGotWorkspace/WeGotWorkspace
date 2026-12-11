import { createElement } from "react";
import type { MarkdownLinkDecorator } from "@/markdown-view/src/markdown-view";
import { ChatInlineFileName, ChatInlineLinkIcon } from "@/chat-ui/src/chat-inline-link-pieces";
import { chatOpenFileMap } from "@/chat-ui/src/chat-inline-file";
import {
  CHAT_INLINE_LINK_ATTR,
  chatInlinePreviewMap,
  normalizeChatPreviewUrl,
} from "@/chat-ui/src/chat-link-preview-url";
import { chatFileNodeIdFromUrl } from "@/lib/files/chat-file-links";
import type { ChatFileRef, ChatLinkPreview } from "@/lib/models/chat-types";

/**
 * Previewed links show the site icon before the page title (the address is one hover away,
 * in the tooltip, and in the card under the message). A link to an attached file the reader
 * can open shows the file's icon and name instead of the address.
 */
export function chatLinkDecorator(
  previews: readonly ChatLinkPreview[],
  files: readonly ChatFileRef[],
): MarkdownLinkDecorator {
  const previewMap = chatInlinePreviewMap(previews);
  const fileMap = chatOpenFileMap(files);
  return (href) => {
    const preview = previewMap.get(normalizeChatPreviewUrl(href));
    if (preview) {
      return {
        leading: createElement(ChatInlineLinkIcon, { preview }),
        textClassName: "chat-inline-link__title",
        textAttributes: { [CHAT_INLINE_LINK_ATTR]: preview.url },
      };
    }
    // The link names the file by id, so the stored body decides what matches; the server's
    // read only decides the name.
    const nodeId = chatFileNodeIdFromUrl(href);
    const file = nodeId ? fileMap.get(nodeId) : undefined;
    if (!file) return null;
    return {
      leading: createElement(ChatInlineFileName, { file }),
      // The address itself is hidden: the name stands in for it.
      textClassName: "chat-inline-link__title chat-inline-file__address",
    };
  };
}

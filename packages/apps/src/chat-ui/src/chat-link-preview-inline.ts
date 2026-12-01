import { Extension } from "@tiptap/core";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ChatLinkPreview } from "@/lib/models/chat-types";
import { chatInlinePreviewMap, normalizeChatPreviewUrl } from "@/chat-ui/src/chat-link-preview-url";

/** Read by the message's link tooltip: the link's full URL. */
export const CHAT_INLINE_LINK_ATTR = "data-chat-inline-link";

type LinkRange = { from: number; to: number; mark: Mark; preview: ChatLinkPreview };

function linkRanges(doc: ProseMirrorNode, map: Map<string, ChatLinkPreview>): LinkRange[] {
  const ranges: LinkRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find((candidate) => candidate.type.name === "link");
    const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : null;
    const preview = href ? map.get(normalizeChatPreviewUrl(href)) : undefined;
    if (!mark || !preview) return;
    const last = ranges.at(-1);
    // Bold or italic inside one link splits it into text nodes: they stay one link.
    if (last && last.to === pos && last.mark.eq(mark)) {
      last.to = pos + node.nodeSize;
      return;
    }
    ranges.push({ from: pos, to: pos + node.nodeSize, mark, preview });
  });
  return ranges;
}

function iconWidget(preview: ChatLinkPreview): HTMLElement {
  if (preview.iconSrc) {
    const img = document.createElement("img");
    img.className = "chat-inline-link__icon";
    img.src = preview.iconSrc;
    img.alt = "";
    img.decoding = "async";
    // A broken icon falls back to the neutral glyph, never the browser's broken-image box.
    img.addEventListener("error", () => {
      img.replaceWith(glyph());
    });
    return img;
  }
  return glyph();
}

function glyph(): HTMLElement {
  const span = document.createElement("span");
  span.className = "chat-inline-link__icon chat-inline-link__icon--glyph";
  span.setAttribute("aria-hidden", "true");
  return span;
}

/**
 * Read-only chat bodies: a link with a preview shows the site icon before its title. The
 * real address stays one hover or focus away (the URL tooltip) and in the card under the
 * message, which always shows the domain. The document is never changed; these are
 * decorations.
 */
export function createChatLinkPreviewInline(previews: readonly ChatLinkPreview[]): Extension {
  const map = chatInlinePreviewMap(previews);
  return Extension.create({
    name: "chatLinkPreviewInline",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("chatLinkPreviewInline"),
          props: {
            decorations(state) {
              if (map.size === 0) return DecorationSet.empty;
              const decorations = linkRanges(state.doc, map).flatMap((range) => [
                Decoration.widget(range.from, () => iconWidget(range.preview), {
                  side: -1,
                  marks: [range.mark],
                  key: `icon:${range.from}`,
                }),
                Decoration.inline(range.from, range.to, {
                  class: "chat-inline-link__title",
                  [CHAT_INLINE_LINK_ATTR]: range.preview.url,
                }),
              ]);
              return DecorationSet.create(state.doc, decorations);
            },
          },
        }),
      ];
    },
  });
}

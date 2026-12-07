import { Extension } from "@tiptap/core";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ChatFileRef } from "@/lib/models/chat-types";
import { renderToStaticMarkup } from "react-dom/server";
import { driveFileAvatarVariant } from "@/drive-core/src/drive-file-avatar-variant";
import { kindIcon } from "@/lib/files/file-kind-icons";
import { workspaceAppIconUiSrc } from "@/lib/workspace-app-icons";
import { chatFileKindFromName } from "@/chat-ui/src/chat-file-kind";
import "@/drive-core/src/drive-file-avatar.css";
import { chatFileNodeIdFromUrl } from "@/lib/files/chat-file-links";

type OpenFile = Extract<ChatFileRef, { state: "open" }>;
type LinkRange = { from: number; to: number; mark: Mark; file: OpenFile };

/** Open files by node id. A file the reader cannot open never gets a name here. */
function openFileMap(files: readonly ChatFileRef[]): Map<string, OpenFile> {
  const map = new Map<string, OpenFile>();
  for (const file of files) {
    if (file.state === "open") map.set(file.nodeId.toLowerCase(), file);
  }
  return map;
}

function linkRanges(doc: ProseMirrorNode, map: Map<string, OpenFile>): LinkRange[] {
  const ranges: LinkRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find((candidate) => candidate.type.name === "link");
    const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : null;
    // The link names the file by id (`/docs?id=` or `/sheets?id=` on this instance), so the
    // stored body decides what matches; the server's read only decides the name.
    const nodeId = href ? chatFileNodeIdFromUrl(href) : null;
    const file = nodeId ? map.get(nodeId) : undefined;
    if (!mark || !file) return;
    const last = ranges.at(-1);
    if (last && last.to === pos && last.mark.eq(mark)) {
      last.to = pos + node.nodeSize;
      return;
    }
    ranges.push({ from: pos, to: pos + node.nodeSize, mark, file });
  });
  return ranges;
}

/**
 * The icon Drive gives this file (suite app icon, extension on its own colour, or kind
 * icon): the same `drive-file-avatar` classes at the small size, scaled to the text line.
 */
function avatarElement(file: OpenFile): HTMLElement {
  const variant = driveFileAvatarVariant(file.name, chatFileKindFromName(file.name));
  const icon = document.createElement("span");
  icon.setAttribute("aria-hidden", "true");
  const base = "drive-file-avatar drive-file-avatar--sm chat-inline-file__avatar";
  if (variant.type === "app") {
    icon.className = `${base} drive-file-avatar--app`;
    icon.dataset.app = variant.app;
    const img = document.createElement("img");
    img.src = workspaceAppIconUiSrc(variant.app);
    img.alt = "";
    img.draggable = false;
    icon.append(img);
  } else if (variant.type === "kind") {
    icon.className = `${base} drive-file-avatar--kind`;
    icon.innerHTML = renderToStaticMarkup(kindIcon[variant.kind]);
  } else {
    icon.className = `${base} drive-file-avatar--extension${variant.long ? " drive-file-avatar--long" : ""}`;
    icon.style.setProperty("--file-avatar-hue", String(variant.hue));
    icon.dataset.extension = variant.extension;
    const label = document.createElement("span");
    label.className = "chat-inline-file__label";
    label.textContent = variant.label;
    icon.append(label);
  }
  return icon;
}

function nameWidget(file: OpenFile): HTMLElement {
  const span = document.createElement("span");
  span.className = "chat-inline-file";
  const name = document.createElement("span");
  name.className = "chat-inline-file__name";
  name.textContent = file.name;
  span.append(avatarElement(file), name);
  return span;
}

/**
 * Read-only chat bodies: a link that points at an attached file shows the file icon and the
 * file name instead of the address, underlined like an outside link. The name is drawn here,
 * from the reader's own view of the file, and is never part of the stored text: a reader
 * without access gets the plain link. The document is never changed; these are decorations.
 */
export function createChatFileLinkInline(files: readonly ChatFileRef[]): Extension {
  const map = openFileMap(files);
  return Extension.create({
    name: "chatFileLinkInline",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("chatFileLinkInline"),
          props: {
            decorations(state) {
              if (map.size === 0) return DecorationSet.empty;
              const decorations = linkRanges(state.doc, map).flatMap((range) => [
                Decoration.widget(range.from, () => nameWidget(range.file), {
                  side: -1,
                  marks: [range.mark],
                  key: `file:${range.from}:${range.file.nodeId}`,
                }),
                // The address itself is hidden: the name stands in for it.
                Decoration.inline(range.from, range.to, {
                  class: "chat-inline-link__title chat-inline-file__address",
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

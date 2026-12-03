import { Extension } from "@tiptap/core";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ChatFileRef } from "@/lib/models/chat-types";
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

function nameWidget(file: OpenFile): HTMLElement {
  const span = document.createElement("span");
  span.className = "chat-inline-file";
  const icon = document.createElement("span");
  icon.className = "chat-inline-link__icon chat-inline-link__icon--file";
  icon.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.className = "chat-inline-file__name";
  name.textContent = file.name;
  span.append(icon, name);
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

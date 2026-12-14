import { Extension } from "@tiptap/core";
import { DOMParser as PmDOMParser, type Node as PmNode, type Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { diffKeys } from "@/lib/versions/restore-myers";
import { wordTokens } from "@/version-history/version-diff";

/**
 * Marks a read-only document against an older text (spec § UI behaviour, Viewing a
 * version): words only in the shown (newer) document are green, words only in the
 * older one are drawn in red strikethrough where they were. Decorations only: the
 * document itself is never changed. Same chips as Docs suggestions.
 */

const BLOCK_BREAK = "\n";

type Token = { text: string; from: number; to: number };

function docTokens(doc: PmNode): Token[] {
  const tokens: Token[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let offset = pos + 1;
    node.forEach((child) => {
      if (child.isText && child.text) {
        for (const text of wordTokens(child.text)) {
          tokens.push({ text, from: offset, to: offset + text.length });
          offset += text.length;
        }
      } else {
        offset += child.nodeSize;
      }
    });
    const end = pos + node.nodeSize - 1;
    tokens.push({ text: BLOCK_BREAK, from: end, to: end });
    return false;
  });
  return tokens;
}

function parseMarkdown(markdown: string, schema: Schema, toHtml: (md: string) => string): PmNode {
  const template = document.createElement("template");
  template.innerHTML = toHtml(markdown);
  return PmDOMParser.fromSchema(schema).parse(template.content);
}

function deletedWidget(text: string): HTMLElement {
  const span = document.createElement("span");
  span.className = "version-diff-mark docs-collab-highlight--deletion";
  span.textContent = text;
  return span;
}

export function versionDiffDecorations(doc: PmNode, older: PmNode): DecorationSet {
  const a = docTokens(older);
  const b = docTokens(doc);
  const decorations: Decoration[] = [];
  for (const run of diffKeys(
    a.map((t) => t.text),
    b.map((t) => t.text),
  )) {
    if (run.op === "insert") {
      const words = b.slice(run.b, run.b + run.len).filter((t) => t.text !== BLOCK_BREAK);
      for (const token of words) {
        if (token.to > token.from && token.text.trim() !== "") {
          decorations.push(
            Decoration.inline(token.from, token.to, {
              class: "version-diff-mark docs-collab-highlight--insertion",
            }),
          );
        }
      }
    } else if (run.op === "delete") {
      const text = a
        .slice(run.a, run.a + run.len)
        .map((t) => (t.text === BLOCK_BREAK ? " " : t.text))
        .join("");
      if (text.trim() === "") continue;
      const at = b[run.b]?.from ?? Math.max(0, doc.content.size - 1);
      decorations.push(Decoration.widget(at, () => deletedWidget(text), { side: -1 }));
    }
  }
  return DecorationSet.create(doc, decorations);
}

const key = new PluginKey("versionDiff");

/** Diff marks against `older` (Markdown, parsed with the editor's own Markdown parser). */
export const VersionDiffDecorations = Extension.create<{ older: string | null }>({
  name: "versionDiffDecorations",
  addOptions() {
    return { older: null };
  },
  addProseMirrorPlugins() {
    const { older } = this.options;
    const editor = this.editor;
    if (older === null) return [];
    let olderDoc: PmNode | null | undefined;
    const marks = (doc: PmNode, schema: Schema): DecorationSet => {
      if (olderDoc === undefined) {
        const storage = editor.storage as unknown as {
          markdown?: { parser?: { parse: (md: string) => string } };
        };
        const parser = storage.markdown?.parser;
        try {
          olderDoc = parser ? parseMarkdown(older, schema, (md) => parser.parse(md)) : null;
        } catch {
          olderDoc = null;
        }
      }
      return olderDoc ? versionDiffDecorations(doc, olderDoc) : DecorationSet.empty;
    };
    return [
      new Plugin({
        key,
        state: {
          init: (_config, state) => marks(state.doc, state.schema),
          // Read-only: the document only changes when its content is set, so mark it anew.
          apply: (tr, set, _old, state) => (tr.docChanged ? marks(state.doc, state.schema) : set),
        },
        props: {
          decorations(state) {
            return key.getState(state) as DecorationSet;
          },
        },
      }),
    ];
  },
});

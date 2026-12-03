import * as Y from "yjs";
import type { ShapeSim } from "@/lib/versions/restore-fuzz";
import { chance, int, pick, weighted, type Rng } from "@/lib/versions/restore-fuzz-rng";
import { canonicalXml } from "@/lib/versions/restore-xml";
import { VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { applyContentSeedToYDoc, readContentFromYDoc } from "./docs-collab-editor-surface";
import { restoreDocumentToText } from "./docs-collab-identity-restore";

/**
 * Docs and plain-text shapes of the restore fuzz (test support, ported from the restore
 * spike). Peers' edits are written as the Yjs operations y-prosemirror produces (a
 * split/join/retype re-inserts the moved text as new items); every word is a unique token.
 */
const ROOT = "default";
const idOf = (t: { _item: Y.Item | null }) => {
  const item = t._item;
  return item ? `${item.id.client}:${item.id.clock}` : "root";
};

type Block = {
  el: Y.XmlElement;
  text: Y.XmlText | null;
  topIndex: number;
  parent: Y.XmlElement | Y.XmlFragment;
  index: number;
};

/** Textblocks in document order (top-level paragraphs/headings and list-item paragraphs). */
function textblocks(frag: Y.XmlFragment): Block[] {
  const out: Block[] = [];
  const visit = (parent: Y.XmlElement | Y.XmlFragment, topIndex: number | null) => {
    parent.toArray().forEach((child, index) => {
      if (!(child instanceof Y.XmlElement)) return;
      const top = topIndex ?? index;
      if (child.nodeName === "paragraph" || child.nodeName === "heading") {
        const first = child.get(0);
        out.push({
          el: child,
          text: first instanceof Y.XmlText ? first : null,
          topIndex: top,
          parent,
          index,
        });
      } else visit(child, top);
    });
  };
  visit(frag, null);
  return out;
}

type Word = { start: number; end: number; attrs: Record<string, unknown> };

function wordsOf(t: Y.XmlText): Word[] {
  const out: Word[] = [];
  let pos = 0;
  for (const op of t.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
    const s = op.insert;
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)))
      out.push({
        start: pos + m.index,
        end: pos + m.index + m[0].length,
        attrs: op.attributes ?? {},
      });
    pos += s.length;
  }
  return out;
}

function newParagraph(
  name: string,
  delta: { insert: string; attributes?: Record<string, unknown> }[],
  attrs: Record<string, unknown> = {},
): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  const t = new Y.XmlText();
  t.applyDelta(delta);
  el.insert(0, [t]);
  return el;
}

function sliceDelta(
  t: Y.XmlText,
  from: number,
): { insert: string; attributes?: Record<string, unknown> }[] {
  const out: { insert: string; attributes?: Record<string, unknown> }[] = [];
  let pos = 0;
  for (const op of t.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
    const end = pos + op.insert.length;
    if (end > from) {
      const piece = op.insert.slice(Math.max(0, from - pos));
      out.push(op.attributes ? { insert: piece, attributes: op.attributes } : { insert: piece });
    }
    pos = end;
  }
  return out;
}

function docsEdit(rich: boolean) {
  return (doc: Y.Doc, rng: Rng, tok: () => string): void => {
    const frag = doc.getXmlFragment(ROOT);
    const blocks = textblocks(frag).filter((b) => b.text && b.text.length > 0);
    const action = weighted(rng, [
      [30, "type"],
      [12, "deleteWord"],
      [8, "replaceWord"],
      [rich ? 8 : 0, "bold"],
      [8, "newBlock"],
      [4, "deleteBlock"],
      [4, "split"],
      [4, "join"],
      [rich ? 2 : 0, "retype"],
      [rich ? 3 : 0, "listItem"],
    ] as const);
    doc.transact(() => {
      if (blocks.length === 0 && action !== "newBlock") {
        frag.insert(frag.length, [newParagraph("paragraph", [{ insert: tok() }])]);
        return;
      }
      const b = pick(rng, blocks);
      const t = b.text as Y.XmlText;
      const ws = wordsOf(t);
      switch (action) {
        case "type": {
          const k = int(rng, -1, ws.length - 1);
          const attrs = rich && chance(rng, 0.15) ? { bold: {} } : {};
          if (k < 0) {
            t.insert(0, " ", {});
            t.insert(0, tok(), attrs);
          } else {
            const at = (ws[k] as Word).end;
            t.insert(at, tok(), attrs);
            t.insert(at, " ", {});
          }
          return;
        }
        case "deleteWord":
        case "replaceWord": {
          if (ws.length < 2 && action === "deleteWord") return;
          const k = int(rng, 0, ws.length - 1);
          const w = ws[k] as Word;
          if (action === "replaceWord") {
            t.delete(w.start, w.end - w.start);
            t.insert(w.start, tok(), { ...w.attrs });
            return;
          }
          if (k > 0) t.delete((ws[k - 1] as Word).end, w.end - (ws[k - 1] as Word).end);
          else t.delete(w.start, (ws[1] as Word).start - w.start);
          return;
        }
        case "bold": {
          const w = pick(rng, ws);
          t.format(w.start, w.end - w.start, { bold: "bold" in w.attrs ? null : {} });
          return;
        }
        case "newBlock": {
          const n = int(rng, 1, 4);
          const delta = [{ insert: Array.from({ length: n }, () => tok()).join(" ") }];
          frag.insert(int(rng, 0, frag.length), [newParagraph("paragraph", delta)]);
          return;
        }
        case "deleteBlock": {
          if (b.parent instanceof Y.XmlElement && b.parent.nodeName === "listItem") {
            const list = b.parent.parent as Y.XmlElement;
            if (list.length > 1) {
              list.delete(list.toArray().indexOf(b.parent), 1);
              return;
            }
          }
          if (frag.length > 1) frag.delete(b.topIndex, 1);
          return;
        }
        case "split": {
          if (b.parent !== frag || ws.length < 2) return;
          const k = int(rng, 1, ws.length - 1);
          const start = (ws[k] as Word).start;
          const prevEnd = (ws[k - 1] as Word).end;
          const tail = sliceDelta(t, start);
          t.delete(prevEnd, t.length - prevEnd);
          frag.insert(b.index + 1, [
            newParagraph(b.el.nodeName, tail, b.el.nodeName === "heading" ? { level: 2 } : {}),
          ]);
          if (b.el.nodeName === "heading") {
            // y-prosemirror: the split-off part of a heading is a paragraph; keep it simple.
          }
          return;
        }
        case "join": {
          const next = frag.get(b.index + 1);
          if (b.parent !== frag || !(next instanceof Y.XmlElement) || next.nodeName !== "paragraph")
            return;
          const nt = next.get(0);
          if (!(nt instanceof Y.XmlText) || nt.length === 0) return;
          const tail = nt.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
          let at = t.length;
          t.insert(at, " ", {});
          at += 1;
          for (const op of tail) {
            t.insert(at, op.insert, { ...(op.attributes ?? {}) });
            at += op.insert.length;
          }
          frag.delete(b.index + 1, 1);
          return;
        }
        case "retype": {
          // Paragraph ↔ heading: y-prosemirror replaces the element (new items, same text).
          if (b.parent !== frag) return;
          const delta = t.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
          const heading = b.el.nodeName === "paragraph";
          frag.delete(b.index, 1);
          frag.insert(b.index, [
            newParagraph(heading ? "heading" : "paragraph", delta, heading ? { level: 2 } : {}),
          ]);
          return;
        }
        case "listItem": {
          const lists = frag
            .toArray()
            .filter(
              (c): c is Y.XmlElement => c instanceof Y.XmlElement && c.nodeName === "bulletList",
            );
          if (!lists.length) return;
          const list = pick(rng, lists);
          const item = new Y.XmlElement("listItem");
          item.insert(0, [newParagraph("paragraph", [{ insert: tok() }])]);
          list.insert(int(rng, 0, list.length), [item]);
          return;
        }
      }
    }, "local");
  };
}

/** Each token's first character's Yjs item id, over every text node of the document. */
function tokenItems(doc: Y.Doc): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (node: Y.XmlFragment | Y.XmlElement | Y.XmlText) => {
    if (node instanceof Y.XmlText) {
      let text = "";
      const ids: string[] = [];
      for (let item = node._start; item; item = item.right) {
        if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
        const str = item.content.str;
        for (let i = 0; i < str.length; i += 1) ids.push(`${item.id.client}:${item.id.clock + i}`);
        text += str;
      }
      for (const m of text.matchAll(/[a-ds]x[0-9]+/g)) out.set(m[0], ids[m.index] as string);
      return;
    }
    for (const child of node.toArray()) visit(child as Y.XmlElement | Y.XmlText);
  };
  visit(doc.getXmlFragment(ROOT));
  return out;
}

const wordsIn = (content: string): string[] => content.match(/[a-ds]x[0-9]+/g) ?? [];

function docsShape(format: TextEditorContentFormat): ShapeSim {
  const rich = format === "markdown";
  return {
    name: rich ? "docs" : "text",
    initial(rng, tok) {
      const para = () => Array.from({ length: int(rng, 3, 6) }, () => tok()).join(" ");
      const parts: string[] = [];
      if (rich) parts.push(`# ${tok()} ${tok()}`);
      for (let i = int(rng, 4, 8); i > 0; i -= 1) parts.push(para());
      if (rich)
        parts.splice(2, 0, Array.from({ length: 3 }, () => `- ${tok()} ${tok()}`).join("\n"));
      const doc = new Y.Doc();
      applyContentSeedToYDoc(doc, parts.join(rich ? "\n\n" : "\n"), format);
      const u = Y.encodeStateAsUpdate(doc);
      doc.destroy();
      return u;
    },
    edit: docsEdit(rich),
    units(doc) {
      return (doc.getXmlFragment(ROOT).toArray() as (Y.XmlElement | Y.XmlText)[]).map((c) => ({
        id: idOf(c),
        content: canonicalXml(c),
      }));
    },
    tokensOf: wordsIn,
    tokenItems,
    read: (doc) => readContentFromYDoc(doc, format),
    seed: (doc, text) => applyContentSeedToYDoc(doc, text, format),
    restore: (doc, text) =>
      restoreDocumentToText(doc, text, { format, origin: VERSION_RESTORE_ORIGIN }),
  };
}

export const docsSim = docsShape("markdown");
export const textSim = docsShape("text");

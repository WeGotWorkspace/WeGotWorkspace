import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { applyContentSeedToYDoc } from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import { replaceDocumentWithExternalText } from "@/text-editor-core/docs-collab/docs-collab-external-write";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import {
  setTextEditorContent,
  type TextEditorContentFormat,
} from "@/text-editor-core/src/text-editor-content";
import { diffKeys } from "./myers";

/**
 * Spike #2399 slice 2: three ways to turn the live Docs Y.Doc into an old text version.
 *
 * (a) `restoreByRebuild`   — today's outside-write path (#1349): delete the CRDT, seed from text.
 * (b) `restoreByIdentity`  — this spike: one transaction that diffs the Yjs XML tree against the
 *                            old version's tree and applies minimal edits; unchanged blocks and
 *                            words keep their Yjs items.
 * (c) `restoreByReconcile` — the simplest thing: `setContent(old)` in the live editor, i.e.
 *                            y-tiptap's own `updateYFragment` reconcile (prefix/suffix + in-place).
 */
export const RESTORE_ORIGIN = "version-restore";
const ROOT = "default";

// --- (a) rebuild ----------------------------------------------------------------------------

export function restoreByRebuild(
  ydoc: Y.Doc,
  text: string,
  format: TextEditorContentFormat,
  serverState: Uint8Array,
): void {
  replaceDocumentWithExternalText(ydoc, text, null, format, serverState);
}

// --- (b) identity tree diff ------------------------------------------------------------------

type Node = Y.XmlElement | Y.XmlText;

/** Deep, order-stable content key of a node (element name, attributes, children, text delta). */
export function canonical(node: Y.XmlElement | Y.XmlText | Y.XmlFragment): string {
  if (node instanceof Y.XmlText) {
    // Adjacent runs with equal attributes are one run (a no-op format marker can split them).
    const ops: { insert: unknown; attributes?: Record<string, unknown> }[] = [];
    for (const op of node.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      const last = ops.at(-1);
      if (
        last &&
        typeof last.insert === "string" &&
        typeof op.insert === "string" &&
        JSON.stringify(last.attributes ?? {}) === JSON.stringify(op.attributes ?? {})
      )
        last.insert += op.insert;
      else ops.push({ ...op });
    }
    return JSON.stringify(ops);
  }
  const attrs = node instanceof Y.XmlElement ? node.getAttributes() : {};
  const keys = Object.keys(attrs).sort();
  const head =
    node instanceof Y.XmlElement
      ? `<${node.nodeName}${keys.map((k) => ` ${k}=${JSON.stringify(attrs[k])}`).join("")}>`
      : "<#>";
  return (
    head +
    node
      .toArray()
      .map((c) => canonical(c as Node))
      .join("") +
    "</>"
  );
}

function words(node: Node): string[] {
  if (node instanceof Y.XmlText)
    return node.toString().length ? textOf(node).split(/\s+/).filter(Boolean) : [];
  return node.toArray().flatMap((c) => words(c as Node));
}
const textOf = (t: Y.XmlText): string =>
  t
    .toDelta()
    .map((op: { insert: unknown }) => (typeof op.insert === "string" ? op.insert : ""))
    .join("");

function similarity(a: Node, b: Node): number {
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (wa.size === 0 && wb.size === 0) return 1;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common += 1;
  return common / (wa.size + wb.size - common);
}

const idOfNode = (n: Node): string | undefined =>
  n._item ? `${n._item.id.client}:${n._item.id.clock}` : undefined;

const compatible = (a: Node, b: Node): boolean =>
  (a instanceof Y.XmlText && b instanceof Y.XmlText) ||
  (a instanceof Y.XmlElement && b instanceof Y.XmlElement && a.nodeName === b.nodeName);

export type IdentityStats = {
  keptBlocks: number;
  editedBlocks: number;
  insertedBlocks: number;
  deletedBlocks: number;
};

export function restoreByIdentity(
  ydoc: Y.Doc,
  text: string,
  format: TextEditorContentFormat,
  { pairThreshold = 0.3, blockIds }: { pairThreshold?: number; blockIds?: string[] } = {},
): IdentityStats {
  const target = new Y.Doc();
  applyContentSeedToYDoc(target, text, format);
  const stats: IdentityStats = {
    keptBlocks: 0,
    editedBlocks: 0,
    insertedBlocks: 0,
    deletedBlocks: 0,
  };
  ydoc.transact(() => {
    const tgtTop = target.getXmlFragment(ROOT).toArray();
    // Optional: the Yjs ids the version's top-level blocks had (if a version stored them).
    const hint = new Map<Node, string>();
    if (blockIds && blockIds.length === tgtTop.length)
      tgtTop.forEach((n, i) => hint.set(n as Node, blockIds[i] as string));
    syncChildren(
      ydoc.getXmlFragment(ROOT),
      target.getXmlFragment(ROOT),
      pairThreshold,
      stats,
      0,
      hint,
    );
  }, RESTORE_ORIGIN);
  target.destroy();
  return stats;
}

function syncAttributes(cur: Y.XmlElement, tgt: Y.XmlElement): void {
  const want = tgt.getAttributes();
  const have = cur.getAttributes();
  for (const key of Object.keys(have)) if (!(key in want)) cur.removeAttribute(key);
  for (const [key, value] of Object.entries(want))
    if (JSON.stringify(have[key]) !== JSON.stringify(value)) cur.setAttribute(key, value as string);
}

function syncChildren(
  cur: Y.XmlFragment | Y.XmlElement,
  tgt: Y.XmlFragment | Y.XmlElement,
  threshold: number,
  stats: IdentityStats,
  depth: number,
  hint: Map<Node, string> = new Map(),
): void {
  const curKids = cur.toArray() as Node[];
  const tgtKids = tgt.toArray() as Node[];
  const runs = diffKeys(curKids.map(canonical), tgtKids.map(canonical));
  let idx = 0; // live index into cur
  let i = 0;
  while (i < runs.length) {
    const run = runs[i] as (typeof runs)[number];
    if (run.op === "equal") {
      idx += run.len;
      if (depth === 0) stats.keptBlocks += run.len;
      i += 1;
      continue;
    }
    // A gap: consecutive delete/insert runs.
    const dels: Node[] = [];
    const ins: Node[] = [];
    while (i < runs.length && (runs[i] as (typeof runs)[number]).op !== "equal") {
      const r = runs[i] as (typeof runs)[number];
      if (r.op === "delete") dels.push(...curKids.slice(r.a, r.a + r.len));
      else ins.push(...tgtKids.slice(r.b, r.b + r.len));
      i += 1;
    }
    // Pair inside the gap by an order-preserving alignment that maximises total similarity (word
    // Jaccard); every compatible pair scores a little, so blocks are edited in place rather than
    // replaced whenever possible (`threshold` > 0 only pairs blocks that share enough words).
    const pairOf = alignGap(dels, ins, threshold, hint);
    let d = 0;
    ins.forEach((t, ti) => {
      const p = pairOf[ti] as number;
      if (p < 0) {
        cur.insert(idx, [t.clone() as Node]);
        idx += 1;
        if (depth === 0) stats.insertedBlocks += 1;
        return;
      }
      if (p > d) {
        cur.delete(idx, p - d);
        if (depth === 0) stats.deletedBlocks += p - d;
      }
      const c = dels[p] as Node;
      if (c instanceof Y.XmlText) syncText(c, t as Y.XmlText);
      else {
        syncAttributes(c, t as Y.XmlElement);
        syncChildren(c, t as Y.XmlElement, threshold, stats, depth + 1);
      }
      if (depth === 0) stats.editedBlocks += 1;
      idx += 1;
      d = p + 1;
    });
    if (d < dels.length) {
      cur.delete(idx, dels.length - d);
      if (depth === 0) stats.deletedBlocks += dels.length - d;
    }
  }
}

/** For each inserted node, the index of the deleted node it updates (or -1); monotonic. */
function alignGap(dels: Node[], ins: Node[], threshold: number, hint: Map<Node, string>): number[] {
  const n = dels.length;
  const m = ins.length;
  const score = (i: number, j: number): number => {
    const c = dels[i] as Node;
    const t = ins[j] as Node;
    if (!compatible(c, t)) return -1;
    const sameId = hint.get(t) !== undefined && hint.get(t) === idOfNode(c);
    if (sameId) return 2;
    const sim = c instanceof Y.XmlText ? 1 : similarity(c, t);
    return sim >= threshold ? sim + 0.01 : -1;
  };
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1) {
      const sc = score(i, j);
      best[i]![j] = Math.max(
        best[i + 1]![j]!,
        best[i]![j + 1]!,
        sc < 0 ? -Infinity : sc + best[i + 1]![j + 1]!,
      );
    }
  const out = new Array<number>(m).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const sc = score(i, j);
    if (sc >= 0 && best[i]![j] === sc + best[i + 1]![j + 1]!) {
      out[j] = i;
      i += 1;
      j += 1;
    } else if (best[i]![j] === best[i + 1]![j]) i += 1;
    else j += 1;
  }
  return out;
}

type Tok = { text: string; attrs: Record<string, unknown> };

function tokens(t: Y.XmlText): Tok[] {
  const out: Tok[] = [];
  for (const op of t.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    if (typeof op.insert !== "string") continue;
    for (const piece of op.insert.split(/(\s+)/))
      if (piece) out.push({ text: piece, attrs: op.attributes ?? {} });
  }
  return out;
}

/** Word-level diff of one text node: unchanged words keep their items; a changed mark is a format. */
function syncText(cur: Y.XmlText, tgt: Y.XmlText): void {
  const a = tokens(cur);
  const b = tokens(tgt);
  const runs = diffKeys(
    a.map((t) => t.text),
    b.map((t) => t.text),
  );
  let pos = 0;
  for (const r of runs) {
    if (r.op === "equal") {
      for (let k = 0; k < r.len; k += 1) {
        const x = a[r.a + k] as Tok;
        const y = b[r.b + k] as Tok;
        if (JSON.stringify(x.attrs) !== JSON.stringify(y.attrs)) {
          const change: Record<string, unknown> = { ...y.attrs };
          for (const key of Object.keys(x.attrs)) if (!(key in y.attrs)) change[key] = null;
          cur.format(pos, x.text.length, change);
        }
        pos += x.text.length;
      }
    } else if (r.op === "delete") {
      const len = a.slice(r.a, r.a + r.len).reduce((s, t) => s + t.text.length, 0);
      cur.delete(pos, len);
    } else {
      for (const t of b.slice(r.b, r.b + r.len)) {
        cur.insert(pos, t.text, { ...t.attrs });
        pos += t.text.length;
      }
    }
  }
}

// --- (c) y-tiptap reconcile (setContent in the live editor) ---------------------------------

const parsers = new Map<TextEditorContentFormat, Editor>();

/** A headless editor with the live editor's schema, used only to parse text into a PM doc. */
function parser(format: TextEditorContentFormat): Editor {
  let editor = parsers.get(format);
  if (!editor) {
    editor = new Editor({
      extensions: [
        StarterKit.configure({ undoRedo: false, link: false, underline: false }),
        ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
      ],
    });
    parsers.set(format, editor);
  }
  return editor;
}

export function restoreByReconcile(
  ydoc: Y.Doc,
  text: string,
  format: TextEditorContentFormat,
): void {
  const editor = parser(format);
  setTextEditorContent(editor, text, format);
  const pm = editor.state.doc;
  ydoc.transact(() => {
    updateYFragment(ydoc, ydoc.getXmlFragment(ROOT), pm, {
      mapping: new Map(),
      isOMark: new Map(),
    });
  }, RESTORE_ORIGIN);
}

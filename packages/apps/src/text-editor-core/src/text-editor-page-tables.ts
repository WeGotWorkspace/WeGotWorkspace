import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * Where tables are and which top-level blocks an edit touched: shared by the page engine and
 * the table plugins (`page-columns`, `page-rows`), so a key in a long book looks only at the
 * blocks it changed, not at every table in the document.
 */

export type DocumentTable = { pos: number; node: ProseMirrorNode };

/** Tables inside one top-level block, at positions relative to the block's start. */
const tablesByBlock = new WeakMap<ProseMirrorNode, readonly DocumentTable[]>();

function blockTables(block: ProseMirrorNode): readonly DocumentTable[] {
  const cached = tablesByBlock.get(block);
  if (cached) return cached;
  let tables: DocumentTable[] = [];
  if (block.type.name === "table") tables = [{ pos: 0, node: block }];
  else if (!block.isTextblock && !block.isLeaf) {
    block.descendants((node, pos) => {
      if (node.type.name !== "table") return !node.isTextblock;
      tables.push({ pos: pos + 1, node });
      return false;
    });
  }
  tablesByBlock.set(block, tables);
  return tables;
}

/**
 * Tables in top-level blocks `[from, to)`, with their document positions: top-level ones and
 * those in lists or quotes, whose rows are boxes of their own too. Tables nested in a table
 * cell are not listed: they get no column widths. Unchanged blocks answer from a cache.
 */
export function tablesInBlocks(doc: ProseMirrorNode, from: number, to: number): DocumentTable[] {
  const tables: DocumentTable[] = [];
  let offset = 0;
  const end = Math.min(to, doc.childCount);
  for (let index = 0; index < end; index += 1) {
    const block = doc.child(index);
    if (index >= from) {
      for (const table of blockTables(block)) {
        tables.push({ pos: offset + table.pos, node: table.node });
      }
    }
    offset += block.nodeSize;
  }
  return tables;
}

/** Every table the page view lays out (see `tablesInBlocks`). */
export function documentTables(doc: ProseMirrorNode): DocumentTable[] {
  return tablesInBlocks(doc, 0, doc.childCount);
}

/** Index of the first top-level block at or after `pos` that the content before it does not touch. */
function blockEndIndex(doc: ProseMirrorNode, pos: number): number {
  const $pos = doc.resolve(pos);
  return $pos.depth === 0 ? $pos.index(0) : $pos.index(0) + 1;
}

/** Top-level blocks `[from, to)` of the new doc that replace `[from, oldTo)` of the old one. */
export function changedBlocks(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): { from: number; oldTo: number; to: number } | null {
  const start = before.content.findDiffStart(after.content);
  if (start == null) return null;
  const end = before.content.findDiffEnd(after.content) ?? { a: start, b: start };
  // `index(0)` of a position is the top-level block it is in, or the one that starts there.
  const from = before.resolve(start).index(0);
  // Blocks after both ends are unchanged; the counts on each side must agree.
  const tail = Math.min(
    before.childCount - blockEndIndex(before, Math.max(start, end.a)),
    after.childCount - blockEndIndex(after, Math.max(start, end.b)),
    before.childCount - from,
    after.childCount - from,
  );
  return { from, oldTo: before.childCount - tail, to: after.childCount - tail };
}

/** Document range `[start, end)` covered by top-level blocks `[from, to)`. */
export function blockRange(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): { start: number; end: number } {
  let start = 0;
  for (let index = 0; index < from; index += 1) start += doc.child(index).nodeSize;
  let end = start;
  for (let index = from; index < Math.min(to, doc.childCount); index += 1) {
    end += doc.child(index).nodeSize;
  }
  return { start, end };
}

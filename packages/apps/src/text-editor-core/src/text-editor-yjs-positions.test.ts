// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import {
  absolutePositionToRelativePosition,
  initProseMirrorDoc,
  prosemirrorToYDoc,
  relativePositionToAbsolutePosition,
  updateYFragment,
} from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createTextEditorExtensions } from "./text-editor-extensions";

/**
 * The patch on @tiptap/y-tiptap (patches/, #3308) finds the top-level block of a position from
 * the last synced document instead of walking every block before it. It must give exactly the
 * positions the walk gives.
 */

const schema = getSchema(createTextEditorExtensions({ format: "markdown" }));
const paragraph = (text: string) =>
  schema.nodes.paragraph.create(null, text ? schema.text(text) : null);

function book(blocks: number): PmNode {
  const children: PmNode[] = [];
  for (let i = 0; i < blocks; i++) {
    if (i % 17 === 5) {
      children.push(
        schema.nodes.bulletList.create(null, [
          schema.nodes.listItem.create(null, [paragraph(`item ${i}`)]),
          schema.nodes.listItem.create(null, [paragraph(`item ${i}b`)]),
        ]),
      );
    } else if (i % 23 === 7) {
      children.push(
        schema.nodes.table.create(null, [
          schema.nodes.tableRow.create(null, [
            schema.nodes.tableCell.create(null, paragraph(`cell ${i}`)),
          ]),
        ]),
      );
    } else if (i % 11 === 3) children.push(paragraph(""));
    else children.push(paragraph(`Paragraph ${i} with some text.`));
  }
  return schema.nodes.doc.create(null, children);
}

type Mapping = Map<unknown, unknown>;

/** The same positions with the patch's shortcut (root synced) and without (root unknown). */
function expectSamePositions(
  fragment: Y.XmlFragment,
  mapping: Mapping,
  doc: PmNode,
  order: number[],
) {
  const walk: Mapping = new Map(mapping);
  walk.delete(fragment);
  expect(mapping.get(fragment)).toBe(doc);
  for (const pos of order) {
    const fast = absolutePositionToRelativePosition(pos, fragment, mapping as never);
    const slow = absolutePositionToRelativePosition(pos, fragment, walk as never);
    expect(Y.relativePositionToJSON(fast), `pos ${pos}`).toEqual(Y.relativePositionToJSON(slow));
  }
}

describe("y-tiptap positions patch", () => {
  it("gives the walk's positions for every position, in any order", () => {
    const start = book(120);
    const ydoc = prosemirrorToYDoc(start);
    const fragment = ydoc.getXmlFragment("prosemirror");
    const { doc, meta } = initProseMirrorDoc(fragment, schema);
    meta.mapping.set(fragment, doc);
    const all = Array.from({ length: doc.content.size + 1 }, (_, pos) => pos);
    expectSamePositions(fragment, meta.mapping as Mapping, doc, all);
    expectSamePositions(fragment, meta.mapping as Mapping, doc, [...all].reverse());
    const jumps = all.map((_, i) => all[(i * 7919) % all.length]!);
    expectSamePositions(fragment, meta.mapping as Mapping, doc, jumps);

    // Round trip: each position comes back.
    for (const pos of jumps) {
      const rel = absolutePositionToRelativePosition(pos, fragment, meta.mapping);
      expect(relativePositionToAbsolutePosition(ydoc, fragment, rel, meta.mapping)).toBe(pos);
    }
  });

  it("stays right after local edits that add, remove and change blocks", () => {
    const ydoc = prosemirrorToYDoc(book(80));
    const fragment = ydoc.getXmlFragment("prosemirror");
    const init = initProseMirrorDoc(fragment, schema);
    const { meta } = init;
    let doc = init.doc;
    const sync = (next: PmNode) => {
      ydoc.transact(() => updateYFragment(ydoc, fragment, next, meta));
      doc = next;
    };
    sync(doc);
    const positions = () => Array.from({ length: doc.content.size + 1 }, (_, pos) => pos);
    // Warm the shortcut's memory near the end, then edit before it.
    expectSamePositions(fragment, meta.mapping as Mapping, doc, positions().slice(-40));

    const edits: ((d: PmNode) => PmNode)[] = [
      (d) => d.replace(3, 3, d.slice(40, 90)), // text and blocks pasted near the start
      (d) => d.copy(d.content.addToStart(paragraph("new first block"))),
      (d) => d.copy(d.content.cut(d.child(0).nodeSize + d.child(1).nodeSize)), // two blocks gone
      (d) => d.replace(d.content.size - 10, d.content.size - 3, d.slice(0, 0)), // text removed
    ];
    for (const edit of edits) {
      sync(edit(doc));
      expectSamePositions(fragment, meta.mapping as Mapping, doc, positions().reverse());
    }
  });
});

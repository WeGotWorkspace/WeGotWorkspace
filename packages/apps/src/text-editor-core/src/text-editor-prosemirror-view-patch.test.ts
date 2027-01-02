// @vitest-environment jsdom
import { Node as PmNode, Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { describe, expect, it } from "vitest";

// `patches/prosemirror-view@1.44.1.patch`: `forChild` skips its loop over a set's own
// decorations when none of them is inline (only inline ones reach into a child), and a view
// that matched an equal node keeps the new node object.
const schema = new Schema({
  nodes: { doc: { content: "para+" }, para: { content: "text*", toDOM: () => ["p", 0] }, text: {} },
});
const doc = schema.node("doc", null, [
  schema.node("para", null, [schema.text("one")]),
  schema.node("para", null, [schema.text("two")]),
]);

describe("prosemirror-view forChild patch", () => {
  it("still hands a child the inline decorations that reach into it", () => {
    const set = DecorationSet.create(doc, [
      Decoration.node(0, 5, { class: "a" }),
      Decoration.inline(2, 9, { class: "b" }),
    ]);
    const second = set.forChild(5, doc.child(1)) as DecorationSet;
    expect(second.find().map((deco) => [deco.from, deco.to])).toEqual([[0, 3]]);
  });

  it("skips the loop for a set without inline decorations", () => {
    const set = DecorationSet.create(doc, [
      Decoration.node(0, 5, { class: "a" }),
      Decoration.node(5, 10, { class: "a" }),
    ]);
    expect(set.forChild(5, doc.child(1))).toBe(DecorationSet.empty);
    // The patch is in: the set remembers it holds no inline decorations.
    expect((set as unknown as { hasInline?: boolean }).hasInline).toBe(false);
  });

  it("a view that matched an equal node keeps the new node object", () => {
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc }),
    });
    try {
      // The same document again, as new objects (as a collaboration re-render makes).
      const copy = PmNode.fromJSON(schema, doc.toJSON());
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, copy.content));
      const { doc: current } = view.state;
      expect(current.child(0)).not.toBe(doc.child(0));
      const views = (view as unknown as { docView: { children: { node: PmNode }[] } }).docView
        .children;
      expect(views.map((desc) => desc.node)).toEqual([current.child(0), current.child(1)]);
      views.forEach((desc, i) => expect(desc.node).toBe(current.child(i)));
    } finally {
      view.destroy();
    }
  });

  it("keeps the new node of an equal block while another block changed", () => {
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc }),
    });
    try {
      const changed = schema.node("doc", null, [
        schema.node("para", null, [schema.text("ONE")]),
        PmNode.fromJSON(schema, doc.child(1).toJSON()),
      ]);
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, changed.content));
      const { doc: current } = view.state;
      const views = (view as unknown as { docView: { children: { node: PmNode }[] } }).docView
        .children;
      expect(current.child(1)).not.toBe(doc.child(1));
      expect(views[1]!.node).toBe(current.child(1));
    } finally {
      view.destroy();
    }
  });
});

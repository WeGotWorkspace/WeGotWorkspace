// @vitest-environment jsdom
import { Editor, getSchema } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { createPageColumnsPlugin } from "./text-editor-page-columns";
import { documentTables, tablesInBlocks } from "./text-editor-page-tables";

const schema = getSchema(createTextEditorExtensions({ format: "markdown" }));
const paragraph = (text: string) => schema.nodes.paragraph.create(null, schema.text(text));
const table = (text: string) =>
  schema.nodes.table.create(null, [
    schema.nodes.tableRow.create(null, [schema.nodes.tableCell.create(null, paragraph(text))]),
  ]);

describe("tablesInBlocks", () => {
  const doc = schema.nodes.doc.create(null, [
    paragraph("intro"),
    table("a"),
    schema.nodes.bulletList.create(null, [
      schema.nodes.listItem.create(null, [paragraph("item"), table("b")]),
    ]),
    table("c"),
  ]);

  it("lists the tables of the given top-level blocks at document positions", () => {
    const all = documentTables(doc);
    expect(all.map(({ pos }) => doc.nodeAt(pos)?.type.name)).toEqual(["table", "table", "table"]);
    expect(all.map(({ node }) => node.textContent)).toEqual(["a", "b", "c"]);
    expect(tablesInBlocks(doc, 2, 3)).toEqual([all[1]]);
    expect(tablesInBlocks(doc, 0, 1)).toEqual([]);
  });

  it("answers an unchanged block from its cache after an edit elsewhere", () => {
    const before = documentTables(doc);
    const edited = doc.replace(1, 6, doc.slice(1, 3));
    const after = documentTables(edited);
    expect(after.map(({ node }) => node)).toEqual(before.map(({ node }) => node));
    expect(after[0].pos).toBe(before[0].pos - 3);
  });
});

describe("page columns", () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("a key outside a table looks up no table", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 0),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    const frame = async () => {
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    editor = new Editor({
      element: host,
      extensions: createTextEditorExtensions({ format: "html" }),
      content: "<p>Intro</p><table><tbody><tr><td><p>a</p></td></tr></tbody></table><p>End</p>",
    });
    editor.view.dom.classList.add("rm-with-pagination");
    editor.registerPlugin(createPageColumnsPlugin({ isEnabled: () => true }));
    await frame();
    const nodeDOM = vi.spyOn(editor.view, "nodeDOM");
    editor.view.dispatch(editor.view.state.tr.insertText("x", 2));
    await frame();
    expect(nodeDOM).not.toHaveBeenCalled();

    // A key in the table looks that table up again.
    const inTable = editor.view.state.doc.child(0).nodeSize + 4;
    editor.view.dispatch(editor.view.state.tr.insertText("y", inTable));
    await frame();
    expect(nodeDOM).toHaveBeenCalled();
  });
});

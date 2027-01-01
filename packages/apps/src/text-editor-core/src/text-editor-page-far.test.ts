// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { createPageNearPlugin, PageFarBlocks, pageNearKey } from "./text-editor-page-far";

const schema = getSchema(createTextEditorExtensions({ format: "markdown" }));
const paragraph = (text: string) => schema.nodes.paragraph.create(null, schema.text(text));

function state(pages = true) {
  const created = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, [paragraph("one"), paragraph("two"), paragraph("three")]),
    plugins: [createPageNearPlugin()],
  });
  // PageFarBlocks marks this once the editor has a page flow.
  pageNearKey.getState(created)!.pages = pages;
  return created;
}

/** Top-level indexes that carry a near decoration. */
function nearBlocks(current: EditorState): number[] {
  const set = pageNearKey.getState(current)!.set;
  return set
    .find()
    .map((deco) => current.doc.resolve(deco.from).index(0))
    .sort((a, b) => a - b);
}

afterEach(() => {
  localStorage.removeItem("wgw.pageFar");
});

describe("far pages: near blocks", () => {
  it("marks every top-level block a transaction touches as near, and no other", () => {
    const start = state();
    expect(nearBlocks(start)).toEqual([]);
    // Inside "two" (positions: one 0–5, two 5–10, three 10–17).
    const next = start.apply(start.tr.insertText("!", 7));
    expect(nearBlocks(next)).toEqual([1]);
  });

  it("keeps a near block near while later edits map it", () => {
    const start = state();
    const touched = start.apply(start.tr.insertText("!", 13));
    expect(nearBlocks(touched)).toEqual([2]);
    const moved = touched.apply(touched.tr.insertText("abc", 2));
    expect(nearBlocks(moved)).toEqual([0, 2]);
  });

  it("adds nothing without pages (paper None)", () => {
    const start = state(false);
    const next = start.apply(start.tr.insertText("!", 7));
    expect(nearBlocks(next)).toEqual([]);
  });

  it("adds nothing when switched off", () => {
    localStorage.setItem("wgw.pageFar", "0");
    const start = state();
    const next = start.apply(start.tr.insertText("!", 7));
    expect(nearBlocks(next)).toEqual([]);
  });
});

describe("far pages: spacers", () => {
  function block(spacerHeights: (string | null)[]): HTMLElement {
    const root = document.createElement("div");
    for (const height of spacerHeights) {
      const p = document.createElement("p");
      p.textContent = "text";
      if (height) {
        const spacer = document.createElement("span");
        spacer.className = "text-editor-page-spacer";
        spacer.style.height = height;
        p.append(spacer);
      }
      root.append(p);
    }
    return root;
  }

  it("finds the blocks whose spacer came, went or changed height", () => {
    const blocks = [block(["10px"]), block([null]), block(["20px"]), block(["30px"])];
    const list = { get: (index: number) => blocks[index] };
    const before = PageFarBlocks.spacers(list, 0, blocks.length);

    // 0 unchanged; 1 gains one; 2 loses its spacer; 3 changes height.
    const [p1] = blocks[1]!.children;
    const gained = document.createElement("span");
    gained.className = "text-editor-page-spacer";
    gained.style.height = "5px";
    p1!.append(gained);
    blocks[2]!.querySelector(".text-editor-page-spacer")!.remove();
    (blocks[3]!.querySelector(".text-editor-page-spacer") as HTMLElement).style.height = "31px";

    const after = PageFarBlocks.spacers(list, 0, blocks.length);
    expect(PageFarBlocks.spacersChanged(before, after).sort()).toEqual([1, 2, 3]);
  });
});

// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { createPageNearPlugin, PageFarBlocks } from "./text-editor-page-far";
import type { PageBlock, PageFlow, PlacedBlock } from "./text-editor-page-flow";
import { viewBlocks } from "./text-editor-page-measure";

const schema = getSchema(createTextEditorExtensions({ format: "markdown" }));
const paragraph = (text: string) => schema.nodes.paragraph.create(null, schema.text(text));
const BLOCKS = 60;
/** Each block is 80 px with 20 px between: with a 768 px screen and 3 screens either side, the
 * first 31 blocks are near the top of the document. */
const HEIGHT = 80;
const STEP = 100;

type FakeBlock = { placed: PlacedBlock; block: PageBlock };

function fakeFlow(count: () => number) {
  const overrides = new Map<number, Partial<FakeBlock>>();
  const at = (i: number): FakeBlock => ({
    placed: { cursorBefore: i * STEP - 20, top: i * STEP, bottom: i * STEP + HEIGHT, pushes: [] },
    block: { gapBefore: 20, height: HEIGHT, atoms: [{ top: 0, bottom: HEIGHT }] },
    ...overrides.get(i),
  });
  const flow = {
    get blockCount() {
      return count();
    },
    placement: (i: number) => at(i).placed,
    block: (i: number) => at(i).block,
  } as unknown as PageFlow;
  return { flow, overrides };
}

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  localStorage.removeItem("wgw.pageVirtual");
});

function setup(doc?: ProseMirrorNode) {
  const place = document.createElement("div");
  document.body.append(place);
  const state = EditorState.create({
    schema,
    doc:
      doc ??
      schema.nodes.doc.create(
        null,
        Array.from({ length: BLOCKS }, (_, i) => paragraph(`block ${i}`)),
      ),
    plugins: [createPageNearPlugin()],
  });
  const view = new EditorView(place, { state });
  views.push(view);
  const { flow, overrides } = fakeFlow(() => view.state.doc.childCount);
  const redraw = vi.fn();
  const redrawnAll = vi.fn();
  const far = new PageFarBlocks(view, () => flow, redraw, redrawnAll);
  const blocks = () => Array.from(view.dom.children) as HTMLElement[];
  const placeholders = () =>
    blocks().filter((el) => el.classList.contains("text-editor-page-virtual"));
  return { view, far, overrides, redraw, redrawnAll, blocks, placeholders };
}

describe("far pages as placeholders", () => {
  it("draws far blocks as empty elements of their placed height, near blocks for real", () => {
    const { view, far, blocks, placeholders, redrawnAll } = setup();
    far.syncNow();
    expect(far.virtual).toBe(true);
    expect(redrawnAll).toHaveBeenCalled();
    const all = blocks();
    expect(all).toHaveLength(BLOCKS);
    expect(all[0]!.textContent).toBe("block 0");
    expect(all[30]!.textContent).toBe("block 30");
    expect(placeholders().length).toBe(BLOCKS - 31);
    const far40 = all[40]!;
    expect(far40.classList.contains("text-editor-page-virtual")).toBe(true);
    expect(far40.textContent).toBe("");
    expect(far40.style.height).toBe(`${HEIGHT}px`);
    // The document itself is untouched.
    expect(view.state.doc.child(40).textContent).toBe("block 40");
  });

  it("keeps the blocks of the selection real", () => {
    const { view, far, blocks } = setup();
    let pos = 0;
    for (let i = 0; i < 50; i++) pos += view.state.doc.child(i).nodeSize;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2)));
    far.syncNow();
    expect(blocks()[50]!.textContent).toBe("block 50");
    expect(blocks()[49]!.classList.contains("text-editor-page-virtual")).toBe(true);
  });

  it("draws a far block for real once an edit touches it", () => {
    const { view, far, blocks } = setup();
    far.syncNow();
    let pos = 0;
    for (let i = 0; i < 45; i++) pos += view.state.doc.child(i).nodeSize;
    view.dispatch(view.state.tr.insertText("edited ", pos + 1));
    expect(blocks()[45]!.classList.contains("text-editor-page-virtual")).toBe(false);
    expect(blocks()[45]!.textContent).toBe("edited block 45");
  });

  it("asks for the page ends of a block that is drawn for real again", () => {
    const { view, far, redraw } = setup();
    far.syncNow();
    redraw.mockClear();
    let pos = 0;
    for (let i = 0; i < 45; i++) pos += view.state.doc.child(i).nodeSize;
    view.dispatch(view.state.tr.insertText("x", pos + 1));
    expect(redraw).toHaveBeenCalledWith(45, 46);
  });

  it("gives a placeholder the height its placement has now", () => {
    const { view, far, overrides, blocks } = setup();
    far.syncNow();
    overrides.set(40, {
      placed: { cursorBefore: 3980, top: 4000, bottom: 4120.5, pushes: [] },
    });
    far.resizeVirtual(viewBlocks(view), 0, BLOCKS);
    expect(blocks()[40]!.style.height).toBe("120.5px");
  });

  it("keeps a block real when a push is drawn on a box in it, or it is a page break", () => {
    const { far, overrides, blocks } = setup();
    overrides.set(40, {
      placed: {
        cursorBefore: 3980,
        top: 4000,
        bottom: 4200,
        pushes: [{ atom: 0, push: 120, page: 3 }],
      },
      block: {
        gapBefore: 20,
        height: HEIGHT,
        atoms: [{ top: 0, bottom: HEIGHT }],
        anchors: [{ offset: 0, marginTop: 0 }],
      },
    });
    overrides.set(41, {
      block: { gapBefore: 20, height: HEIGHT, atoms: [], forcedBreak: true },
    });
    overrides.set(42, {
      placed: {
        cursorBefore: 4180,
        top: 4200,
        bottom: 4400,
        pushes: [{ atom: 0, push: 120, page: 3 }],
      },
    });
    far.syncNow();
    expect(blocks()[40]!.textContent).toBe("block 40");
    expect(blocks()[41]!.textContent).toBe("block 41");
    // A push on a line is only a spacer: the placeholder takes the pushed height.
    expect(blocks()[42]!.classList.contains("text-editor-page-virtual")).toBe(true);
    expect(blocks()[42]!.style.height).toBe("200px");
  });

  it("draws everything for real again before a full measure", () => {
    const { far, placeholders } = setup();
    far.syncNow();
    expect(placeholders().length).toBeGreaterThan(0);
    far.showAll();
    expect(placeholders()).toHaveLength(0);
  });

  it("is off with localStorage wgw.pageVirtual = 0 (hiding by style only)", () => {
    localStorage.setItem("wgw.pageVirtual", "0");
    const { far, placeholders } = setup();
    far.syncNow();
    far.sync();
    expect(far.virtual).toBe(false);
    expect(placeholders()).toHaveLength(0);
  });

  it("makes lists, quotes and code blocks placeholders too, but not tables", () => {
    const items = Array.from({ length: BLOCKS }, (_, i) => paragraph(`block ${i}`));
    items[40] = schema.nodes.bulletList.create(null, [
      schema.nodes.listItem.create(null, [paragraph("item")]),
    ]);
    items[41] = schema.nodes.blockquote.create(null, [paragraph("quote")]);
    items[42] = schema.nodes.codeBlock.create(null, schema.text("code"));
    items[43] = schema.nodes.table.create(null, [
      schema.nodes.tableRow.create(null, [
        schema.nodes.tableCell.create(null, [paragraph("cell")]),
      ]),
    ]);
    const { far, blocks } = setup(schema.nodes.doc.create(null, items));
    far.syncNow();
    for (const i of [40, 41, 42]) {
      expect(blocks()[i]!.classList.contains("text-editor-page-virtual"), `block ${i}`).toBe(true);
      expect(blocks()[i]!.textContent).toBe("");
    }
    expect(blocks()[43]!.textContent).toContain("cell");
  });
});

describe("far headings", () => {
  it("keep their text as the placeholder's name, and an empty one is hidden", () => {
    const items = Array.from({ length: BLOCKS }, (_, i) => paragraph(`block ${i}`));
    items[44] = schema.nodes.heading.create({ level: 2 }, schema.text("Chapter four"));
    items[45] = schema.nodes.heading.create({ level: 2 });
    const { far, blocks } = setup(schema.nodes.doc.create(null, items));
    far.syncNow();
    const [named, empty] = [blocks()[44]!, blocks()[45]!];
    expect(named.classList.contains("text-editor-page-virtual")).toBe(true);
    expect(named.textContent).toBe("");
    expect(named.getAttribute("aria-label")).toBe("Chapter four");
    expect(empty.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("viewBlocks through the view's own children", () => {
  it("finds every block's element, in order, after edits", () => {
    const { view, blocks } = setup();
    view.dispatch(view.state.tr.insertText("x", 3));
    const list = viewBlocks(view);
    const all = blocks();
    for (let i = 0; i < BLOCKS; i++) expect(list.get(i)).toBe(all[i]);
    // Backwards too (the walk starts over).
    expect(list.get(5)).toBe(all[5]);
    expect(list.indexOf(all[7]!)).toBe(7);
  });
});

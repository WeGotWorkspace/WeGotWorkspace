/** @vitest-environment jsdom */
import "@/text-editor-core/src/text-editor-page-engine-register";
import { Editor } from "@tiptap/core";
import { undoDepth } from "@tiptap/pm/history";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import {
  applyTextEditorPageEngineSetup,
  changedBlocks,
  subscribeTextEditorPageEngine,
  tablesLaidOut,
  textEditorPageEngineSnapshot,
  textEditorPageGeometry,
} from "@/text-editor-core/src/text-editor-page-engine";
import { showPageChrome } from "@/text-editor-core/src/text-editor-page-engine-render";
import { pageColumnsKey } from "@/text-editor-core/src/text-editor-page-columns";

const A4 = { format: "a4", orientation: "portrait", layout: "pages" } as const;
const LINE = 10;
const CHARS_PER_LINE = 20;
const editors: Editor[] = [];

/**
 * A fake layout for jsdom, which has none: every top-level block is a stack of 10px lines
 * (20 characters each), blocks follow each other with no gap, and an empty paragraph is one
 * line. Text rects of a block are its lines.
 */
function linesOf(el: Element): number {
  // The engine's own elements (page chrome, spacers) take no room in this fake layout.
  if (el instanceof Element && el.hasAttribute("data-page-engine-widget")) return 0;
  const forced = (el as HTMLElement).dataset?.testLines;
  if (forced) return Number(forced);
  return Math.max(1, Math.ceil((el.textContent ?? "").length / CHARS_PER_LINE));
}

/** jsdom has no ResizeObserver: this one reports only when a test calls `report`. */
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  readonly observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  static report(el: Element) {
    const { height, width } = el.getBoundingClientRect();
    for (const observer of FakeResizeObserver.all) {
      if (!observer.observed.has(el)) continue;
      const entry = {
        target: el,
        contentRect: { height, width },
        borderBoxSize: [{ blockSize: height, inlineSize: width }],
      } as unknown as ResizeObserverEntry;
      observer.callback([entry], observer as unknown as ResizeObserver);
    }
  }
}

function blockTop(el: Element): number {
  let top = 0;
  for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    top += linesOf(sibling) * LINE;
  }
  return top;
}

function rect(top: number, height: number, width = 600): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: width,
    width,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

const original = {
  rect: Element.prototype.getBoundingClientRect,
  rects: (Range.prototype as Partial<Range>).getClientRects,
  resizeObserver: globalThis.ResizeObserver,
};

beforeAll(() => {
  // Far blocks as placeholders have tests of their own (`text-editor-page-far-virtual.test.ts`).
  localStorage.setItem("wgw.pageVirtual", "0");
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains("ProseMirror")) {
      const height = Array.from(this.children).reduce((sum, el) => sum + linesOf(el) * LINE, 0);
      // The root is as wide as the page, as the page CSS makes it.
      const width = parseFloat((this as HTMLElement).style.getPropertyValue("--rm-page-width"));
      return rect(0, height, width || 600);
    }
    if (this.parentElement?.classList.contains("ProseMirror")) {
      return rect(blockTop(this), linesOf(this) * LINE);
    }
    return rect(0, 0, 0);
  };
  Range.prototype.getClientRects = function (this: Range) {
    const el = this.startContainer as Element;
    const top = blockTop(el);
    const rects = Array.from({ length: linesOf(el) }, (_, i) => rect(top + i * LINE, LINE));
    return Object.assign(rects, { item: (i: number) => rects[i] ?? null }) as DOMRectList;
  };
});

afterAll(() => {
  localStorage.removeItem("wgw.pageVirtual");
  globalThis.ResizeObserver = original.resizeObserver;
  Element.prototype.getBoundingClientRect = original.rect;
  if (original.rects) Range.prototype.getClientRects = original.rects;
});

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  FakeResizeObserver.all = [];
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function engineEditor(content: unknown): Promise<Editor> {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: createTextEditorExtensions({
      format: "markdown",
      pagination: { setup: A4, enabled: true },
    }),
    content: content as string,
  });
  editors.push(editor);
  await frame();
  return editor;
}

/** Paragraphs of varied length: some pages break inside a paragraph. */
function book(paragraphs: number): string {
  let seed = 3;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: paragraphs }, (_, i) =>
    `Paragraph ${i} `.padEnd(10 + Math.floor(rnd() * 300), "x"),
  ).join("\n\n");
}

function pagesOfAll(editor: Editor): [number, number][] {
  const snapshot = textEditorPageEngineSnapshot(editor);
  if (!snapshot) throw new Error("not measured");
  return Array.from({ length: snapshot.blockCount }, (_, i) => snapshot.pagesOf(i));
}

describe("changedBlocks", () => {
  it("names the top-level blocks an edit replaced", async () => {
    const editor = await engineEditor("one\n\ntwo\n\nthree");
    const before = editor.state.doc;
    editor.commands.insertContentAt(6, "X");
    expect(changedBlocks(before, editor.state.doc)).toEqual({ from: 1, oldTo: 2, to: 2 });
  });

  it("counts a block inserted between two blocks", async () => {
    const editor = await engineEditor("one\n\ntwo\n\nthree");
    const before = editor.state.doc;
    const between = before.child(0).nodeSize;
    editor.commands.insertContentAt(between, {
      type: "paragraph",
      content: [{ type: "text", text: "new" }],
    });
    expect(editor.state.doc.childCount).toBe(4);
    // The diff may take in the unchanged neighbour; the counts must still add up.
    const changed = changedBlocks(before, editor.state.doc);
    expect(changed?.from).toBe(1);
    expect(changed && changed.to - changed.oldTo).toBe(1);
  });

  it("counts a whole block deleted", async () => {
    const editor = await engineEditor("one\n\ntwo\n\nthree");
    const before = editor.state.doc;
    const from = before.child(0).nodeSize;
    editor.commands.deleteRange({ from, to: from + before.child(1).nodeSize });
    expect(editor.state.doc.childCount).toBe(2);
    const changed = changedBlocks(before, editor.state.doc);
    expect(changed && changed.oldTo - changed.from - (changed.to - changed.from)).toBe(1);
  });

  it("returns null when nothing changed", async () => {
    const editor = await engineEditor("one");
    expect(changedBlocks(editor.state.doc, editor.state.doc)).toBeNull();
  });
});

describe("TextEditorPageEngine", () => {
  it("measures the document into pages after the first frame", async () => {
    const editor = await engineEditor(book(200));
    const snapshot = textEditorPageEngineSnapshot(editor);
    expect(snapshot?.blockCount).toBe(200);
    expect(snapshot?.pageCount).toBeGreaterThan(3);
    expect(snapshot?.breaks().some(({ atom }) => atom > 0)).toBe(true);
  });

  it("an edit measures only the changed blocks and matches a full measure", async () => {
    const editor = await engineEditor(book(200));
    // Grow a paragraph a third of the way in by two lines, split one, delete one.
    const at = editor.state.doc.child(0).nodeSize * 60;
    editor.commands.insertContentAt(at, "y".repeat(40));
    expect(textEditorPageEngineSnapshot(editor)?.last?.measured).toBeLessThanOrEqual(2);
    editor.commands.setTextSelection(at + 5);
    editor.commands.splitBlock();
    const third = editor.state.doc.resolve(at).start(1);
    editor.commands.deleteRange({ from: third - 1, to: third + 3 });
    // A whole paragraph inserted between two, and a whole one deleted.
    const boundary = editor.state.doc.resolve(at).before(1);
    editor.commands.insertContentAt(boundary, {
      type: "paragraph",
      content: [{ type: "text", text: "z".repeat(90) }],
    });
    const gone = editor.state.doc.resolve(at * 2).before(1);
    editor.commands.deleteRange({ from: gone, to: gone + editor.state.doc.nodeAt(gone)!.nodeSize });
    const fresh = await engineEditor(editor.getJSON());
    expect(pagesOfAll(editor)).toEqual(pagesOfAll(fresh));
    expect(textEditorPageEngineSnapshot(editor)?.breaks()).toEqual(
      textEditorPageEngineSnapshot(fresh)?.breaks(),
    );
  });

  it("measures the old last block again when a block is appended, and tells subscribers", async () => {
    const editor = await engineEditor(book(20));
    let calls = 0;
    const unsubscribe = subscribeTextEditorPageEngine(editor, () => (calls += 1));
    const end = editor.state.doc.content.size;
    editor.commands.insertContentAt(end, { type: "paragraph" });
    // The new block and the old last one, which is no longer trimmed at the end.
    expect(textEditorPageEngineSnapshot(editor)?.last?.measured).toBe(2);
    expect(calls).toBeGreaterThan(0);
    unsubscribe();
    const seen = calls;
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" });
    expect(calls).toBe(seen);
  });

  it("never changes the document or history", async () => {
    const editor = await engineEditor(book(50));
    editor.commands.insertContent("typed");
    const doc = editor.state.doc;
    const depth = undoDepth(editor.state);
    applyTextEditorPageEngineSetup(editor, { ...A4, format: "letter" }, true);
    applyTextEditorPageEngineSetup(editor, A4, false);
    applyTextEditorPageEngineSetup(editor, A4, true);
    expect(editor.state.doc).toBe(doc);
    expect(undoDepth(editor.state)).toBe(depth);
  });

  it("reads no layout while pages are off", async () => {
    const editor = await engineEditor(book(50));
    applyTextEditorPageEngineSetup(editor, A4, false);
    await frame();
    let reads = 0;
    const rectOf = Element.prototype.getBoundingClientRect;
    const rectsOf = Range.prototype.getClientRects;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      reads++;
      return rectOf.call(this);
    };
    Range.prototype.getClientRects = function (this: Range) {
      reads++;
      return rectsOf.call(this);
    };
    try {
      for (const ch of "typed") editor.commands.insertContent(ch);
      await frame();
    } finally {
      Element.prototype.getBoundingClientRect = rectOf;
      Range.prototype.getClientRects = rectsOf;
    }
    expect(reads).toBe(0);
    expect(editor.view.dom.querySelector("[data-page-engine-widget]")).toBeNull();
  });

  it("draws one page end per page, and no drawing once pages are off", async () => {
    const editor = await engineEditor(book(50));
    await frame();
    const pages = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
    expect(pages).toBeGreaterThan(1);
    const chrome = editor.view.dom.querySelector(".text-editor-page-chrome");
    expect(chrome?.querySelectorAll(".rm-page-break")).toHaveLength(pages);
    // The last page has a footer only.
    expect(chrome?.querySelectorAll(".rm-page-header")).toHaveLength(pages - 1);
    // The root ends at the last page's bottom edge.
    const { period } = textEditorPageGeometry(A4);
    expect(parseFloat(editor.view.dom.style.minHeight)).toBeCloseTo(pages * period - 26, 1);
    applyTextEditorPageEngineSetup(editor, A4, false);
    await frame();
    expect(editor.view.dom.querySelector("[data-page-engine-widget]")).toBeNull();
    expect(editor.view.dom.style.minHeight).toBe("");
  });

  it(
    "a long book draws the page ends near the viewport only, and moves them along",
    {
      timeout: 20_000,
    },
    async () => {
      const editor = await engineEditor(book(1000));
      await frame();
      const pages = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
      expect(pages).toBeGreaterThan(45);
      const chrome = editor.view.dom.querySelector(".text-editor-page-chrome") as HTMLElement;
      const tops = () =>
        Array.from(chrome.querySelectorAll<HTMLElement>(".rm-page-break"), (el) =>
          parseFloat(el.style.top),
        );
      expect(tops().length).toBeLessThan(20);
      const { period } = textEditorPageGeometry(A4);
      showPageChrome(editor.view.dom as HTMLElement, 40 * period, 42 * period);
      const moved = tops();
      expect(moved.length).toBeLessThan(20);
      expect(Math.min(...moved)).toBeLessThan(40 * period);
      expect(Math.max(...moved)).toBeGreaterThan(42 * period);
    },
  );

  it("measures the tables nearest the cursor at open and the rest in idle time", async () => {
    const tables = Array.from(
      { length: 20 },
      (_, i) => `Text ${i}\n\n| a${i} | b |\n| --- | --- |\n| one | two |`,
    ).join("\n\n");
    // Cells with a width, so the columns can be measured in this fake layout.
    const fake = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return /^(TD|TH|COL)$/.test(this.tagName) ? rect(0, LINE, 100) : fake.call(this);
    };
    onTestFinished(() => {
      Element.prototype.getBoundingClientRect = fake;
    });
    const editor = await engineEditor(tables);
    const measuredTables = () => pageColumnsKey.getState(editor.state)?.columns.length ?? 0;
    const first = measuredTables();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(20);
    await vi.waitFor(() => expect(measuredTables()).toBe(20), { timeout: 3000 });
  });

  it("lays out again only the tables whose column widths changed", async () => {
    const editor = await engineEditor("| a |\n| --- |\n| 1 |\n\nText\n\n| b |\n| --- |\n| 2 |");
    const tables: number[] = [];
    editor.state.doc.forEach((node, pos) => {
      if (node.type.name === "table") tables.push(pos);
    });
    const set = (columns: { pos: number; widths: number[] }[]) => {
      const before = editor.state;
      editor.view.dispatch(editor.state.tr.setMeta(pageColumnsKey, columns));
      return tablesLaidOut(before, editor.state);
    };
    expect(
      set([
        { pos: tables[0]!, widths: [100] },
        { pos: tables[1]!, widths: [100] },
      ]),
    ).toEqual(tables);
    expect(
      set([
        { pos: tables[0]!, widths: [100] },
        { pos: tables[1]!, widths: [120] },
      ]),
    ).toEqual([tables[1]]);
    // A table that lost its widths is laid out again too.
    expect(set([{ pos: tables[1]!, widths: [120] }])).toEqual([tables[0]]);
  });

  it("drops the pages when they are switched off and measures again when on", async () => {
    const editor = await engineEditor(book(50));
    applyTextEditorPageEngineSetup(editor, A4, false);
    expect(textEditorPageEngineSnapshot(editor)).toBeNull();
    expect(editor.view.dom.classList.contains("text-editor-page-engine")).toBe(false);
    applyTextEditorPageEngineSetup(editor, A4, true);
    expect(textEditorPageEngineSnapshot(editor)?.blockCount).toBe(50);
  });

  it("waits until the root is at page width", async () => {
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: createTextEditorExtensions({
        format: "markdown",
        pagination: { setup: A4, enabled: true },
      }),
      content: book(50),
    });
    editors.push(editor);
    // After Tiptap's create event, which sets the page variables.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const dom = editor.view.dom as HTMLElement;
    const pageWidth = dom.style.getPropertyValue("--rm-page-width");
    dom.style.setProperty("--rm-page-width", "125px");
    await frame();
    expect(textEditorPageEngineSnapshot(editor)).toBeNull();
    dom.style.setProperty("--rm-page-width", pageWidth);
    FakeResizeObserver.report(dom);
    await frame();
    expect(textEditorPageEngineSnapshot(editor)?.blockCount).toBe(50);
  });

  it("the observer's first report at the measured width measures nothing again", async () => {
    const editor = await engineEditor(book(50));
    const measured = textEditorPageEngineSnapshot(editor)?.last;
    FakeResizeObserver.report(editor.view.dom);
    await frame();
    expect(textEditorPageEngineSnapshot(editor)?.last).toBe(measured);
  });

  it("a smaller paper gives more pages", async () => {
    const editor = await engineEditor(book(200));
    const a4 = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
    applyTextEditorPageEngineSetup(editor, { ...A4, format: "a5" }, true);
    expect(textEditorPageEngineSnapshot(editor)?.pageCount).toBeGreaterThan(a4);
  });

  it("measures a block with an image again when the image changes its height", async () => {
    const editor = await engineEditor(`${book(40)}\n\n![figure](/img/a.png)\n\n${book(40)}`);
    const image = editor.view.dom.querySelector(":scope > .text-editor-image") as HTMLElement;
    expect(image).not.toBeNull();
    const before = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
    // The image loads at 1,000 px: everything after it moves down a page or more.
    image.dataset.testLines = "100";
    FakeResizeObserver.report(image);
    expect(textEditorPageEngineSnapshot(editor)?.last?.measured).toBeLessThanOrEqual(2);
    const grown = pagesOfAll(editor);
    expect(textEditorPageEngineSnapshot(editor)?.pageCount).toBeGreaterThan(before);
    applyTextEditorPageEngineSetup(editor, A4, false);
    applyTextEditorPageEngineSetup(editor, A4, true);
    expect(pagesOfAll(editor)).toEqual(grown);
  });

  it("an image that loads measures only its own block again", async () => {
    const editor = await engineEditor(`${book(40)}\n\n![figure](/img/a.png)\n\n${book(40)}`);
    const image = editor.view.dom.querySelector(":scope > .text-editor-image") as HTMLElement;
    const img = image.querySelector("img") ?? image;
    const before = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
    image.dataset.testLines = "100";
    img.dispatchEvent(new Event("load"));
    await frame();
    expect(textEditorPageEngineSnapshot(editor)?.last?.measured).toBeLessThanOrEqual(2);
    expect(textEditorPageEngineSnapshot(editor)?.pageCount).toBeGreaterThan(before);
    const grown = pagesOfAll(editor);
    applyTextEditorPageEngineSetup(editor, A4, false);
    applyTextEditorPageEngineSetup(editor, A4, true);
    expect(pagesOfAll(editor)).toEqual(grown);
  });
});

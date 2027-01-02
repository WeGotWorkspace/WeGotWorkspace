// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { createPageRowsPlugin, STACKED_ROW_CLASS } from "./text-editor-page-rows";

const LIMIT = 900;
const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`;
const table = (...rows: string[]) => `<table><tbody>${rows.join("")}</tbody></table>`;
const HTML =
  "<p>Intro</p>" +
  table(row("a", "b"), row("tall", "c"), row("d", "e")) +
  "<ul><li><p>Item</p>" +
  table(row("f", "g"), row("tall", "h")) +
  "</li></ul>" +
  table(row("i", "j"));

let editor: Editor | null = null;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  // A row whose first cell says "tall" is taller than a page.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const tall = this.tagName === "TR" && this.textContent?.startsWith("tall");
    return { height: tall ? LIMIT + 1 : 40, width: 100 } as DOMRect;
  });
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function frame() {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({
    element: host,
    extensions: createTextEditorExtensions({ format: "html" }),
    content: HTML,
  });
  editor.view.dom.classList.add("rm-with-pagination");
  editor.registerPlugin(
    createPageRowsPlugin({ isEnabled: () => true, contentHeight: () => LIMIT }),
  );
  editor.view.dispatch(editor.view.state.tr.insertText("x", 1));
  await frame();
  return editor.view;
}

const stacked = (dom: HTMLElement) =>
  Array.from(dom.querySelectorAll(`tr.${STACKED_ROW_CLASS}`)).map((tr) => tr.textContent);

describe("page rows", () => {
  it("stacks the rows taller than a page, in tables at any depth", async () => {
    const view = await mount();
    expect(stacked(view.dom)).toEqual(["tallc", "tallh"]);
  });

  it("follows edits: a row that shrinks stops being stacked", async () => {
    const view = await mount();
    const talls: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "tall") talls.push(pos);
    });
    const from = talls[1];
    view.dispatch(view.state.tr.insertText("short", from, from + 4));
    await frame();
    expect(stacked(view.dom)).toEqual(["tallc"]);
  });

  it("a key outside a table reads no row; a key in a table reads that table only", async () => {
    const view = await mount();
    const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    const rowsRead = () =>
      rect.mock.contexts.filter((el) => (el as HTMLElement).tagName === "TR").length;
    rect.mockClear();
    view.dispatch(view.state.tr.insertText("y", 2));
    await frame();
    expect(rowsRead()).toBe(0);
    expect(stacked(view.dom)).toEqual(["tallc", "tallh"]);

    // In the last table (one row): only its row is read, the stacked rows elsewhere stay.
    let last = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "i") last = pos;
    });
    rect.mockClear();
    view.dispatch(view.state.tr.insertText("z", last));
    await frame();
    expect(rowsRead()).toBe(1);
    expect(stacked(view.dom)).toEqual(["tallc", "tallh"]);
  });

  it("checks every row again after an image or font loads", async () => {
    const view = await mount();
    const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    rect.mockClear();
    view.dom.dispatchEvent(new Event("load"));
    await frame();
    expect(rect.mock.contexts.filter((el) => (el as HTMLElement).tagName === "TR").length).toBe(6);
  });

  it("finds rows from their table, not one lookup per row", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    editor = new Editor({
      element: host,
      extensions: createTextEditorExtensions({ format: "html" }),
      content: HTML,
    });
    editor.view.dom.classList.add("rm-with-pagination");
    editor.registerPlugin(
      createPageRowsPlugin({ isEnabled: () => true, contentHeight: () => LIMIT }),
    );
    const nodeDOM = vi.spyOn(editor.view, "nodeDOM");
    editor.view.dispatch(editor.view.state.tr.insertText("x", 1));
    await frame();
    // Three tables, six rows: one lookup per table in each of the (at most two) passes.
    expect(nodeDOM.mock.calls.length).toBeLessThanOrEqual(3 * 2);
  });
});

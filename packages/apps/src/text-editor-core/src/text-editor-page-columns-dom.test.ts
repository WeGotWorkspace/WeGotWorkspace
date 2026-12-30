// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { CELL_WIDTH_VAR, createPageColumnsPlugin } from "./text-editor-page-columns";

const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`;
const table = (...cells: string[]) => `<table><tbody>${row(...cells)}</tbody></table>`;
const HTML =
  table("a", "b") +
  "<p>Text</p>" +
  table("c", "d") +
  table("e", "f") +
  `<ul><li><p>Item</p>${table("g", "h")}</li></ul>`;

let editor: Editor | null = null;
/** Elements whose content width was read. */
let widthReads: Element[] = [];

beforeEach(() => {
  widthReads = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  // The text column is 600 px wide, a list item 500 px; cells lay out 100 px wide.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const width = this.classList.contains("ProseMirror") ? 600 : this.tagName === "LI" ? 500 : 100;
    return { width, height: 20 } as DOMRect;
  });
  const style = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    widthReads.push(el);
    return style(el, pseudo);
  });
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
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
  editor.registerPlugin(createPageColumnsPlugin({ isEnabled: () => true }));
  await frame();
  return editor.view;
}

describe("page columns: container widths", () => {
  it("gives every table its cell widths", async () => {
    const view = await mount();
    const cells = Array.from(view.dom.querySelectorAll("td"));
    expect(cells).toHaveLength(8);
    for (const cell of cells) expect(cell.style.getPropertyValue(CELL_WIDTH_VAR)).not.toBe("");
  });

  it("reads each container's width once per pass, not once per table", async () => {
    const view = await mount();
    widthReads = [];
    view.dispatch(view.state.tr.insertText("x", view.state.doc.content.size - 3));
    await frame();
    // Three tables sit in the text column, one in a list item.
    expect(widthReads.filter((el) => el === view.dom)).toHaveLength(1);
    expect(widthReads.filter((el) => el.tagName === "LI")).toHaveLength(1);
  });
});

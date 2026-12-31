// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { stripPageEngineDrawing } from "@/text-editor-core/src/text-editor-page-engine-render";

describe("stripPageEngineDrawing", () => {
  it("drops page ends, spacers and pushes from a print copy, and keeps the text and own styles", () => {
    const root = document.createElement("div");
    root.innerHTML = [
      '<div class="rm-pages-wrapper text-editor-page-chrome" data-page-engine-widget></div>',
      '<p>One <span data-page-engine-spacer data-page-engine-widget style="height: 40px"></span>two</p>',
      '<p data-page-push="200" style="text-align: center; margin-top: 216px !important">Pushed</p>',
      '<div data-page-pad="120" style="padding-top: 104px !important; margin-top: 16px !important">Table</div>',
      '<div data-type="page-break" data-page-pull="16" style="--page-break-fill: 300px; --page-break-pull: 16px; --page-break-label-shift: 0px"></div>',
    ].join("");

    stripPageEngineDrawing(root);

    expect(root.querySelector("[data-page-engine-widget]")).toBeNull();
    expect(root.querySelector("p")?.textContent).toBe("One two");
    const pushed = root.querySelectorAll<HTMLElement>("p")[1];
    expect(pushed.style.marginTop).toBe("");
    expect(pushed.style.textAlign).toBe("center");
    expect(pushed.hasAttribute("data-page-push")).toBe(false);
    const padded = root.querySelector<HTMLElement>("div:not([data-type])");
    expect(padded?.style.paddingTop).toBe("");
    expect(padded?.style.marginTop).toBe("");
    const pageBreak = root.querySelector<HTMLElement>('[data-type="page-break"]');
    expect(pageBreak?.style.getPropertyValue("--page-break-fill")).toBe("");
    expect(pageBreak?.hasAttribute("data-page-pull")).toBe(false);
  });
});

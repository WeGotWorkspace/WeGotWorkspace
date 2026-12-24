/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { isDocsCommentUiTarget } from "./docs-comments-ui-target";

function el(className: string): HTMLElement {
  const node = document.createElement("div");
  node.className = className;
  document.body.appendChild(node);
  return node;
}

describe("isDocsCommentUiTarget", () => {
  it("counts the review popover and the suite reaction picker as comment UI", () => {
    // Picking an emoji is a click outside the card (the picker is a portal): it must not
    // read as an outside click, or the thread closes before the reaction lands.
    expect(isDocsCommentUiTarget(el("docs-collab-review-popover"))).toBe(true);
    expect(isDocsCommentUiTarget(el("reaction-picker"))).toBe(true);
  });

  it("does not count other page content", () => {
    expect(isDocsCommentUiTarget(el("something-else"))).toBe(false);
  });
});

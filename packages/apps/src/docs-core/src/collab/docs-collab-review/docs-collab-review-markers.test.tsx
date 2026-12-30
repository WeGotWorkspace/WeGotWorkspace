/** @vitest-environment jsdom */
import { render } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { DocsSuggestionWithThread } from "@/text-editor-core/docs-collab/docs-suggestions-types";
import { DocsCollabReviewMarkers } from "./docs-collab-review-markers";

/** Every element reports a box from its `data-top` attribute; the host sits at 0. */
function layout(el: Element): DOMRect {
  const top = Number((el as HTMLElement).dataset.top ?? 0);
  return {
    top,
    bottom: top + 20,
    left: 0,
    right: 600,
    width: 600,
    height: 20,
    x: 0,
    y: top,
  } as DOMRect;
}

const originalRect = Element.prototype.getBoundingClientRect;
const originalRects = Element.prototype.getClientRects;
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return layout(this);
  };
  Element.prototype.getClientRects = function () {
    return [layout(this)] as unknown as DOMRectList;
  };
});

afterAll(() => {
  Element.prototype.getBoundingClientRect = originalRect;
  Element.prototype.getClientRects = originalRects;
});

afterEach(() => {
  document.body.innerHTML = "";
});

function fakeEditor(html: string): Editor {
  const dom = document.createElement("div");
  dom.className = "ProseMirror";
  dom.innerHTML = html;
  document.body.appendChild(dom);
  return {
    isDestroyed: false,
    view: { dom },
    on: () => undefined,
    off: () => undefined,
  } as unknown as Editor;
}

const thread = (id: string, extra: Partial<DocsCommentThread> = {}): DocsCommentThread =>
  ({
    id,
    anchorText: "text",
    createdAt: "2026-12-01T09:00:00Z",
    createdBy: { id: "ada", name: "Ada" },
    resolved: false,
    messages: [
      {
        id: `${id}-m`,
        body: "Check",
        createdAt: "2026-12-01T09:00:00Z",
        author: { id: "ada", name: "Ada" },
      },
    ],
    ...extra,
  }) as DocsCommentThread;

const suggestion = (changeId: string, types: string[], extra = {}): DocsSuggestionWithThread =>
  ({
    changeId,
    parts: types.map((type) => ({ type })),
    messages: [],
    ...extra,
  }) as unknown as DocsSuggestionWithThread;

function dots(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(".review-marker-dot")).map((dot) => ({
    kind: dot.dataset.kind,
    active: dot.dataset.active,
    top: dot.style.top,
    left: dot.style.left,
  }));
}

describe("DocsCollabReviewMarkers", () => {
  it("puts one dot per open comment and suggestion on the line of its first mark, in line order", () => {
    const editor = fakeEditor(`
      <p><span data-comment-id="c-late" data-top="300">late</span></p>
      <p><span data-comment-id="c-1" data-top="100">first</span>
         <span data-comment-id="c-1" data-top="500">same thread, later mark</span></p>
      <p><span data-change-id="s-add" data-top="104">added</span></p>
      <p><span data-change-id="s-del" data-top="200">removed</span></p>
      <p><span data-comment-id="c-resolved" data-top="50">done</span></p>
      <p><span data-comment-id='c"quote' data-top="400">odd id</span></p>
    `);
    const { container } = render(
      <DocsCollabReviewMarkers
        editor={editor}
        labels={
          { reviewMarkerComment: "Comment", reviewMarkerSuggestion: "Suggestion" } as DocsUILabels
        }
        threads={[
          thread("c-late"),
          thread("c-1"),
          thread("c-resolved", { resolved: true }),
          thread("c-empty", { messages: [] }),
          thread('c"quote'),
          thread("c-missing"),
        ]}
        suggestions={[
          suggestion("s-add", ["insertion"]),
          suggestion("s-del", ["deletion"]),
          suggestion("s-archived", ["insertion"], { archived: true }),
        ]}
        activeThreadId="c-1"
        activeChangeId={null}
        onOpenComment={() => undefined}
        onOpenSuggestion={() => undefined}
      />,
    );
    expect(dots(container)).toEqual([
      { kind: "comment", active: "true", top: "110px", left: "586px" },
      { kind: "suggestion", active: "false", top: "114px", left: "604px" },
      { kind: "removal", active: "false", top: "210px", left: "586px" },
      { kind: "comment", active: "false", top: "310px", left: "586px" },
      { kind: "comment", active: "false", top: "410px", left: "586px" },
    ]);
  });

  it("reads every mark in one pass, not one query per thread", () => {
    const editor = fakeEditor(
      Array.from(
        { length: 50 },
        (_, i) => `<p><span data-comment-id="c-${i}" data-top="${i * 30}">x</span></p>`,
      ).join(""),
    );
    const dom = editor.view.dom as HTMLElement;
    let single = 0;
    let all = 0;
    const one = dom.querySelector.bind(dom);
    const many = dom.querySelectorAll.bind(dom);
    dom.querySelector = ((selector: string) => {
      single += 1;
      return one(selector);
    }) as typeof dom.querySelector;
    dom.querySelectorAll = ((selector: string) => {
      all += 1;
      return many(selector);
    }) as typeof dom.querySelectorAll;
    const { container } = render(
      <DocsCollabReviewMarkers
        editor={editor}
        labels={
          { reviewMarkerComment: "Comment", reviewMarkerSuggestion: "Suggestion" } as DocsUILabels
        }
        threads={Array.from({ length: 50 }, (_, i) => thread(`c-${i}`))}
        suggestions={[]}
        activeThreadId={null}
        activeChangeId={null}
        onOpenComment={() => undefined}
        onOpenSuggestion={() => undefined}
      />,
    );
    expect(dots(container)).toHaveLength(50);
    expect(single).toBe(0);
    expect(all).toBe(1);
  });
});

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DocsCommentBody } from "@/docs-core/src/collab/docs-comments/docs-comment-body";
import TextEditorReadOnlyMarkdown from "@/text-editor-core/src/text-editor-read-only-markdown";
import { escapeMarkdownHtml } from "@/lib/markdown-escape-html";

function drawn(container: HTMLElement): string {
  const root = container.querySelector(".ProseMirror, .markdown-view");
  if (!root) throw new Error("not drawn yet");
  const clone = root.cloneNode(true) as HTMLElement;
  for (const element of clone.querySelectorAll(".ProseMirror-trailingBreak")) {
    element.removeAttribute("class");
  }
  return clone.innerHTML;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

afterEach(() => {
  cleanup();
});

describe("DocsCommentBody", () => {
  const bodies = {
    text: "Can we **tighten** this? See https://example.com and `code`.",
    list: "- one\n- two\n\n> quoted",
    html: "<b>not bold</b> <img src=x onerror=alert(1)>",
  };
  for (const [kind, content] of Object.entries(bodies)) {
    it(`draws ${kind} like the read-only editor, without one`, async () => {
      const editor = render(<TextEditorReadOnlyMarkdown markdown={escapeMarkdownHtml(content)} />);
      await waitFor(() => drawn(editor.container));
      await settle();
      const expected = drawn(editor.container);
      editor.unmount();

      const body = render(<DocsCommentBody content={content} />);
      expect(body.container.querySelector(".ProseMirror")).toBeNull();
      expect(drawn(body.container)).toBe(expected);
    });
  }

  it("hands a table to the editor", async () => {
    const { container } = render(<DocsCommentBody content={"| a |\n| - |\n| 1 |"} />);
    await waitFor(() => expect(container.querySelector(".ProseMirror table")).not.toBeNull());
  });
});

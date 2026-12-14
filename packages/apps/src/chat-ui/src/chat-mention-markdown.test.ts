/** @vitest-environment jsdom */
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { getTextEditorContent } from "@/text-editor-core/src/text-editor-content";
import { ChatMentionNode } from "@/chat-ui/src/chat-mention-node";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()));

const doc: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Hi " },
        { type: "chatMention", attrs: { id: "u1", label: "Ada Lovelace" } },
        { type: "text", text: ", see " },
        { type: "text", text: "the spec", marks: [{ type: "bold" }] },
        { type: "text", text: " and https://example.com" },
      ],
    },
  ],
};

/** Golden: a picked mention saves as the plain text "@Name" (`parseChatMentions` reads it back). */
describe("chat mention Markdown", () => {
  it.each([
    ["new message", { allow: ["bold", "italic", "link"] as const }],
    ["edited message", { links: { linkify: true, openOnClick: false }, hardBreakHtml: false }],
  ])("%s saves the mention as @Name", (_name, options) => {
    const editor = new Editor({
      extensions: createTextEditorExtensions({
        format: "markdown",
        extraExtensions: [ChatMentionNode],
        ...options,
      }),
      content: doc,
    });
    editors.push(editor);
    expect(getTextEditorContent(editor, "markdown")).toBe(
      "Hi @Ada Lovelace, see **the spec** and https://example.com",
    );
  });
});

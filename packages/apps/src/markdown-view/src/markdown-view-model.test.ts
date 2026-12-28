import { describe, expect, it } from "vitest";
import {
  isAllowedMarkdownLink,
  markdownLinksWithBreaks,
  parseMarkdownDocument,
} from "@/markdown-view/src/markdown-view-model";

describe("parseMarkdownDocument", () => {
  it("builds paragraphs with marks in the editor's order", () => {
    expect(parseMarkdownDocument("**[bold](https://a.b)** `x`")).toEqual([
      {
        kind: "paragraph",
        content: [
          {
            kind: "text",
            text: "bold",
            marks: [{ type: "link", href: "https://a.b", title: null }, { type: "bold" }],
          },
          { kind: "text", text: " ", marks: [] },
          { kind: "text", text: "x", marks: [{ type: "code" }] },
        ],
      },
    ]);
  });

  it("links a bare domain without a scheme, as the editor does", () => {
    expect(parseMarkdownDocument("see example.com")).toEqual([
      {
        kind: "paragraph",
        content: [
          { kind: "text", text: "see ", marks: [] },
          {
            kind: "text",
            text: "example.com",
            marks: [{ type: "link", href: "http://example.com", title: null }],
          },
        ],
      },
    ]);
  });

  it("lets code drop the other marks, as the editor's code mark does", () => {
    const [paragraph] = parseMarkdownDocument("[`x`](https://a.b)")!;
    expect(paragraph).toEqual({
      kind: "paragraph",
      content: [{ kind: "text", text: "x", marks: [{ type: "code" }] }],
    });
  });

  it("collapses whitespace and drops a newline right after an element", () => {
    const [paragraph] = parseMarkdownDocument("a   b\n**c**\nd")!;
    expect(paragraph).toEqual({
      kind: "paragraph",
      content: [
        { kind: "text", text: "a b ", marks: [] },
        { kind: "text", text: "c", marks: [{ type: "bold" }] },
        { kind: "text", text: "d", marks: [] },
      ],
    });
  });

  it("ends the document with a paragraph, like the editor's trailing node", () => {
    expect(parseMarkdownDocument("- a")).toEqual([
      {
        kind: "bulletList",
        tight: true,
        items: [[{ kind: "paragraph", content: [{ kind: "text", text: "a", marks: [] }] }]],
      },
      { kind: "paragraph", content: [] },
    ]);
    expect(parseMarkdownDocument("")).toEqual([{ kind: "paragraph", content: [] }]);
  });

  it("keeps code text as written, without the closing newline", () => {
    expect(parseMarkdownDocument("```ts\nlet  a;\n\n```")?.[0]).toEqual({
      kind: "codeBlock",
      language: "ts",
      text: "let  a;\n",
    });
  });

  it.each([
    ["a table", "| a |\n| - |\n| 1 |"],
    ["a task list", "- [ ] todo"],
    ["a rule", "---"],
    ["an image", "![a](https://x/y.png)"],
    ["an HTML block", "<div>x</div>"],
    ["an inline tag the editor reads otherwise", "<a href='x'>y</a>"],
    ["a tag with attributes", '<span class="x">y</span>'],
    ["an unclosed tag", "<b>open"],
  ])("leaves %s to the editor", (_kind, markdown) => {
    expect(parseMarkdownDocument(markdown)).toBeNull();
  });
});

describe("isAllowedMarkdownLink", () => {
  it("keeps the editor's protocols and relative links, and drops the rest", () => {
    expect(isAllowedMarkdownLink("https://a.b")).toBe(true);
    expect(isAllowedMarkdownLink("mailto:a@b.c")).toBe(true);
    expect(isAllowedMarkdownLink("/docs?id=1")).toBe(true);
    expect(isAllowedMarkdownLink("foo:bar")).toBe(false);
    expect(isAllowedMarkdownLink("java\u0000script:alert(1)")).toBe(false);
  });
});

describe("markdownLinksWithBreaks", () => {
  it("names links that hold a line break", () => {
    const blocks = parseMarkdownDocument("[a  \nb](https://a.b) [c](https://c.d)")!;
    expect([...markdownLinksWithBreaks(blocks)]).toEqual(["https://a.b"]);
  });
});

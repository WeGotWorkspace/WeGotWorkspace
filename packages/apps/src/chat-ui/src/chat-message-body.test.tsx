import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatMarkdownBody } from "@/chat-ui/src/chat-message";
import { ChatInlineLinkTooltip } from "@/chat-ui/src/chat-inline-link-tooltip";
import { createChatLinkPreviewInline } from "@/chat-ui/src/chat-link-preview-inline";
import { createChatFileLinkInline } from "@/chat-ui/src/chat-file-link-inline";
import TextEditorReadOnlyMarkdown from "@/text-editor-core/src/text-editor-read-only-markdown";
import { chatPreviewLinkMarkdown } from "@/chat-ui/src/chat-link-preview-url";
import {
  escapeMarkdownHtml,
  highlightChatMentionsMarkdown,
} from "@/chat-ui/src/chat-mention-utils";
import type { ChatFileRef, ChatLinkPreview, ChatMention } from "@/lib/models/chat-types";

const ORIGIN = window.location.origin;
const FILE_ID = "fn-0123456789abcdef0123456789abcdef";
const GONE_ID = "fn-ffffffffffffffffffffffffffffffff";

const MENTIONS: ChatMention[] = [
  { id: "bob", displayName: "Bob" },
  { id: "ada", displayName: "Ada Lovelace" },
];
const PREVIEWS: ChatLinkPreview[] = [
  {
    url: "https://linear.app/method",
    kind: "external",
    title: "Linear Method",
    iconSrc: "/icon.png",
  },
  { url: "https://noicon.example/page", kind: "external", title: "No *icon* page" },
];
const FILES: ChatFileRef[] = [
  { nodeId: FILE_ID, state: "open", name: "Plan.docx", size: 10 },
  { nodeId: "fn-0123456789abcdef0123456789abcde0", state: "open", name: "Budget.ycsv", size: 1 },
  { nodeId: "fn-0123456789abcdef0123456789abcde1", state: "open", name: "photo.png", size: 1 },
  { nodeId: GONE_ID, state: "unavailable" },
];

/** Every message kind the light renderer draws itself. */
const LIGHT: Record<string, string> = {
  plain: "hello world",
  softBreak: "line one\nline two",
  hardBreak: "line one  \nline two",
  backslashBreak: "line one\\\nline two",
  paragraphs: "para one\n\npara two\n\n\n\nfar",
  marks: "**bold** *it* ~~strike~~ `code` _em_ ***both***",
  nestedList: "- a\n- b\n  - c\n- d",
  orderedList: "1. one\n2. two",
  orderedStart: "3. three\n4. four",
  orderedParen: "1) one\n2) two",
  looseList: "- a\n\n- b",
  looseNested: "- a\n  - b\n\n  - c",
  emptyItem: "-\n- a",
  listMarkers: "* star\n+ plus",
  listWithCode: "- item\n\n  ```\n  code\n  ```",
  quote: "> quote\n> more\n\nafter",
  nestedQuote: "> > nested\n> - in quote",
  emptyQuote: ">",
  fence: "```js\nconst a = 1;\n\nb();\n```",
  fencePlain: "```\nplain\n```",
  fenceTrailingBlank: "```\ncode\n\n```",
  fenceEmpty: "```\n```",
  fenceInfo: "```ts extra words\nlet x;\n```",
  indentedCode: "    indented code",
  fenceBetween: "text\n```\nfenced right after\n```\nmore",
  bareUrl: "see https://example.com/x?y=1 now",
  links: '[text](https://example.com) and <https://a.b/c> and [t](https://a.b "Title")',
  linkify: "www.example.com and mail@example.com",
  boldLink: "[**bold link**](https://example.com) and **[bold](https://example.com)**",
  codeLink: "[`code`](https://a.b)",
  partLink: "[a **b** c](https://a.b)",
  badLinks: "[x](foo:bar) [y](/rel) [z](mailto:a@b.c) [js](javascript:alert(1))",
  mentions: "hey @Ada Lovelace and @bob! @nobody",
  mentionInCode: "`@bob` and @bob",
  afterElement: "**bold**\nnext\n[l](https://a.b)\nnext `c`\nnext @bob\nnext",
  heading: "# Heading\n\ntext",
  headingLast: "## Title",
  setext: "Title\n===\nbody",
  inlineHtml: "<u>under</u> <b>b</b> <span>sp</span> <mark>x</mark> <i>i</i> <del>d</del>",
  inlineHtmlMore: "<strike>s</strike> <em>e</em> <strong>s</strong> <code>c *x*</code>",
  htmlBreak: "a<br>b<br/>c<br />d",
  htmlBreakSpace: "a<br> b",
  trailingHardBreak: "end<br>",
  whitespace: "   leading and   trailing   \tand tabs   ",
  entities: "a&amp;b &lt;tag&gt; \"q\" 'q' -- ... &copy; &#169; \\*not\\*",
  escapedHtml: "\\<b>not bold\\</b>",
  empty: "",
  onlySpaces: "   ",
  previewed:
    "look https://linear.app/method and https://noicon.example/page, " +
    "**[bold](https://linear.app/method)**",
  previewedInText: "[my words](https://linear.app/method) and [*it*](https://noicon.example/page)",
  files:
    `file ${ORIGIN}/docs?id=${FILE_ID} gone ${ORIGIN}/docs?id=${GONE_ID}\n\n` +
    `sheet ${ORIGIN}/sheets?id=fn-0123456789abcdef0123456789abcde0 ` +
    `img ${ORIGIN}/docs?id=fn-0123456789abcdef0123456789abcde1`,
  everything:
    "Hi @bob, the **plan** is in " +
    `${ORIGIN}/docs?id=${FILE_ID}\n\n` +
    "- read https://linear.app/method\n- then `run()`\n\n" +
    "> quoted *text*\n\n```sh\npnpm test\n```",
};

/** Bodies only the editor draws: the light renderer hands them to it. */
const EDITOR_ONLY: Record<string, string> = {
  table: "| a | b |\n| - | - |\n| 1 | 2 |",
  taskList: "- [ ] todo\n- [x] done",
  rule: "a\n\n---\n\nb",
  image: "![img](https://x/y.png)",
  rawImage: "a <img src=x onerror=alert(1)> b",
  script: "a <script>alert(1)</script> b",
  unclosedTag: "<b>open\n\nnext para",
  htmlBlock: "<div>block</div>",
  attributes: '<span style="color:red">x</span>',
  listStartsWithCode: "- ```\n  code\n  ```",
  previewedLinkWithBreak: "[one  \ntwo](https://linear.app/method)",
};

function preparedMarkdown(content: string, htmlAsText: boolean): string {
  return chatPreviewLinkMarkdown(
    highlightChatMentionsMarkdown(htmlAsText ? escapeMarkdownHtml(content) : content, MENTIONS),
    PREVIEWS,
  );
}

/**
 * The document as drawn, without what only the editor adds and nobody sees: its root
 * attributes, the classes on its own line-break and widget helpers, attribute order.
 */
function drawn(container: HTMLElement): string {
  const root = container.querySelector(".ProseMirror, .markdown-view");
  if (!root) throw new Error("not drawn yet");
  const clone = root.cloneNode(true) as HTMLElement;
  for (const element of clone.querySelectorAll("*")) {
    element.classList.remove("ProseMirror-trailingBreak", "ProseMirror-widget");
    if (element.classList.length === 0) element.removeAttribute("class");
    element.removeAttribute("contenteditable");
    // The editor sets `decoding` as a property, which jsdom does not reflect.
    element.removeAttribute("decoding");
    const style = element.getAttribute("style");
    if (style !== null) element.setAttribute("style", style.replace(/\s+/g, "").replace(/;$/, ""));
    const attributes = [...element.attributes].sort((a, b) => a.name.localeCompare(b.name));
    for (const attribute of attributes) element.removeAttribute(attribute.name);
    for (const attribute of attributes) element.setAttribute(attribute.name, attribute.value);
  }
  return clone.innerHTML;
}

async function editorDrawing(content: string, htmlAsText = false): Promise<string> {
  const { container, unmount } = render(
    // How every body was drawn before #2787: a read-only editor with the chat's inline links.
    <ChatInlineLinkTooltip>
      <TextEditorReadOnlyMarkdown
        markdown={preparedMarkdown(content, htmlAsText)}
        extraExtensions={[createChatLinkPreviewInline(PREVIEWS), createChatFileLinkInline(FILES)]}
      />
    </ChatInlineLinkTooltip>,
  );
  await waitFor(() => drawn(container));
  // The editor settles after its first transactions (its trailing paragraph comes then).
  await new Promise((resolve) => setTimeout(resolve, 50));
  const html = drawn(container);
  unmount();
  return html;
}

async function bodyDrawing(content: string, { htmlAsText = false, editor = false } = {}) {
  const { container, unmount } = render(
    <ChatMarkdownBody
      content={content}
      mentions={MENTIONS}
      previews={PREVIEWS}
      files={FILES}
      htmlAsText={htmlAsText}
    />,
  );
  // An editor body shows its text plainly until the editor has loaded.
  let html = await waitFor(() => {
    if (editor && !container.querySelector(".ProseMirror")) throw new Error("editor loading");
    return drawn(container);
  });
  if (editor) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    html = drawn(container);
  }
  const usedEditor = container.querySelector(".ProseMirror") !== null;
  unmount();
  return { html, usedEditor };
}

afterEach(() => {
  cleanup();
});

describe("ChatMarkdownBody", () => {
  for (const [kind, content] of Object.entries(LIGHT)) {
    it(`draws ${kind} like the read-only editor, without one`, async () => {
      const expected = await editorDrawing(content);
      const actual = await bodyDrawing(content);
      expect(actual.usedEditor).toBe(false);
      expect(actual.html).toBe(expected);
    });
  }

  for (const [kind, content] of Object.entries(EDITOR_ONLY)) {
    it(`hands ${kind} to the editor`, async () => {
      const expected = await editorDrawing(content);
      const actual = await bodyDrawing(content, { editor: true });
      expect(actual.usedEditor).toBe(true);
      expect(actual.html).toBe(expected);
    });
  }

  it("shows inline HTML as text in thread comments, like the editor", async () => {
    const content = "<b>not bold</b> <img src=x onerror=alert(1)> `<i>code</i>` <https://a.b>";
    const expected = await editorDrawing(content, true);
    const actual = await bodyDrawing(content, { htmlAsText: true });
    expect(actual.usedEditor).toBe(false);
    expect(actual.html).toBe(expected);
  });
});

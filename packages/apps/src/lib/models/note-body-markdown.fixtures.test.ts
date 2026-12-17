import { describe, expect, it } from "vitest";
import { markdownToPlainText } from "@/lib/models/note-body-markdown";

/**
 * Pins the plain-text preview of note bodies (list previews, search, excerpts).
 * Expected values are what the `remove-markdown`-based implementation produced,
 * so a replacement must keep every row identical.
 */
const FIXTURES: ReadonlyArray<readonly [name: string, markdown: string, preview: string]> = [
  ["empty", "", ""],
  ["whitespace only", "   \n\n\t  ", ""],
  ["plain prose", "Just a plain sentence.", "Just a plain sentence."],
  [
    "dutch with diacritics",
    "Café-afspraak om 10:00 — één punt ✅",
    "Café-afspraak om 10:00 — één punt ✅",
  ],
  ["atx headings", "# H1\n## H2\n### H3 ###\n###### H6", "H1 H2 H3 H6"],
  ["heading without space", "#NoSpace", "#NoSpace"],
  ["setext headings", "Title\n=====\n\nSub\n---", "Title Sub"],
  ["bullets", "- one\n* two\n+ three", "one two three"],
  ["nested bullets", "- parent\n  - child\n    - grandchild", "parent child grandchild"],
  ["ordered list", "1. first\n2. second\n10. tenth", "first second tenth"],
  ["task list", "- [ ] open\n- [x] done\n- [X] DONE", "open done DONE"],
  ["nested task list", "- [ ] parent\n  - [x] child", "parent child"],
  ["bare checkbox", "Aug [ ] Bananen [x] Fruit", "Aug Bananen Fruit"],
  ["inline link", "See [the docs](https://example.com/a?b=c) now", "See the docs now"],
  ["link with title", '[text](https://example.com "Title")', "text"],
  ["reference link", "Read [this][ref].\n\n[ref]: https://example.com", "Read this."],
  ["autolink", "Go to <https://example.com/path> today", "Go to https://example.com/path today"],
  ["bracket then parenthetical", "See [Save] (the button)", "See [Save] (the button)"],
  ["bracket, blank line, parenthetical", "[label]\n\n(detail)", "[label] (detail)"],
  ["bare url", "Visit https://example.com/x_y_z today", "Visit https://example.com/x_y_z today"],
  ["image with alt", "![Alt text](https://example.com/a.png)", "Alt text"],
  ["image without alt", "Before ![](img.png) after", "Before after"],
  ["image inside link", "[![badge](b.svg)](https://ci.example.com)", "badge"],
  ["inline code", "Use `npm install` here", "Use npm install here"],
  ["inline code with stars", "Run `a*b*c` please", "Run abc please"],
  ["fenced code", "```js\nconst x = 1;\n```", "const x = 1;"],
  ["tilde fence", "~~~\nplain code\n~~~", "plain code ~"],
  ["indented code", "Text\n\n    indented code\n\nMore", "Text indented code More"],
  ["bold and italic", "**bold** *italic* ***both***", "bold italic both"],
  ["underscore emphasis", "__bold__ _italic_", "bold _italic_"],
  [
    "snake_case words",
    "keep snake_case_name and file_name.txt",
    "keep snake_case_name and file_name.txt",
  ],
  ["stars in math", "2 * 3 * 4 = 24", "2 * 3 * 4 = 24"],
  ["strikethrough", "~~gone~~ and ~single~", "gone and single"],
  ["blockquote", "> quoted line\n> second", "quoted line second"],
  ["nested blockquote", "> outer\n>> inner", "outer > inner"],
  ["horizontal rules", "above\n\n---\n\n***\n\n___\n\nbelow", "above below"],
  [
    "table",
    "| Col A | Col B |\n|-------|-------|\n| 1 | 2 |",
    "| Col A | Col B | |-------|-------| | 1 | 2 |",
  ],
  ["html tags", '<b>bold</b> and <span class="x">span</span>', "bold and span"],
  ["html comment", "Before <!-- hidden --> after", "Before after"],
  ["html br", "line<br>next<br/>last", "linenextlast"],
  ["comparison", "if a < b and c <= d", "if a < b and c <= d"],
  ["angle text", "x <y> z", "x z"],
  ["hard break backslash", "line one\\\nline two", "line one line two"],
  ["hard break spaces", "line one  \nline two", "line one line two"],
  ["trailing backslash only", "end\\", "end"],
  ["windows path", "keep C:\\dir\\file here", "keep C:\\dir\\file here"],
  [
    "escaped chars",
    "\\*not italic\\* and \\# not heading and \\_x\\_",
    "\\not italic\\ and \\# not heading and \\x\\",
  ],
  ["footnote", "Claim[^1].\n\n[^1]: Source text", "Claim."],
  [
    "mixed paragraph",
    "# Shopping\n\nBuy **milk**, [bread](https://shop.example) and `eggs`.\n\n- [ ] apples\n- [x] pears",
    "Shopping Buy milk, bread and eggs. apples pears",
  ],
  ["emoji and unicode", "🎉 **Feest** — 日本語 _tekst_", "🎉 Feest — 日本語 tekst"],
  ["many blank lines", "a\n\n\n\n\nb", "a b"],
  ["unmatched star", "a * b", "a * b"],
  ["unmatched bracket", "[not a link", "[not a link"],
];

describe("markdownToPlainText fixtures", () => {
  it.each(FIXTURES)("%s", (_name, markdown, preview) => {
    expect(markdownToPlainText(markdown)).toBe(preview);
  });
});

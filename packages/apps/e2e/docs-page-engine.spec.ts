import { expect, test, type Page } from "./helpers/live-test";
import {
  docsUrlForFile,
  loginToDocs,
  myDriveDocSearchPath,
  seedDocAtPath,
} from "./helpers/docs-live";

/**
 * Docs page engine (#3308): a page end inside a paragraph is a float before the pushed line.
 * Caret, selection and typing run through it as through one paragraph, a justified line before
 * it stays justified, and no text sits under a page end.
 */

const WORDS =
  "harbour lantern winter quiet silver reason market letter council bridge evening garden".split(
    " ",
  );

/** About `lines` lines of plain words, the same every run. */
function paragraph(seed: number, lines: number): string {
  const out: string[] = [];
  for (let i = 0; out.join(" ").length < lines * 80; i++) {
    out.push(WORDS[(seed * 7 + i * 5) % WORDS.length]);
  }
  return `${out.join(" ")}.`;
}

/** Long paragraphs, so page ends fall inside them; every other one justified. */
function document(): string {
  const blocks = ["# Page engine"];
  for (let i = 0; i < 24; i++) {
    const text = paragraph(i, 9);
    blocks.push(i % 2 ? `<p style="text-align: justify">${text}</p>` : text);
  }
  return `${blocks.join("\n\n")}\n`;
}

type Split = {
  /** Document position of the first character of the pushed line. */
  pos: number;
  justified: boolean;
  /**
   * Right edge of the last letter on the line before the page end, and on the paragraph's
   * first line, in screen px: lines of justified text end at the same edge.
   */
  lineRight: number;
  firstLineRight: number;
};

/** Every paragraph a page end splits, from the drawn spacers. */
async function splits(page: Page): Promise<Split[]> {
  return page.evaluate(() => {
    type View = { posAtDOM: (node: Node, offset: number) => number };
    const root = document.querySelector(".ProseMirror") as
      (HTMLElement & { editor?: { view: View } }) | null;
    if (!root?.editor) return [];
    const view = root.editor.view;
    const range = document.createRange();
    const charRect = (node: Text, at: number) => {
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      return range.getBoundingClientRect();
    };
    /** Right edge of the last non-space character in `node` at or before `end`. */
    const letterRight = (node: Text, end: number) => {
      for (let i = end; i >= 0; i--) if (node.data[i].trim()) return charRect(node, i).right;
      return NaN;
    };
    const out: Split[] = [];
    for (const spacer of Array.from(root.querySelectorAll("[data-page-engine-spacer]"))) {
      const block = spacer.closest(".ProseMirror > *") as HTMLElement;
      const next = spacer.nextSibling;
      if (!block || !next || !(next instanceof Text) || !next.length) continue;
      // The text before the spacer ends the line before the page end.
      const before = spacer.previousSibling;
      if (!(before instanceof Text) || before.length < 2) continue;
      // The paragraph's first line ends where the next character starts a lower line.
      const firstTop = charRect(before, 0).top;
      let firstEnd = 0;
      while (firstEnd + 1 < before.length && charRect(before, firstEnd + 1).top < firstTop + 2) {
        firstEnd++;
      }
      out.push({
        pos: view.posAtDOM(next, 0),
        justified: getComputedStyle(block).textAlign === "justify",
        lineRight: letterRight(before, before.length - 1),
        firstLineRight: letterRight(before, firstEnd),
      });
    }
    return out;
  });
}

async function selection(page: Page): Promise<{ from: number; to: number; text: string }> {
  return page.evaluate(() => {
    type State = {
      selection: { from: number; to: number };
      doc: { textBetween: (from: number, to: number) => string };
    };
    const root = document.querySelector(".ProseMirror") as HTMLElement & {
      editor: { state: State };
    };
    const { from, to } = root.editor.state.selection;
    return { from, to, text: root.editor.state.doc.textBetween(from, to) };
  });
}

async function setCaret(page: Page, pos: number): Promise<void> {
  await page.evaluate((at) => {
    const root = document.querySelector(".ProseMirror") as HTMLElement & {
      editor: { commands: { focus: () => void; setTextSelection: (pos: number) => void } };
    };
    root.editor.commands.focus();
    root.editor.commands.setTextSelection(at);
  }, pos);
}

test.describe("Docs page engine (live app)", () => {
  test("a page end inside a paragraph: caret, selection, typing, justified text", async ({
    browser,
  }) => {
    const apiPath = `/${myDriveDocSearchPath(`e2e-page-engine-${Date.now()}.md`)}`;
    const context = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    try {
      await loginToDocs(page);
      await seedDocAtPath(apiPath, document());
      await page.goto(docsUrlForFile(apiPath));
      await expect(page.locator(".ProseMirror.rm-with-pagination")).toBeVisible({
        timeout: 30_000,
      });
      await expect
        .poll(async () => (await splits(page)).length, { timeout: 30_000 })
        .toBeGreaterThan(1);
      const all = await splits(page);

      // A justified line before a page end reaches the right edge, as with the old engine.
      const justified = all.find((split) => split.justified);
      expect(justified, "a justified paragraph split by a page end").toBeTruthy();
      expect(Math.abs(justified!.firstLineRight - justified!.lineRight)).toBeLessThan(1);

      // Arrows step over the page end one character at a time.
      const { pos } = all[0];
      await setCaret(page, pos - 1);
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await selection(page)).from).toBe(pos);
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await selection(page)).from).toBe(pos + 1);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await expect.poll(async () => (await selection(page)).from).toBe(pos - 1);

      // Shift-selecting across the page end selects the text on both sides, nothing else.
      await page.keyboard.down("Shift");
      for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
      await page.keyboard.up("Shift");
      // The editor reads the browser's selection when its `selectionchange` arrives.
      await expect
        .poll(async () => {
          const { from, to } = await selection(page);
          return to - from;
        })
        .toBe(4);
      const selected = await selection(page);
      expect(selected.text).toHaveLength(4);

      // Typing at the start of the pushed line puts the text in the paragraph, and the page
      // end stays before that line.
      await setCaret(page, pos);
      await page.keyboard.type("Z");
      await expect
        .poll(() =>
          page.evaluate((at) => {
            const root = document.querySelector(".ProseMirror") as HTMLElement & {
              editor: { state: { doc: { textBetween: (a: number, b: number) => string } } };
            };
            return root.editor.state.doc.textBetween(at, at + 1);
          }, pos),
        )
        .toBe("Z");
      await expect.poll(async () => (await splits(page)).length).toBeGreaterThan(1);
    } finally {
      await context.close();
    }
  });

  test("no line of text sits under a page end", async ({ browser }) => {
    const apiPath = `/${myDriveDocSearchPath(`e2e-page-engine-ends-${Date.now()}.md`)}`;
    const context = await browser.newContext({
      storageState: "e2e/.auth/admin.json",
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    try {
      await loginToDocs(page);
      await seedDocAtPath(apiPath, document());
      await page.goto(docsUrlForFile(apiPath));
      await expect
        .poll(async () => (await splits(page)).length, { timeout: 30_000 })
        .toBeGreaterThan(1);
      const overlaps = await page.evaluate(() => {
        const root = document.querySelector(".ProseMirror") as HTMLElement;
        const bands = Array.from(root.querySelectorAll(".text-editor-page-chrome .breaker"))
          .map((el) => el.getBoundingClientRect())
          .slice(0, -1);
        const range = document.createRange();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let count = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          range.selectNodeContents(node);
          for (const line of Array.from(range.getClientRects())) {
            if (bands.some((band) => line.bottom > band.top + 1 && line.top < band.bottom - 1))
              count++;
          }
        }
        return count;
      });
      expect(overlaps).toBe(0);
    } finally {
      await context.close();
    }
  });
});

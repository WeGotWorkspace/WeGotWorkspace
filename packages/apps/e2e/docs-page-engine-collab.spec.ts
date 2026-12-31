// Docs page engine (#3308) with two people in one paged document, live carets on.
//
// The engine draws page ends as decorations (a float before a pushed line, a margin on a
// pushed box, the page ends in one widget); the other person's caret and selection are
// decorations from y-prosemirror. Here they meet: a remote caret right before and after a page
// end, in a paragraph split across pages and in a table row pushed to the next page; a remote
// selection across a page end; remote edits above the reader; both typing at one page end;
// a page break from the other person. Both views keep the same pages throughout.
import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { openUser, OWNER, putDoc, removeQuietly, TEAMMATE } from "./helpers/docs-matrix";
import { docsUrlForFile } from "./helpers/docs-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 240_000 });

const WORDS =
  "harbour lantern winter quiet silver reason market letter council bridge evening garden".split(
    " ",
  );

function paragraph(seed: number, lines: number): string {
  const out: string[] = [];
  for (let i = 0; out.join(" ").length < lines * 80; i++) {
    out.push(WORDS[(seed * 7 + i * 5) % WORDS.length]);
  }
  return `${out.join(" ")}.`;
}

/** Four A4 pages or so: long paragraphs, then a table long enough to cross a page end. */
function documentMarkdown(): string {
  const blocks = ["# Pages together"];
  for (let i = 0; i < 12; i++) blocks.push(`Paragraph ${i}: ${paragraph(i, 7)}`);
  const rows = ["| Item | Notes |", "| --- | --- |"];
  for (let i = 0; i < 40; i++) rows.push(`| Row ${i} | ${paragraph(i, 1)} |`);
  blocks.push(rows.join("\n"));
  for (let i = 12; i < 16; i++) blocks.push(`Paragraph ${i}: ${paragraph(i, 7)}`);
  return `${blocks.join("\n\n")}\n`;
}

type Person = {
  page: Page;
  context: BrowserContext;
  errors: string[];
  /** Saves refused with 412 while the other person saved: expected, the save path remerges. */
  refusedSaves: number;
  name: string;
};

/** The browser's own line for a refused save; the save path handles it (see docs-collab-*-412). */
const REFUSED_SAVE = /Failed to load resource: .*status of 412/;

/** Signed in with A4 pages as the default, cold cache, console errors collected. */
async function open(
  browser: Parameters<typeof openUser>[0],
  user: string,
  apiPath: string,
): Promise<Person> {
  const context = await openUser(browser, user, { viewport: { width: 1400, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem(
      "wgw.ui.docs.pageSetup",
      JSON.stringify({ format: "a4", orientation: "portrait" }),
    );
  });
  const page = await context.newPage();
  const person: Person = { page, context, errors: [], refusedSaves: 0, name: user };
  page.on("pageerror", (error) => person.errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (REFUSED_SAVE.test(message.text())) person.refusedSaves++;
    else person.errors.push(`console: ${message.text()}`);
  });
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator(".ProseMirror.text-editor-page-engine")).toBeVisible({
    timeout: 45_000,
  });
  await expect(page.locator(".ProseMirror")).toContainText("Paragraph 15:", { timeout: 45_000 });
  await expect.poll(() => pageCount(page), { timeout: 30_000 }).toBeGreaterThan(2);
  return person;
}

// --- reading the editor --------------------------------------------------------------------

type Root = HTMLElement & {
  editor: {
    state: {
      doc: {
        textBetween: (from: number, to: number, sep?: string) => string;
        toJSON: () => unknown;
        content: { size: number };
        descendants: (
          visit: (
            node: {
              type: { name: string };
              isTextblock: boolean;
              textContent: string;
              nodeSize: number;
            },
            pos: number,
          ) => boolean | void,
        ) => void;
      };
      selection: { from: number; to: number; head: number };
    };
    view: {
      coordsAtPos: (pos: number, side?: number) => { left: number; top: number; bottom: number };
      posAtDOM: (node: Node, offset: number) => number;
    };
    commands: {
      focus: () => boolean;
      setTextSelection: (at: number | { from: number; to: number }) => boolean;
      insertContentAt: (at: number, content: unknown) => boolean;
    };
    storage: { textEditorPageEngine?: { snapshot: { pageCount: number } | null } };
  };
};

function pageCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (document.querySelector(".ProseMirror") as Root).editor.storage.textEditorPageEngine?.snapshot
        ?.pageCount ?? 0,
  );
}

/** Per top-level block, the page of its top and bottom, read from the drawn page ends. */
function drawnPages(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as HTMLElement;
    const ends = Array.from(root.querySelectorAll(".text-editor-page-chrome .breaker"))
      .map((el) => el.getBoundingClientRect().bottom)
      .sort((a, b) => a - b);
    const pageOf = (y: number) => ends.filter((bottom) => bottom <= y + 0.5).length;
    return Array.from(root.children)
      .filter((el) => !el.hasAttribute("data-page-engine-widget"))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return `${pageOf(rect.top)}-${pageOf(rect.bottom - 1)}`;
      })
      .join(",");
  });
}

function docJson(page: Page): Promise<string> {
  return page.evaluate(() =>
    JSON.stringify((document.querySelector(".ProseMirror") as Root).editor.state.doc.toJSON()),
  );
}

/** Start of the first line pushed to the next page inside a paragraph, from the drawn floats. */
function splitLineStart(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as Root;
    for (const spacer of Array.from(root.querySelectorAll("[data-page-engine-spacer]"))) {
      if (!spacer.closest(".ProseMirror > p")) continue;
      const next = spacer.nextSibling;
      if (next instanceof Text && next.length > 4) return root.editor.view.posAtDOM(next, 0);
    }
    return -1;
  });
}

/** Start of the text of a table row moved to the next page. */
function pushedRowStart(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as Root;
    let row = root.querySelector("tr[data-page-push]");
    if (!row) {
      // The first row of a table that starts on the next page: the table's padding moved it.
      const table = root.querySelector("[data-page-pad]");
      row = table?.querySelector("tr") ?? null;
    }
    const text = row?.querySelector("td, th");
    const walker = text && document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const first = walker?.nextNode();
    return first ? root.editor.view.posAtDOM(first, 0) : -1;
  });
}

async function select(page: Page, from: number, to = from): Promise<void> {
  await page.evaluate(
    ({ from, to }) => {
      const root = document.querySelector(".ProseMirror") as Root;
      root.editor.commands.focus();
      root.editor.commands.setTextSelection({ from, to });
    },
    { from, to },
  );
}

type CaretCheck = {
  carets: number;
  labels: string[];
  /** Distance between the remote caret and where `pos` is drawn, in screen px. */
  dx: number;
  dy: number;
};

/** The remote caret in this view, against where `pos` is drawn here. */
function remoteCaretAt(page: Page, pos: number): Promise<CaretCheck> {
  return page.evaluate((at) => {
    const root = document.querySelector(".ProseMirror") as Root;
    const carets = Array.from(root.querySelectorAll(".collaboration-carets__caret"));
    const labels = carets.map(
      (caret) => caret.querySelector(".collaboration-carets__label")?.textContent ?? "",
    );
    if (carets.length !== 1) return { carets: carets.length, labels, dx: Infinity, dy: Infinity };
    const caret = carets[0].getBoundingClientRect();
    // A position at a line start is drawn at the start of that line, after the float.
    const before = root.editor.view.coordsAtPos(at, -1);
    const after = root.editor.view.coordsAtPos(at, 1);
    const dist = (c: { left: number; top: number }) => ({
      dx: Math.abs(c.left - caret.left),
      dy: Math.abs(c.top - caret.top),
    });
    const a = dist(before);
    const b = dist(after);
    const best = a.dx + a.dy <= b.dx + b.dy ? a : b;
    return { carets: 1, labels, ...best };
  }, pos);
}

async function expectRemoteCaret(viewer: Person, writer: Person, pos: number, what: string) {
  await expect
    .poll(
      async () => {
        const check = await remoteCaretAt(viewer.page, pos);
        return check.carets === 1 && check.dx < 3 && check.dy < 4;
      },
      { timeout: 15_000, message: `${writer.name}'s caret in ${viewer.name}'s view: ${what}` },
    )
    .toBe(true);
  const check = await remoteCaretAt(viewer.page, pos);
  expect(check.labels.join("")).not.toBe("");
}

/** Both views show the same document and the same pages. */
async function expectSamePages(a: Person, b: Person, message: string) {
  await expect
    .poll(async () => (await docJson(a.page)) === (await docJson(b.page)), {
      timeout: 30_000,
      message: `${message}: same document`,
    })
    .toBe(true);
  await expect
    .poll(
      async () => {
        const [pa, pb, da, db] = await Promise.all([
          pageCount(a.page),
          pageCount(b.page),
          drawnPages(a.page),
          drawnPages(b.page),
        ]);
        return pa === pb && da === db;
      },
      { timeout: 30_000, message: `${message}: same page count and breaks` },
    )
    .toBe(true);
}

/** Exactly one remote caret in each view (one other person). */
async function expectOneCaretEach(a: Person, b: Person) {
  for (const person of [a, b]) {
    await expect(person.page.locator(".ProseMirror .collaboration-carets__caret")).toHaveCount(1);
  }
}

function paste(page: Page, text: string): Promise<void> {
  return page.evaluate((plain) => {
    const data = new DataTransfer();
    data.setData("text/plain", plain);
    document
      .querySelector(".ProseMirror")
      ?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
  }, text);
}

/** Position at `offset` characters into the paragraph that starts with `prefix`. */
function inParagraph(page: Page, prefix: string, offset: number): Promise<number> {
  return page.evaluate(
    ({ prefix, offset }) => {
      const root = document.querySelector(".ProseMirror") as Root;
      let found = -1;
      root.editor.state.doc.descendants((node, pos) => {
        if (found >= 0) return false;
        if (node.isTextblock && node.textContent.startsWith(prefix)) found = pos + 1 + offset;
        return !node.isTextblock;
      });
      return found;
    },
    { prefix, offset },
  );
}

function paragraphText(page: Page, prefix: string): Promise<string> {
  return page.evaluate((start) => {
    const root = document.querySelector(".ProseMirror") as Root;
    let text = "";
    root.editor.state.doc.descendants((node) => {
      if (node.isTextblock && node.textContent.startsWith(start)) text = node.textContent;
      return !node.isTextblock;
    });
    return text;
  }, prefix);
}

/**
 * The page the paragraph starting with `prefix` starts on, as drawn. Found through the
 * document, not the DOM text: a remote caret's name label can sit inside the paragraph.
 */
async function pageOfParagraph(page: Page, prefix: string): Promise<number> {
  return (await paragraphPlace(page, prefix)).page;
}

/**
 * The page the paragraph starts on, how far below that page's top it starts and its own top
 * margin (screen px).
 */
function paragraphPlace(
  page: Page,
  prefix: string,
): Promise<{ page: number; below: number; margin: number }> {
  return page.evaluate((start) => {
    const root = document.querySelector(".ProseMirror") as Root & {
      editor: { view: { nodeDOM: (pos: number) => Node | null } };
    };
    let at = -1;
    root.editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.textContent.startsWith(start)) at = pos;
      return at < 0 && !node.isTextblock;
    });
    const block = at >= 0 ? root.editor.view.nodeDOM(at) : null;
    if (!(block instanceof Element)) return { page: -1, below: NaN, margin: NaN };
    const ends = Array.from(root.querySelectorAll(".text-editor-page-chrome .breaker"))
      .map((el) => el.getBoundingClientRect().bottom)
      .sort((a, b) => a - b);
    const top = block.getBoundingClientRect().top;
    const above = ends.filter((bottom) => bottom <= top + 0.5);
    const scale = root.getBoundingClientRect().width / root.offsetWidth || 1;
    return {
      page: above.length,
      below: above.length ? top - above[above.length - 1] : NaN,
      margin: (parseFloat(getComputedStyle(block).marginTop) || 0) * scale,
    };
  }, prefix);
}

// --- the test ------------------------------------------------------------------------------

test.describe("Docs page engine: two people, live carets", () => {
  test("carets, selections, edits above, typing at one page end, a page break", async ({
    browser,
  }) => {
    const apiPath = `/groups/team/e2e-page-engine-collab-${Date.now()}.md`;
    const people: Person[] = [];
    try {
      await putDoc(OWNER, apiPath, documentMarkdown());
      const a = await open(browser, OWNER, apiPath);
      people.push(a);
      const b = await open(browser, TEAMMATE, apiPath);
      people.push(b);
      await expectSamePages(a, b, "after opening");

      // 1. B's caret right before, at and after a page end inside a paragraph, then in a table
      //    row moved to the next page; A sees it there, with B's name.
      const split = await splitLineStart(b.page);
      expect(split, "a paragraph split by a page end").toBeGreaterThan(0);
      for (const [pos, what] of [
        [split - 1, "just before a page end"],
        [split, "at the start of the line after a page end"],
        [split + 1, "just after a page end"],
      ] as const) {
        await select(b.page, pos);
        await expectRemoteCaret(a, b, pos, what);
      }
      const row = await pushedRowStart(b.page);
      expect(row, "a table row moved to the next page").toBeGreaterThan(0);
      await select(b.page, row);
      await expectRemoteCaret(a, b, row, "in a table row moved to the next page");

      // A selection across the page end: drawn on both sides, holding exactly the selected text.
      await select(b.page, split - 6, split + 6);
      const selected = await b.page.evaluate(
        ({ from, to }) =>
          (document.querySelector(".ProseMirror") as Root).editor.state.doc.textBetween(from, to),
        { from: split - 6, to: split + 6 },
      );
      await expect
        .poll(() =>
          a.page.evaluate(() =>
            Array.from(document.querySelectorAll(".ProseMirror .collaboration-carets__selection"))
              .map((el) => el.textContent)
              .join(""),
          ),
        )
        .toBe(selected);
      const sides = await a.page.evaluate(() => {
        const spans = Array.from(
          document.querySelectorAll(".ProseMirror .collaboration-carets__selection"),
        );
        const tops = spans.flatMap((span) =>
          Array.from(span.getClientRects()).map((rect) => Math.round(rect.top)),
        );
        return new Set(tops).size;
      });
      expect(
        sides,
        "the selection is drawn on the line before and after the page end",
      ).toBeGreaterThanOrEqual(2);
      await expectOneCaretEach(a, b);

      // 2. B types and pastes paragraphs above A's caret, enough to move A's paragraph a page
      //    down, while A keeps typing. A's text lands where A's caret was, in order.
      const target = "Paragraph 9:";
      const startPage = await pageOfParagraph(a.page, target);
      await select(a.page, await inParagraph(a.page, target, 20));
      await select(b.page, await inParagraph(b.page, "Paragraph 0:", 0));
      const typedByA = " typed-by-A-while-B-edits-above";
      const pasted = Array.from(
        { length: 10 },
        (_, i) => `Pasted ${i}: ${paragraph(i + 40, 6)}`,
      ).join("\n\n");
      await Promise.all([
        a.page.keyboard.type(typedByA, { delay: 60 }),
        (async () => {
          await b.page.keyboard.type("Inserted by B. ", { delay: 30 });
          await b.page.keyboard.press("Enter");
          await paste(b.page, `${pasted}\n\n`);
        })(),
      ]);
      await expectSamePages(a, b, "after B's edits above A");
      expect(await paragraphText(a.page, target)).toBe(
        `${target} ${paragraph(9, 7)}`.slice(0, 20) +
          typedByA +
          `${target} ${paragraph(9, 7)}`.slice(20),
      );
      expect(await pageOfParagraph(a.page, target)).toBeGreaterThan(startPage);
      // A's caret is still right after what A typed.
      expect(
        await a.page.evaluate(
          () => (document.querySelector(".ProseMirror") as Root).editor.state.selection.head,
        ),
      ).toBe((await inParagraph(a.page, target, 20)) + typedByA.length);
      await expectOneCaretEach(a, b);

      // 3. Both type at once on either side of one page end for a few seconds.
      const end = await splitLineStart(a.page);
      expect(end).toBeGreaterThan(0);
      await select(a.page, end - 3);
      await select(b.page, end + 3);
      const typeFor = async (page: Page, word: string) => {
        const until = Date.now() + 4_000;
        for (let i = 0; Date.now() < until; i++)
          await page.keyboard.type(`${word}${i} `, { delay: 35 });
      };
      await Promise.all([typeFor(a.page, "a"), typeFor(b.page, "b")]);
      await expectSamePages(a, b, "after typing at one page end together");
      await expectOneCaretEach(a, b);
      for (const [viewer, writer] of [
        [a, b],
        [b, a],
      ] as const) {
        const head = await writer.page.evaluate(
          () => (document.querySelector(".ProseMirror") as Root).editor.state.selection.head,
        );
        await expectRemoteCaret(viewer, writer, head, "after typing together");
      }

      // 4. A page break from B moves the text after it to the next page in A's view.
      const second = "Paragraph 2:";
      const before = await pageOfParagraph(a.page, second);
      await select(
        b.page,
        (await inParagraph(b.page, "Paragraph 1:", 0)) +
          (await paragraphText(b.page, "Paragraph 1:")).length,
      );
      await b.page.evaluate(() => {
        const root = document.querySelector(".ProseMirror") as HTMLElement & {
          editor: { commands: { setPageBreak: () => boolean } };
        };
        root.editor.commands.setPageBreak();
      });
      await expect(a.page.locator('.ProseMirror > [data-type="page-break"]')).toHaveCount(1, {
        timeout: 15_000,
      });
      await expectSamePages(a, b, "after B's page break");
      await expect.poll(() => pageOfParagraph(a.page, second)).toBe(before + 1);
      // At the top of its page: below the page's top by its own margin only.
      const place = await paragraphPlace(a.page, second);
      expect(
        Math.abs(place.below - place.margin),
        "the paragraph after the break starts at the top of its page",
      ).toBeLessThan(2);

      // 5. No duplicate or lost carets, no errors.
      await expectOneCaretEach(a, b);
      test.info().annotations.push({
        type: "saves refused with 412 (remerged by the save path)",
        description: String(a.refusedSaves + b.refusedSaves),
      });
      expect(a.errors, "console errors in A").toEqual([]);
      expect(b.errors, "console errors in B").toEqual([]);
    } finally {
      for (const person of people) await person.context.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });
});

// Three browsers type in one Doc at the same time: every one keeps saving.
//
// Found by the collab mesh scaling spike: with two or more people typing, saves
// race on the sidecar ETag and some get 412. The client reloaded and merged once,
// and when that second PUT was refused too, a one-shot flag stayed set: every
// later save of that browser was refused with the same stale ETag, every 30 s,
// for the rest of the session. Its text reached the file only through another
// browser's save.
//
// Here three browsers (owner, teammate, and the owner's second device) type
// their own line at once for a while. Afterwards every browser's last save must
// have landed, and the file holds all three lines.
import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { openUser, OWNER, putDoc, readDoc, removeQuietly, TEAMMATE } from "./helpers/docs-matrix";
import { docsUrlForFile } from "./helpers/docs-live";

const TYPING_MS = Number(process.env.WGW_E2E_CONCURRENT_TYPING_MS ?? 15_000);

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 120_000 + TYPING_MS });

type SaveLog = { statuses: number[] };

/** Records the status of every PUT that saves this document. */
function watchSaves(page: Page, fileName: string): SaveLog {
  const log: SaveLog = { statuses: [] };
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "PUT") return;
    if (!decodeURIComponent(request.url()).includes(fileName)) return;
    log.statuses.push(response.status());
  });
  return log;
}

type EditorRoot = HTMLElement & {
  editor?: {
    state: {
      doc: {
        descendants: (
          visit: (
            node: { isTextblock: boolean; textContent: string; nodeSize: number },
            pos: number,
          ) => void,
        ) => void;
      };
    };
    commands: { focus: (at: number) => boolean };
  };
};

/** Puts the caret at the end of the paragraph that reads `slot`: one paragraph per person. */
async function caretInSlot(page: Page, slot: string): Promise<void> {
  const editor = page.locator(".ProseMirror[contenteditable='true']").first();
  await editor.waitFor({ timeout: 30_000 });
  await editor.click();
  await expect
    .poll(
      () =>
        page.evaluate((text) => {
          const root = document.querySelector(".ProseMirror") as EditorRoot | null;
          let end = -1;
          root?.editor?.state.doc.descendants((node, pos) => {
            if (node.isTextblock && node.textContent === text) end = pos + node.nodeSize - 1;
          });
          return end >= 0 && (root?.editor?.commands.focus(end) ?? false);
        }, slot),
      { timeout: 30_000, message: `the editor shows the paragraph "${slot}"` },
    )
    .toBe(true);
}

/** Types `word` followed by a counter until `until`, so saves keep firing. */
async function keepTyping(page: Page, word: string, until: number): Promise<string> {
  let typed = word;
  await page.keyboard.type(word, { delay: 40 });
  for (let i = 1; Date.now() < until; i += 1) {
    const chunk = ` ${i}`;
    await page.keyboard.type(chunk, { delay: 40 });
    typed += chunk;
  }
  return typed;
}

const ok = (status: number) => status >= 200 && status < 300;

test.describe("Docs: three people type in one document at once", () => {
  test("every browser's saves keep landing after a 412", async ({ browser }) => {
    const contexts: BrowserContext[] = [];
    const stamp = `${Date.now()}`;
    const fileName = `e2e-concurrent-typing-${stamp}.md`;
    const apiPath = `/groups/team/${fileName}`;
    try {
      const people = [
        { user: OWNER, slot: "Slot A.", word: `Owner-${stamp}` },
        { user: TEAMMATE, slot: "Slot B.", word: `Teammate-${stamp}` },
        { user: OWNER, slot: "Slot C.", word: `Second-${stamp}` },
      ];
      const slots = people.map((person) => person.slot).join("\n\n");
      await putDoc(OWNER, apiPath, `# Concurrent typing\n\n${slots}\n`);
      const sessions = await Promise.all(
        people.map(async (person) => {
          const context = await openUser(browser, person.user);
          contexts.push(context);
          const page = await context.newPage();
          const saves = watchSaves(page, fileName);
          await page.goto(docsUrlForFile(apiPath));
          await caretInSlot(page, person.slot);
          return { ...person, page, saves };
        }),
      );

      // Let the room link before typing, so all three edit one shared document.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      const until = Date.now() + TYPING_MS;
      const typed = await Promise.all(sessions.map((s) => keepTyping(s.page, ` ${s.word}`, until)));

      await expect
        .poll(
          async () => {
            const saved = (await readDoc(OWNER, apiPath)) ?? "";
            return typed.map((line) => saved.includes(line));
          },
          { timeout: 45_000, message: "the file holds every browser's whole line" },
        )
        .toEqual([true, true, true]);

      // A stuck browser keeps sending 412 every 30 s; a healthy one ends on a 2xx.
      await expect
        .poll(() => sessions.map((s) => ok(s.saves.statuses.at(-1) ?? 0)), {
          timeout: 45_000,
          message: "every browser's last save landed",
        })
        .toEqual([true, true, true]);

      const refused = sessions.reduce(
        (sum, s) => sum + s.saves.statuses.filter((status) => status === 412).length,
        0,
      );
      test.info().annotations.push({
        type: "saves",
        description: sessions.map((s) => `${s.slot} ${s.saves.statuses.join(" ")}`).join(" | "),
      });
      test.info().annotations.push({ type: "refused (412)", description: String(refused) });
    } finally {
      await removeQuietly(OWNER, [apiPath]);
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});

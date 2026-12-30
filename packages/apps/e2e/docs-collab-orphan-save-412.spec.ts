import type { Browser, BrowserContext, Page } from "playwright";
import { expect, test } from "./helpers/live-test";
import {
  docsUrlForFile,
  docTokenOnServer,
  expectEditorContains,
  myDriveDocSearchPath,
} from "./helpers/docs-live";
import { uploadMarkdown } from "./helpers/rtc-chaos";

/**
 * #3215 + #3247 on both save wires (#2446 phase 1): a typist closes before its save lands, so
 * the remaining peer saves the line (orphan save). That peer's first PUT is refused once with
 * a 412, as when someone else saved in between. The bounded remerge reloads, merges and saves
 * again: the line lands, the last save is a 2xx, and no conflict prompt shows.
 */

test.describe.configure({ timeout: 120_000 });

const LEGACY_FLAG = "wgw.collab.legacySave";

type Client = { context: BrowserContext; page: Page };

type SaveLog = { statuses: number[]; folds: number; fullSaves: number };

async function openClient(browser: Browser, legacy: boolean): Promise<Client> {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  if (legacy) {
    await context.addInitScript((key) => localStorage.setItem(key, "1"), LEGACY_FLAG);
  }
  // Remembers every dialog that ever opened, so a prompt that came and went still counts.
  await context.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __dialogs: string[] }).__dialogs = seen;
    new MutationObserver(() => {
      for (const node of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
        const text = (node.textContent ?? "").trim().slice(0, 120);
        if (!seen.includes(text)) seen.push(text);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  return { context, page: await context.newPage() };
}

/** Records the status and wire of every PUT that saves the document. */
function watchSaves(page: Page): SaveLog {
  const log: SaveLog = { statuses: [], folds: 0, fullSaves: 0 };
  page.on("response", (response) => {
    const request = response.request();
    const method = request.headers()["x-http-method-override"] ?? request.method();
    if (method !== "PUT" || !request.url().includes("/files/collaboration")) return;
    log.statuses.push(response.status());
    if (request.headers()["x-wgw-collab-epoch"]) log.folds += 1;
    else log.fullSaves += 1;
  });
  return log;
}

async function openDoc(page: Page, apiPath: string): Promise<void> {
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

/** A new paragraph at the very end; Cmd+End does not move the caret on macOS Chromium. */
async function typeLineAtEnd(page: Page, text: string): Promise<void> {
  await page.locator('.ProseMirror[contenteditable="true"]').first().click();
  await page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      (HTMLElement & { editor?: { commands: { focus: (at: "end") => boolean } } }) | null;
    root?.editor?.commands.focus("end");
  });
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(text);
}

for (const wire of ["fold", "legacy"] as const) {
  test(`${wire} wire: an orphan save refused once with 412 lands through the remerge`, async ({
    browser,
  }) => {
    const stamp = Date.now();
    const apiPath = `/${myDriveDocSearchPath(`orphan-412-${wire}-${stamp}.md`)}`;
    await uploadMarkdown(apiPath, "Orphan save 412\n\nThe uploaded line.");
    const legacy = wire === "legacy";
    const typist = await openClient(browser, legacy);
    const peer = await openClient(browser, legacy);
    try {
      // The typist's save never reaches the server.
      await typist.page.route("**/files/collaboration**", (route) =>
        route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.fallback(),
      );
      // Once armed, the peer's next save is refused once, as if another save had landed in
      // between.
      let armed = false;
      let refused = 0;
      await peer.page.route("**/files/collaboration**", async (route) => {
        const request = route.request();
        const method = request.headers()["x-http-method-override"] ?? request.method();
        if (method !== "PUT" || !armed || refused > 0) return route.fallback();
        refused += 1;
        return route.fulfill({
          status: 412,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "The document changed since it was read.",
            status: 412,
            code: "precondition_failed",
            error: "precondition_failed",
          }),
        });
      });
      const saves = watchSaves(peer.page);

      await openDoc(typist.page, apiPath);
      await openDoc(peer.page, apiPath);
      // The peer's own save first, so the server stores a state: a real 412 means it moved.
      const seed = `PEER-SEED-${stamp}`;
      await typeLineAtEnd(peer.page, seed);
      await expect
        .poll(() => docTokenOnServer(peer.page, apiPath, seed), { timeout: 30_000 })
        .toBe(true);
      await expectEditorContains(typist.page, seed);
      await expect
        .poll(() => saves.statuses.at(-1) ?? 0, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(200);
      saves.statuses.length = 0;
      saves.folds = 0;
      saves.fullSaves = 0;
      armed = true;

      const token = `ORPHAN-412-${wire.toUpperCase()}-${stamp}`;
      await typeLineAtEnd(typist.page, token);
      await expectEditorContains(peer.page, token);
      await typist.context.close();

      await expect
        .poll(() => docTokenOnServer(peer.page, apiPath, token), {
          timeout: 45_000,
          message: `${token} lands after one refused save`,
        })
        .toBe(true);
      await expect
        .poll(() => saves.statuses.at(-1) ?? 0, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(200);
      const statuses = saves.statuses.join(" ");
      test.info().annotations.push({ type: "PUT statuses", description: statuses });
      console.log(`[${wire}] peer PUT statuses after the typist left: ${statuses}`);

      expect(refused).toBe(1);
      expect(saves.statuses[0]).toBe(412);
      const last = saves.statuses.at(-1)!;
      expect(last >= 200 && last < 300).toBe(true);
      // Bounded: one refusal, then the remerge's save; no loop of 412s.
      expect(saves.statuses.filter((status) => status === 412)).toHaveLength(1);
      if (legacy) expect(saves.folds).toBe(0);
      else expect(saves.fullSaves).toBe(0);

      const dialogs = await peer.page.evaluate(
        () => (window as unknown as { __dialogs: string[] }).__dialogs,
      );
      expect(dialogs).toEqual([]);
      const text = await peer.page.locator(".ProseMirror").innerText();
      expect(text.split(token).length - 1).toBe(1);
    } finally {
      await typist.context.close().catch(() => undefined);
      await peer.context.close();
    }
  });
}

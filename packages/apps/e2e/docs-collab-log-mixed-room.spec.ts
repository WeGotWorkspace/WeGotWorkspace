import type { Browser, BrowserContext, Page, Request } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import {
  appendToActiveDocBody,
  docsUrlForFile,
  expectEditorContains,
  myDriveDocSearchPath,
  waitForDocSaved,
} from "./helpers/docs-live";
import { uploadMarkdown } from "./helpers/rtc-chaos";
import {
  loginToNotes,
  NOTE_EDITOR,
  openSeededNote,
  seedNoteWithToken,
  waitForNoteSaved,
} from "./helpers/notes-live";
import { expectFileHas, openSheet, putSheet, typeInto, ycsv } from "./helpers/sheets-live";

/**
 * #2446 phase 1 (#3166): an old client (legacy `format=yjs` load and full-state
 * save) and a new client (log load and fold) share one document that already
 * had a stored base before the new client ever opened it. Both edit, both
 * reload: no text is lost or duplicated, and the text file holds every edit.
 */

const LEGACY_FLAG = "wgw.collab.legacySave";

type Wire = { logLoads: number; legacyLoads: number; folds: number; fullSaves: number };

async function openClient(
  browser: Browser,
  legacy: boolean,
): Promise<{ context: BrowserContext; page: Page; wire: Wire }> {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  if (legacy) {
    await context.addInitScript((key) => localStorage.setItem(key, "1"), LEGACY_FLAG);
  }
  const page = await context.newPage();
  const wire: Wire = { logLoads: 0, legacyLoads: 0, folds: 0, fullSaves: 0 };
  page.on("request", (request: Request) => {
    const url = request.url();
    // The collab resources: Docs and Sheets files, a note, a task's text.
    if (
      !/\/files\/collaboration|\/notes\/items\/[^/?]+(\?|$)|\/tasks\/items\/[^/?]+\/text/.test(url)
    ) {
      return;
    }
    if (request.method() === "GET" && url.includes("format=yjs_log")) wire.logLoads += 1;
    // An offline pinning read (`&fallback=markdown`) stays on the legacy wire by design.
    else if (
      request.method() === "GET" &&
      /format=yjs(&|$)/.test(url) &&
      !url.includes("fallback=")
    ) {
      wire.legacyLoads += 1;
    }
    if (request.method() === "PUT") {
      if (request.headers()["x-wgw-collab-epoch"]) wire.folds += 1;
      else wire.fullSaves += 1;
    }
  });
  return { context, page, wire };
}

async function openDoc(page: Page, apiPath: string): Promise<void> {
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

async function storedText(page: Page, apiPath: string): Promise<string> {
  return page.evaluate(async (path) => {
    const accessToken = localStorage.getItem("wgw.api.access_token");
    const response = await fetch(`/api/v1/files/content?path=${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.ok ? response.text() : "";
  }, apiPath);
}

/** Types at the very end of the note. `End` alone stops at a wrapped line's end. */
async function appendToNote(page: Page, text: string): Promise<void> {
  const editor = page.locator(NOTE_EDITOR);
  // Place the caret only once the live editor holds a settled text: a caret set
  // while the joined state still lands moves with it and splits the earlier line.
  await expect(page.locator("[data-note-body-standin]")).toHaveCount(0);
  let last = "";
  await expect
    .poll(
      async () => {
        const now = await editor.innerText();
        const settled = now === last;
        last = now;
        return settled;
      },
      { intervals: [500], timeout: 20_000 },
    )
    .toBe(true);
  await editor.click();
  // Cmd+End does not move a contenteditable caret on macOS; set the selection.
  await editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await editor.pressSequentially(text, { delay: 20 });
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

test("a legacy tab and a fold tab edit one document that had a stored base", async ({
  browser,
}) => {
  const stamp = Date.now();
  const fileName = `log-mixed-${stamp}.md`;
  const apiPath = `/${myDriveDocSearchPath(fileName)}`;
  await uploadMarkdown(apiPath, "Mixed room\n\nThe uploaded line.");

  // An old client opens first and saves: the document has a base before any new client.
  const legacy = await openClient(browser, true);
  await openDoc(legacy.page, apiPath);
  const before = `LEGACY-BEFORE-${stamp}`;
  await appendToActiveDocBody(legacy.page, ` ${before}`);
  await waitForDocSaved(legacy.page, apiPath, before);
  expect(legacy.wire.fullSaves).toBeGreaterThan(0);

  // The new client loads base plus log and shows what the old client saved.
  const fresh = await openClient(browser, false);
  await openDoc(fresh.page, apiPath);
  await expectEditorContains(fresh.page, before);
  const newOne = `NEW-ONE-${stamp}`;
  await appendToActiveDocBody(fresh.page, ` ${newOne}`);
  await waitForDocSaved(fresh.page, apiPath, newOne);

  // Both edit at once.
  const legacyTwo = `LEGACY-TWO-${stamp}`;
  const newTwo = `NEW-TWO-${stamp}`;
  await Promise.all([
    appendToActiveDocBody(legacy.page, ` ${legacyTwo}`),
    appendToActiveDocBody(fresh.page, ` ${newTwo}`),
  ]);
  await waitForDocSaved(fresh.page, apiPath, legacyTwo);
  await waitForDocSaved(fresh.page, apiPath, newTwo);

  // Each wire did what it should: the old client never folded, the new one never full-saved.
  expect(legacy.wire.folds).toBe(0);
  expect(legacy.wire.logLoads).toBe(0);
  expect(fresh.wire.folds).toBeGreaterThan(0);
  expect(fresh.wire.fullSaves).toBe(0);
  expect(fresh.wire.legacyLoads).toBe(0);
  expect(fresh.wire.logLoads).toBeGreaterThan(0);

  // Both reload: nothing lost, nothing doubled, on screen and in the text file.
  const tokens = [before, newOne, legacyTwo, newTwo];
  await Promise.all([legacy.page.reload(), fresh.page.reload()]);
  for (const client of [legacy, fresh]) {
    await expect(client.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
      timeout: 30_000,
    });
    for (const token of tokens) {
      await expect
        .poll(async () => count(await client.page.locator(".ProseMirror").innerText(), token))
        .toBe(1);
    }
  }
  const text = await storedText(fresh.page, apiPath);
  for (const token of tokens) expect(count(text, token)).toBe(1);

  // One more edit from the reloaded new client still lands.
  const after = `NEW-AFTER-RELOAD-${stamp}`;
  await appendToActiveDocBody(fresh.page, ` ${after}`);
  await waitForDocSaved(fresh.page, apiPath, after);
  await expectEditorContains(legacy.page, after);

  await legacy.context.close();
  await fresh.context.close();
});

test("fold clients: a second tab, an offline peer, a reload mid-save and a large paste", async ({
  browser,
}) => {
  const stamp = Date.now();
  const apiPath = `/${myDriveDocSearchPath(`log-fold-${stamp}.md`)}`;
  await uploadMarkdown(apiPath, "Fold room\n\nStart.");

  const first = await openClient(browser, false);
  await openDoc(first.page, apiPath);
  // A second tab of the same browser (shared IndexedDB and tab channel).
  const secondTab = await first.context.newPage();
  await openDoc(secondTab, apiPath);
  const fromTab = `SECOND-TAB-${stamp}`;
  await appendToActiveDocBody(secondTab, ` ${fromTab}`);
  await waitForDocSaved(first.page, apiPath, fromTab);
  await expectEditorContains(first.page, fromTab);

  // A peer goes offline, types, and comes back.
  const peer = await openClient(browser, false);
  await openDoc(peer.page, apiPath);
  await peer.context.setOffline(true);
  const offline = `OFFLINE-PEER-${stamp}`;
  await appendToActiveDocBody(peer.page, ` ${offline}`);
  const online = `ONLINE-WHILE-PEER-AWAY-${stamp}`;
  await appendToActiveDocBody(first.page, ` ${online}`);
  await waitForDocSaved(first.page, apiPath, online);
  await peer.context.setOffline(false);
  await waitForDocSaved(first.page, apiPath, offline);

  // A reload right after typing, before the save delay ends. The line lives on
  // in the peer's copy; the next edit after the reload saves it with its own.
  // (Today a peer does not save a line it only received, on either wire, so
  // without that next edit the line waits for one; tracked separately.)
  const midSave = `RELOAD-MID-SAVE-${stamp}`;
  await appendToActiveDocBody(first.page, ` ${midSave}`);
  await first.page.reload();
  await expect(first.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expectEditorContains(first.page, midSave);
  const afterReload = `AFTER-RELOAD-${stamp}`;
  await appendToActiveDocBody(first.page, ` ${afterReload}`);
  await waitForDocSaved(peer.page, apiPath, afterReload);
  await waitForDocSaved(peer.page, apiPath, midSave);

  // A large paste: about 300 KB in one go.
  const big = `PASTE-${stamp}-` + "lorem ipsum dolor sit amet ".repeat(11_000);
  const pasteEnd = `PASTE-END-${stamp}`;
  const editor = first.page.locator(".ProseMirror");
  await editor.click();
  await editor.press("End");
  await first.page.keyboard.insertText(` ${big}${pasteEnd}`);
  await waitForDocSaved(peer.page, apiPath, pasteEnd);

  // Everyone reloads; every edit is there once.
  const tokens = [fromTab, offline, online, midSave, afterReload, pasteEnd];
  await Promise.all([first.page.reload(), secondTab.reload(), peer.page.reload()]);
  for (const page of [first.page, secondTab, peer.page]) {
    await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
      timeout: 30_000,
    });
    for (const token of tokens) {
      await expect
        .poll(async () => count(await page.locator(".ProseMirror").innerText(), token), {
          timeout: 30_000,
        })
        .toBe(1);
    }
  }
  const text = await storedText(peer.page, apiPath);
  for (const token of tokens) expect(count(text, token)).toBe(1);
  expect(first.wire.fullSaves + peer.wire.fullSaves).toBe(0);
  expect(first.wire.folds + peer.wire.folds).toBeGreaterThan(0);

  await first.context.close();
  await peer.context.close();
});

test("a legacy and a fold client share a note and a spreadsheet", async ({ browser }) => {
  const stamp = Date.now();
  const legacy = await openClient(browser, true);
  const fresh = await openClient(browser, false);

  // Notes: the legacy client saves first, so the note has a stored state.
  const seed = `NOTE-SEED-${stamp}`;
  await loginToNotes(legacy.page);
  await seedNoteWithToken(legacy.page, seed);
  await openSeededNote(legacy.page, seed);
  const legacyNote = `NOTE-LEGACY-${stamp}`;
  await appendToNote(legacy.page, ` ${legacyNote}`);
  await waitForNoteSaved(legacy.page, legacyNote);
  await loginToNotes(fresh.page);
  await openSeededNote(fresh.page, seed);
  await expect(fresh.page.locator(NOTE_EDITOR)).toContainText(legacyNote, { timeout: 20_000 });
  const freshNote = `NOTE-FOLD-${stamp}`;
  await appendToNote(fresh.page, ` ${freshNote}`);
  await waitForNoteSaved(fresh.page, freshNote);
  await Promise.all([legacy.page.reload(), fresh.page.reload()]);
  for (const [label, page] of [
    ["legacy", legacy.page],
    ["fold", fresh.page],
  ] as const) {
    await openSeededNote(page, seed);
    for (const token of [legacyNote, freshNote]) {
      await expect
        .poll(async () => count(await page.locator(NOTE_EDITOR).innerText(), token), {
          timeout: 20_000,
          message: `${label} tab shows ${token} once`,
        })
        .toBe(1);
    }
  }

  // Sheets: a stored base from the legacy client, then edits from both.
  const sheetPath = `/${myDriveDocSearchPath(`log-mixed-${stamp}.ycsv`)}`;
  await putSheet(
    "admin",
    sheetPath,
    ycsv(
      "Blad1",
      [{ ref: "naam" }, { ref: "aantal" }],
      [
        ["appel", "1"],
        ["peer", ""],
        ["kiwi", ""],
      ],
    ),
  );
  await openSheet(legacy.page, sheetPath);
  await typeInto(legacy.page, "aantal2", "21");
  await expectFileHas("admin", sheetPath, ["peer,21"]);
  await openSheet(fresh.page, sheetPath);
  await typeInto(fresh.page, "aantal3", "33");
  await expectFileHas("admin", sheetPath, ["appel,1", "peer,21", "kiwi,33"]);
  await typeInto(legacy.page, "aantal1", "11");
  await expectFileHas("admin", sheetPath, ["appel,11", "peer,21", "kiwi,33"]);
  await Promise.all([legacy.page.reload(), fresh.page.reload()]);
  await openSheet(fresh.page, sheetPath);
  await typeInto(fresh.page, "naam1", "appelsap");
  await expectFileHas("admin", sheetPath, ["appelsap,11", "peer,21", "kiwi,33"]);

  expect(legacy.wire.folds).toBe(0);
  expect(legacy.wire.logLoads).toBe(0);
  expect(fresh.wire.fullSaves).toBe(0);
  expect(fresh.wire.legacyLoads).toBe(0);
  expect(fresh.wire.folds).toBeGreaterThan(1);

  await legacy.context.close();
  await fresh.context.close();
});

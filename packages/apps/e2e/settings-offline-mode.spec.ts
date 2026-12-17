// Settings › Offline › the device choice (live app, #2642).
//
// A: switching an own device to "Shared device" from a fresh Settings load (the Notes schema is
//    not imported there) asks, counts and removes the durable rows, and a second tab stops saving.
// B: switching the device from shared to "My own device" copies an edit that only memory held.
import { expect, test, type Page } from "./helpers/live-test";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  expectOfflineIndicator,
  noteTokenOnServer,
  waitForNotesListReady,
} from "./helpers/notes-live";

const policy = (profile: "own" | "shared") => ({
  version: 1,
  profile,
  modes: {},
  budgets: {},
});

/** Rows of the account's durable `notes_notes` store that hold the token. */
async function durableNoteRows(page: Page, token: string): Promise<number> {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const account = localStorage.getItem("wgw.offline.notes.username");
    const accountDb = account ? `wgw-offline-${account}` : undefined;
    if (!accountDb || !names.includes(accountDb)) return 0;
    return new Promise<number>((resolve, reject) => {
      const open = indexedDB.open(accountDb);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("notes_notes")) {
          db.close();
          return resolve(0);
        }
        const request = db.transaction("notes_notes").objectStore("notes_notes").getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const rows = request.result as unknown[];
          db.close();
          resolve(rows.filter((row) => JSON.stringify(row).includes(needle)).length);
        };
      };
    });
  }, token);
}

async function openNewNote(page: Page): Promise<void> {
  await page.goto("/notes");
  await expect(page.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
  await waitForNotesListReady(page);
}

async function startNote(page: Page, token: string): Promise<void> {
  await page.getByRole("button", { name: "New note" }).click();
  await expect(page.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
  await appendToActiveNoteBody(page, token);
  await expect(page.locator(NOTE_EDITOR)).toContainText(token);
}

/** Names of the IndexedDB databases that are not the app's own `wgw-` ones: collab rooms. */
async function roomDatabases(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await indexedDB.databases()).flatMap((row) =>
      row.name && !row.name.startsWith("wgw-") ? [row.name] : [],
    ),
  );
}

async function choose(page: Page, control: string, option: string): Promise<void> {
  await page.getByRole("combobox", { name: control, exact: true }).click();
  await page.getByRole("option", { name: option }).click();
}

/** Reopens a note without a document navigation: the dev server cannot serve one offline. */
async function reopenNoteInPage(page: Page, token: string) {
  await page.getByRole("button", { name: "New note" }).click();
  await expect(page.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(NOTE_EDITOR)).not.toContainText(token);
  await page.locator(".list-item__button").filter({ hasText: token }).first().click();
  await expect(page.locator(NOTE_EDITOR)).toContainText(token, { timeout: 30_000 });
}

test.describe("Settings › Offline device choice (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("an own device made shared from a fresh Settings load removes the durable rows", async ({
    browser,
  }) => {
    const first = `e2e-shared-a-${Date.now()}`;
    const second = `e2e-shared-b-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((value) => {
      if (!localStorage.getItem("wgw.device.storagePolicy")) {
        localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(value));
      }
    }, policy("own"));
    const tabA = await context.newPage();

    try {
      await openNewNote(tabA);
      await startNote(tabA, first);
      await expect.poll(() => noteTokenOnServer(tabA, first), { timeout: 45_000 }).toBe(true);
      await expect.poll(() => durableNoteRows(tabA, first), { timeout: 30_000 }).toBeGreaterThan(0);

      const tabB = await context.newPage();
      await tabB.goto("/settings/offline");
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "My own device",
        { timeout: 30_000 },
      );
      await expect(tabB.getByRole("combobox", { name: "Maximum file size" })).toBeVisible();
      // Cancel changes nothing and shows no tag.
      await choose(tabB, "Device", "Shared device");
      const askShared = tabB.getByRole("alertdialog");
      await expect(askShared).toContainText("will be deleted");
      await askShared.getByRole("button", { name: "Cancel" }).click();
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "My own device",
      );
      await expect(tabB.getByRole("status").filter({ hasText: "Saving" })).toHaveCount(0);
      expect(await durableNoteRows(tabB, first)).toBeGreaterThan(0);

      // The yes: the tag runs Saving then Saved, then the wipe has happened.
      await choose(tabB, "Device", "Shared device");
      await tabB.getByRole("alertdialog").getByRole("button", { name: "Make it shared" }).click();
      await expect(tabB.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
        timeout: 15_000,
      });
      await expect.poll(() => durableNoteRows(tabB, first), { timeout: 30_000 }).toBe(0);
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "Shared device",
      );
      await expect(tabB.getByRole("combobox", { name: "Maximum file size" })).toHaveCount(0);

      await tabB.reload();
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "Shared device",
        { timeout: 30_000 },
      );

      await tabA.context().setOffline(true);
      await expectOfflineIndicator(tabA);
      await appendToActiveNoteBody(tabA, second);
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(second);
      expect(await durableNoteRows(tabA, second)).toBe(0);

      await tabA.context().setOffline(false);
      await expect.poll(() => noteTokenOnServer(tabA, second), { timeout: 60_000 }).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("shared to my own device copies an edit held only in memory", async ({ browser }) => {
    const token = `e2e-own-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((value) => {
      if (!localStorage.getItem("wgw.device.storagePolicy")) {
        localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(value));
      }
    }, policy("shared"));
    const tabA = await context.newPage();
    const tabB = await context.newPage();

    try {
      // Settings loads while online: offline, a lazy route cannot fetch its chunk.
      await tabB.goto("/settings/offline");
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "Shared device",
        { timeout: 30_000 },
      );
      await openNewNote(tabA);
      await context.setOffline(true);
      await expectOfflineIndicator(tabA);
      await startNote(tabA, token);
      expect(await durableNoteRows(tabA, token)).toBe(0);
      const roomsBefore = await roomDatabases(tabA);

      // Tab B answers; tab A, with the note still open, copies its memory first.
      await choose(tabB, "Device", "My own device");
      await tabB.getByRole("alertdialog").getByRole("button", { name: "Make it my own" }).click();
      await expect(tabB.getByRole("combobox", { name: "Device", exact: true })).toHaveText(
        "My own device",
        { timeout: 30_000 },
      );
      await expect(tabB.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
        timeout: 15_000,
      });
      await expect.poll(() => durableNoteRows(tabB, token), { timeout: 30_000 }).toBeGreaterThan(0);

      // Still offline: the body moved to a durable room, so reopening the note keeps it.
      await expect
        .poll(async () => (await roomDatabases(tabA)).length, { timeout: 30_000 })
        .toBeGreaterThan(roomsBefore.length);
      await reopenNoteInPage(tabA, token);

      await context.setOffline(false);
      await expect.poll(() => noteTokenOnServer(tabA, token), { timeout: 60_000 }).toBe(true);
      await tabA.reload();
      await waitForNotesListReady(tabA);
      await tabA.locator(".list-item__button").filter({ hasText: token }).first().click();
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token, { timeout: 20_000 });
    } finally {
      await context.close();
    }
  });
});

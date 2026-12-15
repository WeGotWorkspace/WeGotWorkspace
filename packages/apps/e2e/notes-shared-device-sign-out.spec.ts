// Offline work on a shared device (#2642): nothing reaches IndexedDB, sign-out asks before it
// discards an unsent note and asks while offline even with nothing unsent, and Cancel keeps it all.
import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  expectOfflineIndicator,
  expectSyncCompleted,
  noteTokenOnServer,
  waitForNotesListReady,
} from "./helpers/notes-live";

const POLICY = { version: 1, profile: "shared", modes: {}, budgets: {} };

/** Open the sign-out screen without a document load, which an offline tab cannot do. */
async function openLogoutInApp(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.history.pushState({}, "", "/logout");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

/** Names of the collab databases and the Notes rows that hold the token. */
async function durableTraces(page: Page, token: string) {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const collabDatabases = names.filter((name) => !name.startsWith("wgw-"));
    let noteRows = 0;
    for (const name of names.filter((n) => n.startsWith("wgw-offline-"))) {
      noteRows += await new Promise<number>((resolve, reject) => {
        const open = indexedDB.open(name);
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
    }
    return { noteRows, collabDatabases };
  }, token);
}

test.describe("Notes on a shared device (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("sign-out asks before it discards an unsent offline note; Cancel keeps it", async ({
    browser,
  }) => {
    const token = `e2e-shared-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const page = await context.newPage();

    try {
      await page.goto("/notes");
      await expect(page.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(page);
      const before = await durableTraces(page, token);

      await context.setOffline(true);
      await expectOfflineIndicator(page);
      await page.getByRole("button", { name: "New note" }).click();
      await expect(page.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await appendToActiveNoteBody(page, token);
      await expect(page.locator(NOTE_EDITOR)).toContainText(token);

      const during = await durableTraces(page, token);
      expect(during.noteRows).toBe(0);
      expect(during.collabDatabases).toEqual(before.collabDatabases);

      await openLogoutInApp(page);
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible({ timeout: 20_000 });
      await expect(dialog).toContainText(/\b[1-9]\d* unsynced change/);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(page).not.toHaveURL(/\/login/);
      await expect(page.locator(NOTE_EDITOR)).toContainText(token, { timeout: 20_000 });

      await context.setOffline(false);
      await expectSyncCompleted(page);
      await expect.poll(() => noteTokenOnServer(page, token), { timeout: 45_000 }).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("sign-out while offline asks even with nothing unsent; Cancel stays signed in", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const page = await context.newPage();

    try {
      await page.goto("/notes");
      await expect(page.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(page);

      await context.setOffline(true);
      await expectOfflineIndicator(page);
      await openLogoutInApp(page);
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible({ timeout: 20_000 });
      await expect(dialog).toContainText("Sign out while offline?");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(page).not.toHaveURL(/\/login/);
    } finally {
      await context.close();
    }
  });
});

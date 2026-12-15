// Shared device profile (#2642): nothing of an account stays on the device. Offline work lives in
// memory only, a second tab sees it at sign-out, and signing out clears it after one confirmation.
import { expect, test } from "./helpers/live-test";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  blockReachabilityAndApi,
  waitForNotesListReady,
} from "./helpers/notes-live";

const POLICY = { version: 1, profile: "shared", modes: {}, budgets: {} };

/** IndexedDB database names that hold Notes: the account database rows or a collab room. */
async function durableNoteTraces(page: import("@playwright/test").Page, token: string) {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const collabDatabases = names.filter((name) => !name.startsWith("wgw-"));
    let noteRows = 0;
    for (const name of names.filter((n) => n.startsWith("wgw-offline-"))) {
      noteRows += await new Promise<number>((resolve) => {
        const open = indexedDB.open(name);
        open.onerror = () => resolve(0);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("notes_notes")) {
            db.close();
            return resolve(0);
          }
          const request = db.transaction("notes_notes").objectStore("notes_notes").getAll();
          request.onerror = () => {
            db.close();
            resolve(0);
          };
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

test.describe("Shared device profile (live app)", () => {
  test.describe.configure({ timeout: 240_000 });

  test("unsent work stays in memory, sign-out asks once with the count and then clears it", async ({
    browser,
  }) => {
    const token = `e2e-shared-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const tabA = await context.newPage();

    try {
      await tabA.goto("/notes");
      await expect(tabA.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tabA);
      // Only this tab loses the server, so the second tab can still count and sign out.
      await blockReachabilityAndApi(tabA);
      const before = await durableNoteTraces(tabA, token);

      await tabA.getByRole("button", { name: "New note" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await appendToActiveNoteBody(tabA, token);
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token);

      const during = await durableNoteTraces(tabA, token);
      expect(during.noteRows).toBe(0);
      expect(during.collabDatabases).toEqual(before.collabDatabases);

      // A second tab signs out: it must count what the first tab has not sent yet.
      const tabB = await context.newPage();
      await tabB.goto("/logout");
      const dialog = tabB.getByRole("alertdialog").or(tabB.getByRole("dialog"));
      await expect(dialog).toContainText("Discard unsynced changes?", { timeout: 30_000 });
      await expect(dialog).toContainText(/This device has [1-9]\d* unsynced change/);

      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token);

      await tabB.goto("/logout");
      await expect(dialog).toContainText("Discard unsynced changes?", { timeout: 30_000 });
      await dialog.getByRole("button", { name: "Sign out" }).click();
      await expect(tabB).toHaveURL(/\/login/, { timeout: 30_000 });

      // Nothing reached the server, and nothing was left on the device.
      const check = await context.newPage();
      await check.goto("/login");
      const after = await durableNoteTraces(check, token);
      expect(after.noteRows).toBe(0);
      expect(after.collabDatabases).toEqual(before.collabDatabases);
    } finally {
      await context.close();
    }
  });
});

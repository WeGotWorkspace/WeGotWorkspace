// Notes in storage mode `off` (#2642): nothing of the app reaches IndexedDB, and what was typed
// offline still arrives on the server and in a second tab.
import { expect, test } from "./helpers/live-test";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  expectOfflineIndicator,
  expectSyncCompleted,
  noteTokenOnServer,
  waitForNotesListReady,
} from "./helpers/notes-live";

const POLICY = { version: 1, profile: "own", modes: { notes: "off" }, budgets: {} };

/** Names of the IndexedDB databases and the Notes rows of the account's durable database. */
async function durableTraces(page: import("@playwright/test").Page, token: string) {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const account = localStorage.getItem("wgw.offline.notes.username");
    const accountDb = account ? `wgw-offline-${account}` : undefined;
    let noteRows = 0;
    if (accountDb && names.includes(accountDb)) {
      noteRows = await new Promise<number>((resolve, reject) => {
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
    }
    // A collab database is named after its room: the note's id, never the account database.
    const collabDatabases = names.filter((name) => !name.startsWith("wgw-"));
    return { noteRows, collabDatabases };
  }, token);
}

test.describe("Notes in mode off (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("an offline note stays out of IndexedDB and reaches a second tab", async ({ browser }) => {
    const token = `e2e-mode-off-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const tabA = await context.newPage();

    try {
      await tabA.goto("/notes");
      await expect(tabA.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tabA);
      const before = await durableTraces(tabA, token);

      await tabA.context().setOffline(true);
      await expectOfflineIndicator(tabA);
      await tabA.getByRole("button", { name: "New note" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await appendToActiveNoteBody(tabA, token);
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token);

      const during = await durableTraces(tabA, token);
      expect(during.noteRows).toBe(0);
      expect(during.collabDatabases).toEqual(before.collabDatabases);

      await tabA.context().setOffline(false);
      await expectSyncCompleted(tabA);
      await expect.poll(() => noteTokenOnServer(tabA, token), { timeout: 45_000 }).toBe(true);

      const tabB = await context.newPage();
      await tabB.goto("/notes");
      await expect(tabB.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tabB);
      await tabB.getByRole("button", { name: "Refresh notes" }).click();
      await waitForNotesListReady(tabB);
      const item = tabB.locator(".list-item__button").filter({ hasText: token }).first();
      await expect(item).toBeVisible({ timeout: 30_000 });
      await item.click();
      await expect(tabB.locator(NOTE_EDITOR)).toContainText(token, { timeout: 20_000 });
    } finally {
      await context.close();
    }
  });
});

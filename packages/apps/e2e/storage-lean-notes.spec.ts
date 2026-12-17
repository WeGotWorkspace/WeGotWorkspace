import { expect, test } from "./helpers/live-test";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  blockReachabilityAndApi,
  clearNotesOfflineStore,
  expectOfflineIndicator,
  loginToNotes,
  openSeededNote,
  reloadNotesOffline,
  restoreNetwork,
  seedNoteWithToken,
  waitForNoteSaved,
} from "./helpers/notes-live";

/**
 * Notes in `lean` storage (#2642): the window is the notes changed in the last 30 days, plus
 * the ones the user opened. The API stamps every note with the current time, so the lean tab
 * sees one note as 60 days old: its responses are rewritten for that note only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

test.describe("notes in lean storage", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a note opened outside the window stays readable offline and picks up an edit", async ({
    page,
  }) => {
    const stamp = Date.now();
    const oldToken = `lean-old-${stamp}`;
    const recentToken = `lean-recent-${stamp}`;
    const editToken = `lean-edit-${stamp}`;
    const oldIso = new Date(stamp - 60 * DAY_MS).toISOString();

    await page.addInitScript(() => {
      if (localStorage.getItem("wgw.device.storagePolicy")) return;
      localStorage.setItem(
        "wgw.device.storagePolicy",
        JSON.stringify({ version: 1, profile: "own", modes: { notes: "lean" }, budgets: {} }),
      );
    });

    // Age the old note: any object that names it and carries a change time gets a 60-day-old one.
    const age = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(age);
      if (!value || typeof value !== "object") return;
      const object = value as Record<string, unknown>;
      const names = Object.values(object).some(
        (field) => typeof field === "string" && field.includes(oldToken),
      );
      if (names) {
        for (const key of ["updatedAt", "contentUpdatedAt"]) {
          if (typeof object[key] === "string") object[key] = oldIso;
        }
      }
      Object.values(object).forEach(age);
    };
    await page.route("**/api/v1/notes/**", async (route) => {
      const response = await route.fetch();
      if (!(response.headers()["content-type"] ?? "").includes("json")) {
        return route.fulfill({ response });
      }
      const json = (await response.json()) as unknown;
      age(json);
      return route.fulfill({ response, json });
    });

    await loginToNotes(page);
    await clearNotesOfflineStore(page);
    await page.reload();
    await loginToNotes(page);
    await seedNoteWithToken(page, oldToken);
    await seedNoteWithToken(page, recentToken);

    // Open the old note, then reload and go offline: both notes read from the cache.
    await openSeededNote(page, oldToken);
    await page.reload();
    await loginToNotes(page);
    await blockReachabilityAndApi(page);
    await reloadNotesOffline(page);
    await expectOfflineIndicator(page);
    await openSeededNote(page, recentToken);
    await openSeededNote(page, oldToken);

    // Back online, a second tab of the same account edits the old note.
    await restoreNetwork(page);
    const other = await page.context().newPage();
    await other.goto("/notes");
    await expect(other.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
    await openSeededNote(other, oldToken);
    await appendToActiveNoteBody(other, editToken);
    await waitForNoteSaved(other, editToken);

    // The lean tab keeps the opened note current although it is outside the window.
    await page.reload();
    await loginToNotes(page);
    await openSeededNote(page, oldToken);
    await expect(page.locator(NOTE_EDITOR)).toContainText(editToken, { timeout: 60_000 });
  });
});

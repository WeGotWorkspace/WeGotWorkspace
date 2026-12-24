// A hidden tab reports the connection as back on its own turn, a visible tab at once (#2284).
import { expect, test } from "./helpers/live-test";
import { allowHiding, setHidden } from "./helpers/hidden-tab";
import { openUser, OWNER } from "./helpers/live-matrix";
import {
  loginToNotes,
  expectOfflineIndicator,
  openSeededNote,
  seedNoteWithToken,
} from "./helpers/notes-live";

test.use({ storageState: { cookies: [], origins: [] } });

test.describe("hidden tab recovery (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a hidden tab comes back on its turn or when shown, and catches up", async ({ browser }) => {
    const context = await openUser(browser, OWNER);
    await allowHiding(context);
    try {
      const tasks = await context.newPage();
      await tasks.goto("/tasks");
      const notes = await context.newPage();
      await loginToNotes(notes);
      const writer = await context.newPage();
      await loginToNotes(writer);
      await expect(tasks.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });

      await setHidden(notes, true);

      await context.setOffline(true);
      await expectOfflineIndicator(tasks);
      await expectOfflineIndicator(notes);

      // The visible tab is back at once; the hidden one waits for its turn, unseen.
      await context.setOffline(false);
      await expect(tasks.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 10_000 });
      await expect(notes.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 45_000 });

      // Offline again: a hidden tab that is shown right after the connection is back is online at once.
      await context.setOffline(true);
      await expectOfflineIndicator(notes);
      await context.setOffline(false);
      await setHidden(notes, false);
      await expect(notes.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 10_000 });

      // A note made elsewhere while the hidden tab waits shows up once it is shown.
      await setHidden(notes, true);
      await context.setOffline(true);
      await expectOfflineIndicator(notes);
      await context.setOffline(false);
      const token = `e2e-hidden-${Date.now()}`;
      await seedNoteWithToken(writer, token);
      await setHidden(notes, false);
      await expect(
        notes.locator(".list-item__button").filter({ hasText: `E2E ${token}` }),
      ).toBeVisible({ timeout: 30_000 });
      await openSeededNote(notes, token);
    } finally {
      await context.close();
    }
  });
});

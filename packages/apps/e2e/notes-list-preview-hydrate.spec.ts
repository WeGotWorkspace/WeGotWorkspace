// Notes list preview follows the open collab doc (live app and API).
//
// - Reloading with a note open must not blank its list excerpt while the doc syncs.
// - A body cleared in another tab must still clear the excerpt (a synced empty doc is real).
import { expect, test } from "./helpers/live-test";
import { NOTE_EDITOR, loginToNotes, openSeededNote, seedNoteWithToken } from "./helpers/notes-live";

test.describe("Notes list preview (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("reload with the note open never blanks the list excerpt", async ({ page }) => {
    const token = `e2e-prev-${Date.now()}`;
    await loginToNotes(page);
    await seedNoteWithToken(page, token);
    await openSeededNote(page, token);

    // Record every moment the row's excerpt is blank, from before the app boots.
    await page.addInitScript((title) => {
      const w = window as unknown as { __blankExcerpt: number };
      w.__blankExcerpt = 0;
      setInterval(() => {
        for (const row of document.querySelectorAll(".list-item__button")) {
          if (!row.textContent?.includes(title)) continue;
          const body = row.querySelector(".list-item__body");
          if (!body || !(body.textContent ?? "").trim()) w.__blankExcerpt += 1;
        }
      }, 10);
    }, `E2E ${token}`);

    await page.reload();
    await loginToNotes(page);
    const row = page.locator(".list-item__button").filter({ hasText: `E2E ${token}` });
    await expect(row.locator(".list-item__body")).toContainText(token, { timeout: 30_000 });
    await row.click();
    await expect(page.locator(NOTE_EDITOR)).toContainText(token, { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await expect(row.locator(".list-item__body")).toContainText(token);
    expect(
      await page.evaluate(() => (window as unknown as { __blankExcerpt: number }).__blankExcerpt),
    ).toBe(0);
  });

  test("a body cleared in another tab clears the excerpt, also after reload", async ({ page }) => {
    const token = `e2e-clear-${Date.now()}`;
    await loginToNotes(page);
    await seedNoteWithToken(page, token);
    await openSeededNote(page, token);

    const other = await page.context().newPage();
    await loginToNotes(other);
    await openSeededNote(other, token);

    const rowIn = (p: typeof page) =>
      p.locator(".list-item__button").filter({ hasText: `E2E ${token}` });
    await expect(rowIn(other).locator(".list-item__body")).toContainText(token);

    // List dates have one-second resolution: clear later than the note was made.
    await page.waitForTimeout(2500);
    await page.locator(NOTE_EDITOR).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");

    await expect(other.locator(NOTE_EDITOR)).not.toContainText(token, { timeout: 30_000 });
    // A row without a body shows no excerpt element.
    await expect(rowIn(other)).toBeVisible();
    await expect(rowIn(other).locator(".list-item__body")).toHaveCount(0, { timeout: 30_000 });

    await other.reload();
    await loginToNotes(other);
    await expect(rowIn(other)).toBeVisible({ timeout: 30_000 });
    await other.waitForTimeout(2000);
    await expect(rowIn(other).locator(".list-item__body")).toHaveCount(0);
  });
});

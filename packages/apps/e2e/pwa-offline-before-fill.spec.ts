// Shell first (#3275): a cold visit's own route chunks load before any worker controls
// the page. Once the worker takes control, it stores what the page loaded at once, so
// the page reloads offline without waiting for the paced background fill.
// Runs on `vite preview` through `playwright.pwa.config.mjs`.
import { expect, test } from "./helpers/live-test";
import { precachedPaths, shellFillStatus, waitForWorkerControl } from "./helpers/shell-fill";

test("the page of a cold visit reloads offline as soon as the worker controls it", async ({
  page,
  context,
}) => {
  await page.goto("/contacts/all");
  await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh contacts" })).toBeEnabled({
    timeout: 60_000,
  });
  await waitForWorkerControl(page);

  // The scripts the page loaded are in the precache, with no wait for the fill to be done.
  const loaded = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => new URL(entry.name, location.origin).pathname)
      .filter((p) => /^\/assets\/.+\.js$/.test(p)),
  );
  expect(loaded.length).toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const cached = new Set(await precachedPaths(page));
      return loaded.filter((p) => !cached.has(p));
    })
    .toEqual([]);
  expect((await shellFillStatus(page))?.done).toBe(false);

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

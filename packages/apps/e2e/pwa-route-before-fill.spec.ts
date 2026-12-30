// Shell first (#3275): a route opened before the background fill reached its
// code still works online. The worker answers the chunk from the network and
// caches it on the way, so that route also reloads offline before the fill is
// done. Runs on `vite preview` through `playwright.pwa.config.mjs`.
import { expect, test } from "./helpers/live-test";
import { precachedPaths, shellFillStatus, waitForWorkerControl } from "./helpers/shell-fill";

const CONTACTS_APP_CHUNK = /^\/assets\/contacts-app-[^/]*\.js$/;

test("a route opened before the fill is done loads online and is cached on first use", async ({
  page,
  context,
}) => {
  await page.goto("/notes");
  await waitForWorkerControl(page);
  // The page nudges the fill only once it has settled: Contacts is not cached yet.
  expect(await precachedPaths(page)).not.toContainEqual(expect.stringMatching(CONTACTS_APP_CHUNK));
  expect((await shellFillStatus(page))?.done).toBe(false);

  await page.goto("/contacts/all");
  await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  expect((await shellFillStatus(page))?.done).toBe(false);

  // Its code went through the worker into the precache on the way.
  await expect
    .poll(async () => (await precachedPaths(page)).filter((p) => CONTACTS_APP_CHUNK.test(p)))
    .toHaveLength(1);

  // The offline copy of the list (data, not code) exists once its first download is done.
  await expect(page.getByRole("button", { name: "Refresh contacts" })).toBeEnabled({
    timeout: 60_000,
  });
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

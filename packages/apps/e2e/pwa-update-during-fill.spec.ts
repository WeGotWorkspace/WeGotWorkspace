// Shell first (#3275): a new version must take over while the old worker is still
// filling. Chrome activates a waiting worker, even after SKIP_WAITING, only once the
// active one has no open event, and the fill holds one for up to a slice; it stops
// as soon as a newer worker is installing or waiting. The ZIP update e2e
// (tools/api-e2e/e2e/zip-update.spec.ts) saw the returning browser keep the old worker.
// Runs on `vite preview` through `playwright.pwa.config.mjs`.
import { expect, test } from "./helpers/live-test";
import { shellFillStatus, waitForWorkerControl } from "./helpers/shell-fill";

test("a new worker takes over while the old one is still filling", async ({ page }) => {
  await page.goto("/contacts/all");
  await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  await waitForWorkerControl(page);

  // Keep the old worker's fill going: the page's nudge and this one join one run.
  await page.evaluate(() =>
    navigator.serviceWorker.controller!.postMessage({ type: "wgw-shell-fill", action: "start" }),
  );
  expect((await shellFillStatus(page))?.done).toBe(false);

  // Stand in for a deploy, as pwa-update-activates does: a new script URL installs a
  // second worker, which waits because this tab is controlled by the first.
  await page.evaluate(async () => {
    const url = new URL(navigator.serviceWorker.controller!.scriptURL);
    url.search = "?v=update";
    (window as unknown as { __wgwControllerChanged: boolean }).__wgwControllerChanged = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      (window as unknown as { __wgwControllerChanged: boolean }).__wgwControllerChanged = true;
    });
    await navigator.serviceWorker.register(url.href, { scope: "/" });
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          async () => (await navigator.serviceWorker.getRegistration("/"))?.waiting != null,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);

  // main.tsx skips the prompt on 127.0.0.1, so post the message itself.
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    registration!.waiting!.postMessage({ type: "SKIP_WAITING" });
  });

  // Within a few polls of the fill, not after its slice or the whole fill.
  await page.waitForFunction(
    () => (window as unknown as { __wgwControllerChanged: boolean }).__wgwControllerChanged,
    undefined,
    { timeout: 15_000 },
  );
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "")).toMatch(
    /\?v=update$/,
  );
});

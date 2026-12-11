// A new worker waits while a tab is open, and the page's SKIP_WAITING message
// (what `updateSW(true)` sends) must promote it without closing the tab (#2756).
// Runs on `vite preview` through `playwright.pwa.config.mjs`.
import { expect, test } from "./helpers/live-test";

test("a waiting service worker activates on SKIP_WAITING while the tab stays open", async ({
  page,
}) => {
  await page.goto("/contacts/all");
  await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, {
    timeout: 60_000,
  });

  // Stand in for a deploy: a new script URL installs a second worker, which
  // stays waiting because this tab is controlled by the first.
  await page.evaluate(async () => {
    const current = navigator.serviceWorker.controller!.scriptURL;
    const url = new URL(current);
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

  await page.waitForFunction(
    () => (window as unknown as { __wgwControllerChanged: boolean }).__wgwControllerChanged,
    undefined,
    { timeout: 30_000 },
  );
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "")).toMatch(
    /\?v=update$/,
  );

  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "")).toMatch(
    /\?v=update$/,
  );
  await expect(page.getByPlaceholder("Search contacts...")).toBeVisible();
});

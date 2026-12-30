// A new service worker version must not reload a page that guards its exit, such
// as a page in a Meet call. Each blocked reload used to show a "Reload site?"
// prompt, one per worker switch and listener, so a call saw several in a row.
// Runs on `vite preview` through `playwright.pwa.config.mjs`. main.tsx never
// reloads on localhost or 127.0.0.1, so the spec opens the same preview on
// `wgw.localhost`, which Chromium resolves to the loopback address. It needs no
// sign-in: the worker registers on the sign-in page too.
import { expect, test, type Page } from "@playwright/test";

type GuardWindow = Window & { __wgwGuard: boolean; __wgwLeaveAttempts: number };

function appOrigin(baseURL: string | undefined): string {
  const url = new URL(baseURL ?? "http://127.0.0.1:4173");
  url.hostname = "wgw.localhost";
  return url.origin;
}

async function openControlledPage(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, {
    timeout: 60_000,
  });
  // Come back as a returning visitor: the page loads under a worker, as every tab
  // that was open before a deploy does. Only then does an update reload it.
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  // A click gives the page user activation; without it Chromium skips the prompt.
  await page.mouse.click(5, 5);
}

/** The same exit guard Meet sets during a call. Counts real exit attempts only. */
async function guardExit(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as GuardWindow;
    w.__wgwGuard = true;
    w.__wgwLeaveAttempts = 0;
    window.addEventListener("beforeunload", (event) => {
      if (!w.__wgwGuard) return;
      if (event.isTrusted) w.__wgwLeaveAttempts += 1;
      event.preventDefault();
      event.returnValue = "";
    });
  });
}

/**
 * Stand in for a deploy: a new script URL installs a new worker. The page asks it
 * to take over itself; the test also does, as another open tab would.
 */
async function deploy(page: Page, version: string): Promise<void> {
  await page.evaluate(async (v) => {
    const current = new URL(navigator.serviceWorker.controller!.scriptURL);
    current.search = `?v=${v}`;
    await navigator.serviceWorker.register(current.href, { scope: "/" });
  }, version);
  await expect
    .poll(
      () =>
        page
          .evaluate(async (v) => {
            const registration = await navigator.serviceWorker.getRegistration("/");
            const waiting = registration?.waiting;
            if (waiting?.scriptURL.endsWith(`?v=${v}`)) {
              waiting.postMessage({ type: "SKIP_WAITING" });
            }
            return navigator.serviceWorker.controller?.scriptURL ?? "";
          }, version)
          // The update may reload the page while this runs.
          .catch(() => ""),
      { timeout: 60_000 },
    )
    .toMatch(new RegExp(`\\?v=${version}$`));
}

test("worker updates during a call never try to reload; one reload once the call is over", async ({
  page,
  baseURL,
}) => {
  const origin = appOrigin(baseURL);
  await openControlledPage(page, origin);

  let prompts = 0;
  page.on("dialog", (dialog) => {
    if (dialog.type() === "beforeunload") prompts += 1;
    void dialog.dismiss();
  });
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });

  await guardExit(page);
  for (const version of ["deploy-1", "deploy-2", "deploy-3"]) {
    await deploy(page, version);
    // Room for the reload that used to follow each switch.
    await page.waitForTimeout(1_500);
  }

  const attempts = await page.evaluate(() => (window as unknown as GuardWindow).__wgwLeaveAttempts);
  expect({ attempts, prompts, loads }).toEqual({ attempts: 0, prompts: 0, loads: 0 });

  // The call ends. The page reloads once, when it is idle.
  await page.evaluate(() => {
    (window as unknown as GuardWindow).__wgwGuard = false;
  });
  await expect.poll(() => loads, { timeout: 60_000 }).toBe(1);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  expect(await page.evaluate(() => navigator.serviceWorker.controller!.scriptURL)).toMatch(
    /\?v=deploy-3$/,
  );
  // And never again.
  await page.waitForTimeout(3_000);
  expect({ loads, prompts }).toEqual({ loads: 1, prompts: 0 });
});

test("outside a call a worker update still reloads the page once", async ({ page, baseURL }) => {
  const origin = appOrigin(baseURL);
  await openControlledPage(page, origin);

  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  await deploy(page, "solo-1");
  await expect.poll(() => loads, { timeout: 30_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  expect(loads).toBe(1);
});

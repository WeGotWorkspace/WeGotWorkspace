// Shell first, the rest in the background (#3275), and the offline promise of
// #1628: after one online visit to any page, once the worker's background fill
// reports done, every app opens offline. Runs on `vite preview` through
// `playwright.pwa.config.mjs`, whose build shortens the fill's pause between
// requests (`VITE_WGW_SW_FILL_PAUSE_MS`) so this does not wait half an hour.
import { expect, test, type Page } from "./helpers/live-test";
import {
  precachedPaths,
  shellFillStatus,
  waitForShellFillDone,
  waitForWorkerControl,
} from "./helpers/shell-fill";
import { WORKSPACE_APP_IDS } from "../src/lib/workspace-app-icons";

const APP_ROUTES = ["/", ...WORKSPACE_APP_IDS.map((id) => `/${id}`)];

/** Files of the build (what the precache lists). Admin's server probes are not. */
const BUILD_FILE = /\.(?:js|css|html|woff2|svg|png|ico|mp3)$/;

/** Build files that failed to load, and module-load errors. */
function watchLoadFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(page.url() || "http://x").origin) return;
    if (!BUILD_FILE.test(url.pathname)) return;
    const reason = request.failure()?.errorText ?? "failed";
    // The next `goto` cancels what the last page still had in flight (a favicon).
    if (reason === "net::ERR_ABORTED") return;
    failures.push(`${url.pathname}: ${reason}`);
  });
  page.on("pageerror", (error) => {
    if (/dynamically imported module|Importing a module script failed/i.test(error.message)) {
      failures.push(error.message);
    }
  });
  return failures;
}

test("one online visit: once the fill is done, every app route opens offline", async ({
  page,
  context,
}) => {
  test.setTimeout(8 * 60_000);
  // A fresh context: first visit, no worker, nothing cached.
  await page.goto("/notes");
  await waitForWorkerControl(page);

  // Install cached the shell only; the rest of the app code comes later.
  const first = await shellFillStatus(page);
  expect(first).not.toBeNull();
  expect(first!.total).toBeGreaterThan(100);
  expect(first!.done).toBe(false);
  const installed = await precachedPaths(page);
  expect(installed).toContain("/index.html");
  expect(installed.filter((p) => /\/assets\/calendar-app-[^/]*\.js$/.test(p))).toEqual([]);

  await waitForShellFillDone(page);
  const filled = await shellFillStatus(page);
  expect(filled).toMatchObject({ done: true, missing: 0 });
  expect(filled!.cached).toBe(filled!.total);

  const failures = watchLoadFailures(page);
  await context.setOffline(true);
  try {
    for (const route of APP_ROUTES) {
      await page.goto(route);
      // The shell painted, the route's code ran, and nothing crashed.
      await expect(page.locator("#root")).not.toBeEmpty();
      await page.waitForLoadState("load");
      await expect(page.getByText("Something went wrong")).toHaveCount(0);
      const scripts = await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .map((entry) => new URL(entry.name).pathname)
          .filter((p) => /^\/assets\/.+\.js$/.test(p)),
      );
      expect(scripts.length, `${route} loaded its code`).toBeGreaterThan(0);
      expect(failures, `${route} loaded every file offline`).toEqual([]);
    }
  } finally {
    await context.setOffline(false);
  }
});

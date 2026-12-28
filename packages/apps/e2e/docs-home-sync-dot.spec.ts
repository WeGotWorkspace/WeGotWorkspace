import { expect, test } from "./helpers/live-test";
import {
  blockReachabilityAndApi,
  clearDocsOfflineStore,
  docsHomeRow,
  gotoDocsHome,
  loginToDocs,
  myDriveDocSearchPath,
  restoreNetwork,
  seedDocAtPath,
  waitForDocsBodySynced,
} from "./helpers/docs-live";

const SYNCING = '.drive-offline-badge[aria-label="Syncing offline"]';
/** The Docs home refreshes its dots at most this often while a body run goes on. */
const BODY_RUN_REFRESH_MS = 1500;

test.describe("Docs home syncing dot (live app)", () => {
  test("queued Docs show the dot; offline reload shows none; a cold start with every body stored shows none", async ({
    page,
  }) => {
    const stamp = Date.now();
    const names = Array.from({ length: 6 }, (_, i) => `e2e-sync-dot-${stamp}-${i}.md`);

    await loginToDocs(page);
    await clearDocsOfflineStore(page);
    for (const name of names) {
      await seedDocAtPath(`/${myDriveDocSearchPath(name)}`, `# ${name}\n`);
    }
    // Hold each body fetch so the run outlasts the checks below.
    await page.route("**/api/v1/files/**", async (route) => {
      if (route.request().method() === "GET") await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await gotoDocsHome(page);

    // A Doc in the running queue shows the dot.
    await expect(page.locator(".drive-list-row").locator(SYNCING).first()).toBeVisible({
      timeout: 30_000,
    });

    // Go offline on the open page (no reload): the dot must clear.
    await page.context().setOffline(true);
    await expect(page.locator('[data-connectivity="offline"]').first()).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(BODY_RUN_REFRESH_MS * 2);
    await expect(page.locator(SYNCING)).toHaveCount(0);

    // Reload while the API stays unreachable: no row may show the dot; nothing is running.
    await blockReachabilityAndApi(page);
    await page.context().setOffline(false);
    await page.reload();
    await expect(page.locator(".docs-home-pane")).toBeVisible({ timeout: 30_000 });
    await expect(docsHomeRow(page, names[0]!)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(BODY_RUN_REFRESH_MS * 2);
    await expect(page.locator(SYNCING)).toHaveCount(0);

    await page.unroute("**/api/v1/files/**");
    await restoreNetwork(page);
    await gotoDocsHome(page);
    for (const name of names) {
      await waitForDocsBodySynced(page, name, `/${myDriveDocSearchPath(name)}`);
    }

    // Cold start with every body stored: no seeded row ever gains the dot.
    await page.addInitScript(
      ({ selector, prefix }) => {
        const w = window as unknown as { __syncDotRows?: string[] };
        w.__syncDotRows = [];
        const scan = () => {
          for (const badge of document.querySelectorAll(selector)) {
            const text = badge.closest(".drive-list-row")?.textContent ?? "";
            if (text.includes(prefix)) w.__syncDotRows!.push(text);
          }
        };
        new MutationObserver(scan).observe(document, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      },
      { selector: SYNCING, prefix: `e2e-sync-dot-${stamp}` },
    );
    await page.reload();
    await expect(docsHomeRow(page, names[0]!)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(BODY_RUN_REFRESH_MS * 3);
    const seen = await page.evaluate(
      () => (window as unknown as { __syncDotRows?: string[] }).__syncDotRows ?? [],
    );
    expect(seen).toEqual([]);
  });
});

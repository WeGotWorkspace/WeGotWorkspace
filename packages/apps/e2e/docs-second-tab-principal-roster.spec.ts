import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { docsUrlForFile, myDriveDocSearchPath, seedDocAtPath } from "./helpers/docs-live";
import { openUser, OWNER, TEAMMATE } from "./helpers/live-matrix";
import type { Tab } from "./helpers/live-matrix";
import { meshOpen, spyOnMesh } from "./helpers/mesh-spy";

// More than the 8 s PRINCIPAL_JOIN_WAIT_MS a tab waits for the principal roster.
const WATCH_MS = 9_000;

/**
 * Once the document shows, the collab footer must not show "Connecting…" for longer
 * than the join wait. The watch starts after navigation, so page load does not use it up.
 */
async function expectNoLongConnecting(page: Page, navigate: () => Promise<unknown>): Promise<void> {
  await navigate();
  await expect(page.locator(".ProseMirror")).toContainText("Roster body.", { timeout: 30_000 });
  const connecting = page.getByText("Connecting…", { exact: true });
  const deadline = Date.now() + WATCH_MS;
  while (Date.now() < deadline) {
    expect(await connecting.count()).toBe(0);
    await page.waitForTimeout(100);
  }
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

test.use({ actionTimeout: 15_000 });

test.describe("Docs second tab joins the principal mesh (live app)", () => {
  test("a second tab, also after reload, does not wait out the roster timeout", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const fileName = `e2e-second-tab-roster-${Date.now()}.md`;
    const apiPath = `/${myDriveDocSearchPath(fileName)}`;
    const contexts: BrowserContext[] = [];

    try {
      await seedDocAtPath(apiPath, "# Roster\n\nRoster body.\n");

      // The teammate is online, so admin's leader links to them and polls slowly.
      const mateContext = await openUser(browser, TEAMMATE);
      contexts.push(mateContext);
      await (await mateContext.newPage()).goto("/meet");

      const context = await openUser(browser, OWNER);
      contexts.push(context);
      await context.addInitScript(spyOnMesh);
      const tabA = (await context.newPage()) as Tab;
      await tabA.goto("/meet");
      await expect.poll(() => meshOpen(tabA), { timeout: 90_000 }).toBeGreaterThan(0);
      // Past the fast dial cadence: the leader's poll is at its idle interval now.
      await tabA.waitForTimeout(6_000);

      const tabB = await context.newPage();
      await expectNoLongConnecting(tabB, () => tabB.goto(docsUrlForFile(apiPath)));

      // A reload gives the tab a new id the leader has not seen yet.
      await expectNoLongConnecting(tabB, () => tabB.reload());
    } finally {
      for (const context of contexts) await context.close();
    }
  });
});

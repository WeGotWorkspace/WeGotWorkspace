import { expect, test, type Page } from "./helpers/live-test";
import {
  docsUrlForFile,
  loginToDocs,
  myDriveDocSearchPath,
  seedDocAtPath,
} from "./helpers/docs-live";

// Well under the 8 s PRINCIPAL_JOIN_WAIT_MS a tab used to wait for the principal roster.
const ROSTER_BOUND_MS = 3_000;

/** The collab footer must not show "Connecting…" at any point in the bound after navigation. */
async function expectNoLongConnecting(page: Page, navigate: () => Promise<unknown>): Promise<void> {
  const connecting = page.getByText("Connecting…", { exact: true });
  const deadline = Date.now() + ROSTER_BOUND_MS;
  await navigate();
  while (Date.now() < deadline) {
    expect(await connecting.count()).toBe(0);
    await page.waitForTimeout(100);
  }
  await expect(page.locator(".ProseMirror")).toContainText("Roster body.", { timeout: 30_000 });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

test.describe("Docs second tab joins the principal mesh (live app)", () => {
  test("a second tab, also after reload, does not wait out the roster timeout", async ({
    browser,
  }) => {
    const fileName = `e2e-second-tab-roster-${Date.now()}.md`;
    const apiPath = `/${myDriveDocSearchPath(fileName)}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    const tabA = await context.newPage();
    const tabB = await context.newPage();

    try {
      await seedDocAtPath(apiPath, "# Roster\n\nRoster body.\n");
      await loginToDocs(tabA);
      // Let the leader join and its roster settle before the second tab opens.
      await tabA.waitForTimeout(8_000);

      await expectNoLongConnecting(tabB, () => tabB.goto(docsUrlForFile(apiPath)));

      // A reload gives the tab a new id the leader has not seen yet.
      await expectNoLongConnecting(tabB, () => tabB.reload());
    } finally {
      await context.close();
    }
  });
});

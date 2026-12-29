import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { openUser, OWNER, passwordFor } from "./helpers/live-matrix";

/**
 * #3229: app passwords go over JMAP, and Settings → Security re-reads on push.
 * Creating or revoking one in a tab shows in another tab of the same account
 * without a reload, and the server state matches what push showed.
 *
 * Bound: 8 s per change. No poll runs while push is connected, so only push
 * can bring it.
 */

const PUSH_BOUND_MS = 8_000;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/**
 * Opens Settings → Security and waits until it stays put: right after load the
 * Settings workspace mounts again, up to three times within about a second, and
 * drops an open dialog (same wait as `two-factor.spec.ts`).
 */
async function openSecurity(page: Page): Promise<void> {
  await page.goto("/settings/security");
  await expect(async () => {
    const workspace = page.locator(".settings-workspace");
    await workspace.evaluate((node) => node.setAttribute("data-e2e-seen", ""));
    await page.waitForTimeout(1_500);
    await expect(page.locator(".settings-workspace[data-e2e-seen]")).toHaveCount(1, {
      timeout: 100,
    });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Create app password" })).toBeVisible();
}

/** A row of the list: its menu button is named after the app password. */
const row = (page: Page, name: string) =>
  page.getByRole("button", { name: `More options: ${name}`, exact: true });

/** Opens a tab on Settings → Security. */
async function openTab(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await openSecurity(page);
  return page;
}

test("creating and revoking an app password shows in another tab without a reload", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const name = `Laptop calendar ${Date.now().toString(36)}`;
  let context: BrowserContext | null = null;
  let created = false;
  try {
    context = await openUser(browser, OWNER);
    // One tab of the browser holds the push connection and hands rings to the
    // others, so wait for it on the context, not on a page.
    const connected = context.waitForEvent("response", {
      predicate: (response) => /\/jmap\/events\//.test(response.url()) && response.status() === 200,
      timeout: 30_000,
    });
    const tabA = await openTab(context);
    const tabB = await openTab(context);
    await connected;
    let reloads = 0;
    tabB.on("framenavigated", (frame) => {
      if (frame === tabB.mainFrame()) reloads += 1;
    });
    await expect(row(tabB, name)).toHaveCount(0);

    // Tab A creates one; the secret is shown once, then Done closes it.
    await tabA.bringToFront();
    await tabA.getByRole("button", { name: "Create app password" }).click();
    const dialog = tabA.getByRole("dialog", { name: "New app password" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Account password", { exact: true }).fill(passwordFor(OWNER));
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(tabA.getByLabel("App password", { exact: true })).toHaveValue(/\S/);
    created = true;
    await tabA.getByRole("button", { name: "Done" }).click();

    // Tab B shows it on push.
    await expect(row(tabB, name), "the new row reaches the other tab on push").toBeVisible({
      timeout: PUSH_BOUND_MS,
    });

    // Tab A revokes it.
    await row(tabA, name).press("Enter");
    await tabA.getByRole("menuitem", { name: "Revoke" }).click();
    const confirm = tabA.getByRole("alertdialog");
    await expect(confirm.getByText(`Revoke ${name}?`)).toBeVisible();
    await confirm.getByRole("button", { name: "Revoke" }).click();
    await expect(row(tabA, name)).toHaveCount(0);
    created = false;

    // Tab B drops it on push, without a reload.
    await expect(row(tabB, name), "the revoked row leaves the other tab on push").toHaveCount(0, {
      timeout: PUSH_BOUND_MS,
    });
    expect(reloads, "tab B never reloaded").toBe(0);

    // The server agrees with what push showed.
    await openSecurity(tabB);
    await expect(row(tabB, name)).toHaveCount(0);
  } finally {
    if (created && context) {
      // Leave no app password behind for the shared live user.
      const page = context.pages()[0];
      if (page) {
        await openSecurity(page).catch(() => undefined);
        if ((await row(page, name).count()) > 0) {
          await row(page, name).press("Enter");
          await page.getByRole("menuitem", { name: "Revoke" }).click();
          await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
        }
      }
    }
    await context?.close();
  }
});

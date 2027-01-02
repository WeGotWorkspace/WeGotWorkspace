// An app password created or revoked in one tab shows in another tab of the same account at
// once, without a reload (#3229). One user of its own, so no other spec's list is touched.
import { OWNER, passwordFor } from "./helpers/live-matrix";
import { expect, test, type Page } from "./helpers/live-test";
import { adminCreateUser, adminDeleteUser, ensureAdmin } from "./helpers/admin-jmap";

const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const USER = `e2e-apppush-${Date.now().toString(36)}`;
const PASSWORD = passwordFor(USER);
const NAME = "Laptop calendar";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test.beforeAll(async () => {
  ensureAdmin(
    await adminCreateUser(OWNER, {
      username: USER,
      password: PASSWORD,
      displayName: "E2E App password push",
      email: `${USER}@example.test`,
    }),
    `create ${USER}`,
  );
});

test.afterAll(async () => {
  await adminDeleteUser(OWNER, USER);
});

/** Settings mounts again a few times right after load, which drops an open dialog. */
async function openSecurity(page: Page): Promise<void> {
  await page.goto("/settings/security");
  await expect(async () => {
    await page
      .locator(".settings-workspace")
      .evaluate((node) => node.setAttribute("data-e2e-seen", ""));
    await page.waitForTimeout(1_500);
    await expect(page.locator(".settings-workspace[data-e2e-seen]")).toHaveCount(1, {
      timeout: 100,
    });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Create app password" })).toBeVisible();
}

test("an app password created and revoked in one tab shows in the other without a reload", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
  });
  const tabA = await context.newPage();
  await tabA.goto("/login");
  await tabA.getByLabel("Username or email", { exact: true }).fill(USER);
  await tabA.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await tabA.getByRole("button", { name: "Sign in" }).click();
  await expect(tabA).not.toHaveURL(/\/login/, { timeout: 30_000 });

  await openSecurity(tabA);
  const tabB = await context.newPage();
  await openSecurity(tabB);

  await tabA.getByRole("button", { name: "Create app password" }).click();
  const dialog = tabA.getByRole("dialog", { name: "New app password" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name", { exact: true }).fill(NAME);
  await dialog.getByLabel("Account password", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Save" }).click();
  await tabA.getByRole("button", { name: "Done" }).click();

  await expect(tabB.getByText(NAME)).toBeVisible({ timeout: 20_000 });

  await tabA.getByRole("button", { name: `More options: ${NAME}` }).click();
  await tabA.getByRole("menuitem", { name: "Revoke" }).click();
  await tabA.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
  await expect(tabA.getByText(NAME)).toHaveCount(0);

  await expect(tabB.getByText(NAME)).toHaveCount(0, { timeout: 20_000 });

  await tabB.reload();
  await expect(tabB.getByRole("button", { name: "Create app password" })).toBeVisible();
  await expect(tabB.getByText(NAME)).toHaveCount(0);
  await context.close();
});

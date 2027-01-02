// Admin security policy end to end (#3049), on the live app and API.
//
// One user of its own. The policy is set with `php artisan wgw:security-policy` on
// this machine (the admin pane would ask the admin to turn on two-factor first,
// and `admin` signs in for every other live spec). The policy is set only after
// the user exists and goes back to off afterwards, so other specs never see it.
// Cases run in order: skip the setup step within the grace period, then with no
// grace left set up an authenticator at sign-in. The DAV policy has feature tests
// (ProtocolSignInPolicyTest).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OWNER, passwordFor } from "./helpers/live-matrix";
import { expect, test, type Browser, type Page } from "./helpers/live-test";
import { Authenticator } from "./helpers/totp";
import { adminCreateUser, adminDeleteUser, describeAdmin } from "./helpers/admin-jmap";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const apiPackage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../api");

const USER = `e2e-policy-${Date.now().toString(36)}`;
const PASSWORD = passwordFor(USER);

test.describe.configure({ mode: "serial", timeout: 150_000 });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

function setPolicy(options: string[]): void {
  execFileSync("php", ["artisan", "wgw:security-policy", ...options], {
    cwd: apiPackage,
    stdio: "ignore",
  });
}

async function freshPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
  });
  return context.newPage();
}

async function submitPassword(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username or email", { exact: true }).fill(USER);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function expectSignedIn(page: Page): Promise<void> {
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
}

test.beforeAll(async () => {
  test.skip(
    !["127.0.0.1", "localhost"].includes(new URL(API).hostname),
    "sets the policy with artisan on this machine",
  );
  const created = await adminCreateUser(OWNER, {
    username: USER,
    password: PASSWORD,
    displayName: "E2E Policy",
    email: `${USER}@example.test`,
  });
  expect(created.ok, describeAdmin(created)).toBe(true);
});

test.afterAll(async () => {
  if (!["127.0.0.1", "localhost"].includes(new URL(API).hostname)) return;
  setPolicy(["--two-factor=off", "--protocol=account_password_allowed", "--grace-days=7"]);
  await adminDeleteUser(OWNER, USER);
});

test("within the grace period the setup step can be skipped", async ({ browser }) => {
  setPolicy(["--two-factor=everyone", "--grace-days=7"]);
  const page = await freshPage(browser);
  await submitPassword(page);
  await expect(page.getByRole("heading", { name: "Set up two-factor sign-in." })).toBeVisible();
  await expect(page.getByText(/You can skip this until/)).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expectSignedIn(page);
  await page.context().close();
});

test("with no grace left the user sets up an authenticator to sign in", async ({ browser }) => {
  setPolicy(["--grace-days=0"]);
  const page = await freshPage(browser);
  await submitPassword(page);
  await expect(page.getByRole("heading", { name: "Set up two-factor sign-in." })).toBeVisible();
  await expect(page.getByText("You need this to sign in.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Skip for now" })).toHaveCount(0);

  const key = (await page.getByLabel("Setup key", { exact: true }).inputValue()).replace(
    /\s+/g,
    "",
  );
  const authenticator = new Authenticator(key);
  await page.getByLabel("Code", { exact: true }).fill(await authenticator.next()); // the sixth digit submits

  const codes = page.getByRole("list", { name: "Recovery code" });
  await expect(codes.getByRole("listitem")).toHaveCount(10);
  await page.getByLabel("I saved these codes somewhere safe").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expectSignedIn(page);
  await page.context().close();

  // From now on the password alone asks for a code, like any two-factor user.
  const again = await freshPage(browser);
  await submitPassword(again);
  await expect(again.getByRole("heading", { name: "Two-factor auth" })).toBeVisible();
  await again.context().close();
});

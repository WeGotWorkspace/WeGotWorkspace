import { expect, test, type Page, type Request, type Response } from "@playwright/test";

const installBaseURL = process.env.WGW_INSTALL_BASE_URL ?? process.env.WGW_API_BASE_URL ?? "http://127.0.0.1:9080";
const adminUser = process.env.WGW_E2E_ADMIN_USER ?? "admin";
const adminPass = process.env.WGW_E2E_ADMIN_PASS ?? "longpassword99";
const adminEmail = process.env.WGW_E2E_ADMIN_EMAIL ?? "admin@e2e.test";
const database = process.env.WGW_E2E_DB ?? "sqlite";

expect.configure({ timeout: 15_000 });

async function assertInstallerNotInstalled(page: Page): Promise<void> {
  const response = await page.request.get("/api/v1/installer/bootstrap");
  expect(response.ok(), "installer bootstrap must respond before the wizard starts").toBe(true);
  const body = (await response.json()) as {
    // already_installed: the name before #3139; release mode installs an older release.
    state?: { alreadyInstalled?: boolean; already_installed?: boolean; step?: string };
  };
  expect(
    body.state?.alreadyInstalled ?? body.state?.already_installed ?? false,
    "fresh install requires an uninstalled tree",
  ).toBe(false);
  expect(body.state?.step).not.toBe("installed");
}

function isInstallerAction(request: Request, action?: string): boolean {
  if (request.method() !== "POST" || !request.url().includes("/api/v1/installer/action")) return false;
  return action === undefined || (request.postData() ?? "").includes(`"action":"${action}"`);
}

async function installerActionSucceeded(response: Response): Promise<boolean> {
  if (!response.ok()) return false;
  try {
    return ((await response.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/**
 * Clicks "Create workspace" until the installer sends a request (#3115). A click
 * that lands while the previous step is still settling can be ignored, and the
 * test then waited two minutes for a page that never came. A click that sends
 * nothing is noted and repeated, up to three times.
 */
async function createWorkspace(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Create workspace" });
  for (let attempt = 1; ; attempt++) {
    await expect(button).toBeEnabled();
    const sent = page
      .waitForRequest((request) => isInstallerAction(request), { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    await button.click();
    if (await sent) return;
    if (attempt === 3) throw new Error("Create workspace sent no installer request after three clicks (#3115)");
    test.info().annotations.push({
      type: "flaky",
      description: `Create workspace click ${attempt} sent no request (#3115); clicking again`,
    });
  }
}

test.describe("Fresh install", () => {
  test.use({
    baseURL: installBaseURL,
    ignoreHTTPSErrors: true,
  });

  test("installs a fresh release and signs in", async ({ page }) => {
    test.setTimeout(300_000);

    await assertInstallerNotInstalled(page);

    await page.goto("/install/", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Get started" })).toBeVisible();
    await page.getByRole("button", { name: "Get started" }).click();

    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(page.getByText("Needs attention.")).toHaveCount(0);

    if (database === "sqlite") {
      await page.getByRole("group", { name: "Database type" }).getByRole("button", { name: "SQLite" }).click();
    } else {
      await page.getByLabel("Host", { exact: true }).fill(process.env.WGW_E2E_DB_HOST ?? "127.0.0.1");
      await page.getByLabel("Port", { exact: true }).fill(process.env.WGW_E2E_DB_PORT ?? "3306");
      await page.getByLabel("Database", { exact: true }).fill(process.env.WGW_E2E_DB_NAME ?? "wgw");
      await page.getByLabel("User", { exact: true }).fill(process.env.WGW_E2E_DB_USER ?? "wgw");
      await page.getByLabel("Password", { exact: true }).fill(process.env.WGW_E2E_DB_PASSWORD ?? "wgw");
    }
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByLabel("Username", { exact: true }).fill(adminUser);
    await page.getByLabel("Email", { exact: true }).fill(adminEmail);
    await page.getByLabel("Password", { exact: true }).fill(adminPass);
    // The installer answers a failed action with HTTP 200 and `ok: false`, and the controller
    // then sends no further request. Settle on the install answer or the first failure.
    const settled = page.waitForResponse(
      async (response) => {
        if (!isInstallerAction(response.request())) return false;
        if (isInstallerAction(response.request(), "install")) return true;
        return !(await installerActionSucceeded(response));
      },
      { timeout: 120_000 },
    );
    settled.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled.
    await createWorkspace(page);
    const answer = await settled;
    const action = (answer.request().postDataJSON() as { action?: string } | null)?.action ?? "installer action";
    expect(
      await installerActionSucceeded(answer),
      `${action} answered ${answer.status()}: ${await answer.text().catch(() => "")}`,
    ).toBe(true);

    await expect(page.getByText("Your workspace is ready.")).toBeVisible({ timeout: 120_000 });
    await page.getByRole("button", { name: "Open workspace" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/install"), { timeout: 30_000 });

    const accessToken = await page.evaluate(() => window.localStorage.getItem("wgw.api.access_token"));
    expect(accessToken, "Open workspace stores the access token").toBeTruthy();

    const me = await page.request.get("/api/v1/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(me.status()).toBe(200);
    const body = (await me.json()) as { data?: { username?: string }; username?: string };
    const username = body.data?.username ?? body.username;
    expect(username).toBe(adminUser);
  });
});

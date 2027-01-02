// The offline shape blocks the API and the reachability probe, like the DevTools offline switch,
// because a dev-server page cannot reload with the browser fully offline.
// Docs: a doc shared with you reopens offline with the rights saved from the last online answer.
// A view-only share stays read-only offline and after reconnect. An edit share stays editable
// offline, and the offline edit syncs on reconnect.
import { expect, test, type Browser, type BrowserContext, type Page } from "./helpers/live-test";
import {
  appendToActiveDocBody,
  blockReachabilityAndApi,
  docsUrlForFile,
  expectSyncCompleted,
  myDriveDocSearchPath,
  reloadDocsOffline,
  restoreNetwork,
  seedDocAtPath,
  waitForDocSaved,
} from "./helpers/docs-live";
import { createShareBody, postFileShareJmap } from "./helpers/file-shares-jmap";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";
const OWNER = "admin";
const TEAMMATE = "member";

test.use({ storageState: { cookies: [], origins: [] } });

async function openAs(
  browser: Browser,
  username: string,
): Promise<{ context: BrowserContext; page: Page; accessToken: string }> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
  });
  const page = await context.newPage();
  const response = await page.request.post(`${API}/api/v1/auth/token`, {
    data: { username, password: PASSWORD },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const tokens = (await response.json()) as { access_token?: string };
  if (!tokens.access_token) throw new Error(`Login for ${username} did not return tokens.`);
  await context.addInitScript(
    ({ access }) => {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
    },
    { access: tokens.access_token },
  );
  return { context, page, accessToken: tokens.access_token };
}

async function shareWithTeammate(
  owner: { page: Page; accessToken: string },
  path: string,
  access: "view" | "edit",
): Promise<void> {
  await seedDocAtPath(path, "# Shared rights\n");
  await postFileShareJmap(
    owner.page.request,
    { Authorization: `Bearer ${owner.accessToken}` },
    createShareBody(OWNER, {
      path,
      kind: "member",
      defaultAccess: "view",
      shareWith: { [TEAMMATE]: { access } },
    }),
  );
}

test.describe("Docs share rights offline (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a view-only share stays read-only offline and after reconnect", async ({ browser }) => {
    const fileName = `e2e-rights-view-${Date.now()}.md`;
    const apiPath = `/${myDriveDocSearchPath(fileName)}`;
    const owner = await openAs(browser, OWNER);
    const member = await openAs(browser, TEAMMATE);

    try {
      await shareWithTeammate(owner, apiPath, "view");
      await member.page.goto(docsUrlForFile(apiPath));
      await expect(member.page.locator('.ProseMirror[contenteditable="false"]')).toBeVisible({
        timeout: 30_000,
      });

      await blockReachabilityAndApi(member.page);
      await reloadDocsOffline(member.page, apiPath);

      const editor = member.page.locator(".ProseMirror");
      await expect(editor).toBeVisible();
      await expect(editor).toHaveAttribute("contenteditable", "false");
      const token = `e2e-rights-view-token-${Date.now()}`;
      await editor.click();
      await member.page.keyboard.type(token);
      await expect(editor).not.toContainText(token);
      await expect(member.page.getByRole("status", { name: "Unsaved changes" })).toHaveCount(0);

      await restoreNetwork(member.page);
      await expect(editor).toHaveAttribute("contenteditable", "false");
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });

  test("an edit share opens editable offline from the saved answer and the edit syncs", async ({
    browser,
  }) => {
    const fileName = `e2e-rights-edit-${Date.now()}.md`;
    const apiPath = `/${myDriveDocSearchPath(fileName)}`;
    const token = `e2e-rights-edit-token-${Date.now()}`;
    const owner = await openAs(browser, OWNER);
    const member = await openAs(browser, TEAMMATE);

    try {
      await shareWithTeammate(owner, apiPath, "edit");
      await member.page.goto(docsUrlForFile(apiPath));
      await expect(member.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
        timeout: 30_000,
      });

      await blockReachabilityAndApi(member.page);
      await reloadDocsOffline(member.page, apiPath);
      await expect(member.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
        timeout: 30_000,
      });

      await appendToActiveDocBody(member.page, token);
      // With the API blocked and the app still counting itself online, the edit shows as pending or as a failed save.
      await expect(
        member.page
          .getByRole("status", { name: "Unsaved changes" })
          .or(member.page.getByRole("status", { name: "Save failed — changes not on server" })),
      ).toBeVisible({ timeout: 20_000 });

      await restoreNetwork(member.page);
      await expectSyncCompleted(member.page);
      await waitForDocSaved(member.page, apiPath, token);
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });
});

// An invited guest keeps no offline copy (Epic #2840 chunk F). In a cold browser the guest opens
// and edits a shared Doc: no offline account database, no collab room database and no remembered
// offline username are written for them, and the edit still reaches the server (collab runs in
// memory). When the grant goes, the client wipes what the device holds for the account.
import { expect, test, type Browser, type BrowserContext, type Page } from "./helpers/live-test";
import { docsUrlForFile, myDriveDocSearchPath, seedDocAtPath } from "./helpers/docs-live";
import { seedDriveFolder } from "./helpers/drive-seed";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";

test.use({ storageState: { cookies: [], origins: [] } });

type Session = { context: BrowserContext; page: Page; accessToken: string };

async function coldContext(browser: Browser, accessToken: string): Promise<Session> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
  });
  await context.addInitScript(
    ({ access }) => {
      if (!localStorage.getItem("wgw.api.access_token")) {
        localStorage.setItem("wgw.api.access_token", access);
        localStorage.setItem("wgw.api.session_kind", "member");
      }
    },
    { access: accessToken },
  );
  return { context, page: await context.newPage(), accessToken };
}

/** Everything this origin keeps that could hold the account's content. */
async function storedForAccount(
  page: Page,
): Promise<{ databases: string[]; offlineKeys: string[] }> {
  return page.evaluate(async () => {
    const databases = ((await indexedDB.databases?.()) ?? [])
      .map((info) => info.name ?? "")
      .filter((name) => name !== "");
    const offlineKeys = Object.keys(localStorage).filter((key) => key.startsWith("wgw.offline."));
    return { databases, offlineKeys };
  });
}

type Owner = { context: BrowserContext; headers: { Authorization: string } };

async function ownerSession(browser: Browser): Promise<Owner> {
  const context = await browser.newContext();
  const login = await context.request.post(`${API}/api/v1/auth/token`, {
    data: { username: "admin", password: PASSWORD },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
  const accessToken = ((await login.json()) as { access_token: string }).access_token;
  return { context, headers: { Authorization: `Bearer ${accessToken}` } };
}

/** Shares `apiPath` with a new invited guest (edit) and returns the guest's session token. */
async function inviteGuest(
  browser: Browser,
  owner: Owner,
  apiPath: string,
): Promise<{ username: string; accessToken: string; shareId: string }> {
  const created = await owner.context.request.post(`${API}/api/v1/files/shares`, {
    headers: owner.headers,
    data: { path: apiPath, kind: "member", defaultAccess: "view" },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const shareId = ((await created.json()) as { data: { id: string } }).data.id;
  const invited = await owner.context.request.post(
    `${API}/api/v1/files/shares/${shareId}/invites`,
    {
      headers: owner.headers,
      data: { email: `guest-${Date.now()}@outside.example`, access: "edit" },
    },
  );
  expect(invited.ok(), await invited.text()).toBeTruthy();
  const link = ((await invited.json()) as { data: { inviteLink: string | null } }).data.inviteLink;
  const token = /#token=([a-f0-9]{64})/.exec(link ?? "")?.[1];
  if (!token) throw new Error(`No invite link: ${link}`);
  const acceptContext = await browser.newContext();
  const accepted = await acceptContext.request.post(`${API}/api/v1/auth/guest-invitations/accept`, {
    data: { token, displayName: "Gina Outside" },
  });
  expect(accepted.ok(), await accepted.text()).toBeTruthy();
  const body = (await accepted.json()) as { username: string; access_token: string };
  await acceptContext.close();
  return { username: body.username, accessToken: body.access_token, shareId };
}

test.describe("Invited guest keeps no offline copy (live app, cold browser)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a guest edits a Doc with nothing stored on the device", async ({ browser }) => {
    const fileName = `e2e-guest-offline-${Date.now()}.md`;
    const apiPath = `/${myDriveDocSearchPath(fileName)}`;
    const ownerRequest = await browser.newContext();
    const login = await ownerRequest.request.post(`${API}/api/v1/auth/token`, {
      data: { username: "admin", password: PASSWORD },
    });
    expect(login.ok(), await login.text()).toBeTruthy();
    const headers = {
      Authorization: `Bearer ${((await login.json()) as { access_token: string }).access_token}`,
    };
    let guest: Session | null = null;

    try {
      await seedDocAtPath(apiPath, "# Offline\n\nStart\n");
      const created = await ownerRequest.request.post(`${API}/api/v1/files/shares`, {
        headers,
        data: { path: apiPath, kind: "member", defaultAccess: "view" },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const shareId = ((await created.json()) as { data: { id: string } }).data.id;
      const invited = await ownerRequest.request.post(
        `${API}/api/v1/files/shares/${shareId}/invites`,
        {
          headers,
          data: { email: `guest-${Date.now()}@outside.example`, access: "edit" },
        },
      );
      expect(invited.ok(), await invited.text()).toBeTruthy();
      const link = ((await invited.json()) as { data: { inviteLink: string | null } }).data
        .inviteLink;
      const token = /#token=([a-f0-9]{64})/.exec(link ?? "")?.[1];
      if (!token) throw new Error(`No invite link: ${link}`);

      const acceptContext = await browser.newContext();
      const accepted = await acceptContext.request.post(
        `${API}/api/v1/auth/guest-invitations/accept`,
        {
          data: { token, displayName: "Gina Outside" },
        },
      );
      expect(accepted.ok(), await accepted.text()).toBeTruthy();
      const guestBody = (await accepted.json()) as { username: string; access_token: string };
      await acceptContext.close();

      guest = await coldContext(browser, guestBody.access_token);
      const me = await guest.page.request.get(`${API}/api/v1/me`, {
        headers: { Authorization: `Bearer ${guestBody.access_token}` },
      });
      expect(((await me.json()) as { origin: string }).origin).toBe("guest");

      await guest.page.goto(docsUrlForFile(apiPath));
      const editor = guest.page.locator(".ProseMirror");
      await expect(editor).toBeVisible({ timeout: 30_000 });
      await editor.click();
      await editor.press("End");
      await editor.pressSequentially(" guest typed", { delay: 20 });
      await expect
        .poll(
          async () => {
            const content = await ownerRequest.request.get(
              `${API}/api/v1/files/content?path=${encodeURIComponent(apiPath)}`,
              { headers },
            );
            return content.ok() && (await content.text()).includes("guest typed");
          },
          { timeout: 30_000 },
        )
        .toBe(true);

      // A reload, so anything written lazily has had its chance.
      await guest.page.reload();
      await expect(guest.page.locator(".ProseMirror")).toContainText("guest typed", {
        timeout: 30_000,
      });
      const stored = await storedForAccount(guest.page);
      expect(stored.databases.filter((name) => name.startsWith("wgw-offline"))).toEqual([]);
      expect(
        stored.databases.filter((name) => name.endsWith(":v2") || name.endsWith(":v3")),
      ).toEqual([]);
      expect(stored.offlineKeys).toEqual([]);

      // Access loss: plant what an older client could have left for the guest, and a member's
      // copy on the same browser, then take the grant away. The session ends with the last
      // grant, and the client wipes the guest's copies only.
      const memberDb = "wgw-offline-someone-else";
      await guest.page.evaluate(
        async ({ username, member }) => {
          localStorage.setItem("wgw.offline.docs.username", username);
          localStorage.setItem("wgw.offline.notes.username", "someone-else");
          for (const name of [`wgw-offline-${username}`, member]) {
            await new Promise<void>((resolve, reject) => {
              const open = indexedDB.open(name, 1);
              open.onupgradeneeded = () => open.result.createObjectStore("meta");
              open.onsuccess = () => {
                open.result.close();
                resolve();
              };
              open.onerror = () => reject(open.error);
            });
          }
        },
        { username: guestBody.username, member: memberDb },
      );
      expect((await storedForAccount(guest.page)).offlineKeys.sort()).toEqual([
        "wgw.offline.docs.username",
        "wgw.offline.notes.username",
      ]);

      const share = await ownerRequest.request.get(`${API}/api/v1/files/shares/${shareId}`, {
        headers,
      });
      const updatedAt = ((await share.json()) as { data: { updatedAt: string } }).data.updatedAt;
      const removed = await ownerRequest.request.patch(`${API}/api/v1/files/shares/${shareId}`, {
        headers,
        data: { shareWith: { [guestBody.username]: null }, updatedAt },
      });
      expect(removed.ok(), await removed.text()).toBeTruthy();

      await expect
        .poll(async () => storedForAccount(guest!.page), { timeout: 45_000 })
        .toEqual({ databases: [memberDb], offlineKeys: ["wgw.offline.notes.username"] });
      expect(
        await guest.page.evaluate(() => localStorage.getItem("wgw.api.account_origin")),
      ).toBeNull();
    } finally {
      await ownerRequest.close();
      await guest?.context.close();
    }
  });
  test("a guest's edit is saved when they leave the Doc within the save delay", async ({
    browser,
  }) => {
    const folder = `/${myDriveDocSearchPath(`e2e-guest-leave-${Date.now()}`)}`;
    const pathA = `${folder}/a.md`;
    const pathB = `${folder}/b.md`;
    const owner = await ownerSession(browser);
    let guest: Session | null = null;
    try {
      await seedDriveFolder(folder, ["a.md", "b.md"]);
      // The folder is shared, so both Docs are open to the guest.
      const invited = await inviteGuest(browser, owner, folder);

      guest = await coldContext(browser, invited.accessToken);
      await guest.page.goto(docsUrlForFile(pathA));
      const editor = guest.page.locator(".ProseMirror");
      await expect(editor).toBeVisible({ timeout: 30_000 });
      await editor.click();
      await editor.press("End");
      await editor.pressSequentially(" leave-marker", { delay: 5 });
      // Inside the app, well under the 2 s save delay, without a reload.
      await guest.page.evaluate((url) => {
        window.history.pushState({}, "", url);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, docsUrlForFile(pathB));

      await expect
        .poll(
          async () => {
            const content = await owner.context.request.get(
              `${API}/api/v1/files/content?path=${encodeURIComponent(pathA)}`,
              { headers: owner.headers },
            );
            return content.ok() && (await content.text()).includes("leave-marker");
          },
          { timeout: 30_000 },
        )
        .toBe(true);
    } finally {
      await owner.context.close();
      await guest?.context.close();
    }
  });

  test("a guest opening Drive leaves no offline account database or bootstrap cache", async ({
    browser,
  }) => {
    const apiPath = `/${myDriveDocSearchPath(`e2e-guest-drive-${Date.now()}.md`)}`;
    const owner = await ownerSession(browser);
    let guest: Session | null = null;
    try {
      await seedDocAtPath(apiPath, "# Drive\n");
      const invited = await inviteGuest(browser, owner, apiPath);
      guest = await coldContext(browser, invited.accessToken);
      // The listing, or the guest's refusal of a home folder: either way Drive has settled.
      const settled = guest.page
        .getByText(/e2e-guest-drive-/)
        .or(guest.page.getByText("Could not load drive"))
        .first();
      await guest.page.goto("/drive");
      await expect(settled).toBeVisible({ timeout: 30_000 });
      await guest.page.reload();
      await expect(settled).toBeVisible({ timeout: 30_000 });
      const stored = await storedForAccount(guest.page);
      expect(stored.databases.filter((name) => name.startsWith("wgw-offline-"))).toEqual([]);
      expect(
        await guest.page.evaluate(() => localStorage.getItem("wgw.drive.bootstrap.session")),
      ).toBeNull();
    } finally {
      await owner.context.close();
      await guest?.context.close();
    }
  });
});

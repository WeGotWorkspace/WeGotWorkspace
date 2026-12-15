// Invite someone from outside to one Doc by email (Epic #2840 chunk C-api). In a fresh browser the
// invited person accepts with a display name, becomes a guest (`gst-`, role user), and opens the
// Doc in the live app. Another file of the owner stays closed to them, and the invite link works
// once.
import { expect, test, type BrowserContext } from "./helpers/live-test";
import { docsUrlForFile, myDriveDocSearchPath, seedDocAtPath } from "./helpers/docs-live";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";

test.use({ storageState: { cookies: [], origins: [] } });

test.describe("Invite a guest to a Doc by email (live app)", () => {
  test.describe.configure({ timeout: 120_000 });

  test("the invited person accepts once and opens only that Doc", async ({ browser }) => {
    const stamp = Date.now();
    const shared = `/${myDriveDocSearchPath(`e2e-guest-open-${stamp}.md`)}`;
    const other = `/${myDriveDocSearchPath(`e2e-guest-closed-${stamp}.md`)}`;
    const owner = await browser.newContext();
    let guest: BrowserContext | null = null;
    try {
      const login = await owner.request.post(`${API}/api/v1/auth/token`, {
        data: { username: "admin", password: PASSWORD },
      });
      expect(login.ok(), await login.text()).toBeTruthy();
      const token = ((await login.json()) as { access_token: string }).access_token;
      const headers = { Authorization: `Bearer ${token}` };
      await seedDocAtPath(shared, "# Shared with a guest\n\nOnly this one.\n");
      await seedDocAtPath(other, "# Not shared\n\nPrivate.\n");

      const created = await owner.request.post(`${API}/api/v1/files/shares`, {
        headers,
        data: { path: shared, kind: "member", defaultAccess: "view" },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const shareId = ((await created.json()) as { data: { id: string } }).data.id;
      const invited = await owner.request.post(`${API}/api/v1/files/shares/${shareId}/invites`, {
        headers,
        data: { email: `guest-${stamp}@outside.example`, access: "view" },
      });
      expect(invited.ok(), await invited.text()).toBeTruthy();
      const link = ((await invited.json()) as { data: { inviteLink: string | null } }).data
        .inviteLink;
      const inviteToken = /#token=([a-f0-9]{64})/.exec(link ?? "")?.[1];
      if (!inviteToken) throw new Error(`No invite link: ${link}`);

      guest = await browser.newContext({
        baseURL: APP,
        storageState: { cookies: [], origins: [] },
      });
      const accepted = await guest.request.post(`${API}/api/v1/auth/guest-invitations/accept`, {
        data: { token: inviteToken, displayName: "Olga Outside" },
      });
      expect(accepted.ok(), await accepted.text()).toBeTruthy();
      const body = (await accepted.json()) as {
        username: string;
        role: string;
        access_token: string;
      };
      expect(body.username).toMatch(/^gst-[a-z2-7]{16}$/);
      expect(body.role).toBe("user");

      // The link works once: a used invitation is unknown (404, see the OpenAPI).
      const again = await guest.request.post(`${API}/api/v1/auth/guest-invitations/accept`, {
        data: { token: inviteToken, displayName: "Olga Outside" },
      });
      expect(again.status()).toBe(404);

      const auth = { Authorization: `Bearer ${body.access_token}` };
      const readShared = await guest.request.get(
        `${API}/api/v1/files/content?path=${encodeURIComponent(shared)}`,
        { headers: auth },
      );
      expect(readShared.status()).toBe(200);
      const readOther = await guest.request.get(
        `${API}/api/v1/files/content?path=${encodeURIComponent(other)}`,
        { headers: auth },
      );
      expect([403, 404]).toContain(readOther.status());

      await guest.addInitScript(
        ({ access }) => {
          if (!localStorage.getItem("wgw.api.access_token")) {
            localStorage.setItem("wgw.api.access_token", access);
            localStorage.setItem("wgw.api.session_kind", "member");
          }
        },
        { access: body.access_token },
      );
      const page = await guest.newPage();
      await page.goto(docsUrlForFile(shared));
      await expect(page.locator(".ProseMirror")).toContainText("Only this one.", {
        timeout: 30_000,
      });
    } finally {
      await owner.close();
      await guest?.close();
    }
  });
});

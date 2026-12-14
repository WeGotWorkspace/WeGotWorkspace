// Docs collab for an invited guest (Epic #2840 chunk D): a person from outside, invited by
// email with edit access, edits a Doc live next to its owner in a second browser. When the
// owner removes the grant, or revokes the whole share, the guest leaves the room and gets no
// further edits. The same
// guest edits a spreadsheet live in Sheets.
import { expect, test, type Browser, type BrowserContext, type Page } from "./helpers/live-test";
import { docsUrlForFile, myDriveDocSearchPath, seedDocAtPath } from "./helpers/docs-live";
import {
  expectShown,
  openSheet,
  putSheet,
  removeSheet,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";

test.use({ storageState: { cookies: [], origins: [] } });

type Session = { context: BrowserContext; page: Page; accessToken: string };

async function contextWithToken(browser: Browser, accessToken: string): Promise<Session> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
  });
  await context.addInitScript(
    ({ access }) => {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
    },
    { access: accessToken },
  );
  return { context, page: await context.newPage(), accessToken };
}

async function openAsMember(browser: Browser, username: string): Promise<Session> {
  const context = await browser.newContext();
  const response = await context.request.post(`${API}/api/v1/auth/token`, {
    data: { username, password: PASSWORD },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const token = ((await response.json()) as { access_token: string }).access_token;
  await context.close();
  return contextWithToken(browser, token);
}

/** Invites by email (mail is off here, so the link comes back) and accepts as the guest. */
async function inviteAndAccept(
  owner: Session,
  shareId: string,
  email: string,
  displayName: string,
): Promise<{ username: string; accessToken: string }> {
  const headers = { Authorization: `Bearer ${owner.accessToken}` };
  const invited = await owner.page.request.post(`${API}/api/v1/files/shares/${shareId}/invites`, {
    headers,
    data: { email, access: "edit" },
  });
  expect(invited.ok(), await invited.text()).toBeTruthy();
  const link = ((await invited.json()) as { data: { inviteLink: string | null } }).data.inviteLink;
  const token = /#token=([a-f0-9]{64})/.exec(link ?? "")?.[1];
  if (!token) throw new Error(`No invite link in the response: ${link}`);

  // Accepted in its own context, so the refresh cookie lands in no other browser.
  const guestRequest = await owner.page.context().browser()!.newContext();
  const accepted = await guestRequest.request.post(`${API}/api/v1/auth/guest-invitations/accept`, {
    data: { token, displayName },
  });
  expect(accepted.ok(), await accepted.text()).toBeTruthy();
  const body = (await accepted.json()) as { username: string; access_token: string; role: string };
  await guestRequest.close();
  expect(body.username).toMatch(/^gst-/);
  expect(body.role).toBe("user");
  return { username: body.username, accessToken: body.access_token };
}

async function typeAtEnd(page: Page, text: string): Promise<void> {
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await editor.press("End");
  await editor.pressSequentially(text, { delay: 20 });
}

test.describe("Docs collab for an invited guest (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  for (const removal of ["grant", "share"] as const) {
    test(`an invited guest edits live next to the owner and leaves when the ${removal} goes`, async ({
      browser,
    }) => {
      const fileName = `e2e-guest-${Date.now()}.md`;
      const apiPath = `/${myDriveDocSearchPath(fileName)}`;
      const owner = await openAsMember(browser, "admin");
      let guest: Session | null = null;

      try {
        await seedDocAtPath(apiPath, "# Guest\n\nStart\n");
        const headers = { Authorization: `Bearer ${owner.accessToken}` };
        const created = await owner.page.request.post(`${API}/api/v1/files/shares`, {
          headers,
          data: { path: apiPath, kind: "member", defaultAccess: "view" },
        });
        expect(created.ok(), await created.text()).toBeTruthy();
        const shareId = ((await created.json()) as { data: { id: string } }).data.id;

        const invited = await inviteAndAccept(
          owner,
          shareId,
          `guest-${Date.now()}@outside.example`,
          "Gina Outside",
        );
        guest = await contextWithToken(browser, invited.accessToken);

        await owner.page.goto(docsUrlForFile(apiPath));
        await guest.page.goto(docsUrlForFile(apiPath));
        await expect(owner.page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
        await expect(guest.page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
        // The guest edits: the editor is writable, not a read-only view.
        await expect(guest.page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");

        await typeAtEnd(guest.page, " guest typed");
        await expect(owner.page.locator(".ProseMirror")).toContainText("guest typed", {
          timeout: 20_000,
        });
        await typeAtEnd(owner.page, " owner typed");
        await expect(guest.page.locator(".ProseMirror")).toContainText("owner typed", {
          timeout: 20_000,
        });

        // The guest's edit reaches the stored file.
        await expect
          .poll(
            async () => {
              const content = await owner.page.request.get(
                `${API}/api/v1/files/content?path=${encodeURIComponent(apiPath)}`,
                { headers },
              );
              return content.ok() && (await content.text()).includes("guest typed");
            },
            { timeout: 30_000 },
          )
          .toBe(true);

        if (removal === "grant") {
          const share = await owner.page.request.get(`${API}/api/v1/files/shares/${shareId}`, {
            headers,
          });
          const updatedAt = ((await share.json()) as { data: { updatedAt: string } }).data
            .updatedAt;
          const removed = await owner.page.request.patch(`${API}/api/v1/files/shares/${shareId}`, {
            headers,
            data: { shareWith: { [invited.username]: null }, updatedAt },
          });
          expect(removed.ok(), await removed.text()).toBeTruthy();
        } else {
          // The owner revokes the whole share, not only the guest's grant.
          const revoked = await owner.page.request.delete(`${API}/api/v1/files/shares/${shareId}`, {
            headers,
          });
          expect(revoked.ok(), await revoked.text()).toBeTruthy();
        }

        // The guest's session ended with their last grant: their next request is refused.
        await expect
          .poll(
            async () =>
              (
                await guest!.page.request.get(`${API}/api/v1/me`, {
                  headers: { Authorization: `Bearer ${invited.accessToken}` },
                })
              ).status(),
            { timeout: 15_000 },
          )
          .toBe(401);

        // Within one poll the owner's roster drops the guest and the data channel closes: a fresh
        // edit of the owner stops reaching the guest's page, and stays stopped.
        let marker = 0;
        const ownerEditReachesGuest = async (): Promise<boolean> => {
          marker += 1;
          const text = ` m${marker}x`;
          await typeAtEnd(owner.page, text);
          await guest!.page.waitForTimeout(3_000);
          return ((await guest!.page.locator("body").textContent()) ?? "").includes(text);
        };
        await expect.poll(ownerEditReachesGuest, { timeout: 20_000, intervals: [0] }).toBe(false);
        expect(await ownerEditReachesGuest()).toBe(false);
        expect(await ownerEditReachesGuest()).toBe(false);
      } finally {
        await owner.context.close();
        await guest?.context.close();
      }
    });
  }

  test("an invited guest edits a spreadsheet live next to the owner", async ({ browser }) => {
    const apiPath = `/users/admin/e2e-guest-sheet-${Date.now()}.ycsv`;
    const owner = await openAsMember(browser, "admin");
    let guest: Session | null = null;

    try {
      await putSheet(
        "admin",
        apiPath,
        ycsv(
          "blad",
          [{ ref: "naam" }, { ref: "aantal" }],
          [
            ["appel", "3"],
            ["peer", ""],
          ],
        ),
      );
      const created = await owner.page.request.post(`${API}/api/v1/files/shares`, {
        headers: { Authorization: `Bearer ${owner.accessToken}` },
        data: { path: apiPath, kind: "member", defaultAccess: "view" },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const shareId = ((await created.json()) as { data: { id: string } }).data.id;
      const invited = await inviteAndAccept(
        owner,
        shareId,
        `sheet-guest-${Date.now()}@outside.example`,
        "Sam Outside",
      );
      guest = await contextWithToken(browser, invited.accessToken);

      await openSheet(owner.page, apiPath);
      await openSheet(guest.page, apiPath);

      // The guest's edit and a formula on it reach the owner; the owner's edit reaches the guest.
      await typeInto(guest.page, "aantal2", "=aantal1*10");
      await expectShown(owner.page, 2, 2, "30", 15_000);
      await typeInto(owner.page, "aantal1", "7");
      await expectShown(guest.page, 1, 2, "7", 15_000);
      await expectShown(guest.page, 2, 2, "70", 15_000);
    } finally {
      await owner.context.close();
      await guest?.context.close();
      await removeSheet("admin", apiPath);
    }
  });
});

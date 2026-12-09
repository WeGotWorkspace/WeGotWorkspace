import { expect, test } from "./helpers/live-test";
import {
  dmChannel,
  postDm,
  pushConnected,
  signedInContext,
  tokenFor,
} from "./helpers/notifications-live";
import { cleanUpCase, readAllNotifications } from "./helpers/tasks-matrix";
import { api, OWNER, TEAMMATE } from "./helpers/live-matrix";

/**
 * Chat notifications carry their Team and Project (#2711), so the dashboard filter covers them:
 * a message in a Project's channel shows in Activity under that Project and its Team, a DM
 * (no Team, no Project) only under All and Personal.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const TEAM = "team";
const FILTER_KEY = "wgw.ui.projectFilter";

test("the dashboard filter covers a Project channel message and keeps a DM personal", async ({
  browser,
}) => {
  const id = `scope${Date.now().toString(36)}`;
  const name = `Scope ${id}`;
  const members = await api(OWNER, "GET", `/teams/${TEAM}/members`);
  const me = (members.json as { list: { username: string; isTeamAdmin: boolean }[] }).list.find(
    (m) => m.username === OWNER,
  );
  let appointed = false;
  if (me && !me.isTeamAdmin) {
    expect((await api(OWNER, "PUT", `/teams/${TEAM}/admins/${OWNER}`)).status).toBe(200);
    appointed = true;
  }
  const created = await api(OWNER, "POST", "/projects", { teamSlug: TEAM, name });
  expect(created.status, "POST /projects").toBeLessThan(300);
  const project = created.json as { id: string; resources: { channelId: string } };

  const ownerToken = await tokenFor(OWNER);
  const memberToken = await tokenFor(TEAMMATE);
  const context = await signedInContext(browser, ownerToken);
  const filterTo = async (value: string) => {
    await page.evaluate(
      ([key, v]) => {
        localStorage.setItem(key!, v!);
        window.dispatchEvent(new Event("wgw-project-filter"));
      },
      [FILTER_KEY, value],
    );
  };
  const page = await context.newPage();
  try {
    await page.goto("/activity");
    await pushConnected(context);
    const dm = await dmChannel(context, ownerToken, TEAMMATE);
    await postDm(context, memberToken, dm, `dm ${id}`);
    await postDm(context, memberToken, project.resources.channelId, `project ${id}`);

    const rows = page.locator("body");
    await filterTo("all");
    await expect(rows).toContainText(`dm ${id}`, { timeout: 20_000 });
    await expect(rows).toContainText(`project ${id}`);

    await filterTo(`p:${project.id}`);
    await expect(rows).toContainText(`project ${id}`);
    await expect(rows).not.toContainText(`dm ${id}`);

    await filterTo(`t:${TEAM}`);
    await expect(rows).toContainText(`project ${id}`);
    await expect(rows).not.toContainText(`dm ${id}`);

    await filterTo("personal");
    await expect(rows).toContainText(`dm ${id}`);
    await expect(rows).not.toContainText(`project ${id}`);
    await page.screenshot({ path: process.env.WGW_E2E_SHOT ?? "/dev/null" });
  } finally {
    await context.close();
    await api(OWNER, "POST", `/projects/${project.id}/archive`);
    await api(OWNER, "DELETE", `/projects/${project.id}`);
    if (appointed) await api(OWNER, "DELETE", `/teams/${TEAM}/admins/${OWNER}`);
    await cleanUpCase(id).catch(() => undefined);
    for (const user of [OWNER, TEAMMATE]) await readAllNotifications(user).catch(() => undefined);
  }
});

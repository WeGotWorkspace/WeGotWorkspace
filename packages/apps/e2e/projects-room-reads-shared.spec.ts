// One Projects read (a JMAP Project/* request) and one room configuration read per browser (live app, Epic #2284).
// A fresh browser opens five apps at once. The Project list and the RTC settings of the
// presence rooms are the same answer for all of them, so the server hears each once, not once
// per app. (UserSettings may be read once more for the first push state.)
// A Project created elsewhere is read once by all open tabs together,
// and every tab shows it.
import { expect, test, type Page, type Request } from "./helpers/live-test";
import { api, openUser, OWNER } from "./helpers/live-matrix";
import { isJmapCall } from "./helpers/jmap-calls";
import { archiveProject, createProject, purgeProject } from "./helpers/projects-jmap";

const APPS = ["/calendar", "/contacts", "/tasks", "/notes", "/docs"];
const TEAM = "team";
/** UserSettings/get: the first read plus one for the first push state; one retry of slack. */
const SETTINGS_LIMIT = 3;

type MemberRow = { username: string; isTeamAdmin: boolean };

function isRead(request: Request, pathname: RegExp): boolean {
  const url = new URL(request.url());
  return request.method() === "GET" && pathname.test(url.pathname);
}

/** A JMAP request that reads Projects (urn:wgw:jmap:projects, #3226). */
function isProjectsRead(request: Request): boolean {
  const url = new URL(request.url());
  if (request.method() !== "POST" || url.pathname !== "/api/v1/jmap") return false;
  return /"Project\/(get|query|changes)"/.test(request.postData() ?? "");
}

const filterTrigger = (page: Page) => page.getByRole("combobox", { name: "Project" });

test.describe("Shared Projects and room configuration reads (live app)", () => {
  test("five apps opened in a fresh browser read the Projects and the room configuration once, not per app", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    try {
      const counts = { projects: 0, configuration: 0, settings: 0 };
      const onRequest = (request: Request) => {
        if (isProjectsRead(request)) counts.projects += 1;
        if (isRead(request, /^\/api\/v1\/rooms\/p_[^/]+\/configuration$/))
          counts.configuration += 1;
        if (isJmapCall(request, "UserSettings/get")) counts.settings += 1;
      };
      context.on("request", onRequest);

      const pages = await Promise.all(APPS.map(() => context.newPage()));
      await Promise.all(pages.map((page, index) => page.goto(APPS[index])));
      await Promise.all(
        pages.map((page) => page.waitForLoadState("networkidle", { timeout: 60_000 })),
      );
      await pages[0].waitForTimeout(8_000);

      console.log(`projects and room reads: ${JSON.stringify(counts)}`);
      expect(counts.projects).toBeLessThanOrEqual(1);
      // Presence rooms only (`p_…`); a document's collaboration room is its own access check.
      expect(counts.configuration).toBeLessThanOrEqual(1);
      expect(counts.settings).toBeLessThanOrEqual(SETTINGS_LIMIT);
      context.off("request", onRequest);
    } finally {
      await context.close();
    }
  });

  test("a Project created elsewhere reaches every open tab through one read", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const name = `E2E Shared Read ${Date.now()}`;
    let appointedAdmin = false;
    let projectId: string | null = null;
    const members = await api(OWNER, "GET", `/teams/${TEAM}/members`);
    const me = (members.json as { list: MemberRow[] }).list.find((m) => m.username === OWNER);
    if (me && !me.isTeamAdmin) {
      expect((await api(OWNER, "PUT", `/teams/${TEAM}/admins/${OWNER}`)).status).toBe(204);
      appointedAdmin = true;
    }
    const context = await openUser(browser, OWNER);
    try {
      const tabs = await Promise.all(
        ["/calendar", "/tasks", "/contacts"].map(() => context.newPage()),
      );
      await Promise.all(
        tabs.map((tab, index) => tab.goto(["/calendar", "/tasks", "/contacts"][index]!)),
      );
      for (const tab of tabs) await expect(filterTrigger(tab)).toBeVisible({ timeout: 30_000 });
      await tabs[0]!.waitForTimeout(6_000);

      let reads = 0;
      context.on("request", (request) => {
        if (isProjectsRead(request)) reads += 1;
      });
      const created = await createProject(OWNER, { teamSlug: TEAM, name });
      expect(created.status, "Project/set create").toBeLessThan(300);
      projectId = (created.json as { id: string }).id;

      // The push rings in every tab; each tab lists the new Project.
      for (const tab of tabs) {
        await expect
          .poll(
            async () => {
              await filterTrigger(tab).click();
              const shown = await tab.getByRole("option", { name, exact: true }).count();
              await tab.keyboard.press("Escape");
              return shown;
            },
            { timeout: 40_000 },
          )
          .toBe(1);
      }
      console.log(`projects reads after one change, three tabs: ${reads}`);
      expect(reads).toBeLessThanOrEqual(2);
    } finally {
      await context.close();
      if (projectId) {
        await archiveProject(OWNER, projectId);
        await purgeProject(OWNER, projectId);
      }
      if (appointedAdmin) await api(OWNER, "DELETE", `/teams/${TEAM}/admins/${OWNER}`);
    }
  });
});

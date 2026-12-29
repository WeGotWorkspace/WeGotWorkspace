import { expect, test, type BrowserContext } from "./helpers/live-test";
import { openUser } from "./helpers/live-matrix";
import type { Tab } from "./helpers/live-matrix";
import { meshOpen, spyOnMesh } from "./helpers/mesh-spy";
import { PROJECT_ROOM_LINGER_MS } from "../src/presence-core/src/presence-project-rooms";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";
import { removeCollaborator } from "./helpers/projects-jmap";

/**
 * The Project presence room (#2841 chunk D-apps), with three browsers: the lead (team admin,
 * the Project channel open), the mate (Team member, the Project not open) and an invited guest
 * who collaborates on the Project.
 *
 * The guest joins the Project room and meets the lead there, and nobody else: they never join or
 * see the Team room. The mate never joins the Project room. A message the lead posts in the
 * Project channel shows once on the guest. Removing the guest takes them out of the room.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a collaborator meets the Project's members in the Project room and nobody else", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { run, lead, mate, team, project, guest } = await collaboratorWorld();
  const projectRoom = `p_projects.${project.id}`;
  const channelPath = `/meet/channels/${encodeURIComponent(project.resources.channelId)}`;

  const contexts: BrowserContext[] = [];
  const joined: Record<string, string[]> = {};
  const open = async (who: string, context: BrowserContext, url: string): Promise<Tab> => {
    contexts.push(context);
    await context.addInitScript(spyOnMesh);
    const page = (await context.newPage()) as Tab;
    joined[who] = [];
    page.on("response", (response) => {
      const match = /\/rooms\/([^/]+)\/participants/.exec(decodeURIComponent(response.url()));
      if (match && response.request().method() === "POST" && response.status() < 300) {
        joined[who].push(match[1]);
      }
    });
    await page.goto(url);
    return page;
  };

  try {
    const leadTab = await open("lead", await openUser(browser, lead), channelPath);
    const mateTab = await open("mate", await openUser(browser, mate), "/meet");
    const guestTab = await open("guest", await openGuest(browser, guest), channelPath);

    // The guest links to the lead over the Project room; the lead also links to the mate.
    await expect.poll(() => meshOpen(guestTab), { timeout: 90_000 }).toBe(1);
    await expect.poll(() => meshOpen(leadTab), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
    await expect.poll(() => meshOpen(mateTab), { timeout: 90_000 }).toBe(1);
    await guestTab.waitForTimeout(10_000);
    expect(await meshOpen(guestTab), "the guest links to the lead only").toBe(1);
    expect(await meshOpen(mateTab), "the mate links to the lead only").toBe(1);
    expect(new Set(joined.guest), "the guest's rooms").toEqual(new Set([projectRoom]));
    expect(joined.lead, "the lead joined the Project room").toContain(projectRoom);
    expect(joined.lead, "the lead joined the Team room").toContain(`p_groups.${team}`);
    expect(joined.mate, "the mate never joins the Project room").not.toContain(projectRoom);

    // A message in the Project channel shows once on the guest.
    const body = `kick-off ${run}`;
    const composer = leadTab.getByRole("textbox").last();
    await composer.fill(body);
    await composer.press("Enter");
    await expect(guestTab.getByText(body).first()).toBeVisible({ timeout: 30_000 });
    await guestTab.waitForTimeout(3_000);
    // Once in the message list (a side pane may show it too).
    for (const tab of [guestTab, leadTab]) {
      await expect(
        tab.locator("section .chat-message-list .chat-message__body").filter({ hasText: body }),
      ).toHaveCount(1);
    }

    // Removed: the guest is out of the room, the lead keeps the mate.
    await ok(removeCollaborator(lead, project.id, guest));
    await expect.poll(() => openNow(guestTab), { timeout: 90_000 }).toBe(0);
    await expect.poll(() => openNow(leadTab), { timeout: 90_000 }).toBe(1);
  } finally {
    for (const context of contexts) await context.close();
  }
});

test("a member's second tab with the Project channel open puts the mesh tab in the Project room, until it closes", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { team, lead, mate, project, guest } = await collaboratorWorld();
  const projectRoom = `p_projects.${project.id}`;
  const channelPath = `/meet/channels/${encodeURIComponent(project.resources.channelId)}`;
  const contexts: BrowserContext[] = [];
  const track = async (context: BrowserContext): Promise<BrowserContext> => {
    contexts.push(context);
    await context.addInitScript(spyOnMesh);
    return context;
  };

  try {
    const guestContext = await track(await openGuest(browser, guest));
    const guestTab = (await guestContext.newPage()) as Tab;
    await guestTab.goto(channelPath);

    const leadContext = await track(await openUser(browser, lead));
    const joined: string[] = [];
    leadContext.on("response", (response) => {
      const match = /\/rooms\/([^/]+)\/participants/.exec(decodeURIComponent(response.url()));
      if (match && response.request().method() === "POST" && response.status() < 300) {
        joined.push(match[1]);
      }
    });

    // Tab A holds the mesh (it joins the Team room); no Project view is open yet.
    const tabA = (await leadContext.newPage()) as Tab;
    await tabA.goto("/meet");
    await expect.poll(() => joined, { timeout: 90_000 }).toContain(`p_groups.${team}`);
    expect(joined, "no Project room without a Project view").not.toContain(projectRoom);
    const mateTab = (await (await track(await openUser(browser, mate))).newPage()) as Tab;
    await mateTab.goto("/meet");
    await expect.poll(() => openNow(tabA), { timeout: 90_000 }).toBeGreaterThanOrEqual(1);

    // Tab B opens the Project channel: tab A joins the Project room and the guest links to it.
    const tabB = (await leadContext.newPage()) as Tab;
    await tabB.goto(channelPath);
    await expect.poll(() => joined, { timeout: 90_000 }).toContain(projectRoom);
    await expect.poll(() => meshOpen(guestTab), { timeout: 90_000 }).toBe(1);
    await expect.poll(() => openNow(guestTab), { timeout: 30_000 }).toBe(1);

    // Tab B closes: after the linger the guest's link is gone, tab A keeps its Team room.
    await tabB.close();
    await expect
      .poll(() => openNow(guestTab), { timeout: PROJECT_ROOM_LINGER_MS + 60_000 })
      .toBe(0);
    expect(await openNow(tabA), "tab A keeps its link to the mate").toBeGreaterThanOrEqual(1);
  } finally {
    for (const context of contexts) await context.close();
  }
});

/** Data channels open right now (`meshOpen` counts every one that ever opened). */
function openNow(tab: Tab): Promise<number> {
  return tab.evaluate(
    () =>
      (
        window as Window & { __meshSpy?: { channels: RTCDataChannel[] } }
      ).__meshSpy?.channels.filter((channel) => channel.readyState === "open").length ?? 0,
  );
}

import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { api, openUser } from "./helpers/live-matrix";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";

/**
 * Meet in the Project channel (#2841 chunk E), with three browsers. The lead starts a call in
 * the Project channel and the invited guest joins it directly, with no lobby. The mate holds a
 * call in a Team channel outside the Project; the guest's join there is refused, the knock too.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

async function click(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).first().click({ timeout: 30_000 });
}

/** Start or join, with one reload when the button is late. */
async function enterCall(page: Page, name: "Meet" | "Join"): Promise<void> {
  try {
    await click(page, name);
  } catch {
    await page.reload();
    await click(page, name);
  }
  await page.getByRole("button", { name: "Leave" }).waitFor({ timeout: 30_000 });
}

/** A signaling join from inside the tab, with its own token, as the call client sends it. */
function joinFromTab(
  page: Page,
  room: string,
  name: string,
): Promise<{ status: number; code: string }> {
  return page.evaluate(
    async ({ room, name }) => {
      const res = await fetch(`/api/v1/rooms/${encodeURIComponent(room)}/participants`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("wgw.api.access_token") ?? ""}`,
        },
        body: JSON.stringify({ peerId: "probe", name }),
      });
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      return { status: res.status, code: body.code ?? "" };
    },
    { room, name },
  );
}

test("a collaborator calls in the Project channel and is refused in a Team channel", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { run, lead, mate, team, project, guest } = await collaboratorWorld();
  const teamChannel = (
    (await ok(
      api(lead, "POST", "/chat/channels", {
        name: `General ${run}`,
        kind: "channel",
        groupSlug: team,
      }),
    )) as { id: string }
  ).id;
  const projectChannel = project.resources.channelId;
  const at = (channel: string) => `/meet/channels/${encodeURIComponent(channel)}`;

  const contexts: BrowserContext[] = [];
  const open = async (context: BrowserContext, url: string): Promise<Page> => {
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(url);
    return page;
  };

  try {
    const leadTab = await open(await openUser(browser, lead), at(projectChannel));
    const mateTab = await open(await openUser(browser, mate), at(teamChannel));
    const guestTab = await open(await openGuest(browser, guest), at(projectChannel));

    await enterCall(leadTab, "Meet");
    await enterCall(mateTab, "Meet");

    // The guest joins the Project channel's call directly and sees the lead in it.
    await enterCall(guestTab, "Join");
    await expect(guestTab.getByText(lead).first()).toBeVisible({ timeout: 30_000 });
    await expect(leadTab.getByText(`Gina ${run}`).first()).toBeVisible({ timeout: 30_000 });

    // The Team channel's call refuses the guest, the knock included.
    expect(await joinFromTab(guestTab, teamChannel, "Gina")).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await joinFromTab(guestTab, teamChannel, `__wgw_knock__:Gina`)).toEqual({
      status: 403,
      code: "forbidden",
    });
    // Control: the same probe from the lead's tab reaches the Team channel's call.
    expect((await joinFromTab(leadTab, teamChannel, "Lead")).status).toBe(200);
  } finally {
    for (const context of contexts) await context.close();
  }
});

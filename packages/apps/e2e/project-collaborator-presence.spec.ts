import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type BrowserContext } from "./helpers/live-test";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import type { Tab } from "./helpers/live-matrix";
import { meshOpen, spyOnMesh } from "./helpers/mesh-spy";

/**
 * The Project presence room (#2841 chunk D-apps), with three browsers: the lead (team admin,
 * the Project channel open), the mate (Team member, the Project not open) and an invited guest
 * who collaborates on the Project.
 *
 * The guest joins the Project room and meets the lead there, and nobody else: they never join or
 * see the Team room. The mate never joins the Project room. A message the lead posts in the
 * Project channel shows once on the guest. Removing the guest takes them out of the room.
 */

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "api");

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a collaborator meets the Project's members in the Project room and nobody else", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const run = Date.now().toString(36);
  const lead = `e2e-lead-${run}`;
  const mate = `e2e-mate-${run}`;
  const team = `e2e-pc-${run}`;
  for (const username of [lead, mate]) {
    await ok(
      api(OWNER, "POST", "/admin/users", {
        username,
        password: passwordFor(username),
        displayName: username,
        email: `${username}@example.test`,
      }),
    );
  }
  await ok(api(OWNER, "POST", "/admin/groups", { slug: team, displayName: team }));
  for (const member of [lead, mate]) {
    await ok(api(OWNER, "PUT", `/admin/groups/${team}/members/${member}`));
  }
  await ok(api(OWNER, "PUT", `/teams/${team}/admins/${lead}`));
  const project = (await ok(
    api(lead, "POST", "/projects", { teamSlug: team, name: `Launch ${run}` }),
  )) as {
    id: string;
    resources: { channelId: string };
  };
  const added = (await ok(
    api(lead, "POST", `/projects/${project.id}/collaborators`, {
      email: `gina-${run}@outside.example`,
      displayName: `Gina ${run}`,
    }),
  )) as { collaborator: { username: string } };
  const guest = added.collaborator.username;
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
      if (
        process.env.WGW_E2E_DEBUG &&
        who === "guest" &&
        /api\/v1\/(rooms|projects|settings)/.test(response.url())
      ) {
        console.log(
          "GUEST",
          response.request().method(),
          response.status(),
          decodeURIComponent(response.url()).replace(/^.*\/api\/v1/, ""),
        );
      }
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
    await ok(api(lead, "DELETE", `/projects/${project.id}/collaborators/${guest}`));
    await expect.poll(() => openNow(guestTab), { timeout: 90_000 }).toBe(0);
    await expect.poll(() => openNow(leadTab), { timeout: 90_000 }).toBe(1);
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

async function ok(response: Promise<{ status: number; json: unknown }>): Promise<unknown> {
  const { status, json } = await response;
  if (status >= 300) throw new Error(`API ${status}: ${JSON.stringify(json)}`);
  return json;
}

/** Signs the guest in with a sign-in link issued on the server, as the link mail would. */
async function openGuest(browser: Browser, username: string): Promise<BrowserContext> {
  const boot =
    '$app = require "bootstrap/app.php"; $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();';
  const token = execFileSync(
    "php",
    [
      "-r",
      `require "vendor/autoload.php"; ${boot} echo $app->make(App\\Services\\Guest\\GuestSignInLinks::class)->issue($argv[1]);`,
      username,
    ],
    { cwd: apiDir, encoding: "utf8" },
  ).trim();
  const res = await fetch(`${API}/api/v1/auth/guest-sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(`guest sign-in failed: ${res.status} ${await res.text()}`);
  const { access_token: access } = (await res.json()) as { access_token: string };
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1400, height: 900 },
  });
  if (cookie) {
    await context.addCookies([
      {
        name: "wgw_refresh",
        value: cookie.split(";")[0]!.slice("wgw_refresh=".length),
        domain: new URL(APP).hostname,
        path: "/api/v1/auth",
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  }
  await context.addInitScript((value) => {
    localStorage.setItem("wgw.api.access_token", value);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, access);
  return context;
}

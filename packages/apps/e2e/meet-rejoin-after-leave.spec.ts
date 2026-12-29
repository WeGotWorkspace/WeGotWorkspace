import { expect, test, type Request, type Route } from "./helpers/live-test";
import { api, openUser, OWNER } from "./helpers/live-matrix";
import { setTeamAdmin } from "./helpers/teams-jmap";

/**
 * Leaving a call and tapping Join again right away gets back into the call: the
 * join waits for the leave request instead of being dropped as "already in this
 * call", and only then signs the person in again.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a join tapped while the leave request is running gets back into the call", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const group = `e2e-rejoin-${Date.now().toString(36)}`;
  for (const [method, path, body] of [
    ["POST", "/admin/groups", { slug: group, displayName: group }],
    ["PUT", `/admin/groups/${group}/members/${OWNER}`, undefined],
  ] as const) {
    const res = await api(OWNER, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path} ${res.status}`);
  }
  // A named Team channel is added by a team admin of that Team (Team/set, #3227).
  const appointed = await setTeamAdmin(OWNER, group, OWNER, true);
  if (appointed.status >= 300) throw new Error(`Team/set ${group} ${appointed.status}`);
  const created = await api(OWNER, "POST", "/chat/channels", {
    name: group,
    kind: "channel",
    groupSlug: group,
  });
  if (created.status !== 201) throw new Error(`Create channel ${created.status}`);
  const channelId = (created.json as { id: string }).id;

  const context = await openUser(browser, OWNER);
  try {
    await context.grantPermissions(["camera", "microphone"]);
    const page = await context.newPage();

    const posts: Request[] = [];
    let callRoom: string | null = null;
    // Sign-ins for the call's room only: the app opens other rooms on its own.
    const callPosts = () =>
      posts.filter((request) => request.url().includes(`/rooms/${callRoom}/`));
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/api\/v1\/rooms\/[^/]+\/participants\/?$/.test(request.url())
      ) {
        posts.push(request);
      }
    });
    let releaseLeave: (() => void) | undefined;
    const leaveHeld = new Promise<void>((resolve) => {
      releaseLeave = resolve;
    });
    let leaveSeen: (() => void) | undefined;
    const leaveRequested = new Promise<void>((resolve) => {
      leaveSeen = resolve;
    });
    await page.route(/\/api\/v1\/rooms\/[^/]+\/participants\/[^/]+$/, async (route: Route) => {
      // The app tunnels DELETE through POST (`X-HTTP-Method-Override`).
      const sent =
        (await route.request().headerValue("x-http-method-override")) ?? route.request().method();
      if (sent !== "DELETE") return route.fallback();
      callRoom =
        route
          .request()
          .url()
          .match(/\/rooms\/([^/]+)\/participants\//)?.[1] ?? null;
      leaveSeen?.();
      await leaveHeld;
      return route.fallback();
    });

    await page.goto(`/meet/channels/${channelId}`);
    await page
      .getByRole("button", { name: "Meet", exact: true })
      .first()
      .click({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();

    await page.getByRole("button", { name: "Leave" }).click();
    await leaveRequested;
    // Tap Join/Meet for the same room while the leave request is still held.
    await page
      .getByRole("button", { name: /^(Join|Meet)$/ })
      .first()
      .click({ timeout: 5_000 });
    await page.waitForTimeout(1_000);
    expect(callPosts(), "no new sign-in while the leave request is held").toHaveLength(1);

    releaseLeave?.();
    await expect.poll(() => callPosts().length, { timeout: 30_000 }).toBe(2);
    await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();
  } finally {
    await context.close();
  }
});

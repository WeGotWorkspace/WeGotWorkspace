// A newcomer who joined a quiet presence room while push was down (live app and API).
// When push connects, every room behind it polls once, so the admin finds the member
// well before the 30 s quiet-room heartbeat would.
// Run alone: playwright test --config playwright.live.config.mjs e2e/meet-push-catchup.spec.ts
import { expect, test, type Route } from "./helpers/live-test";
import { api, openUser, OWNER, TEAMMATE } from "./helpers/live-matrix";
import type { Tab } from "./helpers/live-matrix";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** Under the 30 s quiet-room heartbeat, which must not be what passes. */
const CATCH_UP_MS = 15_000;

test("a member who joined while push was down is found when push connects", async ({ browser }) => {
  test.setTimeout(180_000);
  const team = `e2e-pcu-${Date.now().toString(36)}`;
  const created = await api(OWNER, "POST", "/admin/groups", { slug: team, displayName: team });
  expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
  for (const user of [OWNER, TEAMMATE]) {
    const added = await api(OWNER, "PUT", `/admin/groups/${team}/members/${user}`);
    expect(added.status, JSON.stringify(added.json)).toBeLessThan(300);
  }

  const adminContext = await openUser(browser, OWNER);
  const memberContext = await openUser(browser, TEAMMATE);
  try {
    // Push is refused for admin: its rooms fall back to the poll.
    const refusePush = (route: Route) => route.fulfill({ status: 500, body: "push down" });
    await adminContext.route("**/jmap/events/**", refusePush);

    const admin = (await adminContext.newPage()) as Tab;
    const roomPoll200 = admin.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        /\/api\/v1\/rooms\/[^/]+\/events/.test(response.url()) &&
        response.status() === 200,
      { timeout: 60_000 },
    );
    await admin.goto("/meet");
    await roomPoll200;

    // Admin polls no more, so only the push catch-up can find the newcomer.
    const ROOM_EVENTS = /\/api\/v1\/rooms\/[^/]+\/events/;
    const dropRoomPolls = (route: Route) =>
      route.request().method() === "GET" ? route.abort() : route.fallback();
    await adminContext.route(ROOM_EVENTS, dropRoomPolls);

    const member = (await memberContext.newPage()) as Tab;
    const joined = member.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/v1\/rooms\/[^/]+\/participants/.test(response.url()) &&
        response.status() === 200,
      { timeout: 60_000 },
    );
    await member.goto("/meet");
    await joined;
    await expect(member.locator(".meet-direct-message-row").first()).toBeVisible({
      timeout: 60_000,
    });

    const row = admin.locator(".meet-direct-message-row").filter({ hasText: "Member" });
    await expect(row.locator('[data-presence="online"]')).toHaveCount(0);

    const pushConnected = admin.waitForResponse(
      (response) =>
        response.url().includes("/api/v1/jmap/events/") &&
        response.request().method() === "GET" &&
        response.status() === 200,
      { timeout: 90_000 },
    );
    // Push comes back without any state event, so nothing rings the doorbell:
    // only the poll the loop schedules on connect can find the newcomer. The
    // newest route wins, so this one answers before the refusal is removed.
    const quietPush = (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: "retry: 3000\n\n",
      });
    await adminContext.route("**/jmap/events/**", quietPush);
    await adminContext.unroute("**/jmap/events/**", refusePush);
    await pushConnected;
    await adminContext.unroute(ROOM_EVENTS, dropRoomPolls);
    await expect(row.locator('[data-presence="online"]')).toBeVisible({ timeout: CATCH_UP_MS });
  } finally {
    await adminContext.close();
    await memberContext.close();
  }
});

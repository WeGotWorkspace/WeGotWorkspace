import fs from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Browser, type Page, type Request } from "./helpers/live-test";
import { api, chatMessageId, openUser, OWNER, passwordFor, sleep } from "./helpers/live-matrix";
import { setTeamAdmin } from "./helpers/teams-jmap";
import { inboxRowsAs, jmapCalls } from "./helpers/notifications-jmap";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminRemoveTeamMember,
  ensureAdmin,
} from "./helpers/admin-jmap";

/**
 * Requests one chat message costs its readers (#2986). P Team members (default
 * 4) have the same Team channel open; a writer outside the browser posts M
 * messages (default 8) through the API, a few seconds apart. Every request a
 * member's browser sends while that happens is counted by route.
 *
 * The X8 cell of the 2026-12-21 traffic spike measured 8.9 requests per
 * member per message after the doorbell read: the sync round (4 JMAP), the
 * read marker (1.75), the inbox read (1.4), `notifications/ack` (0.75) and
 * `notifications/local-ack` (0.75). #2986 makes the round one request and lets
 * the read marker carry the inbox rows. The inbox moved to JMAP since
 * (urn:wgw:jmap:notifications): its requests count as `JMAP Notification/…`,
 * apart from the sync round's `POST /jmap`.
 *
 * Manual measurement: `WGW_CHAT_REQUEST_BUDGET=1`, on a production preview
 * build, with `playwright.traffic.config.mjs` (it also reports the service
 * worker's own fetches). Writes the per-route counts to `WGW_CHAT_REQUEST_BUDGET_OUT`.
 * `WGW_CHAT_REQUEST_BUDGET_MAX` (per member per message, follow-up routes
 * only) fails the run above it.
 */

const ON = process.env.WGW_CHAT_REQUEST_BUDGET === "1";
const P = Number(process.env.WGW_CHAT_REQUEST_BUDGET_PEOPLE ?? 4);
const M = Number(process.env.WGW_CHAT_REQUEST_BUDGET_MESSAGES ?? 8);
const MAX = process.env.WGW_CHAT_REQUEST_BUDGET_MAX
  ? Number(process.env.WGW_CHAT_REQUEST_BUDGET_MAX)
  : null;
const OUT =
  process.env.WGW_CHAT_REQUEST_BUDGET_OUT ??
  path.join("test-results", "chat-message-request-budget.json");
const TEAM = "e2e-chat-requests";
const WRITER = "e2e-chatreq-writer";

test.skip(!ON, "manual measurement: set WGW_CHAT_REQUEST_BUDGET=1");
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

/** The follow-up a message causes, as counted in the spike's X8 cell. */
const FOLLOW_UP = [
  // The sync round and, since the JMAP chat writes, the read marker (`ChatChannel/set`).
  "POST /jmap",
  // Kept so a run against an older server still counts its read-marker post.
  "POST /chat/channels/:id/read-marker",
  "JMAP Notification/query",
  "JMAP Notification/set",
  "JMAP Notification/localAck",
] as const;

function routeOf(request: Request): string | null {
  const url = new URL(request.url());
  const at = url.pathname.indexOf("/api/v1/");
  if (at < 0) return null;
  const route = url.pathname
    .slice(at + "/api/v1".length)
    .replace(/\/chat\/channels\/[^/]+/, "/chat/channels/:id")
    .replace(/\/notifications\/[0-9A-Za-z]{20,}/, "/notifications/:id");
  // The inbox shares the JMAP endpoint with the sync round: name it by its method.
  const inbox = jmapCalls(request)?.[0]?.[0];
  if (inbox?.startsWith("Notification/")) return `JMAP ${inbox}`;
  return `${request.method()} ${route}`;
}

test(`one chat message: requests per member (${P} members, ${M} messages)`, async () => {
  test.setTimeout(20 * 60_000);
  const members = Array.from(
    { length: P },
    (_, i) => `e2e-chatreq-${String(i + 1).padStart(2, "0")}`,
  );
  await teamWith([WRITER, ...members]);
  const channelId = await teamChannel(`Requests ${Date.now().toString(36)}`);

  const browser: Browser = await chromium.launch();
  const pages: Page[] = [];
  const counts = members.map(() => new Map<string, number>());
  let counting = false;
  try {
    for (const [index, member] of members.entries()) {
      const context = await openUser(browser, member, { viewport: { width: 1280, height: 800 } });
      // The context sees the service worker's fetches too (traffic config).
      context.on("request", (request) => {
        if (!counting) return;
        const route = routeOf(request);
        if (!route) return;
        const mine = counts[index]!;
        mine.set(route, (mine.get(route) ?? 0) + 1);
      });
      const page = await context.newPage();
      await page.goto(`/meet/channels/${channelId}`);
      pages.push(page);
    }
    for (const page of pages) {
      await expect(page.getByRole("textbox", { name: /message/i }).first()).toBeVisible({
        timeout: 60_000,
      });
    }
    // Let start-up reads settle before counting.
    await sleep(20_000);

    counting = true;
    const bodies: string[] = [];
    for (let i = 0; i < M; i += 1) {
      const body = `request budget ${i} ${Date.now().toString(36)}`;
      bodies.push(body);
      const res = await api(WRITER, "POST", `/chat/channels/${channelId}/messages`, {
        id: chatMessageId(),
        body,
      });
      expect([200, 201]).toContain(res.status);
      await sleep(6_000 + Math.floor(Math.random() * 4_000));
    }
    // Every reader shows the last message before counting stops.
    for (const page of pages) {
      await expect(page.getByText(bodies.at(-1)!).first()).toBeVisible({ timeout: 30_000 });
    }
    await sleep(10_000);
    counting = false;

    // The open channel's rows are read on the server, whichever request did it.
    for (const member of members) {
      const rows = (await inboxRowsAs(api, member, { unread: true })).filter((row) =>
        String((row as { navigate?: string }).navigate ?? "").includes(channelId),
      );
      expect(rows, `${member} unread rows for the open channel`).toEqual([]);
    }

    const perMemberPerMessage = (route: string) =>
      counts.reduce((sum, mine) => sum + (mine.get(route) ?? 0), 0) / (P * M);
    const routes = [...new Set(counts.flatMap((mine) => [...mine.keys()]))].sort();
    const table = Object.fromEntries(
      routes.map((route) => [route, Number(perMemberPerMessage(route).toFixed(2))]),
    );
    const followUp = FOLLOW_UP.reduce((sum, route) => sum + perMemberPerMessage(route), 0);
    const report = {
      people: P,
      messages: M,
      perMemberPerMessage: table,
      followUpPerMemberPerMessage: Number(followUp.toFixed(2)),
      followUpPerMessageTeamOf10: Number((followUp * 10).toFixed(1)),
      allPerMemberPerMessage: Number(
        routes.reduce((sum, route) => sum + perMemberPerMessage(route), 0).toFixed(2),
      ),
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(`[chat-requests] ${JSON.stringify(report)}`);
    if (MAX !== null) expect(followUp).toBeLessThanOrEqual(MAX);
  } finally {
    await browser.close().catch(() => undefined);
  }
});

async function teamWith(users: string[]): Promise<void> {
  for (const user of users) {
    ensureAdmin(
      await adminCreateUser(OWNER, {
        username: user,
        password: passwordFor(user),
        displayName: `Chat ${user.slice(-6)}`,
        email: `${user}@example.test`,
      }),
      `create ${user}`,
      { allowExisting: true },
    );
  }
  ensureAdmin(await adminCreateTeam(OWNER, TEAM, "Chat requests"), "Team", { allowExisting: true });
  for (const user of users) {
    ensureAdmin(await adminAddTeamMember(OWNER, TEAM, user), `add ${user}`, {
      allowExisting: true,
    });
  }
}

async function teamChannel(name: string): Promise<string> {
  ensureAdmin(await adminAddTeamMember(OWNER, TEAM, OWNER), "admin in", { allowExisting: true });
  ok(await setTeamAdmin(OWNER, TEAM, OWNER, true), "Team admin");
  const created = await api(OWNER, "POST", "/chat/channels", {
    name,
    kind: "channel",
    groupSlug: TEAM,
  });
  if (created.status !== 201) throw new Error(`channel ${created.status}`);
  await adminRemoveTeamMember(OWNER, TEAM, OWNER);
  return (created.json as { id: string }).id;
}

function ok(res: { status: number; json: unknown }, what: string): void {
  if ([200, 201, 204].includes(res.status)) return;
  const error = JSON.stringify(res.json ?? "");
  if ([400, 409, 422].includes(res.status) && /already|exists|taken/i.test(error)) return;
  throw new Error(`${what}: ${res.status} ${error}`);
}

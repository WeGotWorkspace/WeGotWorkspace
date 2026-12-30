import { expect, test, type BrowserContext, type Request } from "./helpers/live-test";
import { api, chatMessageId, openUser, OWNER, passwordFor, sleep } from "./helpers/live-matrix";

/**
 * Chat reads per user action (#3218): opening Meet and receiving one message
 * each cost one JMAP request, whatever the number of channels. The reader is in
 * CHANNELS channels; every chat request the reader's browser sends is counted:
 * REST under `/chat/` and each `POST /jmap` whose method calls name a Chat type.
 *
 * - open: a reload of `/meet` after the first visit filled the device copy.
 * - receive: a writer outside the browser posts one message in the open channel.
 *
 * The channel list pages through `ChatChannel/query` (paging rule #3134): no
 * `ChatChannel/get` with `ids: null`, at most 100 channels a page.
 * `WGW_CHAT_READ_REQUESTS_CHANNELS=250` measures many channels.
 *
 * `WGW_CHAT_READ_REQUESTS_REPORT=1` only prints the counts (used to measure the
 * path before this change); otherwise the counts are asserted.
 */

const CHANNELS = Number(process.env.WGW_CHAT_READ_REQUESTS_CHANNELS ?? 8);
const REPORT_ONLY = process.env.WGW_CHAT_READ_REQUESTS_REPORT === "1";
/** Quiet time after which a phase counts as settled. */
const SETTLE_MS = 12_000;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

type Counted = {
  route: string;
  chatJmap: boolean;
  /** `ChatChannel/get` with `ids: null` in this request. */
  channelGetAll?: boolean;
  /** The `limit` of each `ChatChannel/query` in this request. */
  channelPages?: number[];
};

type MethodCall = [string, Record<string, unknown>, string];

function channelListCalls(body: string): Pick<Counted, "channelGetAll" | "channelPages"> {
  let calls: MethodCall[] = [];
  try {
    calls = (JSON.parse(body) as { methodCalls?: MethodCall[] }).methodCalls ?? [];
  } catch {
    calls = [];
  }
  return {
    channelGetAll: calls.some(([name, args]) => name === "ChatChannel/get" && args.ids === null),
    channelPages: calls
      .filter(([name]) => name === "ChatChannel/query")
      .map(([, args]) => Number(args.limit)),
  };
}

function chatRequest(request: Request): Counted | null {
  const url = new URL(request.url());
  const at = url.pathname.indexOf("/api/v1/");
  if (at < 0) return null;
  const path = url.pathname.slice(at + "/api/v1".length);
  if (path === "/jmap" && request.method() === "POST") {
    const body = request.postData() ?? "";
    if (/"Chat(Channel|Message)\/(get|changes|query)/.test(body)) {
      return { route: "POST /jmap (read)", chatJmap: true, ...channelListCalls(body) };
    }
    // The read marker of the open channel is a write (`ChatChannel/set`): listed, not a read.
    return /"Chat(Channel|Message)\/set"/.test(body)
      ? { route: "POST /jmap (write)", chatJmap: false }
      : null;
  }
  if (!path.startsWith("/chat/")) return null;
  const route = path
    .replace(/\/chat\/channels\/(?!changes)[^/]+/, "/chat/channels/:id")
    .replace(/\/chat\/messages\/(?!changes)[^/]+/, "/chat/messages/:id");
  return { route: `${request.method()} ${route}`, chatJmap: false };
}

function tally(list: readonly Counted[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of list) out[entry.route] = (out[entry.route] ?? 0) + 1;
  return out;
}

test(`chat reads: open Meet and receive one message (${CHANNELS} channels)`, async ({
  browser,
}) => {
  test.setTimeout(6 * 60_000);
  const run = Date.now().toString(36);
  const reader = `e2e-rr-reader-${run}`;
  const writer = `e2e-rr-writer-${run}`;
  for (const user of [reader, writer]) {
    const res = await api(OWNER, "POST", "/admin/users", {
      username: user,
      password: passwordFor(user),
      displayName: `Reads ${user.slice(-12)}`,
      email: `${user}@example.test`,
    });
    expect([200, 201, 204]).toContain(res.status);
  }
  // The reader is in the writer's Team and so in its channels.
  const team = `e2e-rr-${run}`;
  expect([200, 201, 204]).toContain(
    (await api(OWNER, "POST", "/admin/groups", { slug: team, displayName: `Reads ${run}` })).status,
  );
  for (const user of [reader, writer]) {
    expect([200, 201, 204]).toContain(
      (await api(OWNER, "PUT", `/admin/groups/${team}/members/${user}`)).status,
    );
  }
  // Team channels are added by a team admin.
  expect([200, 201, 204]).toContain(
    (await api(OWNER, "PUT", `/teams/${team}/admins/${writer}`)).status,
  );
  const channelIds: string[] = [];
  for (let i = 0; i < CHANNELS; i += 1) {
    const created = await api(writer, "POST", "/chat/channels", {
      name: `reads ${i} ${run}`,
      kind: "channel",
      groupSlug: team,
    });
    expect(created.status).toBe(201);
    const id = (created.json as { id: string }).id;
    channelIds.push(id);
    await api(writer, "POST", `/chat/channels/${id}/messages`, {
      id: chatMessageId(),
      body: `hello ${i} ${run}`,
    });
  }
  const open = channelIds[0]!;

  let context: BrowserContext | null = null;
  try {
    context = await openUser(browser, reader, { viewport: { width: 1280, height: 800 } });
    let counting: Counted[] | null = null;
    let lastAt = Date.now();
    context.on("request", (request) => {
      const counted = chatRequest(request);
      if (!counted) return;
      lastAt = Date.now();
      counting?.push(counted);
    });
    const settle = async () => {
      lastAt = Date.now();
      while (Date.now() - lastAt < SETTLE_MS) await sleep(500);
    };
    const page = await context.newPage();

    const firstVisit: Counted[] = [];
    counting = firstVisit;
    await page.goto(`/meet/channels/${open}`);
    await expect(page.getByText(`hello 0 ${run}`).first()).toBeVisible({ timeout: 60_000 });
    await settle();

    const reopen: Counted[] = [];
    counting = reopen;
    await page.reload();
    await expect(page.getByText(`hello 0 ${run}`).first()).toBeVisible({ timeout: 60_000 });
    await settle();

    const receive: Counted[] = [];
    counting = receive;
    const body = `one more ${run}`;
    await api(writer, "POST", `/chat/channels/${open}/messages`, { id: chatMessageId(), body });
    await expect(page.getByText(body).first()).toBeVisible({ timeout: 30_000 });
    await settle();
    counting = null;

    const report = {
      channels: CHANNELS,
      firstVisit: tally(firstVisit),
      open: tally(reopen),
      receive: tally(receive),
      firstVisitChannelPages: firstVisit.flatMap((entry) => entry.channelPages ?? []).length,
    };
    console.log(`[chat-read-requests] ${JSON.stringify(report)}`);
    if (REPORT_ONLY) return;

    const restReads = (list: Counted[]) =>
      list.filter(
        (entry) =>
          !entry.chatJmap &&
          entry.route !== "POST /jmap (write)" &&
          entry.route !== "GET /chat/dm-people",
      );
    expect(restReads(firstVisit), "REST chat reads on a first visit").toEqual([]);
    // The snapshot (one channel page per 100), then the history windows (16 channels a
    // request). The reader also has the Team default channel and a DM.
    const listed = CHANNELS + 2;
    expect(
      firstVisit.filter((entry) => entry.chatJmap).length,
      "JMAP chat reads on a first visit",
    ).toBeLessThanOrEqual(Math.ceil(listed / 100) + Math.ceil(listed / 16));
    expect(restReads(reopen), "REST chat reads on open").toEqual([]);
    expect(restReads(receive), "REST chat reads on receive").toEqual([]);
    expect(reopen.filter((entry) => entry.chatJmap)).toHaveLength(1);
    expect(receive.filter((entry) => entry.chatJmap)).toHaveLength(1);

    const all = [...firstVisit, ...reopen, ...receive];
    expect(
      all.filter((entry) => entry.channelGetAll),
      "ChatChannel/get with ids null",
    ).toEqual([]);
    const pages = firstVisit.flatMap((entry) => entry.channelPages ?? []);
    expect(pages.length, "channel list pages on the first visit").toBeGreaterThanOrEqual(
      Math.ceil(CHANNELS / 100),
    );
    expect(pages.every((limit) => limit > 0 && limit <= 100)).toBe(true);
  } finally {
    await context?.close();
    for (const id of channelIds) await api(writer, "DELETE", `/chat/channels/${id}`);
  }
});

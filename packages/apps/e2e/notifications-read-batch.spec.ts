import { expect, test, type APIRequestContext, type Page } from "./helpers/live-test";
import {
  inboxRows,
  localAckIds,
  readAckIds,
  readEverything,
  type InboxRow,
} from "./helpers/notifications-jmap";
import {
  dmChannel,
  postDm,
  pushConnected,
  signedInContext,
  tokenFor,
} from "./helpers/notifications-live";

/**
 * #2154: opening a Meet DM with several unread mentions marks them all read
 * with one read-marker write (#2986, a `ChatChannel/set` update), the user's other tab hears about it through push (no
 * reload), and a reload does not bring the rows back.
 */

const SEEDED = 5;
const JMAP_URL = /\/api\/v1\/jmap$/;

/** The `notificationIds` of each read marker in a JMAP request (a `ChatChannel/set` update). */
function readMarkerIds(body: unknown): string[][] {
  const calls = (body as { methodCalls?: [string, { update?: Record<string, unknown> }][] } | null)
    ?.methodCalls;
  return (calls ?? [])
    .filter(([method]) => method === "ChatChannel/set")
    .flatMap(([, args]) => Object.values(args.update ?? {}))
    .flatMap((patch) => {
      const marker = (patch as { readMarker?: { notificationIds?: string[] } }).readMarker;
      return marker ? [marker.notificationIds ?? []] : [];
    });
}

test.use({ storageState: { cookies: [], origins: [] } });

function unreadRows(request: APIRequestContext, token: string): Promise<InboxRow[]> {
  return inboxRows(request, token, { unread: true });
}

const bell = (page: Page) => page.locator(".notification-inbox-tray__trigger");

test("opening a DM with unread mentions marks them read in one request, in every tab", async ({
  browser,
}) => {
  const adminToken = await tokenFor("admin");
  const memberToken = await tokenFor("member");
  const context = await signedInContext(browser, memberToken);
  try {
    const channelId = await dmChannel(context, adminToken, "member");
    await readEverything(context.request, memberToken);

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    await Promise.all([pushConnected(context), tabA.goto("/notes")]);
    await tabB.goto("/drive");
    await expect(bell(tabA)).toBeVisible();
    await expect(bell(tabB)).toBeVisible();

    const stamp = Date.now();
    const texts = Array.from({ length: SEEDED }, (_, i) => `read batch ${stamp} #${i + 1}`);
    for (const text of texts) await postDm(context, adminToken, channelId, text);
    await expect
      .poll(async () => (await unreadRows(context.request, memberToken)).length)
      .toBe(SEEDED);
    const seededIds = (await unreadRows(context.request, memberToken)).map((row) => row.id);
    // Both tabs know about them before the user opens the DM.
    await expect(bell(tabA)).toHaveAttribute("data-count", String(SEEDED));
    await expect(bell(tabB)).toHaveAttribute("data-count", String(SEEDED));

    const acks: string[] = [];
    const markers: string[][] = [];
    tabA.on("request", (request) => {
      if (request.method() !== "POST") return;
      if (readAckIds(request) || localAckIds(request)) {
        acks.push(request.url());
      } else if (JMAP_URL.test(request.url())) {
        markers.push(...readMarkerIds(request.postDataJSON()));
      }
    });
    const withIds = () => markers.filter((ids) => ids.length > 0);

    await tabA.goto("/meet/dms/admin");
    await expect(tabA.getByText(texts[SEEDED - 1]).first()).toBeVisible();
    await expect(bell(tabA)).not.toHaveAttribute("data-count");

    // The inbox rows ride the read-marker write; no ack request goes out.
    await expect.poll(() => withIds().length).toBe(1);
    expect([...withIds()[0]].sort()).toEqual([...seededIds].sort());
    expect(acks).toEqual([]);

    // The other tab clears without a reload: the server moved the inbox state once.
    await expect(bell(tabB)).not.toHaveAttribute("data-count");

    // A new message while the DM is open is read on arrival, through the same post.
    const arrival = `read batch ${stamp} while open`;
    await postDm(context, adminToken, channelId, arrival);
    await expect(tabA.getByText(arrival).first()).toBeVisible();
    await expect.poll(() => withIds().length, { timeout: 15_000 }).toBe(2);
    expect(withIds()[1]).toHaveLength(1);
    await expect(bell(tabA)).not.toHaveAttribute("data-count");
    await expect(bell(tabB)).not.toHaveAttribute("data-count");
    expect(acks).toEqual([]);

    await tabA.reload();
    await expect(bell(tabA)).toBeVisible();
    await expect(bell(tabA)).not.toHaveAttribute("data-count");
    expect(await unreadRows(context.request, memberToken)).toEqual([]);
    expect(withIds()).toHaveLength(2);
    expect(acks).toEqual([]);
  } finally {
    await context.close();
  }
});

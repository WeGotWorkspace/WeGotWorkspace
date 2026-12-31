import { expect, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  linkStats,
  openCallTab,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import { adminDeleteTeam } from "./helpers/admin-jmap";

/**
 * Media state on the call data channel (#2542). A newcomer learns each
 * person's mic and camera from a frame on the call data channel, not from an
 * HTTP post per connection. Own join and own toggles still post once.
 *
 * Three people: Hint 1 starts the call and mutes the mic, Hint 2 joins and
 * turns the camera off, then Hint 3 joins. Hint 3 must show both states, while
 * Hint 1 and Hint 2 post nothing more over HTTP and Hint 3 receives no media
 * row from them over HTTP.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const MEDIA_CONTROL = /__wgw_meet_control__:\{"kind":"media"/;

type Tracked = CallTab & {
  /** Media posts this tab sent over HTTP. */
  posts: Array<{ mic: boolean; camera: boolean }>;
  /** Peer ids this tab posted from (its own). */
  ownIds: Set<string>;
  /** Sender ids of media rows this tab read from the room poll. */
  httpRowsSeen: string[];
};

/** Record media posts (POST …/messages) and media rows in poll answers. */
function track(tab: CallTab): Tracked {
  const tracked: Tracked = { ...tab, posts: [], ownIds: new Set(), httpRowsSeen: [] };
  tab.page.on("request", (request) => {
    if (request.method() !== "POST" || !/\/rooms\/[^/]+\/messages$/.test(request.url())) return;
    const body = request.postDataJSON() as { text?: string; from?: string } | null;
    const text = body?.text ?? "";
    if (!MEDIA_CONTROL.test(text)) return;
    if (body?.from) tracked.ownIds.add(body.from);
    const media = JSON.parse(text.slice(text.indexOf("{"))) as { mic: boolean; camera: boolean };
    tracked.posts.push({ mic: media.mic, camera: media.camera });
  });
  tab.page.on("response", async (response) => {
    if (response.request().method() !== "GET" || !/\/rooms\/[^/]+\/events/.test(response.url())) {
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      messages?: Array<{ from?: string; payload?: { text?: string } }>;
    } | null;
    for (const message of body?.messages ?? []) {
      if (MEDIA_CONTROL.test(message.payload?.text ?? "")) {
        tracked.httpRowsSeen.push(message.from ?? "");
      }
    }
  });
  return tracked;
}

/** Media frames this tab sent on call data channels, from the channel send tap. */
async function mediaFramesSent(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __mediaFrames?: number }).__mediaFrames ?? Number.NaN,
  );
}

/** Count data-channel sends that carry the media control text. */
function tapMediaFrames(): void {
  const state = window as unknown as { __mediaFrames: number };
  state.__mediaFrames = 0;
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: never) {
    const text =
      typeof data === "string"
        ? data
        : ArrayBuffer.isView(data) || (data as unknown) instanceof ArrayBuffer
          ? new TextDecoder().decode(data as ArrayBuffer)
          : "";
    if (this.label === "meet" && text.includes('\\"kind\\":\\"media\\"')) state.__mediaFrames += 1;
    return send.call(this, data);
  };
}

async function openTracked(
  browser: Parameters<typeof openCallTab>[0],
  user: string,
  channelId: string,
): Promise<Tracked> {
  const tab = await openCallTab(browser, user, channelId);
  await tab.context.addInitScript(tapMediaFrames);
  await tab.page.reload();
  return track(tab);
}

async function connectedLinks(page: Page): Promise<number> {
  return (await linkStats(page)).filter((link) => link.state === "connected").length;
}

function tile(page: Page, name: string) {
  return page
    .locator(".meet-peer-tile")
    .filter({ has: page.locator(".meet-peer-tile__name", { hasText: name }) })
    .first();
}

/** The mic state a tile shows: the mute control for members, else the icon. */
async function micState(page: Page, name: string): Promise<"muted" | "on" | "none"> {
  const target = tile(page, name);
  if ((await target.getByRole("button", { name: `Unmute ${name}`, exact: true }).count()) > 0) {
    return "muted";
  }
  if ((await target.getByRole("button", { name: `Mute ${name}`, exact: true }).count()) > 0) {
    return "on";
  }
  if ((await target.getByRole("img", { name: `${name}'s microphone is muted` }).count()) > 0) {
    return "muted";
  }
  if ((await target.getByRole("img", { name: `${name}'s microphone is on` }).count()) > 0) {
    return "on";
  }
  return "none";
}

async function click(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).first().click({ timeout: 30_000 });
}

/** Start or join, with one reload when the button is late (same as `startCall`). */
async function enterCall(page: Page, name: "Meet" | "Join"): Promise<void> {
  try {
    await click(page, name);
  } catch {
    await page.reload();
    await click(page, name);
  }
  await page.getByRole("button", { name: "Leave" }).waitFor({ timeout: 30_000 });
}

test("a newcomer gets mic and camera from the data channel, with one HTTP post per person", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const users = await hintUsers(3);
  const group = `e2e-media-dc-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Tracked[] = [];
  try {
    for (const user of users) tabs.push(await openTracked(browser, user, channelId));
    const [first, second, newcomer] = tabs as [Tracked, Tracked, Tracked];

    // Hint 1 starts the call and mutes the mic.
    await enterCall(first.page, "Meet");
    await click(first.page, "Disable audio");
    await expect(first.page.getByRole("button", { name: "Enable audio" })).toBeVisible();
    // The join post and the mute post can merge into one when the mute is quick.
    await expect.poll(() => first.posts.at(-1)?.mic, { timeout: 15_000 }).toBe(false);
    await first.page.waitForTimeout(1_000);
    const firstAlone = first.posts.length;

    // Hint 2 joins and turns the camera off.
    await enterCall(second.page, "Join");
    await expect.poll(() => connectedLinks(second.page), { timeout: 60_000 }).toBe(1);
    await click(second.page, "Disable video");
    await expect(second.page.getByRole("button", { name: "Enable video" })).toBeVisible();
    // Let the toggle post land before the newcomer arrives.
    await expect.poll(() => second.posts.at(-1)?.camera, { timeout: 15_000 }).toBe(false);
    await first.page.waitForTimeout(2_000);
    // Hint 2 connecting cost Hint 1 no post.
    expect(first.posts.length, "Hint 1 posts nothing when Hint 2 connects").toBe(firstAlone);

    const before = {
      first: first.posts.length,
      second: second.posts.length,
      firstFrames: await mediaFramesSent(first.page),
      secondFrames: await mediaFramesSent(second.page),
    };

    // Hint 3 joins.
    await enterCall(newcomer.page, "Join");
    await expect.poll(() => connectedLinks(newcomer.page), { timeout: 60_000 }).toBe(2);

    // The newcomer shows Hint 1 muted with the camera on, Hint 2 with the mic on and no camera.
    // Team members get the mute control on each tile; its label follows the mic state.
    await expect.poll(() => micState(newcomer.page, "Hint 1"), { timeout: 15_000 }).toBe("muted");
    await expect.poll(() => micState(newcomer.page, "Hint 2")).toBe("on");
    await expect(tile(newcomer.page, "Hint 2").locator(".meet-peer-tile__fill")).toBeVisible();
    await expect(tile(newcomer.page, "Hint 1").locator(".meet-peer-tile__fill")).toHaveCount(0);

    // Give any late HTTP post a chance to show up before counting.
    await newcomer.page.waitForTimeout(5_000);
    const after = {
      first: first.posts.length,
      second: second.posts.length,
      firstFrames: await mediaFramesSent(first.page),
      secondFrames: await mediaFramesSent(second.page),
    };
    const evidence = {
      posts: {
        first: first.posts,
        second: second.posts,
        newcomer: newcomer.posts,
      },
      newcomerHttpMediaRowsFromOthers: newcomer.httpRowsSeen.filter(
        (from) => !newcomer.ownIds.has(from),
      ).length,
      dataChannelMediaFrames: {
        firstBeforeAfter: [before.firstFrames, after.firstFrames],
        secondBeforeAfter: [before.secondFrames, after.secondFrames],
      },
    };
    test.info().annotations.push({ type: "media state", description: JSON.stringify(evidence) });
    await test.info().attach("newcomer", {
      body: await newcomer.page.screenshot(),
      contentType: "image/png",
    });

    // The newcomer connecting cost the others no post: one post per own action, none per peer.
    expect(after.first, "Hint 1 posts nothing when the newcomer connects").toBe(before.first);
    expect(after.second, "Hint 2 posts nothing when the newcomer connects").toBe(before.second);
    expect(first.posts.length, "Hint 1: join and mute, at most one post each").toBeLessThanOrEqual(
      2,
    );
    expect(second.posts, "Hint 2: join, then camera off").toEqual([
      { mic: true, camera: true },
      { mic: true, camera: false },
    ]);
    expect(newcomer.posts, "Hint 3: join only").toEqual([{ mic: true, camera: true }]);
    // The newcomer's state came from the data channel: one frame from each of the others.
    expect(after.firstFrames - before.firstFrames).toBe(1);
    expect(after.secondFrames - before.secondFrames).toBe(1);
    expect(
      newcomer.httpRowsSeen.filter((from) => !newcomer.ownIds.has(from)),
      "no media row from the others over HTTP",
    ).toEqual([]);
  } finally {
    for (const tab of tabs) await tab.context.close();
    // The test users are shared: drop this Team so later runs do not join its presence room.
    await adminDeleteTeam(OWNER, group);
  }
});

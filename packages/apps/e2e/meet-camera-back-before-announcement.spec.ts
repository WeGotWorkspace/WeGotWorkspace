import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { hintUsers, openCallTab, startCall, teamChannel } from "./helpers/meet-video-stats";
import { cameraOff, deleteTeam, tilePlays, tileSource } from "./helpers/meet-relay-tree";

/**
 * A tile whose camera is announced off shows the picture again when frames
 * flow, before the camera-on announcement arrives (#2801), and hides it again
 * when the frames stop. This needs a real browser: the watched `<video>` is
 * `sr-only`, 1px and transparent, and the frames counted are the decoder's.
 *
 * Hint 1 starts the call and is the viewer; Hint 2 joins and toggles the
 * camera. The viewer's tab drops every media announcement (the call data
 * channel frame and the media rows in the room poll) while held.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const MEDIA_CONTROL = /__wgw_meet_control__:\{\\?"kind\\?":\\?"media/;
const SENDER = "Hint 2";

/** Drop incoming media announcements on call data channels while `__holdMedia` is set. */
function holdMediaFrames(): void {
  const state = window as unknown as { __holdMedia: boolean };
  state.__holdMedia = false;
  const pattern = /__wgw_meet_control__:\{\\?"kind\\?":\\?"media/;
  const held = (event: Event): boolean => {
    const data = (event as MessageEvent).data as unknown;
    const text =
      typeof data === "string"
        ? data
        : ArrayBuffer.isView(data) || data instanceof ArrayBuffer
          ? new TextDecoder().decode(data as ArrayBuffer)
          : "";
    return state.__holdMedia && pattern.test(text);
  };
  const wrapped = new WeakMap<object, EventListener>();
  const add = RTCDataChannel.prototype.addEventListener;
  RTCDataChannel.prototype.addEventListener = function (
    this: RTCDataChannel,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type !== "message" || !listener) return add.call(this, type, listener, options);
    const fn: EventListener =
      typeof listener === "function" ? listener : (e) => listener.handleEvent(e);
    const guard: EventListener = (e) => {
      if (!held(e)) fn.call(this, e);
    };
    wrapped.set(listener, guard);
    return add.call(this, type, guard, options);
  } as typeof add;
  const remove = RTCDataChannel.prototype.removeEventListener;
  RTCDataChannel.prototype.removeEventListener = function (
    this: RTCDataChannel,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) {
    return remove.call(this, type, (listener && wrapped.get(listener)) ?? listener, options);
  } as typeof remove;
  const descriptor = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, "onmessage");
  if (descriptor?.set) {
    Object.defineProperty(RTCDataChannel.prototype, "onmessage", {
      configurable: true,
      get: descriptor.get,
      set(this: RTCDataChannel, handler: ((e: MessageEvent) => unknown) | null) {
        descriptor.set?.call(
          this,
          handler
            ? (e: MessageEvent) => {
                if (!held(e)) return handler.call(this, e);
              }
            : null,
        );
      },
    });
  }
}

/** Media announcements in the room poll are dropped while this is set (see `holdPolledMedia`). */
let holdingPolls = false;

async function hold(viewer: Page, on: boolean): Promise<void> {
  holdingPolls = on;
  await viewer.evaluate((value) => {
    (window as unknown as { __holdMedia: boolean }).__holdMedia = value;
  }, on);
}

/**
 * Route the viewer's room poll from the start. The poll is a long poll: a
 * route added later misses the request already waiting, and that request
 * brings the announcement in.
 */
async function holdPolledMedia(context: BrowserContext): Promise<void> {
  await context.route(/\/rooms\/[^/]+\/events/, async (route) => {
    const response = await route.fetch();
    if (!holdingPolls || route.request().method() !== "GET") return route.fulfill({ response });
    const body = (await response.json().catch(() => null)) as {
      messages?: Array<{ payload?: { text?: string } }>;
    } | null;
    if (!body?.messages) return route.fulfill({ response });
    const messages = body.messages.filter((m) => !MEDIA_CONTROL.test(m.payload?.text ?? ""));
    await route.fulfill({ response, json: { ...body, messages } });
  });
}

/** The tile for `name` shows the avatar, not video. */
async function avatarShown(page: Page, name: string): Promise<boolean> {
  return (await tileSource(page, name)).source === "none";
}

test("a peer's picture follows its frames while the camera announcement is held back", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const users = await hintUsers(2);
  const group = `e2e-camera-back-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Awaited<ReturnType<typeof openCallTab>>[] = [];
  try {
    const viewer = await openCallTab(browser, users[0] as string, channelId, {
      beforeOpen: async (context) => {
        await context.addInitScript(holdMediaFrames);
        await holdPolledMedia(context);
      },
    });
    tabs.push(viewer);
    const sender = await openCallTab(browser, users[1] as string, channelId);
    tabs.push(sender);
    await startCall([viewer, sender]);
    const A = viewer.page;
    const B = sender.page;

    // The viewer shows the sender's camera.
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 60_000 }).toBe(true);

    // Camera off: the avatar.
    await cameraOff(B);
    await expect.poll(() => avatarShown(A, SENDER), { timeout: 15_000 }).toBe(true);

    // Hold the announcements back from the viewer, in both paths.
    await hold(A, true);
    expect(await avatarShown(A, SENDER), "still announced off").toBe(true);

    // Camera on: frames bring the picture back before any announcement.
    await B.getByRole("button", { name: "Enable video" }).click();
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 5_000 }).toBe(true);

    // Camera off again, still held: the stalled frames hide the picture.
    await cameraOff(B);
    await expect.poll(() => avatarShown(A, SENDER), { timeout: 5_000 }).toBe(true);

    // Let announcements through: on, then off. The off announcement must not
    // flash the frames still draining from the jitter buffer.
    await hold(A, false);
    await B.getByRole("button", { name: "Enable video" }).click();
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 30_000 }).toBe(true);
    await cameraOff(B);
    await expect.poll(() => avatarShown(A, SENDER), { timeout: 15_000 }).toBe(true);
    const until = Date.now() + 3_000;
    while (Date.now() < until) {
      expect(await avatarShown(A, SENDER), "the avatar stays after the off announcement").toBe(
        true,
      );
      await A.waitForTimeout(100);
    }
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});

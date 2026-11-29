import { expect, test } from "./helpers/live-test";
import { OWNER, TEAMMATE } from "./helpers/live-matrix";
import {
  decodingLinks,
  linkBetween,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * Video hints (#2463): the receiver tells the sender how large it shows them,
 * and the sender changes that one connection's resolution with
 * `setParameters`. A step in either direction may cost one keyframe and must
 * not freeze the picture.
 *
 * The receiver's window changes size, so the owner's tile grows and shrinks
 * across a rung boundary. Fake media; Chromium's own encoder.
 */

const SMALL = { width: 1400, height: 900 };
const LARGE = { width: 2560, height: 1440 };

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a resolution step costs at most one keyframe and no freeze", async ({ browser }) => {
  test.setTimeout(240_000);
  const channelId = await teamChannel(`e2e-hints-${Date.now().toString(36)}`, [OWNER, TEAMMATE]);
  const tabs: CallTab[] = [];
  try {
    const sender = await openCallTab(browser, OWNER, channelId);
    tabs.push(sender);
    const receiver = await openCallTab(browser, TEAMMATE, channelId, { viewport: LARGE });
    tabs.push(receiver);
    await startCall(tabs);
    for (const tab of tabs) {
      await expect.poll(() => decodingLinks(tab.page), { timeout: 60_000 }).toBe(1);
    }

    const link = async () => {
      const pair = linkBetween(await linkStats(sender.page), await linkStats(receiver.page));
      if (!pair?.here.out || !pair.there.in) throw new Error("no media link between the tabs");
      return { out: pair.here.out, in: pair.there.in, params: pair.here.params };
    };
    const sentHeight = async () => (await link()).out.height;
    /** The encoder runs at one height for two seconds in a row. */
    const settled = async () => {
      let last = -1;
      for (let i = 0; i < 30; i += 1) {
        const height = await sentHeight();
        if (height > 0 && height === last) return height;
        last = height;
        await sender.page.waitForTimeout(2_000);
      }
      throw new Error("the sent height never settled");
    };
    await settled();

    for (const [step, viewport] of [
      ["down", SMALL],
      ["up", LARGE],
    ] as const) {
      const before = await link();
      await receiver.page.setViewportSize(viewport);
      // A step down waits out the receiver's 2 s hold; a step up is sent after 150 ms.
      await expect
        .poll(sentHeight, { timeout: 15_000, message: `${step}: the sent height changes` })
        .not.toBe(before.out.height);
      await receiver.page.waitForTimeout(3_000);
      const after = await link();
      test.info().annotations.push({
        type: `step ${step}`,
        description: JSON.stringify({
          sent: [before.out.height, after.out.height],
          received: [before.in.height, after.in.height],
          keyFrames: after.out.keyFrames - before.out.keyFrames,
          freezes: after.in.freezes - before.in.freezes,
          params: after.params,
        }),
      });
      expect(after.out.keyFrames - before.out.keyFrames, `${step}: keyframes`).toBeLessThanOrEqual(
        1,
      );
      expect(after.in.freezes - before.in.freezes, `${step}: freezes`).toBe(0);
      expect(after.in.framesDecoded, `${step}: frames keep arriving`).toBeGreaterThan(
        before.in.framesDecoded,
      );
    }
  } finally {
    for (const tab of tabs) await tab.context.close();
  }
});

test("a reloaded receiver gets the hinted video again on its new connection", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const channelId = await teamChannel(`e2e-hints-${Date.now().toString(36)}`, [OWNER, TEAMMATE]);
  const tabs: CallTab[] = [];
  try {
    const sender = await openCallTab(browser, OWNER, channelId);
    tabs.push(sender);
    const receiver = await openCallTab(browser, TEAMMATE, channelId, { viewport: LARGE });
    tabs.push(receiver);
    await startCall(tabs);
    for (const tab of tabs) {
      await expect.poll(() => decodingLinks(tab.page), { timeout: 60_000 }).toBe(1);
    }

    const link = async () => {
      const pair = linkBetween(await linkStats(sender.page), await linkStats(receiver.page));
      if (!pair?.here.out || !pair.there.in) return null;
      return { here: pair.here, in: pair.there.in, out: pair.here.out };
    };
    const sentHeight = async () => (await link())?.out.height ?? 0;
    /** The encoder runs at one height for two seconds in a row. */
    const settled = async () => {
      let last = -1;
      for (let i = 0; i < 30; i += 1) {
        const height = await sentHeight();
        if (height > 0 && height === last) return height;
        last = height;
        await sender.page.waitForTimeout(2_000);
      }
      throw new Error("the sent height never settled");
    };

    const largeHeight = await settled();
    await receiver.page.setViewportSize(SMALL);
    await expect
      .poll(sentHeight, { timeout: 15_000, message: "the sent height steps down" })
      .not.toBe(largeHeight);
    const smallHeight = await settled();
    const first = await link();
    if (!first) throw new Error("no media link between the tabs");
    const smallBitrate = first.here.params?.maxBitrate;
    // With two people today's profile is 720p / 1 200 000: the hint is lower.
    expect(smallHeight, "hinted height is below 720").toBeLessThan(720);
    expect(smallBitrate, "hinted bitrate is set").toBeDefined();
    expect(smallBitrate, "hinted bitrate is below 1 200 000").toBeLessThan(1_200_000);

    // Reload the receiver and join again: a new connection with new ICE ufrags.
    await receiver.page.reload();
    await receiver.page.getByRole("button", { name: "Join", exact: true }).first().click({
      timeout: 30_000,
    });
    await receiver.page.getByRole("button", { name: "Leave" }).waitFor({ timeout: 30_000 });
    await expect.poll(() => decodingLinks(receiver.page), { timeout: 60_000 }).toBe(1);

    await expect
      .poll(
        async () => {
          const next = await link();
          return next !== null && next.here.remote !== first.here.remote;
        },
        { timeout: 30_000, message: "the sender has a new link to the receiver" },
      )
      .toBe(true);

    await expect
      .poll(async () => (await link())?.here.params?.maxBitrate, {
        timeout: 30_000,
        message: "the new link gets the hinted bitrate, not 1 200 000",
      })
      .toBe(smallBitrate);
    await expect
      .poll(sentHeight, {
        timeout: 30_000,
        message: "the new link sends the small-tile height, not 720",
      })
      .toBe(smallHeight);

    const current = await link();
    expect(current?.here.params?.active).not.toBe(false);
    const decoded = current?.in.framesDecoded ?? 0;
    await expect
      .poll(async () => (await link())?.in.framesDecoded ?? 0, {
        timeout: 15_000,
        message: "frames keep arriving after the reload",
      })
      .toBeGreaterThan(decoded);
  } finally {
    for (const tab of tabs) await tab.context.close();
  }
});

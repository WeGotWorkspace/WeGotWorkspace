import { expect, test } from "./helpers/live-test";
import { OWNER, TEAMMATE } from "./helpers/live-matrix";
import {
  decodingLinks,
  encoderLimits,
  hintUsers,
  inboundAudioBytes,
  linkBetween,
  linkStats,
  sentViews,
  openCallTab,
  setTabHidden,
  startCall,
  teamChannel,
  visibility,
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
      await settled();
      const before = await link();
      await receiver.page.setViewportSize(viewport);
      // Sample the sent height: a step down waits out the receiver's 2 s hold,
      // a step up is sent after 150 ms. Then watch 3 s more.
      const heights = [before.out.height];
      let changedAt = 0;
      for (let waited = 0; waited < 15_000; waited += 200) {
        const height = await sentHeight();
        if (height !== heights.at(-1)) heights.push(height);
        if (!changedAt && heights.length > 1) changedAt = waited;
        if (changedAt && waited - changedAt >= 3_000) break;
        await sender.page.waitForTimeout(200);
      }
      expect(heights.length, `${step}: the sent height changes`).toBeGreaterThan(1);
      const after = await link();
      const keyFrames = after.out.keyFrames - before.out.keyFrames;
      test.info().annotations.push({
        type: `step ${step}`,
        description: JSON.stringify({
          sent: heights,
          received: [before.in.height, after.in.height],
          keyFrames,
          requests: after.out.keyFrameRequests - before.out.keyFrameRequests,
          freezes: after.in.freezes - before.in.freezes,
          params: after.params,
        }),
      });
      // One keyframe per resolution change, nothing more. Chromium's own CPU
      // adaptation can add a resolution change of its own in the same window;
      // that one costs its own keyframe and is not the hint's.
      expect(keyFrames, `${step}: keyframes`).toBeLessThanOrEqual(Math.max(1, heights.length - 1));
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
    const smallScale = first.here.params?.scale;
    // With two people today's profile is 720p / 1 200 000: the hint is lower.
    expect(smallHeight, "hinted height is below 720").toBeLessThan(720);
    expect(smallBitrate, "hinted bitrate is set").toBeDefined();
    expect(smallBitrate, "hinted bitrate is below 1 200 000").toBeLessThan(1_200_000);
    expect(smallScale, "hinted scale is above today's 1").toBeGreaterThan(1);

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
    // The scale, not the sent height: Chromium's CPU adaptation can lower the
    // height on its own, differently on each connection.
    await expect
      .poll(async () => (await link())?.here.params?.scale, {
        timeout: 30_000,
        message: "the new link gets the small-tile scale, not today's",
      })
      .toBe(smallScale);
    expect(await sentHeight(), "the new link sends below 720").toBeLessThan(720);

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

/**
 * Not shown means audio only (#2464). A hidden tab reports nothing shown to
 * every sender after a 2 s hold; senders pause video to it with
 * `active=false` while audio keeps flowing, and resume when it is shown.
 * Chromium under Playwright never reports a tab as hidden, so the test sets
 * the page's visibility state and fires `visibilitychange` (see
 * `setTabHidden`); the registry, the data channel and the sender are real.
 */
test.describe.serial("a hidden tab", () => {
  let tabs: CallTab[] = [];
  let sender: CallTab;
  let receiver: CallTab;

  /** The owner's link to the teammate, seen from both ends. */
  const link = async () => {
    const pair = linkBetween(await linkStats(sender.page), await linkStats(receiver.page));
    if (!pair?.here.out || !pair.there.in) throw new Error("no media link between the tabs");
    return pair;
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const channelId = await teamChannel(`e2e-hidden-${Date.now().toString(36)}`, [OWNER, TEAMMATE]);
    sender = await openCallTab(browser, OWNER, channelId);
    receiver = await openCallTab(browser, TEAMMATE, channelId);
    tabs = [sender, receiver];
    await startCall(tabs);
    for (const tab of tabs) {
      await expect.poll(() => decodingLinks(tab.page), { timeout: 60_000 }).toBe(1);
    }
  });

  test.afterAll(async () => {
    for (const tab of tabs) await tab.context.close();
  });

  test("a hidden tab stops receiving video while audio keeps flowing", async () => {
    test.setTimeout(90_000);
    await setTabHidden(receiver, true);
    try {
      expect(await visibility(receiver.page)).toBe("hidden");
      // The receiver's 2 s down hold, then the sender pauses that link.
      await expect
        .poll(async () => (await link()).here.params?.active, { timeout: 15_000 })
        .toBe(false);
      await receiver.page.waitForTimeout(1_000);
      const before = await link();
      const audioBefore = await inboundAudioBytes(receiver.page);
      await receiver.page.waitForTimeout(3_000);
      const after = await link();
      const audioAfter = await inboundAudioBytes(receiver.page);
      const videoBytes = (after.there.in?.bytes ?? 0) - (before.there.in?.bytes ?? 0);
      test.info().annotations.push({
        type: "hidden 3 s",
        description: JSON.stringify({
          videoBytesIn: videoBytes,
          audioBytesIn: audioAfter - audioBefore,
          params: after.here.params,
        }),
      });
      expect(videoBytes, "video bytes to the hidden tab").toBeLessThan(2_000);
      expect(audioAfter - audioBefore, "audio bytes to the hidden tab").toBeGreaterThan(1_000);
    } finally {
      await setTabHidden(receiver, false);
    }
  });

  test("video resumes within a second when the tab is shown", async () => {
    test.setTimeout(90_000);
    await setTabHidden(receiver, true);
    try {
      await expect
        .poll(async () => (await link()).here.params?.active, { timeout: 15_000 })
        .toBe(false);
      // In the page: from the visibility change to the next decoded frame.
      const resume = receiver.page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const frames = async () => {
              let decoded = 0;
              const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
              for (const pc of all) {
                if (pc.connectionState === "closed") continue;
                (await pc.getStats()).forEach((r: Record<string, unknown>) => {
                  if (r.type === "inbound-rtp" && r.kind === "video") {
                    decoded += Number(r.framesDecoded ?? 0);
                  }
                });
              }
              return decoded;
            };
            void frames().then((baseline) => {
              const onVisible = () => {
                if (document.visibilityState !== "visible") return;
                document.removeEventListener("visibilitychange", onVisible);
                const shownAt = performance.now();
                const poll = async () => {
                  if ((await frames()) > baseline) resolve(performance.now() - shownAt);
                  else if (performance.now() - shownAt > 10_000) reject(new Error("no frame"));
                  else setTimeout(() => void poll(), 20);
                };
                void poll();
              };
              document.addEventListener("visibilitychange", onVisible);
            });
          }),
      );
      await receiver.page.waitForTimeout(500);
      await setTabHidden(receiver, false);
      const ms = await resume;
      test.info().annotations.push({ type: "first frame after shown", description: `${ms} ms` });
      expect(ms, "first frame after the tab is shown").toBeLessThan(1_000);
    } finally {
      await setTabHidden(receiver, false);
    }
  });

  test("a hidden tab keeps sending its own video", async () => {
    test.setTimeout(90_000);
    await setTabHidden(receiver, true);
    try {
      expect(await visibility(receiver.page)).toBe("hidden");
      await expect
        .poll(async () => (await link()).here.params?.active, { timeout: 15_000 })
        .toBe(false);
      // The other direction: the hidden tab's camera to the owner.
      const back = async () => {
        const pair = linkBetween(await linkStats(receiver.page), await linkStats(sender.page));
        if (!pair?.here.out || !pair.there.in) throw new Error("no link back");
        return pair;
      };
      const before = await back();
      await sender.page.waitForTimeout(3_000);
      const after = await back();
      expect(after.here.params?.active, "the hidden tab's own sender").not.toBe(false);
      expect(after.there.in!.framesDecoded - before.there.in!.framesDecoded).toBeGreaterThan(20);
    } finally {
      await setTabHidden(receiver, false);
    }
  });
});

test("low-data mode lowers received video bytes", async ({ browser }) => {
  test.setTimeout(300_000);
  // Low data shows video from at most two people, so the viewer needs three.
  const users = [OWNER, ...(await hintUsers(3))];
  const channelId = await teamChannel(`e2e-lowdata-${Date.now().toString(36)}`, users);
  const tabs: CallTab[] = [];
  try {
    for (const user of users) tabs.push(await openCallTab(browser, user, channelId));
    await startCall(tabs);
    for (const tab of tabs) {
      await expect.poll(() => decodingLinks(tab.page), { timeout: 90_000 }).toBe(3);
    }
    const viewer = tabs[0]!;
    const inbound = async () =>
      (await linkStats(viewer.page))
        .map((entry) => entry.in?.bytes ?? 0)
        .reduce((a, b) => a + b, 0);
    const rate = async () => {
      const start = await inbound();
      await viewer.page.waitForTimeout(4_000);
      return ((await inbound()) - start) / 4;
    };
    // Bandwidth estimates ramp up for a while after the links connect.
    await viewer.page.waitForTimeout(10_000);
    const before = await rate();
    await viewer.page.evaluate(() => {
      localStorage.setItem("wgw.meet.lowData", "1");
      window.dispatchEvent(new Event("wgw-meet-low-data"));
    });
    // The avatar tile's sender hears "not shown" after the 2 s hold.
    await viewer.page.waitForTimeout(4_000);
    const after = await rate();
    const perLink = await (async () => {
      const start = await linkStats(viewer.page);
      await viewer.page.waitForTimeout(3_000);
      const end = await linkStats(viewer.page);
      return end.map((entry, index) => (entry.in?.bytes ?? 0) - (start[index]?.in?.bytes ?? 0));
    })();
    test.info().annotations.push({
      type: "low data, viewer in",
      description: JSON.stringify({ beforeBps: before * 8, afterBps: after * 8, perLink }),
    });
    expect(
      perLink.filter((bytes) => bytes < 1_000),
      "one link sends no video",
    ).toHaveLength(1);
    expect(after, "received video bytes").toBeLessThan(before * 0.8);
  } finally {
    for (const tab of tabs) await tab.context.close();
  }
});

test("a pinned tile receives a larger picture within today's total", async ({ browser }) => {
  test.setTimeout(300_000);
  // Four people: today every link is 360p at 500 kbps, 1 500 kbps in per viewer.
  // With three, the filmstrip tile leaves too little of 1 000 kbps for 540p. A large
  // window gives a wide pinned tile; tiles fit video with `contain`, so a narrow
  // tile needs less however tall it is.
  const users = [OWNER, ...(await hintUsers(3))];
  const channelId = await teamChannel(`e2e-pin-${Date.now().toString(36)}`, users);
  const tabs: CallTab[] = [];
  try {
    for (const user of users) {
      tabs.push(await openCallTab(browser, user, channelId, { viewport: LARGE }));
    }
    await startCall(tabs);
    for (const tab of tabs) {
      await expect.poll(() => decodingLinks(tab.page), { timeout: 90_000 }).toBe(3);
    }
    const viewer = tabs[0]!;
    const pinned = tabs[1]!;
    // As a mouse user does: the idle pin appears once the pointer is over the tile.
    const pin = viewer.page.getByRole("button", { name: "Pin Hint 1" }).first();
    await pin.locator("xpath=ancestor::div[contains(@class,'meet-peer-tile')][1]").hover();
    const box = await pin.boundingBox();
    if (!box) throw new Error("no pin button");
    await viewer.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(viewer.page.getByRole("button", { name: "Unpin Hint 1" }).first()).toBeVisible();
    const pinnedHeight = async () =>
      linkBetween(await linkStats(pinned.page), await linkStats(viewer.page))?.there.in?.height ??
      0;
    await viewer.page.waitForTimeout(8_000);
    test.info().annotations.push({
      type: "pinned sender limits",
      description: JSON.stringify(await encoderLimits(pinned.page)),
    });
    test.info().annotations.push({
      type: "viewer sent views",
      description: JSON.stringify(await sentViews(viewer.page)),
    });
    await expect.poll(pinnedHeight, { timeout: 20_000 }).toBeGreaterThanOrEqual(540);
    await viewer.page.waitForTimeout(3_000);
    const params = linkBetween(await linkStats(pinned.page), await linkStats(viewer.page))?.here
      .params;
    const sum = async () =>
      (await linkStats(viewer.page))
        .map((entry) => entry.in?.bytes ?? 0)
        .reduce((a, b) => a + b, 0);
    const start = await sum();
    await viewer.page.waitForTimeout(6_000);
    const kbps = (((await sum()) - start) * 8) / 6 / 1_000;
    test.info().annotations.push({
      type: "pinned",
      description: JSON.stringify({ height: await pinnedHeight(), params, viewerInKbps: kbps }),
    });
    expect(params?.maxBitrate ?? 0).toBeGreaterThanOrEqual(800_000);
    // The sum of the requested caps stays at or below today's 3 × 500 kbps.
    expect(kbps, "viewer in").toBeLessThanOrEqual(1_550);
  } finally {
    for (const tab of tabs) await tab.context.close();
  }
});

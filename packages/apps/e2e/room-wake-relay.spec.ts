import { expect, test, type BrowserContext } from "./helpers/live-test";
import { openUser, type Tab } from "./helpers/live-matrix";
import { meshOpen, recordPushRequests, spyCount, spyOnMesh } from "./helpers/mesh-spy";
import { collaboratorWorld, openGuest } from "./helpers/project-collaborators";

/**
 * Room wakes (#2982, Epic #2980), with three browsers:
 * - the guest collaborates on the Project and holds only the Project room;
 * - the lead (Team member) has the Project channel open, so it holds the Team room and the
 *   Project room;
 * - the mate (Team member) has only the Team room.
 *
 * No app write path sends room wakes yet (#2983), so the guest's tab puts the wake on the wire
 * itself: the exact `{v:1, kind:"check-now"}` frame its mesh would send, on its open data
 * channel (to the lead, its only peer). Everything after that is the app: the lead receives it
 * in the Project room, relays it once to the Team room, and the mate's bell leader reads early.
 *
 * Works on a production preview build: the frame is encoded here, no `/src` import.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** An early read lands well inside this; the regular read with a held link is 5 s apart or more (15 s in the slow class, #2984). */
const EARLY_BOUND_MS = 1_500;

type World = {
  guestTab: Tab;
  leadTab: Tab;
  mateTab: Tab;
  mateContext: BrowserContext;
  leadReads: number[];
  mateReads: number[];
  contexts: BrowserContext[];
};

async function openWorld(browser: Parameters<typeof openUser>[0]): Promise<World> {
  const { lead, mate, project, guest } = await collaboratorWorld();
  const channelPath = `/meet/channels/${encodeURIComponent(project.resources.channelId)}`;
  const contexts: BrowserContext[] = [];
  const open = async (context: BrowserContext, url: string): Promise<Tab> => {
    contexts.push(context);
    await context.addInitScript(spyOnMesh);
    const page = (await context.newPage()) as Tab;
    await page.goto(url);
    return page;
  };
  const leadContext = await openUser(browser, lead);
  const mateContext = await openUser(browser, mate);
  const leadReads = recordPushRequests(leadContext);
  const mateReads = recordPushRequests(mateContext);
  const leadTab = await open(leadContext, channelPath);
  const mateTab = await open(mateContext, "/meet");
  const guestTab = await open(await openGuest(browser, guest), channelPath);

  // The guest links to the lead over the Project room; the lead also links to the mate.
  await expect.poll(() => openNow(guestTab), { timeout: 90_000 }).toBe(1);
  await expect.poll(() => openNow(leadTab), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
  await expect.poll(() => openNow(mateTab), { timeout: 90_000 }).toBe(1);
  // Both members' bells are running.
  await expect.poll(() => mateReads.length, { timeout: 60_000 }).toBeGreaterThan(1);
  await expect.poll(() => leadReads.length, { timeout: 60_000 }).toBeGreaterThan(1);
  return { guestTab, leadTab, mateTab, mateContext, leadReads, mateReads, contexts };
}

/** Waits until `ms` after the browser's last bell read, so the next regular read is far off. */
async function afterLastRead(reads: number[], ms: number): Promise<void> {
  await expect
    .poll(() => reads.length > 0 && Date.now() - reads[reads.length - 1]! >= ms, {
      timeout: 30_000,
      intervals: [50],
    })
    .toBe(true);
}

test("a collaborator's wake reaches a member who has only the Team room, relayed once", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const world = await openWorld(browser);
  try {
    const { guestTab, leadTab, mateTab, leadReads, mateReads } = world;
    expect(await meshOpen(mateTab), "the mate never links to the guest").toBe(1);

    const mateMs: number[] = [];
    const leadMs: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      // Past the relay throttle and the wake gap, and early in the mate's regular wait.
      await guestTab.waitForTimeout(2_500);
      await afterLastRead(mateReads, 500);
      const mateBefore = mateReads.length;
      const leadBefore = leadReads.length;
      const mateWakesBefore = await spyCount(mateTab, "checkNow");
      const sentAt = Date.now();
      expect(await sendWakeFrame(guestTab)).toBe(1);

      await expect
        .poll(() => mateReads.length, { timeout: 5_000, intervals: [20] })
        .toBeGreaterThan(mateBefore);
      mateMs.push(mateReads[mateBefore]! - sentAt);
      await expect
        .poll(() => leadReads.length, { timeout: 5_000, intervals: [20] })
        .toBeGreaterThan(leadBefore);
      leadMs.push(leadReads[leadBefore]! - sentAt);
      // One relay: the lead is the only member in both rooms.
      await leadTab.waitForTimeout(500);
      expect(await spyCount(mateTab, "checkNow"), "relayed wakes the mate got").toBe(
        mateWakesBefore + 1,
      );
    }
    const summary = `relay → mate early read ${mateMs.join("/")} ms; lead ${leadMs.join("/")} ms`;
    test.info().annotations.push({ type: "latency", description: summary });
    console.log(`[room-wake-relay] ${summary}`);
    for (const ms of [...mateMs, ...leadMs]) expect(ms).toBeLessThan(EARLY_BOUND_MS);
  } finally {
    for (const context of world.contexts) await context.close();
  }
});

test("a flood of collaborator wakes costs the member one early read per 2 s", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const world = await openWorld(browser);
  try {
    const { guestTab, mateTab, mateReads } = world;
    await guestTab.waitForTimeout(2_500);
    await afterLastRead(mateReads, 500);
    const start = Date.now();
    const wakesBefore = await spyCount(mateTab, "checkNow");
    // 40 wakes in 2 s.
    for (let i = 0; i < 40; i += 1) {
      await sendWakeFrame(guestTab);
      await guestTab.waitForTimeout(50);
    }
    await guestTab.waitForTimeout(2_500);
    const inFlood = mateReads.filter((at) => at >= start);
    const relayed = (await spyCount(mateTab, "checkNow")) - wakesBefore;
    const summary = `40 wakes in 2 s → ${relayed} relayed, ${inFlood.length} mate reads in ${Date.now() - start} ms`;
    test.info().annotations.push({ type: "flood", description: summary });
    console.log(`[room-wake-relay] ${summary}`);
    // The relay sends one wake per room per 2 s (leading + trailing edge).
    expect(relayed).toBeLessThanOrEqual(3);
    for (let i = 1; i < inFlood.length; i += 1) {
      expect(inFlood[i]! - inFlood[i - 1]!).toBeGreaterThanOrEqual(1_900);
    }
  } finally {
    for (const context of world.contexts) await context.close();
  }
});

/** A wake from the guest costs the mate's browser exactly one early read, however many tabs. */
async function oneEarlyRead(guestTab: Tab, mateReads: number[]): Promise<void> {
  await guestTab.waitForTimeout(2_500);
  await afterLastRead(mateReads, 500);
  const before = mateReads.length;
  const sentAt = Date.now();
  expect(await sendWakeFrame(guestTab)).toBe(1);
  await expect
    .poll(() => mateReads.length, { timeout: 5_000, intervals: [20] })
    .toBeGreaterThan(before);
  const early = mateReads[before]!;
  expect(early - sentAt).toBeLessThan(EARLY_BOUND_MS);
  // The regular read is at least 5 s out: a read in this window is the duplicate from a second tab.
  await guestTab.waitForTimeout(3_000);
  const extra = mateReads.filter((at, i) => i > before && at >= early + 100 && at <= early + 3_000);
  expect(extra, "reads after the early one").toEqual([]);
}

test("a wake in a browser with two tabs costs one early read, also after the leader reloads", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const world = await openWorld(browser);
  try {
    const { guestTab, mateTab, mateContext, mateReads } = world;
    const secondTab = (await mateContext.newPage()) as Tab;
    await secondTab.goto("/meet");
    const readsBeforeSecond = mateReads.length;
    await expect
      .poll(() => mateReads.length, { timeout: 60_000 })
      .toBeGreaterThan(readsBeforeSecond + 1);

    await oneEarlyRead(guestTab, mateReads);
    await mateTab.reload();
    // The mesh may move to the other tab (cross-window leader); either tab holding it is fine.
    await expect
      .poll(async () => (await openNow(mateTab)) + (await openNow(secondTab)), { timeout: 90_000 })
      .toBeGreaterThanOrEqual(1);
    const readsAfterReload = mateReads.length;
    await expect
      .poll(() => mateReads.length, { timeout: 60_000 })
      .toBeGreaterThan(readsAfterReload + 1);
    await oneEarlyRead(guestTab, mateReads);
  } finally {
    for (const context of world.contexts) await context.close();
  }
});

/**
 * A leader tab that dies without `pagehide` (a crash, a killed renderer, a discarded tab)
 * says no goodbye. The other tab sees its alive lock go and takes the mesh over within one
 * leader timeout: 6 s of silence, then the next 2 s election tick, then the join.
 */
const CRASH_TAKEOVER_BOUND_MS = 20_000;

test("when the leader tab crashes, the other tab takes the mesh over and wakes still arrive", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const world = await openWorld(browser);
  try {
    const { guestTab, mateTab, mateContext, mateReads } = world;
    const secondTab = (await mateContext.newPage()) as Tab;
    await secondTab.goto("/meet");
    const readsBeforeSecond = mateReads.length;
    await expect
      .poll(() => mateReads.length, { timeout: 60_000 })
      .toBeGreaterThan(readsBeforeSecond + 1);
    // Only the leader tab dials the mesh.
    expect(await openNow(mateTab)).toBe(1);
    expect(await openNow(secondTab)).toBe(0);

    const cdp = await mateContext.newCDPSession(mateTab);
    const crashedAt = Date.now();
    // The renderer dies before it can answer, so the reply never comes: do not wait for it.
    const crashed = new Promise<void>((resolve) => mateTab.once("crash", () => resolve()));
    void cdp.send("Page.crash").catch(() => undefined);
    await crashed;
    await expect
      .poll(() => openNow(secondTab), { timeout: 60_000, intervals: [250] })
      .toBeGreaterThanOrEqual(1);
    const takeoverMs = Date.now() - crashedAt;
    console.log(
      `[room-wake-relay] leader tab crashed; the other tab linked after ${takeoverMs} ms`,
    );
    expect(takeoverMs).toBeLessThan(CRASH_TAKEOVER_BOUND_MS);

    const readsAfterTakeover = mateReads.length;
    await expect
      .poll(() => mateReads.length, { timeout: 60_000 })
      .toBeGreaterThan(readsAfterTakeover + 1);
    await oneEarlyRead(guestTab, mateReads);
  } finally {
    for (const context of world.contexts) await context.close();
  }
});

/**
 * 70 s of wakes every 500 ms: the member makes at most 20 early reads in a minute, then the
 * regular reads carry on. Long, so not in the CI live tier: `WGW_ROOM_WAKE_BUDGET=1`.
 */
test("a member makes at most 20 early reads a minute however long the wakes go on", async ({
  browser,
}) => {
  test.skip(process.env.WGW_ROOM_WAKE_BUDGET !== "1", "set WGW_ROOM_WAKE_BUDGET=1");
  test.setTimeout(400_000);
  const world = await openWorld(browser);
  try {
    const { guestTab, mateReads } = world;
    await guestTab.waitForTimeout(2_500);
    const start = Date.now();
    while (Date.now() - start < 70_000) {
      await sendWakeFrame(guestTab);
      await guestTab.waitForTimeout(500);
    }
    const reads = mateReads.filter((at) => at >= start).map((at) => at - start);
    // A read under 2.5 s after the one before it is early (the regular wait is 5 s or more).
    const early = reads.filter((at, i) => i > 0 && at - reads[i - 1]! < 2_500);
    let worstMinute = 0;
    for (const first of reads) {
      worstMinute = Math.max(
        worstMinute,
        reads.filter((t) => t >= first && t < first + 60_000).length,
      );
    }
    const summary = `70 s of wakes: ${reads.length} reads, ${early.length} early, worst minute ${worstMinute}`;
    test.info().annotations.push({ type: "budget", description: summary });
    console.log(`[room-wake-relay] ${summary} :: ${reads.join(",")}`);
    // 20 early + the regular reads around them; never the 35 that one read per 2 s would cost.
    expect(worstMinute).toBeLessThanOrEqual(20 + 8);
    expect(
      reads.filter((t) => t >= 45_000 && t < 60_000).length,
      "budget spent",
    ).toBeLessThanOrEqual(4);
  } finally {
    for (const context of world.contexts) await context.close();
  }
});

/**
 * Sends the wake frame on every open data channel of the tab, encoded as the app's binary
 * frames do it (`lib/rtc/session/data-channel-frames.ts`): 8-byte frame header (message id,
 * index, count), then a 2-byte JSON length and the JSON.
 */
function sendWakeFrame(tab: Tab): Promise<number> {
  return tab.evaluate(() => {
    const json = new TextEncoder().encode(JSON.stringify({ v: 1, kind: "check-now" }));
    const frame = new Uint8Array(8 + 2 + json.byteLength);
    const view = new DataView(frame.buffer);
    view.setUint32(0, Math.floor(Math.random() * 0xffffffff) >>> 0);
    view.setUint16(4, 0);
    view.setUint16(6, 1);
    view.setUint16(8, json.byteLength);
    frame.set(json, 10);
    let sent = 0;
    const spy = (window as Window & { __meshSpy?: { channels: RTCDataChannel[] } }).__meshSpy;
    for (const channel of spy?.channels ?? []) {
      if (channel.readyState !== "open") continue;
      channel.send(frame);
      sent += 1;
    }
    return sent;
  });
}

/** Data channels open right now. */
function openNow(tab: Tab): Promise<number> {
  return tab.evaluate(
    () =>
      (
        window as Window & { __meshSpy?: { channels: RTCDataChannel[] } }
      ).__meshSpy?.channels.filter((channel) => channel.readyState === "open").length ?? 0,
  );
}

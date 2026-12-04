import { expect, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  linkBetween,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  childAsksKeyframe,
  closeCallChat,
  deleteTeam,
  maxVideoTransceivers,
  pinTile,
  relayFramesSent,
  relayTreeInit,
  setRelaySwitch,
  startFrameGaps,
  stopFrameGaps,
  throttleLikeBackground,
  tilePlays,
  transformsAttached,
  treeState,
  videoLinkBetween,
  videoLinks,
  type RelayTreeState,
} from "./helpers/meet-relay-tree";

/**
 * Camera relay tree (#2562). Six people in one call: "Hint 1" is the speaker
 * with the only camera on, and the five others pin it. With the switch on, the
 * speaker plans two relays with three children between them; children play
 * the relayed picture; the speaker pauses a child's direct video only after
 * that child's `relay-ok`; and closing a relay's page brings its children
 * back to direct video within 3 s. With the switch off, nothing changes.
 *
 * Hybrid (#2566): every child pins the speaker, so its tile is large and its
 * relay passes the speaker's stream on unchanged. A third test checks that,
 * a keyframe request, a relay in the background, and a tile that shrinks and
 * grows again.
 *
 * The development override (`wgw.dev.meetRelayTree`) makes every browser here
 * eligible and fixes the outgoing budget; it does not start the tree, only the
 * admin switch does. It is needed because the live-tier runner has
 * 4 vCPUs and fake devices that often report no `availableOutgoingBitrate`.
 */

const SPEAKER = "Hint 1";
const VIEWPORT = { width: 1280, height: 800 };

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });
test.describe.configure({ mode: "serial" });

/** Teams this file made. Each tab joins a presence room per Team, so they go after each test. */
const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

/** Six tabs in one call: the speaker's camera on, everyone else's off and pinned to the speaker. */
async function sixInACall(
  browser: Parameters<typeof openCallTab>[0],
  override: boolean,
  /** dpr 2 with the chat closed: a pinned tile asks for 540p or more, as on a laptop. */
  large = false,
): Promise<{ tabs: CallTab[]; speaker: CallTab; viewers: CallTab[] }> {
  const users = [OWNER, ...(await hintUsers(5))];
  const group = `e2e-relay-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  for (const user of users) {
    tabs.push(
      await openCallTab(browser, user, channelId, {
        viewport: VIEWPORT,
        dpr: large ? 2 : undefined,
        beforeOpen: relayTreeInit(override),
      }),
    );
  }
  await startCall(tabs);
  const speaker = tabs[1] as CallTab;
  const viewers = tabs.filter((tab) => tab !== speaker);
  for (const viewer of viewers) await cameraOff(viewer.page);
  if (large) for (const tab of tabs) await closeCallChat(tab.page);
  for (const viewer of viewers) {
    await expect
      .poll(() => tilePlays(viewer.page, SPEAKER, "any"), {
        timeout: 90_000,
        message: `${viewer.user} plays the speaker`,
      })
      .toBe(true);
    await pinTile(viewer.page, SPEAKER);
  }
  return { tabs, speaker, viewers };
}

/** The speaker's link to `viewer` sends no camera (the encoding is paused). */
async function directPaused(speaker: CallTab, viewer: CallTab): Promise<boolean> {
  const pair = linkBetween(await linkStats(speaker.page), await linkStats(viewer.page));
  return pair?.here.params?.active === false;
}

test("the speaker relays through two browsers and children recover from a closed relay", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  await setRelaySwitch(true);
  let tabs: CallTab[] = [];
  try {
    const call = await sixInACall(browser, true);
    tabs = call.tabs;
    const { speaker, viewers } = call;
    const ids = new Map<string, CallTab>();
    for (const tab of tabs) {
      await expect.poll(async () => (await treeState(tab.page))?.me ?? null).not.toBeNull();
      ids.set((await treeState(tab.page))?.me as string, tab);
    }
    const speakerId = (await treeState(speaker.page))?.me as string;

    // 1. Two relays and three children are planned.
    await expect
      .poll(
        async () => {
          const relays = (await treeState(speaker.page))?.relays ?? {};
          return [Object.keys(relays).length, Object.values(relays).flat().length];
        },
        { timeout: 60_000, message: "the speaker plans two relays and three children" },
      )
      .toEqual([2, 3]);
    const plan = (await treeState(speaker.page)) as RelayTreeState;
    const childrenOf = (relay: string) => (plan.relays[relay] ?? []).map((id) => ids.get(id)!);
    const children = Object.keys(plan.relays).flatMap(childrenOf);

    // 2 and 3. Children play relayed frames; a direct link is paused only once acked.
    const deadline = Date.now() + 45_000;
    for (;;) {
      let swapped = 0;
      for (const child of children) {
        const childId = [...ids].find(([, tab]) => tab === child)?.[0] as string;
        if (await directPaused(speaker, child)) {
          // Read after the pause shows: an ack that landed during the stats calls counts.
          const state = (await treeState(speaker.page)) as RelayTreeState;
          expect(state.acked[childId], "paused only after relay-ok").toBeDefined();
        }
        if ((await treeState(child.page))?.served[speakerId]?.swapped) swapped += 1;
      }
      if (swapped === children.length) break;
      if (Date.now() > deadline) throw new Error(`only ${swapped} children swapped to the relay`);
      await speaker.page.waitForTimeout(150);
    }
    for (const child of children) {
      await expect
        .poll(() => tilePlays(child.page, SPEAKER, "relayed"), {
          timeout: 15_000,
          message: `${child.user} plays relayed frames`,
        })
        .toBe(true);
      await expect.poll(() => directPaused(speaker, child), { timeout: 10_000 }).toBe(true);
    }
    // Relays and viewers outside the tree keep direct video.
    for (const viewer of viewers.filter((tab) => !children.includes(tab))) {
      expect(await tilePlays(viewer.page, SPEAKER, "direct"), `${viewer.user} direct`).toBe(true);
    }
    // Audio is never relayed: it keeps arriving on the speaker's own link to each child.
    for (const child of children) {
      const audioIn = async () =>
        linkBetween(await linkStats(speaker.page), await linkStats(child.page))?.there
          .audioBytesIn ?? 0;
      const before = await audioIn();
      await expect
        .poll(audioIn, { timeout: 5_000, message: `${child.user} hears the speaker directly` })
        .toBeGreaterThan(before);
    }

    // 4. Close one relay's page: its children are back on direct video within 3 s.
    const current = (await treeState(speaker.page)) as RelayTreeState;
    const [relayId, kidIds] = Object.entries(current.relays).find(([, kids]) => kids.length > 0)!;
    const relayTab = ids.get(relayId)!;
    const orphans = kidIds.map((id) => ids.get(id)!);
    const closedAt = Date.now();
    await relayTab.context.close();
    tabs = tabs.filter((tab) => tab !== relayTab);
    const back: Record<string, number> = {};
    await Promise.all(
      orphans.map(async (child) => {
        await expect
          .poll(() => tilePlays(child.page, SPEAKER, "direct"), {
            timeout: 10_000,
            intervals: [100],
            message: `${child.user} back on direct video`,
          })
          .toBe(true);
        // `tilePlays` waits 600 ms for a new frame; the switch happened before that wait.
        back[child.user] = Date.now() - closedAt - 600;
      }),
    );
    test
      .info()
      .annotations.push({ type: "back on direct (ms)", description: JSON.stringify(back) });
    for (const [user, ms] of Object.entries(back)) {
      expect(ms, `${user} back within 3 s`).toBeLessThanOrEqual(3_000);
    }
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await setRelaySwitch(false);
  }
});

test("with the switch off there is no relay slot and no relay frame", async ({ browser }) => {
  test.setTimeout(300_000);
  await setRelaySwitch(false);
  let tabs: CallTab[] = [];
  try {
    const call = await sixInACall(browser, true);
    tabs = call.tabs;
    // Give a tree that should not exist time to plan, add slots and send frames.
    await call.speaker.page.waitForTimeout(10_000);
    for (const tab of tabs) {
      expect(await treeState(tab.page), `${tab.user} runs no tree (switch off)`).toBeNull();
      expect(await maxVideoTransceivers(tab.page), `${tab.user} video slots per link`).toBe(1);
      expect(await relayFramesSent(tab.page), `${tab.user} relay frames`).toEqual([]);
      expect(await transformsAttached(tab.page), `${tab.user} encoded transforms`).toBe(0);
    }
    for (const viewer of call.viewers) {
      expect(await tilePlays(viewer.page, SPEAKER, "direct")).toBe(true);
    }
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

/** Unpin `name`'s tile (hover first: the button shows on hover). */
async function unpinTile(page: CallTab["page"], name: string): Promise<void> {
  const unpin = page.getByRole("button", { name: `Unpin ${name}` }).first();
  await unpin.evaluate((button) => (button as HTMLButtonElement).click());
  await page
    .getByRole("button", { name: `Pin ${name}` })
    .first()
    .waitFor({ state: "attached" });
}

test("large tiles get the speaker's stream unchanged from a hybrid relay", async ({ browser }) => {
  test.setTimeout(480_000);
  await setRelaySwitch(true);
  let tabs: CallTab[] = [];
  const notes: Record<string, unknown> = {};
  try {
    const call = await sixInACall(browser, true, true);
    tabs = call.tabs;
    const { speaker } = call;
    const ids = new Map<string, CallTab>();
    for (const tab of tabs) {
      await expect.poll(async () => (await treeState(tab.page))?.me ?? null).not.toBeNull();
      ids.set((await treeState(tab.page))?.me as string, tab);
    }
    const idOf = (tab: CallTab) => [...ids].find(([, other]) => other === tab)?.[0] as string;
    const speakerId = idOf(speaker);

    // 1. Every child pins the speaker, so the plan forwards all three, and each relay does.
    await expect
      .poll(async () => (await treeState(speaker.page))?.forwarded.length ?? 0, {
        timeout: 60_000,
        message: "the speaker's plan forwards three large tiles",
      })
      .toBe(3);
    const plan = (await treeState(speaker.page)) as RelayTreeState;
    const relayOf = new Map<CallTab, CallTab>();
    for (const [relay, kids] of Object.entries(plan.relays)) {
      for (const kid of kids) relayOf.set(ids.get(kid)!, ids.get(relay)!);
    }
    const children = [...relayOf.keys()];
    for (const [child, relay] of relayOf) {
      await expect
        .poll(async () => (await treeState(relay.page))?.hybrid[idOf(child)], {
          timeout: 30_000,
          message: `${relay.user} forwards to ${child.user}`,
        })
        .toBe("forwarding");
      await expect
        .poll(() => tilePlays(child.page, SPEAKER, "relayed"), { timeout: 15_000 })
        .toBe(true);
    }

    // 2. No re-encode: the relay's slot encodes only the tiny carrier, the child decodes the uplift.
    const heights: Record<string, { relayEncodes: number; childDecodes: number; fps: number }> = {};
    for (const [child, relay] of relayOf) {
      await expect
        .poll(
          async () => {
            const pair = videoLinkBetween(
              await videoLinks(relay.page),
              await videoLinks(child.page),
            );
            return (
              (pair?.there.slot.in?.height ?? 0) >= 540 &&
              (pair?.here.slot.out?.height ?? 999) <= 64
            );
          },
          { timeout: 20_000, message: `${child.user} decodes the speaker's own stream` },
        )
        .toBe(true);
      const pair = videoLinkBetween(await videoLinks(relay.page), await videoLinks(child.page))!;
      heights[child.user] = {
        relayEncodes: pair.here.slot.out?.height ?? 0,
        childDecodes: pair.there.slot.in?.height ?? 0,
        fps: pair.there.slot.in?.fps ?? 0,
      };
    }
    notes.heights = heights;
    const firstMs = Object.fromEntries(
      await Promise.all(
        [...new Set(relayOf.values())].map(async (relay) => [
          relay.user,
          (await treeState(relay.page))?.hybridStats?.kids,
        ]),
      ),
    );
    notes.worker = firstMs;

    // 3. A child's keyframe request reaches the speaker as a keyframe on that relay's stream.
    const [askChild, askRelay] = [...relayOf][0]!;
    const speakerToRelay = async () =>
      videoLinkBetween(await videoLinks(speaker.page), await videoLinks(askRelay.page))!.here.camera
        .out!;
    const before = await speakerToRelay();
    await childAsksKeyframe(askRelay.page, idOf(askChild));
    await expect
      .poll(async () => (await speakerToRelay()).keyRequests, {
        timeout: 5_000,
        message: "the relay's keyframe request reaches the speaker",
      })
      .toBeGreaterThan(before.keyRequests);
    await expect
      .poll(async () => (await speakerToRelay()).keyFrames)
      .toBeGreaterThan(before.keyFrames);
    await expect
      .poll(async () => (await treeState(askRelay.page))?.hybrid[idOf(askChild)])
      .toBe("forwarding");
    expect(await tilePlays(askChild.page, SPEAKER, "relayed")).toBe(true);

    // 4. A relay in the background keeps the frame rate: the carrier follows forwarded frames.
    const [bgChild, bgRelay] = [...relayOf].at(-1)!;
    const childFrames = async () =>
      videoLinkBetween(await videoLinks(bgRelay.page), await videoLinks(bgChild.page))!.there.slot
        .in!.frames;
    const rate = async () => {
      const a = await childFrames();
      await bgChild.page.waitForTimeout(5_000);
      return ((await childFrames()) - a) / 5;
    };
    const foreground = await rate();
    await throttleLikeBackground(bgRelay.page);
    const background = await rate();
    notes.backgroundFps = { foreground, background };
    expect(background, "forwarded fps with the relay throttled").toBeGreaterThanOrEqual(
      foreground * 0.8,
    );

    // 5. A tile that shrinks goes to re-encoding and back, never more than 1.5 s without a frame.
    const [sizeChild, sizeRelay] = [...relayOf][0]!;
    const mode = async () => (await treeState(sizeRelay.page))?.hybrid[idOf(sizeChild)];
    await startFrameGaps(sizeChild.page, SPEAKER);
    await sizeChild.page
      .getByRole("button", { name: `Unpin ${SPEAKER}` })
      .first()
      .waitFor({ state: "attached" });
    await unpinTile(sizeChild.page, SPEAKER);
    await expect.poll(mode, { timeout: 20_000, message: "shrunk: re-encoded" }).toBe("re-encode");
    await sizeChild.page.waitForTimeout(3_000);
    const shrinkGap = await stopFrameGaps(sizeChild.page);
    await startFrameGaps(sizeChild.page, SPEAKER);
    await pinTile(sizeChild.page, SPEAKER);
    await expect
      .poll(mode, { timeout: 20_000, message: "grown: forwarded again" })
      .toBe("forwarding");
    await sizeChild.page.waitForTimeout(3_000);
    const growGap = await stopFrameGaps(sizeChild.page);
    notes.tileSwitchGapMs = { shrink: shrinkGap, grow: growGap };
    expect(shrinkGap, "longest gap while shrinking").toBeLessThanOrEqual(1_500);
    expect(growGap, "longest gap while growing").toBeLessThanOrEqual(1_500);

    // Nobody fell back to direct video on the way.
    for (const child of children) {
      const direct = (await relayFramesSent(child.page)).filter((f) =>
        f.includes('"t":"relay-direct"'),
      );
      expect(direct, `${child.user} relay-direct frames`).toEqual([]);
      expect((await treeState(child.page))?.served[speakerId]?.swapped).toBe(true);
    }
  } finally {
    notes.final = await Promise.all(
      tabs.map(async (tab) => {
        const state = await treeState(tab.page).catch(() => null);
        return { user: tab.user, hybrid: state?.hybrid, stats: state?.hybridStats };
      }),
    );
    test.info().annotations.push({ type: "hybrid", description: JSON.stringify(notes) });
    console.log(JSON.stringify(notes));
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await setRelaySwitch(false);
  }
});

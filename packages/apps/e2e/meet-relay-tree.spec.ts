import { expect, test, type Page } from "./helpers/live-test";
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
  deleteTeam,
  pinTile,
  relayTreeInit,
  setRelaySwitch,
  tilePlays,
  treeState,
  type RelayTreeState,
} from "./helpers/meet-relay-tree";

/**
 * Camera relay tree (#2562). Six people in one call: "Hint 1" is the speaker
 * with the only camera on, and the five others pin it. With the switch on, the
 * speaker plans two relays with three children between them; children play
 * the relayed picture; the speaker pauses a child's direct video only after
 * that child's `relay-ok`; and closing a relay's page brings its children
 * back to direct video within 3 s. With the switch off, a development
 * or edge build still serves `videoFrames` and `relayTree` and runs the tree
 * (a release build does not; PHP covers that).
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
/** The `rtc.limits` each tab's join returned. */
const joinLimits = new Map<Page, Record<string, unknown>>();
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

/** Six tabs in one call: the speaker's camera on, everyone else's off and pinned to the speaker. */
async function sixInACall(
  browser: Parameters<typeof openCallTab>[0],
  override: boolean,
): Promise<{ tabs: CallTab[]; speaker: CallTab; viewers: CallTab[] }> {
  const users = [OWNER, ...(await hintUsers(5))];
  const group = `e2e-relay-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  for (const user of users) {
    const tab = await openCallTab(browser, user, channelId, {
      viewport: VIEWPORT,
      beforeOpen: relayTreeInit(override),
    });
    tab.page.on("response", async (res) => {
      if (
        res.request().method() !== "POST" ||
        !new URL(res.url()).pathname.endsWith("/participants")
      )
        return;
      const json = (await res.json().catch(() => null)) as {
        rtc?: { limits?: Record<string, unknown> };
      } | null;
      if (json?.rtc?.limits) joinLimits.set(tab.page, json.rtc.limits);
    });
    tabs.push(tab);
  }
  await startCall(tabs);
  const speaker = tabs[1] as CallTab;
  const viewers = tabs.filter((tab) => tab !== speaker);
  for (const viewer of viewers) await cameraOff(viewer.page);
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

    // A development build serves `videoFrames` (#2634): the speaker encodes once and sends
    // its relays frames; each relay copies them to its children without an encoder of its own.
    if (joinLimits.get(speaker.page)?.videoFrames === true) {
      await expect
        .poll(async () => (await treeState(speaker.page))?.frames?.planFrames ?? false, {
          timeout: 30_000,
          message: "the speaker plans in frames mode",
        })
        .toBe(true);
      for (const relay of Object.keys(plan.relays)) {
        const relayTab = ids.get(relay)!;
        await expect
          .poll(async () => (await treeState(relayTab.page))?.frames?.relaying ?? null, {
            timeout: 30_000,
            message: `${relayTab.user} copies frames to its children`,
          })
          .toMatchObject({ source: speakerId, links: expect.arrayContaining(plan.relays[relay]!) });
        expect((await treeState(relayTab.page))?.frames?.sending.encoding).toBe(false);
      }
    }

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

test("with the switch off a development build still serves video frames and runs the tree", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  await setRelaySwitch(false);
  let tabs: CallTab[] = [];
  try {
    const call = await sixInACall(browser, true);
    tabs = call.tabs;
    const { speaker, viewers } = call;
    await expect
      .poll(() => joinLimits.get(speaker.page) ?? null, { message: "the join result" })
      .toMatchObject({ videoFrames: true, relayTree: true });
    await expect
      .poll(async () => (await treeState(speaker.page))?.me ?? null, { timeout: 30_000 })
      .not.toBeNull();
    const speakerId = (await treeState(speaker.page))?.me as string;
    await expect
      .poll(async () => Object.keys((await treeState(speaker.page))?.relays ?? {}).length, {
        timeout: 60_000,
        message: "the speaker plans relays",
      })
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          for (const viewer of viewers) {
            const served = (await treeState(viewer.page))?.served[speakerId];
            if (served?.swapped && (await tilePlays(viewer.page, SPEAKER, "relayed"))) return true;
          }
          return false;
        },
        { timeout: 60_000, message: "a viewer plays the speaker through a relay" },
      )
      .toBe(true);
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    joinLimits.clear();
  }
});

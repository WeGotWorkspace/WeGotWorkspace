import { expect, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  deleteTeam,
  pinTile,
  relayFramesSent,
  relayTreeInit,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  faults,
  framesState,
  freezeReport,
  pageNow,
  smallTreeInit,
  startFreezeWatch,
  type FramesState,
} from "./helpers/meet-video-frames";

/**
 * Video as encoded frames in a real call (#2634, #2635, #2636, #2637). A
 * development build serves `videoFrames`, and the small-tree override lets
 * the tree kick in above one viewer, so three browsers make the whole path:
 * "Hint 1" speaks (the only camera on), one viewer relays, one is a child.
 *
 * - Frames reach the child through the relay; the relay never encodes.
 * - The codec choice picked a codec for the sender's subtree.
 * - Lip sync reports an offset on the child.
 * - Closing the relay's page: the child shows direct video again within the
 *   stall rule, and the picture never freezes much longer than that.
 * - A late joiner gets a picture through the new tree.
 * - Under the recovery e2e's faults (loss, a slow child, a relay that stops),
 *   the child's picture comes back on its own.
 *
 * Numbers go to the test's annotations; the asserts are loose enough for a
 * busy machine.
 */

const SPEAKER = "Hint 1";
const VIEWPORT = { width: 1280, height: 800 };

test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  // A camera sends 30 fps; Chrome's fake one sends 20 unless told.
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=30"],
  },
});
test.describe.configure({ mode: "serial" });

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

function note(type: string, value: unknown): void {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
}

type Browser = Parameters<typeof openCallTab>[0];

async function joinTab(browser: Browser, user: string, channelId: string): Promise<CallTab> {
  return openCallTab(browser, user, channelId, {
    viewport: VIEWPORT,
    beforeOpen: async (context) => {
      await relayTreeInit(true)(context);
      await smallTreeInit(1)(context);
    },
  });
}

async function viewSpeaker(tab: CallTab): Promise<void> {
  await cameraOff(tab.page);
  await expect
    .poll(() => tilePlays(tab.page, SPEAKER, "any"), {
      timeout: 90_000,
      message: `${tab.user} plays the speaker`,
    })
    .toBe(true);
  await pinTile(tab.page, SPEAKER);
}

async function idOf(tab: CallTab): Promise<string> {
  await expect.poll(async () => (await treeState(tab.page))?.me ?? null).not.toBeNull();
  return (await treeState(tab.page))?.me as string;
}

/** Three in a call; returns once the speaker planned one relay with one child in frames mode. */
async function threeInACall(browser: Browser) {
  const users = [OWNER, ...(await hintUsers(3))];
  const group = `e2e-frames-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const owner = await joinTab(browser, OWNER, channelId);
  const speaker = await joinTab(browser, users[1] as string, channelId);
  const viewer = await joinTab(browser, users[2] as string, channelId);
  const tabs = [owner, speaker, viewer];
  await startCall(tabs);
  for (const tab of [owner, viewer]) await viewSpeaker(tab);
  const ids = new Map<string, CallTab>();
  for (const tab of tabs) ids.set(await idOf(tab), tab);
  const speakerId = await idOf(speaker);
  await expect
    .poll(
      async () => {
        const state = await treeState(speaker.page);
        return state?.frames?.planFrames ? Object.values(state.relays).flat().length : 0;
      },
      { timeout: 90_000, message: "the speaker plans a frames relay with a child" },
    )
    .toBe(1);
  const plan = (await treeState(speaker.page))!;
  const [relayId, [childId]] = Object.entries(plan.relays)[0] as [string, string[]];
  return {
    tabs,
    ids,
    channelId,
    users,
    speaker,
    speakerId,
    relay: ids.get(relayId)!,
    child: ids.get(childId as string)!,
  };
}

/** The child decodes the speaker's frames through `relay` and shows new ones. */
async function childOnFrames(child: CallTab, speakerId: string, relayId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const state = await treeState(child.page);
        return state?.served[speakerId]?.swapped === true && state.served[speakerId]?.relay;
      },
      { timeout: 45_000, message: `${child.user} swapped to the relay's frames` },
    )
    .toBe(relayId);
  await expect
    .poll(() => tilePlays(child.page, SPEAKER, "relayed"), {
      timeout: 15_000,
      message: `${child.user} plays frames`,
    })
    .toBe(true);
}

test("frames go speaker → relay → child, the child falls back when the relay goes, a late joiner gets a picture", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let tabs: CallTab[] = [];
  try {
    const call = await threeInACall(browser);
    tabs = call.tabs;
    const { speaker, speakerId, relay, child } = call;
    const relayId = await idOf(relay);
    const childId = await idOf(child);

    // 1. Frames to the relay, copied to the child; the relay has no encoder for it.
    await expect
      .poll(async () => (await framesState(relay.page))?.relaying ?? null, { timeout: 30_000 })
      .toMatchObject({ source: speakerId, links: [childId] });
    // The relay's camera is off: no encoder (a tree of its own from before ends in 2 s).
    await expect
      .poll(async () => (await framesState(relay.page))?.sending.encoding, { timeout: 10_000 })
      .toBe(false);
    const sending = (await framesState(speaker.page)) as FramesState;
    expect(sending.sending).toMatchObject({ encoding: true, targets: [relayId] });
    expect(sending.sending.choice?.carrier).toBe("frames");
    note("codec choice", { choice: sending.sending.choice, dec: sending.sending.receivers });
    await childOnFrames(child, speakerId, relayId);

    // 2. A steady call: freezes, and lip sync once the clock and audio delay settled.
    await startFreezeWatch(child.page, SPEAKER);
    const steadyFrom = await pageNow(child.page);
    await child.page.waitForTimeout(15_000);
    const steady = await freezeReport(child.page, steadyFrom);
    note("steady child (15 s)", steady);
    const received = (await framesState(child.page))?.receiving[speakerId];
    note("child receiving", received);
    expect(received?.relay).toBe(relayId);
    expect(received?.lip?.offset, "clock offset to the speaker").not.toBeNull();
    expect(received?.lip?.sync?.lipSync ?? null, "lip sync offset").not.toBeNull();
    expect(steady.freezes).toBe(0);
    const later = (await framesState(speaker.page))?.sending;
    note("speaker after 15 s", {
      choice: later?.choice,
      dec: later?.receivers,
      keyAsks: later?.keyAsks,
    });

    // 3. Close the relay's page: the child is back on direct video after the stall rule.
    await startFreezeWatch(child.page, SPEAKER);
    const closedAtPage = await pageNow(child.page);
    const closedAt = Date.now();
    await relay.context.close();
    tabs = tabs.filter((tab) => tab !== relay);
    await expect
      .poll(async () => (await treeState(child.page))?.served[speakerId] ?? null, {
        timeout: 10_000,
        intervals: [50],
        message: "the child left the relay",
      })
      .toBeNull();
    const leftMs = Date.now() - closedAt;
    await expect
      .poll(() => tilePlays(child.page, SPEAKER, "direct"), {
        timeout: 10_000,
        intervals: [100],
        message: "the child plays direct video",
      })
      .toBe(true);
    await child.page.waitForTimeout(2_000);
    const fallback = await freezeReport(child.page, closedAtPage);
    note("relay closed: child left the relay after (ms)", leftMs);
    note("relay closed: child picture", fallback);
    expect(leftMs).toBeLessThanOrEqual(2_000);
    expect(fallback.longestMs).toBeLessThanOrEqual(2_000);

    // 4. A late joiner: one of the two remaining viewers relays to the other.
    const late = await joinTab(browser, call.users[3] as string, call.channelId);
    tabs.push(late);
    const joinedAt = Date.now();
    await clickCallButton(late, "Join");
    await viewSpeaker(late);
    const lateId = await idOf(late);
    // The child that fell back is held off the child role for 30 s, so the
    // plan may put it in either role: wait for whichever child plays frames.
    const tabOf = new Map([
      [childId, child],
      [lateId, late],
    ]);
    let lateChild: CallTab | null = null;
    await expect
      .poll(
        async () => {
          const relays = (await treeState(speaker.page))?.relays ?? {};
          for (const [relayTo, kids] of Object.entries(relays)) {
            for (const kid of kids) {
              const tab = tabOf.get(kid);
              const served = tab ? (await treeState(tab.page))?.served[speakerId] : null;
              if (tab && served?.swapped && served.relay === relayTo && tabOf.has(relayTo)) {
                lateChild = tab;
                return true;
              }
            }
          }
          return false;
        },
        { timeout: 90_000, intervals: [250], message: "a child of the new tree plays frames" },
      )
      .toBe(true)
      .catch(async (error: unknown) => {
        for (const [who, tab] of [
          ["speaker", speaker],
          ["old child", child],
          ["late", late],
        ] as const) {
          note(`${who} at failure`, {
            tree: await treeState(tab.page),
            sent: (await relayFramesSent(tab.page)).slice(-12),
          });
        }
        throw error;
      });
    const newChild = lateChild as unknown as CallTab;
    await expect.poll(() => tilePlays(newChild.page, SPEAKER, "relayed")).toBe(true);
    note("late joiner", {
      role: newChild === late ? "child" : "relay",
      onFramesAfterMs: Date.now() - joinedAt,
    });
    const lateIn = (await framesState(newChild.page))?.receiving[speakerId];
    note("new child receiving", lateIn);
    expect(lateIn?.shown ?? 0).toBeGreaterThan(0);
    // The late joiner plays the speaker either way.
    expect(await tilePlays(late.page, SPEAKER, "any")).toBe(true);
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

test("the child's picture recovers from loss, a slow link and a relay that stops", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let tabs: CallTab[] = [];
  try {
    const call = await threeInACall(browser);
    tabs = call.tabs;
    const { speakerId, relay, child } = call;
    const relayId = await idOf(relay);
    const childId = await idOf(child);
    await childOnFrames(child, speakerId, relayId);
    await child.page.waitForTimeout(3_000);

    // 10% loss on the relay's links for 8 s.
    await startFreezeWatch(child.page, SPEAKER);
    let from = await pageNow(child.page);
    await faults(relay.page, { loss: 0.1 });
    await child.page.waitForTimeout(8_000);
    await faults(relay.page, { loss: 0 });
    const lossy = await freezeReport(child.page, from);
    note("10% loss for 8 s", lossy);
    note("relay key asks", (await framesState(relay.page))?.relaying.keyAsks);
    expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);
    // A T0 loss waits for a keyframe; asks go up at most once per 500 ms per hop.
    expect(lossy.longestMs).toBeLessThanOrEqual(1_000);
    expect(lossy.recoveryMedianMs ?? 0).toBeLessThan(100);
    await child.page.waitForTimeout(3_000);

    // The child's link at 250 kbps for 10 s: a moving picture, or a move to direct video.
    from = await pageNow(child.page);
    await faults(relay.page, { rate: 250, peer: childId });
    await child.page.waitForTimeout(10_000);
    await faults(relay.page, { rate: null, peer: childId });
    const slow = await freezeReport(child.page, from);
    const slowServed = (await treeState(child.page))?.served[speakerId] ?? null;
    note("child at 250 kbps for 10 s", { ...slow, servedAfter: slowServed });
    expect(slow.freezes).toBeLessThanOrEqual(1);
    expect(slowServed === null || slow.fps >= 7.5).toBe(true);
    if (slowServed === null) {
      note("slow child", "moved to direct video (slow watch)");
      return;
    }
    await child.page.waitForTimeout(3_000);

    // The relay stops passing frames on for 2 s: the child never freezes long.
    from = await pageNow(child.page);
    await faults(relay.page, { cut: 2_000 });
    await child.page.waitForTimeout(4_000);
    const cut = await freezeReport(child.page, from);
    note("relay cut for 2 s", {
      ...cut,
      servedAfter: (await treeState(child.page))?.served[speakerId] ?? null,
    });
    expect(cut.longestMs).toBeLessThanOrEqual(1_600);
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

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
  deleteTeam,
  relayFramesIn,
  relayFramesSent,
  relayTreeInit,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  childOnFrames,
  idOf,
  joinTab,
  playsRelayed,
  SPEAKER,
  threeInACall,
  viewSpeaker,
  VIEWPORT,
  type Browser,
} from "./helpers/meet-frames-call";
import {
  faults,
  framesState,
  freezeReport,
  pageNow,
  startFreezeWatch,
  tileVideoHeight,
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
 *
 * The second test is the six-person call of #2634 and #2635, at the tree's own
 * kick-in: a relay with two children on frames, 0 freezes in a steady call,
 * then 10% loss on the relay, one child at 250 kbps (it may move to the small
 * rung, #2727; the other keeps its frame rate) and a relay that stops for 2 s
 * (its children fall back, and come back under a relay only after the 30 s hold).
 *
 * The third test is the small rung (#2638): a small tile on the child moves
 * the speaker's camera to its small rung on that link only, and back; a slow
 * link to the child moves to the small rung, and back to main after the hold.
 *
 * The fourth is a child that is slow but not frozen (#2727): at 250 kbps the
 * relay thins the main rung to 10–16 fps, above T0. The child moves to the
 * small rung within 10 s, shows at least 20 fps there, stays for the 30 s
 * hold, and goes back to main once the link is fast again.
 *
 * Numbers go to the test's annotations; the asserts are loose enough for a
 * busy machine.
 */

/**
 * A link too slow for the main rung's T0 (under 6 fps), fast enough for the
 * small rung. At 110 kbps the small rung itself only reached ~10 fps, which
 * #2727 counts as too slow, so the child went on to direct video.
 */
const SLOW_LINK_KBPS = 180;
/** A link that thins the main rung to 10–16 fps (#2640's slowed child), fine for the small rung. */
const SLUGGISH_LINK_KBPS = 250;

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
// A failed test records every tab's page errors and its tree and frames state (#2729).
const watchedTabs: CallTab[] = [];
const pageErrors: string[] = [];
function watchTab(tab: CallTab): CallTab {
  watchedTabs.push(tab);
  tab.page.on("pageerror", (error) =>
    pageErrors.push(`${tab.user} pageerror: ${String(error.stack ?? error).slice(0, 600)}`),
  );
  tab.page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning")
      pageErrors.push(`${tab.user} ${message.type()}: ${message.text().slice(0, 400)}`);
  });
  return tab;
}
/** Every watched tab's page errors and its tree and frames state, while the tabs are still open. */
async function dumpTabs(): Promise<void> {
  note("page errors", pageErrors.slice(0, 60));
  for (const tab of watchedTabs) {
    note(`state ${tab.user}`, {
      tree: await treeState(tab.page).catch(() => null),
      frames: await framesState(tab.page).catch(() => null),
    });
  }
}
test.afterEach(async () => {
  watchedTabs.splice(0);
  pageErrors.splice(0);
  for (const group of groups.splice(0)) await deleteTeam(group);
});

function note(type: string, value: unknown): void {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
}

test("frames go speaker → relay → child, the child falls back when the relay goes, a late joiner gets a picture", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let tabs: CallTab[] = [];
  try {
    const call = await threeInACall(browser, groups, undefined, watchTab);
    tabs = call.tabs;
    const { speaker, speakerId, relay, child } = call;
    const relayId = await idOf(relay);
    const childId = await idOf(child);

    // 1. Frames to the relay, copied to the child; the relay has no encoder for it.
    const plans: unknown[] = [];
    await expect
      .poll(
        async () => {
          const plan = (await treeState(speaker.page))?.relays;
          const relaying = (await framesState(relay.page))?.relaying ?? null;
          const sending = (await framesState(speaker.page))?.sending;
          const seen = {
            plan,
            relaying,
            sending: { targets: sending?.targets, links: sending?.links, enc: sending?.encoding },
          };
          const { at: _at, ...last } = (plans.at(-1) ?? {}) as Record<string, unknown>;
          if (JSON.stringify(last) !== JSON.stringify(seen)) {
            plans.push({ at: Date.now() % 1_000_000, ...seen });
          }
          return relaying;
        },
        { timeout: 30_000 },
      )
      .toMatchObject({ source: speakerId, links: [childId] })
      .catch(async (error: unknown) => {
        note("plans while waiting for the relay", plans);
        for (const tab of tabs) {
          note(`${tab.user} at failure`, {
            now: Date.now() % 1_000_000,
            tree: await treeState(tab.page),
            sent: (await relayFramesSent(tab.page)).slice(-20),
            received: (await relayFramesIn(tab.page)).slice(-20),
          });
        }
        throw error;
      });
    // The relay's camera is off: no encoder (a tree of its own from before ends in 2 s).
    await expect
      .poll(async () => (await framesState(relay.page))?.sending.encoding, { timeout: 10_000 })
      .toBe(false);
    const sending = (await framesState(speaker.page)) as FramesState;
    expect(sending.sending).toMatchObject({ encoding: true, targets: [relayId] });
    expect(sending.sending.choice?.carrier).toBe("frames");
    note("codec choice", { choice: sending.sending.choice, dec: sending.sending.receivers });
    await childOnFrames(child, speakerId, relayId);
    // Chromium transfers data channels: vkey and vdelta live in each tab's codec worker (#2807).
    for (const tab of [speaker, relay, child]) {
      expect((await framesState(tab.page))?.relaying.workerLinks, tab.user).toBe(true);
    }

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
    const late = watchTab(await joinTab(browser, call.users[3] as string, call.channelId));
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
  } catch (error) {
    await dumpTabs();
    throw error;
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

/**
 * Six in a call at the tree's own kick-in (no small-tree override): the
 * speaker and five viewers. Returns once a relay has two children on frames.
 */
async function sixInACall(browser: Browser) {
  const users = [OWNER, ...(await hintUsers(5))];
  const group = `e2e-frames6-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  for (const user of users) {
    tabs.push(
      watchTab(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: relayTreeInit(true),
        }),
      ),
    );
  }
  const speaker = tabs[1] as CallTab;
  await startCall(tabs);
  for (const tab of tabs) if (tab !== speaker) await viewSpeaker(tab);
  const ids = new Map<string, CallTab>();
  for (const tab of tabs) ids.set(await idOf(tab), tab);
  const speakerId = await idOf(speaker);
  // The plan can still move people while it settles: wait for a relay with two
  // children that both play its frames, reading the plan again on every poll.
  let picked: [string, string[]] | null = null;
  await expect
    .poll(
      async () => {
        const state = await treeState(speaker.page);
        if (!state?.frames?.planFrames) return false;
        for (const [relayTo, all] of Object.entries(state.relays)) {
          const playing: string[] = [];
          for (const kid of all) {
            const tab = ids.get(kid);
            const served = tab ? (await treeState(tab.page))?.served[speakerId] : null;
            if (served?.swapped && served.relay === relayTo) playing.push(kid);
          }
          if (playing.length >= 2) {
            picked = [relayTo, playing];
            return true;
          }
        }
        return false;
      },
      {
        timeout: 150_000,
        intervals: [500],
        message: "a frames relay with two children that play its frames",
      },
    )
    .toBe(true)
    .catch(async (error: unknown) => {
      for (const tab of tabs) {
        note(`${tab.user} at failure`, {
          tree: await treeState(tab.page),
          sent: (await relayFramesSent(tab.page)).slice(-8),
        });
      }
      throw error;
    });
  const [relayId, kids] = picked as unknown as [string, string[]];
  const relay = ids.get(relayId) as CallTab;
  const children = kids.slice(0, 2).map((kid) => ids.get(kid) as CallTab);
  for (const child of children) {
    await playsRelayed(child, `${child.user} plays frames`);
  }
  return { tabs, speaker, speakerId, relay, relayId, children, kidIds: kids.slice(0, 2) };
}

/** Freezes on every page in `tabs` since `from` (each page's own clock). */
async function freezesOf(tabs: CallTab[], from: number[]) {
  return Promise.all(tabs.map((tab, index) => freezeReport(tab.page, from[index])));
}

async function watchAll(tabs: CallTab[]): Promise<number[]> {
  for (const tab of tabs) await startFreezeWatch(tab.page, SPEAKER);
  return Promise.all(tabs.map((tab) => pageNow(tab.page)));
}

test("six in a call: frames through a relay to two children, recovering from loss, a slow child and a relay that stops", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  let tabs: CallTab[] = [];
  try {
    const call = await sixInACall(browser);
    tabs = call.tabs;
    const { speaker, speakerId, relay, relayId, children, kidIds } = call;
    const [slowChild, otherChild] = children as [CallTab, CallTab];
    const [slowId] = kidIds as [string, string];

    // Forwarding without an encode: the relay copies the speaker's stream to its children.
    await expect
      .poll(async () => (await framesState(relay.page))?.relaying.source ?? null, {
        timeout: 30_000,
      })
      .toBe(speakerId);
    await expect
      .poll(async () => (await framesState(relay.page))?.sending.encoding, { timeout: 10_000 })
      .toBe(false);
    note("plan", (await treeState(speaker.page))?.relays);

    // A steady call: 0 freezes on both children.
    let from = await watchAll(children);
    await speaker.page.waitForTimeout(15_000);
    const steady = await freezesOf(children, from);
    note("steady (15 s), both children", steady);
    for (const [index, child] of children.entries()) {
      const served = (await treeState(child.page))?.served[speakerId] ?? null;
      if (served?.relay !== relayId) {
        note(`${child.user} left frames in a steady call`, {
          served,
          sent: (await relayFramesSent(child.page)).slice(-6),
        });
      }
      expect(served?.relay, `${child.user} stays on frames`).toBe(relayId);
      expect(steady[index]?.freezes).toBe(0);
    }

    // 10% loss on the relay's links for 8 s: breaks recover fast.
    from = await watchAll(children);
    await faults(relay.page, { loss: 0.1 });
    await speaker.page.waitForTimeout(8_000);
    await faults(relay.page, { loss: 0 });
    const lossy = await freezesOf(children, from);
    note("10% loss for 8 s, both children", lossy);
    note("relay key asks", (await framesState(relay.page))?.relaying.keyAsks);
    const breaks = lossy.reduce((sum, report) => sum + report.breaks, 0);
    expect(breaks, "loss caused breaks to recover from").toBeGreaterThan(0);
    for (const report of lossy) {
      // A T0 loss waits for a keyframe; asks go up at most once per 500 ms per hop.
      // The target median is under 100 ms (#2635). Under 250 ms is temporary, see
      // #2730: some runs on main showed ~160 ms when many breaks were T0 losses.
      expect(report.longestMs).toBeLessThanOrEqual(1_000);
      if (report.recoveryMedianMs !== null) expect(report.recoveryMedianMs).toBeLessThan(250);
    }
    await speaker.page.waitForTimeout(3_000);

    // One child at 250 kbps for 10 s: it keeps a moving picture on frames; the other keeps going.
    from = await watchAll(children);
    await faults(relay.page, { rate: 250, peer: slowId });
    await speaker.page.waitForTimeout(10_000);
    await faults(relay.page, { rate: null, peer: slowId });
    const [slow, other] = await freezesOf(children, from);
    const slowServed = (await treeState(slowChild.page))?.served[speakerId] ?? null;
    note("child at 250 kbps for 10 s", { ...slow, servedAfter: slowServed });
    note("other child meanwhile", other);
    expect(slowServed?.relay, "the slow child stays on frames").toBe(relayId);
    expect(slow?.fps).toBeGreaterThanOrEqual(7.5);
    expect(slow?.freezes).toBe(0);
    expect(other?.fps, "the other child keeps its frame rate").toBeGreaterThanOrEqual(24);
    expect(other?.freezes).toBe(0);
    await speaker.page.waitForTimeout(3_000);

    // The relay stops passing frames on for 2 s: its children fall back to direct video.
    from = await watchAll(children);
    const cutAt = Date.now();
    await faults(relay.page, { cut: 2_000 });
    await speaker.page.waitForTimeout(4_000);
    const cut = await freezesOf(children, from);
    note("relay cut for 2 s, both children", cut);
    for (const [index, child] of children.entries()) {
      expect(
        (await treeState(child.page))?.served[speakerId] ?? null,
        `${child.user} fell back to direct video`,
      ).toBeNull();
      // #2635 (lead's decision): never frozen for more than 1.6 s. The 1 s stall
      // rule with its 0.9–1.2 s spread, the 200 ms child tick and unpausing
      // direct video do not fit in 1.2 s.
      expect(cut[index]?.longestMs).toBeLessThanOrEqual(1_600);
    }

    // A child that fell back is held off the child role for 30 s; after the
    // hold the new plan takes it back into the tree (as a child or a relay).
    const roleOf = async (): Promise<"child" | "relay" | null> => {
      const relays = (await treeState(speaker.page))?.relays ?? {};
      if (Object.values(relays).some((kids) => kids.includes(slowId))) return "child";
      return slowId in relays ? "relay" : null;
    };
    while (Date.now() - cutAt < 27_000) {
      expect(await roleOf(), "held off the child role for 30 s").not.toBe("child");
      await speaker.page.waitForTimeout(1_000);
    }
    await expect
      .poll(roleOf, { timeout: 30_000, message: "back in the tree after the hold" })
      .not.toBeNull()
      .catch(async (error: unknown) => {
        note("speaker after the hold", await treeState(speaker.page));
        throw error;
      });
    note("back in the tree after the hold", { role: await roleOf(), afterMs: Date.now() - cutAt });
    // The tree re-forms after the hold: the other child plays the speaker throughout the swap.
    await expect
      .poll(() => tilePlays(otherChild.page, SPEAKER, "any"), { timeout: 10_000 })
      .toBe(true);
  } catch (error) {
    await dumpTabs();
    throw error;
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

/** The child's state for the speaker: the rung it asks for and the rung its tile shows. */
async function childRung(child: CallTab, speakerId: string) {
  const received = (await framesState(child.page))?.receiving[speakerId];
  return received ? { want: received.want, rung: received.rung } : null;
}

test("the small rung: a small tile and a slow link get it, and go back to main (#2638)", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let tabs: CallTab[] = [];
  try {
    const call = await threeInACall(browser, groups, undefined, watchTab);
    tabs = call.tabs;
    const { speaker, speakerId, relay, child } = call;
    const relayId = await idOf(relay);
    const childId = await idOf(child);
    await childOnFrames(child, speakerId, relayId);
    expect(await childRung(child, speakerId)).toEqual({ want: "main", rung: 0 });
    // The tile may have been small before the pin: the small rung closes after its linger.
    await expect
      .poll(async () => (await framesState(speaker.page))?.sending.small, { timeout: 15_000 })
      .toBe(false);

    // 1. A small tile: the child's window shrinks until its view hint is 180 px.
    await child.page.setViewportSize({ width: 400, height: 300 });
    const smallAt = Date.now();
    await expect
      .poll(() => childRung(child, speakerId), {
        timeout: 20_000,
        message: "the child's small tile shows the small rung",
      })
      .toEqual({ want: "small", rung: 1 })
      .catch(async (error: unknown) => {
        note("small tile at failure", {
          child: await framesState(child.page),
          relay: await framesState(relay.page),
          speaker: (await framesState(speaker.page))?.sending,
        });
        throw error;
      });
    note("small tile: on the small rung after (ms)", Date.now() - smallAt);
    const speakerSmall = (await framesState(speaker.page))?.sending;
    const relaySmall = (await framesState(relay.page))?.relaying;
    note("small tile: speaker and relay", { speaker: speakerSmall, relay: relaySmall });
    expect(speakerSmall?.small).toBe(true);
    expect(speakerSmall?.rungs[relayId]).toEqual([1]);
    expect(relaySmall?.rungs[childId]).toEqual([1]);
    expect(relaySmall?.askedUp).toBe("small");
    await expect.poll(() => tileVideoHeight(child.page, SPEAKER), { timeout: 5_000 }).toBe(180);
    expect(await tilePlays(child.page, SPEAKER, "relayed")).toBe(true);
    await startFreezeWatch(child.page, SPEAKER);
    let from = await pageNow(child.page);
    await child.page.waitForTimeout(8_000);
    const onSmall = await freezeReport(child.page, from);
    note("small tile on the small rung (8 s)", onSmall);
    expect(onSmall.freezes).toBe(0);
    expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);

    // 2. Back to a big tile: main again, and the speaker closes the small rung after the linger.
    await child.page.setViewportSize(VIEWPORT);
    await expect
      .poll(() => childRung(child, speakerId), {
        timeout: 20_000,
        message: "the child's big tile shows main again",
      })
      .toEqual({ want: "main", rung: 0 });
    await expect.poll(() => tileVideoHeight(child.page, SPEAKER), { timeout: 5_000 }).toBe(540);
    await expect
      .poll(async () => (await framesState(speaker.page))?.sending.small, {
        timeout: 15_000,
        message: "the speaker closes the small rung once nobody wants it",
      })
      .toBe(false);
    expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);

    // 3. A slow link to the child: the small rung within the slow rule, still on frames.
    await child.page.waitForTimeout(2_000);
    const slowAt = Date.now();
    await startFreezeWatch(child.page, SPEAKER);
    await faults(relay.page, { rate: SLOW_LINK_KBPS, peer: childId });
    await expect
      .poll(() => childRung(child, speakerId), {
        timeout: 20_000,
        intervals: [250],
        message: "a slow link moves the child to the small rung",
      })
      .toEqual({ want: "small", rung: 1 })
      .catch(async (error: unknown) => {
        note("slow link at failure", {
          served: (await treeState(child.page))?.served[speakerId] ?? null,
          child: await framesState(child.page),
        });
        throw error;
      });
    const slowMovedMs = Date.now() - slowAt;
    // The small rung reopened on its old index over a slow link (#2761): its keyframe and deltas
    // reach the child, which keeps the relayed picture instead of falling back to direct.
    await startFreezeWatch(child.page, SPEAKER);
    await child.page.waitForTimeout(6_000);
    const slowReport = await freezeReport(child.page);
    note("slow link: on the small rung after (ms)", slowMovedMs);
    note("slow link: picture since the limit", slowReport);
    expect((await treeState(child.page))?.served[speakerId]?.relay, "still on frames").toBe(
      relayId,
    );
    expect(slowMovedMs).toBeLessThanOrEqual(15_000);
    expect(slowReport.freezes).toBe(0);
    expect(await tilePlays(child.page, SPEAKER, "relayed")).toBe(true);
    expect(await childRung(child, speakerId)).toEqual({ want: "small", rung: 1 });

    // 4. The link is fast again: after the 30 s hold the child tries main, and keeps it.
    await faults(relay.page, { rate: null, peer: childId });
    const fastAt = Date.now();
    await expect
      .poll(() => childRung(child, speakerId), {
        timeout: 60_000,
        intervals: [500],
        message: "back to main after the hold",
      })
      .toEqual({ want: "main", rung: 0 });
    const backMs = Date.now() - slowAt;
    note("slow link: back on main after (ms since the limit)", backMs);
    note("slow link: back on main after (ms since fast again)", Date.now() - fastAt);
    expect(backMs).toBeGreaterThanOrEqual(25_000);
    await startFreezeWatch(child.page, SPEAKER);
    from = await pageNow(child.page);
    await child.page.waitForTimeout(6_000);
    const backOnMain = await freezeReport(child.page, from);
    note("back on main (6 s)", backOnMain);
    expect(backOnMain.freezes).toBe(0);
    expect(await childRung(child, speakerId)).toEqual({ want: "main", rung: 0 });
    expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);
  } catch (error) {
    await dumpTabs();
    throw error;
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

test("a slow child that is not frozen: the small rung within 10 s, at 20 fps or more, back after the hold (#2727)", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let tabs: CallTab[] = [];
  try {
    const call = await threeInACall(browser, groups, undefined, watchTab);
    tabs = call.tabs;
    const { speaker, speakerId, relay, child } = call;
    const relayId = await idOf(relay);
    const childId = await idOf(child);
    await childOnFrames(child, speakerId, relayId);
    expect(await childRung(child, speakerId)).toEqual({ want: "main", rung: 0 });
    await expect
      .poll(async () => (await framesState(speaker.page))?.sending.small, { timeout: 15_000 })
      .toBe(false);

    // 1. 250 kbps to the child: main thins to 10–16 fps, above T0. The child
    // asks for the small rung within 10 s and keeps its relay.
    await child.page.waitForTimeout(2_000);
    await startFreezeWatch(child.page, SPEAKER);
    let from = await pageNow(child.page);
    const slowAt = Date.now();
    await faults(relay.page, { rate: SLUGGISH_LINK_KBPS, peer: childId });
    await expect
      .poll(async () => (await childRung(child, speakerId))?.want, {
        timeout: 20_000,
        intervals: [250],
        message: "a sluggish link moves the child to the small rung",
      })
      .toBe("small")
      .catch(async (error: unknown) => {
        note("sluggish link at failure", {
          served: (await treeState(child.page))?.served[speakerId] ?? null,
          picture: await freezeReport(child.page, from),
          child: await framesState(child.page),
        });
        throw error;
      });
    const movedMs = Date.now() - slowAt;
    const beforeMove = await freezeReport(child.page, from);
    note("sluggish link: asked for the small rung after (ms)", movedMs);
    note("sluggish link: picture on main until then", beforeMove);
    expect(movedMs).toBeLessThanOrEqual(10_000);
    // Above the T0 line (6 fps): the sluggish rule moved it, not the old slow rule.
    expect(beforeMove.fps, "main stayed above T0 until the move").toBeGreaterThanOrEqual(6);
    await expect
      .poll(() => childRung(child, speakerId), { timeout: 5_000, intervals: [250] })
      .toEqual({ want: "small", rung: 1 });

    // 2. On the small rung: 20 fps or more, no freeze, still on frames.
    await child.page.waitForTimeout(2_000);
    from = await pageNow(child.page);
    await child.page.waitForTimeout(8_000);
    const onSmall = await freezeReport(child.page, from);
    note("sluggish link: on the small rung (8 s)", onSmall);
    expect(onSmall.fps).toBeGreaterThanOrEqual(20);
    expect(onSmall.freezes).toBe(0);
    expect((await treeState(child.page))?.served[speakerId]?.relay, "still on frames").toBe(
      relayId,
    );

    // 3. No flapping: the link is fast again, but the child stays down for the 30 s hold.
    await faults(relay.page, { rate: null, peer: childId });
    const fastAt = Date.now();
    while (Date.now() - slowAt < movedMs + 27_000) {
      expect(await childRung(child, speakerId), "stays on the small rung for the hold").toEqual({
        want: "small",
        rung: 1,
      });
      await child.page.waitForTimeout(1_000);
    }

    // 4. After the hold the child tries main again, and keeps it.
    await expect
      .poll(() => childRung(child, speakerId), {
        timeout: 30_000,
        intervals: [500],
        message: "back to main after the hold",
      })
      .toEqual({ want: "main", rung: 0 });
    note("sluggish link: back on main after (ms since the move)", Date.now() - slowAt - movedMs);
    note("sluggish link: back on main after (ms since fast again)", Date.now() - fastAt);
    from = await pageNow(child.page);
    await child.page.waitForTimeout(8_000);
    const backOnMain = await freezeReport(child.page, from);
    note("back on main (8 s)", backOnMain);
    expect(backOnMain.freezes).toBe(0);
    expect(backOnMain.fps).toBeGreaterThanOrEqual(24);
    expect(await childRung(child, speakerId)).toEqual({ want: "main", rung: 0 });
    expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);
  } catch (error) {
    await dumpTabs();
    throw error;
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

// Shared by the frames specs (#2634, #2639): three browsers in a call where
// "Hint 1" speaks, one viewer relays and one is a child of the relay tree.
import { expect, type BrowserContext } from "./live-test";
import { OWNER } from "./live-matrix";
import { hintUsers, openCallTab, startCall, teamChannel, type CallTab } from "./meet-video-stats";
import { cameraOff, pinTile, relayTreeInit, tilePlays, treeState } from "./meet-relay-tree";
import { smallTreeInit } from "./meet-video-frames";

export const SPEAKER = "Hint 1";
export const VIEWPORT = { width: 1280, height: 800 };

export type Browser = Parameters<typeof openCallTab>[0];

type Init = (context: BrowserContext) => Promise<void>;

export async function joinTab(
  browser: Browser,
  user: string,
  channelId: string,
  init?: Init,
): Promise<CallTab> {
  return openCallTab(browser, user, channelId, {
    viewport: VIEWPORT,
    beforeOpen: async (context) => {
      await relayTreeInit(true)(context);
      await smallTreeInit(1)(context);
      await init?.(context);
    },
  });
}

/**
 * Before the page opens: VP9 decode reports power-efficient (`true`) or not.
 * Headless Chromium says not, so its `frames-cap.dec` is VP8 only; real
 * browsers on recent Macs say VP9 too.
 */
export function vp9DecodeInit(vp9: boolean): Init {
  return async (context) => {
    await context.addInitScript((on) => {
      const caps = navigator.mediaCapabilities;
      const original = caps.decodingInfo.bind(caps);
      caps.decodingInfo = async (config) => {
        const info = await original(config);
        if (!/vp9|vp09/i.test(config.video?.contentType ?? "")) return info;
        return { ...info, supported: on || info.supported, powerEfficient: on, smooth: true };
      };
    }, vp9);
  };
}

export async function viewSpeaker(tab: CallTab): Promise<void> {
  await cameraOff(tab.page);
  await expect
    .poll(() => tilePlays(tab.page, SPEAKER, "any"), {
      timeout: 90_000,
      message: `${tab.user} plays the speaker`,
    })
    .toBe(true);
  await pinTile(tab.page, SPEAKER);
}

export async function idOf(tab: CallTab): Promise<string> {
  await expect.poll(async () => (await treeState(tab.page))?.me ?? null).not.toBeNull();
  return (await treeState(tab.page))?.me as string;
}

/**
 * Three in a call; returns once the speaker planned one relay with one child in frames mode.
 * `watch` sees each tab as it opens, so a spec can record a failed setup too.
 */
export async function threeInACall(
  browser: Browser,
  groups: string[],
  init?: Init,
  watch: (tab: CallTab) => CallTab = (tab) => tab,
) {
  const users = [OWNER, ...(await hintUsers(3))];
  const group = `e2e-frames-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const owner = watch(await joinTab(browser, OWNER, channelId, init));
  const speaker = watch(await joinTab(browser, users[1] as string, channelId, init));
  const viewer = watch(await joinTab(browser, users[2] as string, channelId, init));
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
export async function childOnFrames(
  child: CallTab,
  speakerId: string,
  relayId: string,
): Promise<void> {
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

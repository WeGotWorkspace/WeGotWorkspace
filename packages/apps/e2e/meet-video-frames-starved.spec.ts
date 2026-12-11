import { expect, test, type BrowserContext } from "./helpers/live-test";
import { deleteTeam, tilePlays, treeState } from "./helpers/meet-relay-tree";
import {
  childOnFrames,
  idOf,
  SPEAKER,
  threeInACall,
  type Browser,
} from "./helpers/meet-frames-call";
import { framesState } from "./helpers/meet-video-frames";
import { collectRtcEvents } from "./helpers/rtc-relay";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";
import type { CallTab } from "./helpers/meet-video-stats";

/**
 * A frames sender that gets no camera frames (#2822): its track stays live,
 * but the encoder puts nothing out. After the starvation threshold (4 s) the
 * sender leaves frames for this call and logs why; the child plays the
 * speaker's direct video again within the stall rule.
 */

test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=30"],
  },
});

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

/** Before the page opens: the rtc debug log, and a capture processor that drops frames while `__wgwStallCamera` is set. */
async function stallInit(context: BrowserContext): Promise<void> {
  await setRtcTestOverrides(context, { debug: true, forceRelay: false });
  await context.addInitScript(() => {
    const w = window as unknown as {
      MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
        readable: ReadableStream<VideoFrame>;
      };
      __wgwStallCamera?: boolean;
    };
    const Real = w.MediaStreamTrackProcessor;
    if (!Real) return;
    w.MediaStreamTrackProcessor = class {
      readable: ReadableStream<VideoFrame>;
      constructor(init: { track: MediaStreamTrack }) {
        const reader = new Real(init).readable.getReader();
        this.readable = new ReadableStream<VideoFrame>({
          async pull(controller) {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
                return;
              }
              if (w.__wgwStallCamera) {
                value.close();
                continue;
              }
              controller.enqueue(value);
              return;
            }
          },
          cancel: () => reader.cancel(),
        });
      }
    };
  });
}

test("a frames sender whose camera stops delivering falls back to direct video and logs why (#2822)", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const collectors = new Map<CallTab, ReturnType<typeof collectRtcEvents>>();
  const call = await threeInACall(browser as Browser, groups, stallInit, (tab) => {
    collectors.set(tab, collectRtcEvents(tab.page));
    return tab;
  });
  const { speaker, speakerId, relay, child } = call;
  try {
    await childOnFrames(child, speakerId, await idOf(relay));

    // The track stays live; only the capture stops delivering frames.
    await speaker.page.evaluate(() => {
      (window as unknown as { __wgwStallCamera?: boolean }).__wgwStallCamera = true;
    });
    const track = await speaker.page.evaluate(() => {
      const video = [...document.querySelectorAll("video")].find((v) => v.srcObject);
      return (video?.srcObject as MediaStream | null)?.getVideoTracks()[0]?.readyState ?? null;
    });
    expect(track).toBe("live");

    // Threshold (4 s) plus the stall rule and a tick of slack.
    await expect
      .poll(() => tilePlays(child.page, SPEAKER, "direct"), {
        timeout: 20_000,
        intervals: [200],
        message: "the child plays the speaker's direct video again",
      })
      .toBe(true);
    expect((await framesState(child.page))?.receiving[speakerId]).toBeUndefined();
    expect((await treeState(child.page))?.served[speakerId]?.swapped ?? false).toBe(false);

    const logged = await collectors.get(speaker)!.waitFor("frames-send-starved", undefined, 5_000);
    expect(logged.details?.reason).toEqual(expect.stringContaining("no encoder output"));
  } finally {
    for (const tab of call.tabs) await tab.page.context().close();
  }
});

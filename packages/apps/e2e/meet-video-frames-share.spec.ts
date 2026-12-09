import { expect, test } from "./helpers/live-test";
import { deleteTeam, tilePlays, treeState } from "./helpers/meet-relay-tree";
import {
  childOnFrames,
  idOf,
  SPEAKER,
  threeInACall,
  vp9DecodeInit,
} from "./helpers/meet-frames-call";
import {
  fakeScreen,
  mainThread,
  readableText,
  screenMode,
  shareReport,
  startShareProbe,
} from "./helpers/meet-share-probe";
import { framesState, pageNow } from "./helpers/meet-video-frames";
import type { Page } from "@playwright/test";

/**
 * A screen share as encoded frames through the relay tree (#2639). Three
 * browsers, as in the frames spec: "Hint 1" speaks with the camera on, one
 * viewer relays, one is a child. The speaker then shares a fake screen (a
 * canvas with lines of 16 px text and a bar that carries the time it was
 * drawn), so each viewer can say how late every frame it shows is.
 *
 * - The share takes over the camera's tree: same relay, same child, now on
 *   share frames (rung 2, VP9 or VP8 at 8 fps).
 * - A scrolling screen: frame rate, delay from the presenter's canvas to the
 *   screen, freezes, on the relay (direct video) and on the child (frames).
 * - A still screen: the capture stops, the encoder repeats the last frame
 *   once a second, and the child stays on frames past the 3 s share stall.
 * - The text reads back (tesseract) on both viewers.
 * - Stop sharing: the child is back on the camera's frames.
 *
 * Numbers go to the test's annotations; the asserts are loose enough for a
 * busy machine.
 */

test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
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

type Sending = {
  kind?: "camera" | "share";
  encoding: boolean;
  encodeP90Ms?: number | null;
  receivers?: Record<string, number[] | null>;
  choice: { carrier: string; codec?: number; width?: number; height?: number } | null;
};

async function sending(page: Page): Promise<Sending | null> {
  return ((await framesState(page))?.sending as Sending | undefined) ?? null;
}

for (const codec of ["vp8", "vp9"] as const) {
  test(`a shared screen goes speaker → relay → child as ${codec} frames, reads back, and a still screen stays on frames`, async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const call = await threeInACall(browser, groups, vp9DecodeInit(codec === "vp9"));
    const { tabs, speaker, speakerId, relay, child } = call;
    try {
      const relayId = await idOf(relay);

      // 1. The camera on frames first: the child plays the relay's frames.
      await childOnFrames(child, speakerId, relayId);
      expect((await sending(speaker.page))?.kind).toBe("camera");

      // 2. Share: the same relay and child carry the screen.
      await fakeScreen(speaker.page);
      await speaker.page.getByRole("button", { name: "Share screen" }).click();
      await expect(speaker.page.getByRole("button", { name: "Stop sharing" })).toBeVisible();
      await expect
        .poll(async () => (await sending(speaker.page))?.kind, {
          timeout: 15_000,
          message: "the speaker sends share frames",
        })
        .toBe("share");
      const sharedAt = Date.now();
      await childOnFrames(child, speakerId, relayId);
      note("child on share frames after (ms)", Date.now() - sharedAt);
      const plan = await treeState(speaker.page);
      expect(plan?.frames?.planFrames).toBe(true);
      expect(plan?.relays).toEqual({ [relayId]: [await idOf(child)] });

      // 3. A scrolling screen for 15 s.
      const viewers = [relay, child];
      const cpu = await Promise.all([speaker, relay, child].map((tab) => mainThread(tab.page)));
      for (const viewer of viewers) await startShareProbe(viewer.page, SPEAKER);
      await speaker.page.waitForTimeout(2_000);
      const movingFrom = await Promise.all(viewers.map((viewer) => pageNow(viewer.page)));
      await Promise.all(cpu.map((meter) => meter.rate()));
      await speaker.page.waitForTimeout(15_000);
      const moving = await Promise.all(
        viewers.map((viewer, index) => shareReport(viewer.page, movingFrom[index] as number)),
      );
      const [speakerMs, relayMs, childMs] = await Promise.all(cpu.map((meter) => meter.rate()));
      const sent = await sending(speaker.page);
      note("moving screen, relay (direct video), 15 s", moving[0]);
      note("moving screen, child (frames), 15 s", moving[1]);
      note("share encoder", {
        choice: sent?.choice,
        encodeP90Ms: sent?.encodeP90Ms,
        receivers: sent?.receivers,
      });
      note("main thread ms/s", { speaker: speakerMs, relay: relayMs, child: childMs });
      note("child receiving", (await framesState(child.page))?.receiving[speakerId]);
      expect(sent?.kind).toBe("share");
      expect(sent?.choice?.carrier).toBe("frames");
      expect(sent?.choice?.codec, "the share's codec").toBe(codec === "vp9" ? 1 : 0);
      expect(sent?.encodeP90Ms ?? 0, "share encode p90 under 40% of 125 ms").toBeLessThan(50);
      const [, childMoving] = moving;
      // The share's 8 fps; the encoder drops the rest of the 30 fps capture.
      expect(childMoving?.fps).toBeGreaterThanOrEqual(5);
      expect(childMoving?.fps).toBeLessThanOrEqual(10);
      expect(childMoving?.freezes).toBe(0);
      expect(childMoving?.delaySamples).toBeGreaterThan(20);
      expect(childMoving?.delayP50Ms ?? Infinity).toBeLessThan(400);
      expect((await treeState(child.page))?.served[speakerId]?.relay).toBe(relayId);

      // 4. A still screen for 8 s: no capture frames, the encoder repeats the last one.
      await screenMode(speaker.page, "still");
      await speaker.page.waitForTimeout(1_000);
      const stillFrom = await Promise.all(viewers.map((viewer) => pageNow(viewer.page)));
      await speaker.page.waitForTimeout(8_000);
      const still = await Promise.all(
        viewers.map((viewer, index) => shareReport(viewer.page, stillFrom[index] as number)),
      );
      note("still screen, relay (direct video), 8 s", still[0]);
      note("still screen, child (frames), 8 s", still[1]);
      expect(
        (await treeState(child.page))?.served[speakerId]?.relay,
        "the child stays on frames past the 3 s stall",
      ).toBe(relayId);
      expect(still[1]?.longestMs ?? Infinity).toBeLessThan(3_000);

      // 5. The text reads back on both viewers.
      for (const [index, viewer] of viewers.entries()) {
        const read = await readableText(
          viewer.page,
          speaker.page,
          SPEAKER,
          test.info().outputPath(`share-${index === 0 ? "relay" : "child"}.png`),
        );
        note(`readable, ${index === 0 ? "relay (direct video)" : "child (frames)"}`, read);
        await test.info().attach(`share-${index === 0 ? "relay" : "child"}.png`, {
          path: read.file,
          contentType: "image/png",
        });
        if (read.recallPct !== null) expect(read.recallPct).toBeGreaterThanOrEqual(80);
      }

      // 6. Stop sharing: the camera comes back on the same tree.
      await screenMode(speaker.page, "move");
      await speaker.page.getByRole("button", { name: "Stop sharing" }).click();
      await expect
        .poll(async () => (await sending(speaker.page))?.kind, { timeout: 15_000 })
        .toBe("camera");
      await childOnFrames(child, speakerId, relayId);
      await expect
        .poll(() => tilePlays(child.page, SPEAKER, "relayed"), { timeout: 15_000 })
        .toBe(true);
    } finally {
      for (const tab of tabs) await tab.context.close().catch(() => {});
    }
  });
}

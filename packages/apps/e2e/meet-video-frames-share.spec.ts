import { loadavg } from "node:os";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  resetApiBudgetAfterSetup,
} from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  cameraOff,
  closeCallChat,
  deleteTeam,
  pinTile,
  relayTreeInit,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  childOnFrames,
  idOf,
  SPEAKER,
  threeInACall,
  VIEWPORT,
  vp9DecodeInit,
} from "./helpers/meet-frames-call";
import {
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  fakeScreen,
  mainThread,
  readableText,
  screenMode,
  shareReport,
  startShareProbe,
} from "./helpers/meet-share-probe";
import { framesState, pageNow } from "./helpers/meet-video-frames";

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
 *
 * With `WGW_MEET_MEASURE=1`: ten people, one browser each, for the PR's
 * numbers (`direct` is today's share path, frames off).
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const FAKE_MEDIA = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=30"];

test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: { args: FAKE_MEDIA },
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
    test.skip(MEASURE, "measuring: only the ten-person calls run");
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

/** Before the page opens: the join result says `videoFrames: false` (today's share path). */
function framesOffInit() {
  return async (context: BrowserContext): Promise<void> => {
    await context.route(/\/participants(\?|$)/, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      const body = (await response.json().catch(() => null)) as {
        rtc?: { limits?: Record<string, unknown> };
      } | null;
      if (!body?.rtc?.limits) return route.fulfill({ response });
      body.rtc.limits.videoFrames = false;
      await route.fulfill({ response, json: body });
    });
  };
}

/** CPU time of every process of this browser (renderer, GPU, the codec worker), ms. */
async function browserCpuMs(browser: Browser): Promise<number> {
  const session = await browser.newBrowserCDPSession();
  try {
    const info = (await session.send("SystemInfo.getProcessInfo")) as {
      processInfo: Array<{ cpuTime: number }>;
    };
    return info.processInfo.reduce((sum, entry) => sum + entry.cpuTime * 1000, 0);
  } finally {
    await session.detach().catch(() => {});
  }
}

const median = (values: number[]): number | null => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return sorted.length ? (sorted[sorted.length >> 1] as number) : null;
};

for (const carrier of ["vp8", "vp9", "direct"] as const) {
  test(`measure: ten in a call, a shared screen over ${carrier}`, async ({ browser }) => {
    test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
    test.setTimeout(900_000);
    const users = [OWNER, ...(await hintUsers(9))];
    const group = `e2e-share10-${Date.now().toString(36)}`;
    groups.push(group);
    const channelId = await teamChannel(group, users);
    resetApiBudgetAfterSetup();
    const browsers: Browser[] = [];
    const tabs: CallTab[] = [];
    try {
      for (const user of users) {
        const own = await browser.browserType().launch({ args: FAKE_MEDIA });
        browsers.push(own);
        tabs.push(
          await openCallTab(own, user, channelId, {
            viewport: VIEWPORT,
            beforeOpen: async (context) => {
              await relayTreeInit(true)(context);
              await vp9DecodeInit(carrier === "vp9")(context);
              if (carrier === "direct") await framesOffInit()(context);
            },
          }),
        );
      }
      const speaker = tabs[1] as CallTab;
      const viewers = tabs.filter((tab) => tab !== speaker);
      await startCall(tabs);
      // Ten tiles: close the chat and pin the speaker first, so its tile is in view.
      for (const tab of tabs) await closeCallChat(tab.page);
      for (const tab of viewers) {
        await cameraOff(tab.page);
        await tab.page
          .getByRole("button", { name: `Pin ${SPEAKER}` })
          .first()
          .waitFor({ state: "attached", timeout: 90_000 })
          .catch(async (error: unknown) => {
            note(`${tab.user}: tiles at failure`, await tileNames(tab.page));
            await test.info().attach(`${tab.user}.png`, {
              body: await tab.page.screenshot(),
              contentType: "image/png",
            });
            throw error;
          });
        await pinTile(tab.page, SPEAKER);
      }
      for (const tab of viewers) {
        await expect
          .poll(() => tilePlays(tab.page, SPEAKER, "any"), {
            timeout: 90_000,
            message: `${tab.user} plays the speaker`,
          })
          .toBe(true);
      }
      await cameraOffSpeaker(speaker);
      const ids = new Map<string, CallTab>();
      for (const tab of tabs) ids.set(await idOf(tab), tab);
      const speakerId = await idOf(speaker);

      await fakeScreen(speaker.page);
      await speaker.page.getByRole("button", { name: "Share screen" }).click();
      await expect(speaker.page.getByRole("button", { name: "Stop sharing" })).toBeVisible();
      if (carrier === "direct") {
        await speaker.page.waitForTimeout(20_000);
      } else {
        // Wait for the share tree: at least two children on its frames.
        await expect
          .poll(
            async () => {
              let swapped = 0;
              for (const tab of viewers) {
                if ((await treeState(tab.page))?.served[speakerId]?.swapped) swapped += 1;
              }
              return swapped;
            },
            { timeout: 180_000, intervals: [1_000], message: "children on share frames" },
          )
          .toBeGreaterThanOrEqual(2)
          .catch(() => note(`${carrier}: no share tree within 180 s`, true));
        await speaker.page.waitForTimeout(5_000);
      }
      const plan = (await treeState(speaker.page))?.relays ?? {};
      const roleOf = async (tab: CallTab): Promise<"relay" | "child" | "direct"> => {
        const id = [...ids].find(([, value]) => value === tab)?.[0] as string;
        if (id in plan) return "relay";
        return (await treeState(tab.page))?.served[speakerId]?.swapped ? "child" : "direct";
      };
      const roles = await Promise.all(viewers.map(roleOf));

      for (const tab of viewers) await startShareProbe(tab.page, SPEAKER);
      await speaker.page.waitForTimeout(2_000);
      const from = await Promise.all(viewers.map((tab) => pageNow(tab.page)));
      const cpuFrom = await Promise.all(browsers.map(browserCpuMs));
      const at = Date.now();
      await speaker.page.waitForTimeout(20_000);
      const cpuTo = await Promise.all(browsers.map(browserCpuMs));
      const seconds = (Date.now() - at) / 1000;
      const reports = await Promise.all(
        viewers.map((tab, index) => shareReport(tab.page, from[index] as number)),
      );
      const cpu = browsers.map((_, index) =>
        Math.round(((cpuTo[index] as number) - (cpuFrom[index] as number)) / seconds),
      );
      const byRole = (role: string) => {
        const picked = reports.filter((_, index) => roles[index] === role);
        const picks = viewers
          .map((tab, index) => [tab, index] as const)
          .filter(([, index]) => roles[index] === role)
          .map(([tab]) => cpu[tabs.indexOf(tab)] as number);
        return {
          count: picked.length,
          fpsMedian: median(picked.map((report) => report.fps)),
          delayP50Median: median(picked.map((report) => report.delayP50Ms ?? NaN)),
          delayP90Max: Math.max(0, ...picked.map((report) => report.delayP90Ms ?? 0)),
          freezes: picked.reduce((sum, report) => sum + report.freezes, 0),
          longestMs: Math.max(0, ...picked.map((report) => report.longestMs)),
          cpuMsPerSMedian: median(picks),
        };
      };
      const sent = await sending(speaker.page);
      note(`${carrier}: machine load (1 min)`, loadavg()[0]);
      note(`${carrier}: plan`, plan);
      note(`${carrier}: share encoder`, { choice: sent?.choice, encodeP90Ms: sent?.encodeP90Ms });
      note(`${carrier}: presenter CPU ms/s`, cpu[1]);
      for (const role of ["relay", "child", "direct"]) {
        note(`${carrier}: ${role} viewers (20 s scrolling)`, byRole(role));
      }
      note(
        `${carrier}: per viewer`,
        reports.map((report, index) => ({ role: roles[index], ...report })),
      );

      await screenMode(speaker.page, "still");
      await speaker.page.waitForTimeout(3_000);
      const reader =
        viewers[roles.indexOf(carrier === "direct" ? "direct" : "child")] ?? viewers[0];
      const read = await readableText(
        (reader as CallTab).page,
        speaker.page,
        SPEAKER,
        test.info().outputPath(`share10-${carrier}.png`),
      );
      note(`${carrier}: readable`, read);
      // A measurement: record where the share ended up rather than fail the other calls.
      note(`${carrier}: children at the end`, roles.filter((role) => role === "child").length);
    } finally {
      for (const tab of tabs) await tab.context.close().catch(() => {});
      for (const own of browsers) await own.close().catch(() => {});
    }
  });
}

/** The speaker shares with the camera off, as most presenters in a big call. */
async function cameraOffSpeaker(speaker: CallTab): Promise<void> {
  const off = speaker.page.getByRole("button", { name: "Disable video" });
  if (await off.count()) await off.click();
}

/** The names on the call's tiles, for a failure report. */
async function tileNames(page: Page): Promise<string[]> {
  return page
    .locator(".meet-peer-tile__name")
    .allTextContents()
    .catch(() => []);
}

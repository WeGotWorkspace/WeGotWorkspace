import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./helpers/live-test";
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
  relayTreeInit,
  setRelaySwitch,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";
import { allowHiding, setHidden } from "./helpers/hidden-tab";
import { framesState, freezeReport, pageNow, startFreezeWatch } from "./helpers/meet-video-frames";

/**
 * A phone speaker on a weak uplink (#2839, #2936), on one Mac: 10 people, the
 * phone (mobile user agent, coarse pointer: a weak device that never relays)
 * is the only camera, speaks, and the other nine pin it. The phone's uplink
 * budget is fixed at a phone's measured value (`wgw.dev.meetRelayBudgetBps`,
 * default 1.7 Mbps, the Galaxy A23 on home Wi-Fi).
 *
 * Before: no relay fits that budget, so the phone sends its high rung directly
 * to all nine (the iPhone 13 sent 2.6 times its budget). Now: it gets at least
 * one relay, its plan stays within the budget, and the video the phone's tab
 * really sends (direct RTP plus the data channels that carry frames) stays
 * within it too. Audio to every peer comes on top and is reported, as is the
 * transport total.
 *
 *   WGW_MEET_SEND_BUDGET=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-speaker-send-budget.spec.ts
 *
 * Serve a production build that keeps the dev hooks (`define:
 * { "import.meta.env.DEV": "true" }`): ten tabs on the dev server are too slow.
 * `WGW_MEET_SEND_BUDGET_BPS` sets the budget, `WGW_MEET_SEND_BUDGET_SETTLE_S`
 * (default 25) and `WGW_MEET_SEND_BUDGET_WINDOW_S` (default 30) the wait after
 * the pins and the measured window, `WGW_MEET_SEND_BUDGET_OUT` the JSON result.
 *
 * A weak phone's tree comes and goes (#2959): `WGW_MEET_SEND_BUDGET_TREE_ENDS`
 * (default 0) times, six viewers hide their tab, so too few see the phone for
 * a tree, and show it again, before the settle wait.
 * `WGW_MEET_SEND_BUDGET_COST_MS_PER_MPX` adds that many ms per megapixel to
 * each frame the phone's camera encoder measures (`wgw.dev.meetFramesCostMsPerMpx`),
 * so the Mac's fast encoder costs what a weak phone's does.
 *
 * `WGW_MEET_SEND_BUDGET_LINK_CAP_BPS` caps each link's own estimate
 * (`wgw.dev.meetLinkEstimateCapBps`), as a phone's links estimate about one
 * link's worth of its uplink; use it with no fixed budget.
 *
 * `WGW_MEET_SEND_BUDGET_BPS=0` fixes no budget (#2961): the phone plans on
 * its links' own estimates, as on a real phone. Then no viewer may be off, and
 * the plan plus audio must fit the budget the phone itself measured.
 */

const RUN = process.env.WGW_MEET_SEND_BUDGET === "1";
const BUDGET_BPS = Number(process.env.WGW_MEET_SEND_BUDGET_BPS ?? 1_700_000);
const SETTLE_MS = Number(process.env.WGW_MEET_SEND_BUDGET_SETTLE_S ?? 25) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_SEND_BUDGET_WINDOW_S ?? 30) * 1000;
/** How long the phone's plan must keep a viewer off before the spec stops waiting for it. */
const OFF_HOLD_MS = 15_000;
const OUT =
  process.env.WGW_MEET_SEND_BUDGET_OUT ??
  path.join("test-results", "meet-speaker-send-budget.json");
const TREE_ENDS = Number(process.env.WGW_MEET_SEND_BUDGET_TREE_ENDS ?? 0);
const COST_MS_PER_MPX = Number(process.env.WGW_MEET_SEND_BUDGET_COST_MS_PER_MPX ?? 0);
const LINK_CAP_BPS = Number(process.env.WGW_MEET_SEND_BUDGET_LINK_CAP_BPS ?? 0);
/** No viewer may stay off longer than this, from the call's start on (#2961). */
const OFF_DIP_MAX_MS = 3000;
/** How long the hidden viewers stay hidden, and then shown, per tree end. */
const TREE_GONE_MS = 6000;
const TREE_BACK_MS = 15_000;
const PHONE = "Hint 1";
const VIEWPORT = { width: 1280, height: 800 };
const SAMPLE_MS = 5000;

test.skip(!RUN, "manual e2e: set WGW_MEET_SEND_BUDGET=1");
test.describe.configure({ mode: "serial" });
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

function note(type: string, value: unknown): void {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
}

/** Before the page opens: every remote tile on one page. */
async function allTilesInit(context: CallTab["context"]): Promise<void> {
  await context.addInitScript(() => localStorage.setItem("wgw.dev.meetVisibleTiles", "9"));
}

/** Before the page opens: a phone (user agent, coarse pointer) with a fixed uplink budget. */
async function phoneInit(
  context: CallTab["context"],
  budgetBps: number,
  costMsPerMpx: number,
  linkCapBps: number,
): Promise<void> {
  await context.addInitScript(
    ([budget, cost, linkCap]) => {
      if (budget > 0) localStorage.setItem("wgw.dev.meetRelayBudgetBps", String(budget));
      if (linkCap > 0) localStorage.setItem("wgw.dev.meetLinkEstimateCapBps", String(linkCap));
      if (cost > 0) localStorage.setItem("wgw.dev.meetFramesCostMsPerMpx", String(cost));
      const agent =
        "Mozilla/5.0 (Linux; Android 14; SM-A236B) AppleWebKit/537.36 (KHTML, like Gecko) " +
        "Chrome/131.0.0.0 Mobile Safari/537.36";
      Object.defineProperty(Navigator.prototype, "userAgent", { get: () => agent });
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => {
        const list = original(query);
        const fine = /\(\s*pointer\s*:\s*fine\s*\)/.test(query);
        const coarse = /\(\s*pointer\s*:\s*coarse\s*\)/.test(query);
        if (!fine && !coarse) return list;
        return new Proxy(list, {
          get: (target, key) => (key === "matches" ? coarse : Reflect.get(target, key, target)),
        });
      };
    },
    [budgetBps, costMsPerMpx, linkCapBps] as const,
  );
}

async function micOff(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Disable audio" }).click();
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

/**
 * Bytes this tab sent over every open peer connection: the transport total,
 * video RTP, audio RTP and data channels (the frames path), and when.
 */
type Sent = { at: number; bytes: number; video: number; audio: number; data: number };
async function bytesSent(page: Page): Promise<Sent> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const sent = { at: performance.now(), bytes: 0, video: 0, audio: 0, data: 0 };
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        const bytes = Number(r.bytesSent ?? 0);
        if (r.type === "transport") sent.bytes += bytes;
        if (r.type === "outbound-rtp" && r.kind === "video") sent.video += bytes;
        if (r.type === "outbound-rtp" && r.kind === "audio") sent.audio += bytes;
        if (r.type === "data-channel") sent.data += bytes;
      });
    }
    return sent;
  });
}

/** The phone's camera codec choice (#2630): a frames step, or null on RTP. */
async function framesChoice(page: Page): Promise<string | null> {
  const choice = (await framesState(page))?.sending?.choice;
  return choice === undefined || choice === null ? null : JSON.stringify(choice);
}

function bps(from: Sent, to: Sent, key: Exclude<keyof Sent, "at">): number {
  return Math.round(((to[key] - from[key]) * 8 * 1000) / (to.at - from.at));
}

type PlanSummary = {
  budgetBps: number | null;
  relays: number;
  relayRungBps: number | null;
  capped: Record<string, string>;
  plannedSendBps: number;
  audioReserveBps: number;
};

test("a pinned phone on a weak uplink gets a relay and stays within its budget (#2936)", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await setRelaySwitch(true);
  const users = [OWNER, ...(await hintUsers(9))];
  const group = `e2e-send-budget-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  /** Console lines about leaving or a failed join, per tab, to tell why a tab dropped out. */
  const leaves: string[] = [];
  /** Every console line per tab, for the dump when a viewer does not play the phone. */
  const consoles: Record<string, string[]> = {};
  try {
    for (const [index, user] of users.entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(true)(context);
            await allTilesInit(context);
            if (index === 1) await phoneInit(context, BUDGET_BPS, COST_MS_PER_MPX, LINK_CAP_BPS);
            else if (TREE_ENDS > 0) await allowHiding(context);
          },
        }),
      );
      const tab = tabs.at(-1) as CallTab;
      tab.page.on("console", (message) => {
        const text = message.text();
        if (text.includes("404 (Not Found)")) return;
        const line = `${Date.now() % 1_000_000} ${tab.user} ${message.type()}: ${text.slice(0, 300)}`;
        (consoles[tab.user] ??= []).push(line);
        if (
          message.type() === "error" ||
          /leav|left|kick|room.?full|join fail|hangup/i.test(text)
        ) {
          leaves.push(line);
        }
      });
      tab.page.on("pageerror", (error) => {
        leaves.push(
          `${Date.now() % 1_000_000} ${tab.user} pageerror: ${error.message.slice(0, 300)}`,
        );
      });
      tab.page.on("crash", () => leaves.push(`${Date.now() % 1_000_000} ${tab.user} crash`));
    }
    const phone = tabs[1] as CallTab;
    const viewers = tabs.filter((tab) => tab !== phone);
    await startCall(tabs);
    // Every stretch the phone's plan keeps a viewer off, from the start (#2961).
    const offDips: Array<{ id: string; ms: number }> = [];
    const offFrom = new Map<string, number>();
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const plan = (await treeState(phone.page).catch(() => null))?.planInput as
          PlanSummary | undefined;
        const now = Date.now();
        const off = new Set(
          Object.entries(plan?.capped ?? {})
            .filter(([, tier]) => tier === "off")
            .map(([id]) => id),
        );
        for (const id of off) if (!offFrom.has(id)) offFrom.set(id, now);
        for (const [id, since] of [...offFrom]) {
          if (off.has(id)) continue;
          offDips.push({ id, ms: now - since });
          offFrom.delete(id);
        }
        // The page closed (the test failed and cleans up): stop sampling.
        if (phone.page.isClosed()) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    })();
    for (const viewer of viewers) {
      await micOff(viewer.page);
      await cameraOff(viewer.page);
    }
    // A tab that dropped out of the call joins again; the result says who had to.
    const rejoined: string[] = [];
    for (const tab of tabs) {
      const inCall = await tab.page.getByRole("button", { name: "Leave" }).count();
      if (inCall > 0) continue;
      rejoined.push(tab.user);
      await clickCallButton(tab, "Join");
      if (tab !== phone) {
        // A tab that joins again may keep its earlier mic and camera choice.
        await tab.page.waitForTimeout(2000);
        if (await tab.page.getByRole("button", { name: "Disable audio" }).count()) {
          await micOff(tab.page);
        }
        if (await tab.page.getByRole("button", { name: "Disable video" }).count()) {
          await cameraOff(tab.page);
        }
      }
    }
    note("rejoined before the pins", rejoined);
    // A viewer the budget has no room for is capped "off" by the phone's plan
    // (#2839): it shows no video to pin. Every other viewer plays and pins the phone.
    const offViewers: string[] = [];
    const pinned: CallTab[] = [];
    const cappedOff = async (viewer: CallTab): Promise<boolean> => {
      const me = (await treeState(viewer.page))?.me;
      const plan = (await treeState(phone.page))?.planInput as PlanSummary | undefined;
      return !!me && plan?.capped?.[me] === "off";
    };
    for (const viewer of viewers) {
      // Off only counts once it held for a while: the plan settles as the views come in.
      let offSince: number | null = null;
      try {
        await expect
          .poll(
            async () => {
              if (await tilePlays(viewer.page, PHONE, "any")) return "plays";
              if (!(await cappedOff(viewer))) offSince = null;
              else if (offSince === null) offSince = Date.now();
              else if (Date.now() - offSince >= OFF_HOLD_MS) return "off";
              return null;
            },
            { timeout: 90_000, message: `${viewer.user} plays the phone or is capped off` },
          )
          .not.toBeNull();
      } catch (error) {
        const dump = {
          viewer: viewer.user,
          phoneTree: await treeState(phone.page),
          viewerFrames: await framesState(viewer.page),
          viewerTree: await treeState(viewer.page),
          rejoined,
          console: leaves,
          viewerConsole: consoles[viewer.user] ?? [],
          inCall: await Promise.all(
            tabs.map(async (tab) => [
              tab.user,
              await tab.page.getByRole("button", { name: "Leave" }).count(),
            ]),
          ),
        };
        fs.writeFileSync(test.info().outputPath("no-play.json"), JSON.stringify(dump, null, 2));
        await viewer.page.screenshot({ path: test.info().outputPath(`play-${viewer.user}.png`) });
        throw error;
      }
      if (!(await tilePlays(viewer.page, PHONE, "any"))) {
        offViewers.push(viewer.user);
        continue;
      }
      pinned.push(viewer);
      try {
        await pinTile(viewer.page, PHONE);
      } catch (error) {
        await viewer.page.screenshot({ path: test.info().outputPath(`pin-${viewer.user}.png`) });
        throw error;
      }
    }
    // The tree ends and comes back (#2959): six viewers hide, so three see the phone.
    const treeEnds: Array<{ gone: number; back: number; choice: string | null }> = [];
    for (let round = 0; round < TREE_ENDS; round += 1) {
      const hide = viewers.slice(0, 6);
      for (const viewer of hide) await setHidden(viewer.page, true);
      await phone.page.waitForTimeout(TREE_GONE_MS);
      const gone = (await treeState(phone.page))?.planInput as PlanSummary | undefined;
      for (const viewer of hide) await setHidden(viewer.page, false);
      await phone.page.waitForTimeout(TREE_BACK_MS);
      const back = (await treeState(phone.page))?.planInput as PlanSummary | undefined;
      treeEnds.push({
        gone: gone?.relays ?? -1,
        back: back?.relays ?? -1,
        choice: await framesChoice(phone.page),
      });
    }
    note("tree ends", treeEnds);
    await phone.page.waitForTimeout(SETTLE_MS);
    for (const viewer of pinned) await startFreezeWatch(viewer.page, PHONE);
    const from = await Promise.all(pinned.map((viewer) => pageNow(viewer.page)));
    const plans: PlanSummary[] = [];
    const sendBps: number[] = [];
    const videoBps: number[] = [];
    let last = await bytesSent(phone.page);
    const first = last;
    for (let at = 0; at < WINDOW_MS; at += SAMPLE_MS) {
      await phone.page.waitForTimeout(SAMPLE_MS);
      const now = await bytesSent(phone.page);
      sendBps.push(bps(last, now, "bytes"));
      // Video on both paths: direct RTP and the data channels that carry frames to relays.
      videoBps.push(bps(last, now, "video") + bps(last, now, "data"));
      last = now;
      const state = await treeState(phone.page);
      plans.push((state as { planInput?: PlanSummary } | null)?.planInput as PlanSummary);
    }
    sampling = false;
    await sampler;
    for (const [id, since] of offFrom) offDips.push({ id, ms: Date.now() - since });
    const windowS = (last.at - first.at) / 1000;
    const mean = {
      transportBps: bps(first, last, "bytes"),
      videoRtpBps: bps(first, last, "video"),
      dataChannelBps: bps(first, last, "data"),
      audioRtpBps: bps(first, last, "audio"),
    };
    const meanVideoBps = mean.videoRtpBps + mean.dataChannelBps;
    const reports = await Promise.all(
      pinned.map((viewer, index) => freezeReport(viewer.page, from[index])),
    );
    const phoneState = await treeState(phone.page);
    const result = {
      budgetBps: BUDGET_BPS,
      linkCapBps: LINK_CAP_BPS,
      planBudgetBps: plans.map((plan) => plan?.budgetBps ?? null),
      rejoined,
      treeEnds,
      framesChoice: await framesChoice(phone.page),
      offViewers,
      offDips,
      offInWindow: Object.entries(plans.at(-1)?.capped ?? {})
        .filter(([, tier]) => tier === "off")
        .map(([id]) => id),
      consoleLeaves: leaves,
      settleS: SETTLE_MS / 1000,
      windowS: Math.round(windowS),
      relays: plans.map((plan) => plan?.relays ?? 0),
      relayRungBps: plans.map((plan) => plan?.relayRungBps ?? null),
      plannedSendBps: plans.map((plan) => plan?.plannedSendBps ?? null),
      audioReserveBps: plans.map((plan) => plan?.audioReserveBps ?? null),
      capped: plans.at(-1)?.capped ?? {},
      transportBps: sendBps,
      videoBps,
      mean,
      meanVideoBps,
      phonePlan: phoneState?.relays ?? {},
      phoneFrames: (await framesState(phone.page))?.sending ?? null,
      viewerFps: reports.map((report) => Math.round(report.fps * 10) / 10),
      viewerFreezes: reports.map((report) => report.freezes),
    };
    note("result", result);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);

    expect(Math.min(...result.relays), "the phone keeps at least one relay").toBeGreaterThanOrEqual(
      1,
    );
    // Off is the budget's last resort: most viewers still see the phone, and on
    // A23's 1.7 Mbps everyone does.
    expect(pinned.length, "most viewers see the phone").toBeGreaterThan(viewers.length / 2);
    if (BUDGET_BPS >= 1_500_000 || BUDGET_BPS === 0) {
      expect(result.offInWindow, "no viewer off").toEqual([]);
      expect(result.offViewers, "every viewer sees the phone").toEqual([]);
      expect(
        Math.max(0, ...offDips.map((dip) => dip.ms)),
        "no viewer off longer than 3 s, from the call's start",
      ).toBeLessThanOrEqual(OFF_DIP_MAX_MS);
    }
    for (const [index, planned] of result.plannedSendBps.entries()) {
      const audio = result.audioReserveBps[index] ?? 0;
      // Without a fixed budget, the one the phone measured (video budget plus its audio).
      const budget = BUDGET_BPS || (result.planBudgetBps[index] ?? 0) + audio;
      expect(audio, "the phone reserves its audio").toBeGreaterThan(0);
      expect((planned ?? Infinity) + audio, "plan plus audio fit the budget").toBeLessThanOrEqual(
        budget,
      );
    }
    // Media as RTP and data channels count it (packet headers come on top, as on any link).
    if (BUDGET_BPS > 0) {
      expect(
        meanVideoBps + mean.audioRtpBps,
        "the phone's video, direct and frames, plus its audio fit the budget",
      ).toBeLessThanOrEqual(BUDGET_BPS);
    }
  } finally {
    for (const tab of tabs) await clickCallButton(tab, "Leave").catch(() => {});
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

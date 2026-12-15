import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, resetApiBudgetAfterSetup, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { hintUsers, openCallTab, teamChannel, type CallTab } from "./helpers/meet-video-stats";
import { deleteTeam, tileSource } from "./helpers/meet-relay-tree";
import {
  PHONE_SERIAL,
  closePhoneTab,
  connectPhone,
  openPhoneTab,
  phoneCallButton,
} from "./helpers/meet-android-phone";

/**
 * Two person repro for the phone that keeps sending its camera after "Disable
 * video" (#2779). The Mac starts the call with a fake camera; the phone joins
 * and presses "Disable video" as soon as the button is there, while its real
 * camera may still be starting. Then, with the button showing video as off:
 * what does the Mac receive from the phone, and what does the phone send?
 *
 * Test-only, needs a phone over USB (see meet-video-frames-measure.spec.ts):
 * `WGW_PHONE_REPRO=1`, `WGW_REPRO_N` joins (default 8), `WGW_REPRO_DELAY_MS`
 * wait between Join and the click (default 0), `WGW_MEET_MEASURE_OUT` for
 * repro.json, `WGW_REPRO_REENABLE=1` to turn the camera on again after each run and
 * time until the Mac's tile plays (`WGW_REPRO_REENABLE_WAIT_MS`, default 15000).
 */
const RUNS = Number(process.env.WGW_REPRO_N ?? 8);
const DELAY_MS = Number(process.env.WGW_REPRO_DELAY_MS ?? 0);
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? "test-results/phone-camera-off";
const PHONE_BASE = process.env.WGW_MEET_PHONE_BASE ?? "http://localhost:5740";
const PHONE_NAME = "Hint 1";

test.skip(process.env.WGW_PHONE_REPRO !== "1", "needs an Android phone over USB");

type PhoneSide = {
  buttonSaysOff: boolean;
  senders: { readyState: string; enabled: boolean; label: string }[];
  videoKbps: number;
  sentSize: string;
};

/** What the phone sends over 8 s, with the UI state at the start. */
async function phoneSide(page: Page): Promise<PhoneSide> {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const buttonSaysOff = !!document.querySelector('button[aria-label="Enable video"]');
    const senders = pcs
      .flatMap((pc) => pc.getSenders())
      .filter((s) => s.track?.kind === "video")
      .map((s) => ({
        readyState: s.track?.readyState ?? "none",
        enabled: !!s.track?.enabled,
        label: s.track?.label ?? "",
      }));
    const bytes = async () => {
      let sum = 0;
      let size = "";
      for (const pc of pcs) {
        if (pc.connectionState === "closed") continue;
        (await pc.getStats()).forEach((r: RTCStats & Record<string, unknown>) => {
          if (r.type === "outbound-rtp" && r.kind === "video") {
            sum += Number(r.bytesSent ?? 0);
            if (r.frameWidth) size = `${String(r.frameWidth)}x${String(r.frameHeight)}`;
          }
        });
      }
      return { sum, size };
    };
    const a = await bytes();
    await new Promise((resolve) => setTimeout(resolve, 8000));
    const b = await bytes();
    return {
      buttonSaysOff,
      senders,
      videoKbps: Math.round(((b.sum - a.sum) * 8) / 8000),
      sentSize: b.size,
    };
  });
}

/** What the Mac receives as video over 8 s, and whether the phone's tile shows frames. */
async function macSide(
  page: Page,
): Promise<{ videoKbps: number; tile: string; newFrames: number }> {
  const before = await tileSource(page, PHONE_NAME);
  const kbps = await page.evaluate(async () => {
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const bytes = async () => {
      let sum = 0;
      for (const pc of pcs) {
        if (pc.connectionState === "closed") continue;
        (await pc.getStats()).forEach((r: RTCStats & Record<string, unknown>) => {
          if (r.type === "inbound-rtp" && r.kind === "video") sum += Number(r.bytesReceived ?? 0);
        });
      }
      return sum;
    };
    const a = await bytes();
    await new Promise((resolve) => setTimeout(resolve, 8000));
    return Math.round((((await bytes()) - a) * 8) / 8000);
  });
  const after = await tileSource(page, PHONE_NAME);
  return { videoKbps: kbps, tile: after.source, newFrames: after.frames - before.frames };
}

const REENABLE_WAIT_MS = Number(process.env.WGW_REPRO_REENABLE_WAIT_MS ?? 15_000);

/** What the Mac's tile of the phone holds: element, stream tracks, track state. */
async function macTileState(page: Page): Promise<string> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
    );
    if (!tile) return "no tile";
    const videos = [...tile.querySelectorAll("video")].map((video) => {
      const stream = video.srcObject as MediaStream | null;
      const tracks = (stream?.getVideoTracks() ?? []).map(
        (t) => `${t.id.slice(0, 6)}:${t.readyState}${t.muted ? "/muted" : ""}`,
      );
      const hidden = video.closest(".sr-only") ? " hidden" : "";
      return `video${hidden} [${tracks.join(",")}] frames ${video.getVideoPlaybackQuality().totalVideoFrames}`;
    });
    return `${tile.className.replace(/\s+/g, " ")} | ${videos.join(" ; ") || "no video"}`;
  }, PHONE_NAME);
}

function cameraClients(): string {
  const serial = PHONE_SERIAL ? ["-s", PHONE_SERIAL] : [];
  try {
    const out = execFileSync("adb", [...serial, "shell", "dumpsys", "media.camera"], {
      encoding: "utf8",
      timeout: 15_000,
    });
    // The camera service's event log, newest first: a device is open when its newest
    // event is a CONNECT. (The "Device N is open" dumps also list earlier clients.)
    const seen = new Set<string>();
    const open: string[] = [];
    for (const match of out.matchAll(
      /\b(CONNECT|DISCONNECT) device (\d+) client for package (\S+)/g,
    )) {
      const [, event, id, client] = match;
      if (seen.has(id as string)) continue;
      seen.add(id as string);
      if (event === "CONNECT") open.push(client as string);
    }
    return open.length > 0 ? open.join(",") : "none";
  } catch {
    return "?";
  }
}

test("phone camera stays off after Disable video right after joining", async ({ browser }) => {
  test.setTimeout(RUNS * 120_000 + 120_000);
  fs.mkdirSync(OUT, { recursive: true });
  const [phoneUser] = await hintUsers(1);
  const group = `e2e-camoff-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, [OWNER, phoneUser as string]);
  resetApiBudgetAfterSetup();
  const mac = await browser.browserType().launch({
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
    ],
  });
  const rows: unknown[] = [];
  let macTab: CallTab | null = null;
  try {
    macTab = await openCallTab(mac, OWNER, channelId, { viewport: { width: 1280, height: 800 } });
    await macTab.page.getByRole("button", { name: "Meet", exact: true }).first().click();
    await macTab.page.getByRole("button", { name: "Leave" }).waitFor({ timeout: 30_000 });
    const phone = await connectPhone(mac);
    for (let run = 1; run <= RUNS; run += 1) {
      const tab = await openPhoneTab(phone, phoneUser as string, channelId, PHONE_BASE);
      await tab.page.bringToFront();
      await phoneCallButton(tab.page, "Join");
      const joinedAt = Date.now();
      if (DELAY_MS) await tab.page.waitForTimeout(DELAY_MS);
      const off = tab.page.getByRole("button", { name: "Disable video" }).first();
      await off.waitFor({ state: "attached", timeout: 45_000 });
      const clickedAt = Date.now();
      await off.dispatchEvent("click");
      await tab.page
        .getByRole("button", { name: "Enable video" })
        .first()
        .waitFor({ state: "attached", timeout: 15_000 });
      await tab.page.waitForTimeout(6000);
      const [p, m] = await Promise.all([phoneSide(tab.page), macSide(macTab.page)]);
      const row = {
        run,
        delayMs: DELAY_MS,
        clickedAfterJoinMs: clickedAt - joinedAt,
        phone: p,
        mac: m,
        camera: cameraClients(),
      };
      rows.push(row);
      // `WGW_REPRO_REENABLE=1`: turn the camera on again and check that it sends (#2779).
      if (process.env.WGW_REPRO_REENABLE === "1") {
        const start = await tileSource(macTab.page, PHONE_NAME);
        const enabledAt = Date.now();
        await tab.page.getByRole("button", { name: "Enable video" }).first().dispatchEvent("click");
        // Time until the Mac tile plays new frames, up to REENABLE_WAIT_MS.
        let tileMs: number | null = null;
        while (Date.now() - enabledAt < REENABLE_WAIT_MS) {
          const now = await tileSource(macTab.page, PHONE_NAME);
          if (now.source !== "none" && now.frames > (start.source === "none" ? 0 : start.frames)) {
            tileMs = Date.now() - enabledAt;
            break;
          }
          await macTab.page.waitForTimeout(100);
        }
        const tileState = await macTileState(macTab.page);
        console.log(
          `run ${run} tile after on: ${tileMs === null ? "never" : `${tileMs} ms`} | ${tileState}`,
        );
        if (tileMs === null) await tab.page.waitForTimeout(1000);
        const [pOn, mOn] = await Promise.all([phoneSide(tab.page), macSide(macTab.page)]);
        console.log(
          `run ${run} on again: phone video out ${pOn.videoKbps} kbps ${pOn.sentSize}` +
            ` senders ${JSON.stringify(pOn.senders.map((s) => `${s.readyState}/${s.enabled ? "on" : "off"}`))}` +
            ` | mac video in ${mOn.videoKbps} kbps, tile ${mOn.tile} +${mOn.newFrames} frames | camera ${cameraClients()}`,
        );
      }
      console.log(
        `run ${run}: button off=${p.buttonSaysOff} | phone video out ${p.videoKbps} kbps ${p.sentSize}` +
          ` senders ${JSON.stringify(p.senders.map((s) => `${s.readyState}/${s.enabled ? "on" : "off"}`))}` +
          ` | mac video in ${m.videoKbps} kbps, tile ${m.tile} +${m.newFrames} frames | camera ${row.camera}`,
      );
      await tab.page
        .getByRole("button", { name: "Leave" })
        .first()
        .dispatchEvent("click")
        .catch(() => {});
      await tab.page.waitForTimeout(1500);
      await closePhoneTab(tab.page);
      await macTab.page.waitForTimeout(3000);
    }
  } finally {
    fs.writeFileSync(path.join(OUT, "repro.json"), JSON.stringify(rows, null, 2));
    await mac.close().catch(() => {});
    await deleteTeam(group);
  }
  expect(rows.length).toBe(RUNS);
});

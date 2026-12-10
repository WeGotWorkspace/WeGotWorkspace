import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { login } from "./live-matrix";
import { tapPeerConnections, type CallTab } from "./meet-video-stats";

/**
 * A real Android phone in a measured call (#2640), driven over USB:
 *
 *   adb reverse tcp:<app port> tcp:<app port>   # the phone opens the app as localhost
 *   adb forward tcp:9222 localabstract:chrome_devtools_remote
 *
 * The phone's Chrome is reached with `connectOverCDP`. It has one browser
 * context (the default), so sign-in goes in by init script and cookie, as
 * `openUser` does for a context of its own. `localhost` is a secure context,
 * so WebCodecs and the camera work without a certificate.
 */
export const PHONE_CDP = process.env.WGW_MEET_PHONE_CDP ?? "http://127.0.0.1:9222";
export const PHONE_SERIAL = process.env.ANDROID_SERIAL ?? "";

function adb(args: string[]): string {
  const serial = PHONE_SERIAL ? ["-s", PHONE_SERIAL] : [];
  return execFileSync("adb", [...serial, ...args], { encoding: "utf8", timeout: 15_000 });
}

/**
 * Connect to the phone's Chrome. Tabs this harness left behind (blank, or on
 * `localhost`) are closed first: a tab stuck in closing holds every new CDP
 * client at attach. Other tabs on the phone are left alone. When attach still
 * hangs, Chrome is restarted over adb (its tabs come back) and attach retried.
 */
export async function connectPhone(browser: Browser): Promise<Browser> {
  try {
    const targets = (await (await fetch(`${PHONE_CDP}/json/list`)).json()) as Array<{
      id: string;
      type: string;
      url: string;
    }>;
    for (const target of targets) {
      if (target.type !== "page") continue;
      if (
        target.url === "" ||
        target.url === "about:blank" ||
        target.url.startsWith("http://localhost")
      ) {
        await fetch(`${PHONE_CDP}/json/close/${target.id}`, { method: "PUT" }).catch(() => {});
      }
    }
  } catch {
    // Listing failed: connect anyway.
  }
  try {
    return await browser.browserType().connectOverCDP(PHONE_CDP, { timeout: 30_000 });
  } catch {
    // A tab stuck in closing still blocks attach: restart Chrome (its tabs come back) and retry.
    console.log("phone: CDP attach hangs; restarting Chrome on the phone");
    adb(["shell", "am force-stop com.android.chrome"]);
    adb(["shell", "monkey -p com.android.chrome 1"]);
    const port = new URL(PHONE_CDP).port || "9222";
    adb(["forward", `tcp:${port}`, "localabstract:chrome_devtools_remote"]);
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      const up = await fetch(`${PHONE_CDP}/json/version`)
        .then((response) => response.ok)
        .catch(() => false);
      if (up) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    return browser.browserType().connectOverCDP(PHONE_CDP, { timeout: 60_000 });
  }
}

/**
 * Leave a page on the phone. `page.close()` over CDP can leave an Android tab
 * stuck in closing, which then blocks every later CDP client; DevTools' HTTP
 * close does not.
 */
export async function closePhoneTab(page: Page): Promise<void> {
  let targetId: string | null = null;
  try {
    const cdp = await page.context().newCDPSession(page);
    const info = (await cdp.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } };
    targetId = info.targetInfo.targetId;
    await cdp.detach().catch(() => {});
  } catch {
    // No session: fall back to close below.
  }
  await page.goto("about:blank", { timeout: 10_000 }).catch(() => {});
  if (targetId) {
    await fetch(`${PHONE_CDP}/json/close/${targetId}`, { method: "PUT" }).catch(() => {});
  } else {
    await page.close({ runBeforeUnload: false }).catch(() => {});
  }
}

/**
 * A signed-in tab on the channel in the phone's Chrome. `base` is the app as
 * the phone sees it (`http://localhost:<port>`). Camera and mic are granted
 * by CDP where Chrome allows it; otherwise the phone shows its prompt once.
 */
export async function openPhoneTab(
  phone: Browser,
  user: string,
  channelId: string,
  base: string,
  beforeOpen?: (context: BrowserContext) => Promise<void>,
): Promise<CallTab> {
  const context = phone.contexts()[0];
  if (!context) throw new Error("the phone's Chrome has no browser context");
  for (const page of context.pages()) {
    if (page.url().startsWith(base)) await page.close().catch(() => {});
  }
  const { accessToken, refreshCookie } = await login(user);
  if (refreshCookie) {
    await context.addCookies([
      {
        name: "wgw_refresh",
        value: refreshCookie,
        domain: new URL(base).hostname,
        path: "/api/v1/auth",
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  }
  await context
    .grantPermissions(["camera", "microphone"], { origin: base })
    .catch((error: unknown) => console.log(`phone: grantPermissions failed: ${String(error)}`));
  await context.addInitScript(
    ({ access }) => {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
    },
    { access: accessToken },
  );
  await context.addInitScript(tapPeerConnections);
  await beforeOpen?.(context);
  const before = new Set(chromePids("sandboxed"));
  const page = await context.newPage();
  await page.goto(`${base}/meet/channels/${channelId}`);
  // The call's renderer: the sandboxed process that came with this tab.
  callRenderers = chromePids("sandboxed").filter((pid) => !before.has(pid));
  await closeMobileSidebar(page);
  return { user, page, context };
}

/** On a phone the sidebar opens over the page; tapping its scrim closes it. */
export async function closeMobileSidebar(page: Page, waitMs = 10_000): Promise<void> {
  // The drawer can open again while the channel loads: tap beside it until it stays shut.
  const until = Date.now() + waitMs;
  let quiet = 0;
  while (Date.now() < until && quiet < 3) {
    const box = await page
      .locator(".app-sidebar__scrim")
      .boundingBox({ timeout: 500 })
      .catch(() => null);
    if (box) {
      quiet = 0;
      await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
    } else {
      quiet += 1;
    }
    await page.waitForTimeout(500);
  }
}

let callRenderers: string[] = [];

/** Chrome's process ids on the phone; `sandboxed` keeps only renderers. */
function chromePids(kind?: "sandboxed"): string[] {
  const out = adb([
    "shell",
    "pgrep -f com.android.chrome | while read p; do echo $p $(cat /proc/$p/cmdline | tr '\\0' ' '); done",
  ]);
  return out
    .split("\n")
    .map((line) => line.trim().split(" "))
    .filter(([pid, name]) => pid && name && (!kind || name.includes("sandboxed_process")))
    .map(([pid]) => pid as string);
}

function cpuTicks(pids: string[]): number {
  if (!pids.length) return 0;
  const out = adb([
    "shell",
    `for p in ${pids.join(" ")}; do cat /proc/$p/stat 2>/dev/null; echo; done`,
  ]);
  let ticks = 0;
  for (const line of out.split("\n")) {
    // Field 2 (comm) may hold spaces; the rest follows its closing parenthesis.
    const rest = line.slice(line.lastIndexOf(")") + 2).split(" ");
    const utime = Number(rest[11]);
    const stime = Number(rest[12]);
    if (Number.isFinite(utime) && Number.isFinite(stime)) ticks += utime + stime;
  }
  return ticks * 10; // USER_HZ = 100
}

/** CPU time of every Chrome process on the phone (browser, GPU, all renderers), ms. */
export function phoneCpuMs(): number {
  return cpuTicks(chromePids());
}

/**
 * CPU time of the call alone, ms: the call tab's renderer plus Chrome's browser
 * and GPU processes (renderers of other open tabs left out).
 */
export function phoneCallCpuMs(): number {
  const shared = chromePids().filter((pid) => !chromePids("sandboxed").includes(pid));
  return cpuTicks([...callRenderers, ...shared]);
}

/** Whole-phone CPU busy time from /proc/stat, ms over all cores. */
export function phoneTotalCpu(): { busyMs: number; allMs: number } {
  const first = adb(["shell", "head -1 /proc/stat"]).trim().split(/\s+/).slice(1).map(Number);
  const idle = (first[3] ?? 0) + (first[4] ?? 0);
  const all = first.reduce((a, b) => a + b, 0);
  return { busyMs: (all - idle) * 10, allMs: all * 10 };
}

export type PhoneHealth = {
  at: number;
  level: number | null;
  /** Battery temperature, °C. */
  batteryC: number | null;
  plugged: string;
  /** Android thermal status: 0 none, 1 light, 2 moderate, 3 severe and up. */
  thermal: number | null;
  /** HAL temperatures, °C: the SoC (AP, SOC or CPU sensor), SKIN. */
  apC: number | null;
  skinC: number | null;
  /** Current max frequency per CPU cluster (kHz), to see throttling. */
  maxFreqKHz: number[];
};

export function phoneHealth(): PhoneHealth {
  const battery = adb(["shell", "dumpsys battery"]);
  const thermal = adb(["shell", "dumpsys thermalservice"]);
  const num = (re: RegExp, text: string) => {
    const m = re.exec(text);
    return m ? Number(m[1]) : null;
  };
  const current = thermal.split("Current temperatures from HAL:")[1] ?? thermal;
  const plugged = ["AC", "USB", "Wireless"].filter((kind) =>
    new RegExp(`${kind} powered: true`).test(battery),
  );
  const freq = adb([
    "shell",
    "for c in 0 6; do cat /sys/devices/system/cpu/cpu$c/cpufreq/scaling_max_freq; done",
  ])
    .trim()
    .split(/\s+/)
    .map(Number);
  const tenths = num(/temperature: (\d+)/, battery);
  return {
    at: Date.now(),
    level: num(/level: (\d+)/, battery),
    batteryC: tenths === null ? null : tenths / 10,
    plugged: plugged.join("+") || "battery",
    thermal: num(/Thermal Status: (\d+)/, thermal),
    // The SoC sensor: "AP" on Snapdragon, "SOC" (or "CPU") on MediaTek.
    apC:
      num(/mValue=([\d.]+), mType=0, mName=AP\b/, current) ??
      num(/mValue=([\d.]+), mType=\d+, mName=SOC\b/, current) ??
      num(/mValue=([\d.]+), mType=0, mName=CPU\b/, current),
    skinC: num(/mValue=([\d.]+), mType=3, mName=SKIN/, current),
    maxFreqKHz: freq,
  };
}

/** Device facts for the results table. */
export function phoneFacts(): Record<string, string> {
  const prop = (name: string) => adb(["shell", "getprop", name]).trim();
  const mem = /MemTotal:\s+(\d+)/.exec(adb(["shell", "cat /proc/meminfo"]))?.[1];
  const chrome = /versionName=(\S+)/.exec(
    adb(["shell", "dumpsys package com.android.chrome | grep -m1 versionName"]),
  )?.[1];
  return {
    model: `${prop("ro.product.manufacturer")} ${prop("ro.product.model")}`,
    android: prop("ro.build.version.release"),
    soc: `${prop("ro.soc.manufacturer")} ${prop("ro.soc.model")}`,
    ramMB: mem ? String(Math.round(Number(mem) / 1024)) : "?",
    chrome: chrome ?? "?",
  };
}

/**
 * Join (or start) the call on the phone. The first "Join" on the page is the
 * sidebar's split button, which sits in the drawer: click it without a hit
 * test, then shut the drawer so the call's own buttons take taps.
 */
export async function phoneCallButton(page: Page, name: string): Promise<void> {
  const leave = page.getByRole("button", { name: "Leave" });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const button = page.getByRole("button", { name, exact: true }).first();
    try {
      await button.waitFor({ state: "attached", timeout: 20_000 });
    } catch (error) {
      // A channel made seconds ago can be missing from the phone's channel list
      // ("Select a channel"): load the page again, up to the last attempt.
      if (attempt === 2) throw error;
      await page.reload();
      await closeMobileSidebar(page);
      continue;
    }
    await button.evaluate((node) => (node as HTMLButtonElement).click());
    try {
      await leave.first().waitFor({ state: "attached", timeout: 20_000 });
      break;
    } catch {
      // The channel was still loading; try again.
    }
  }
  await closeMobileSidebar(page, 5_000);
  await leave.first().waitFor({ state: "attached", timeout: 10_000 });
}

/** When the phone misbehaves: its screen, its tiles, links and tree/frames state, into `dir`. */
export async function dumpPhone(page: Page, dir: string): Promise<void> {
  const stamp = Date.now();
  try {
    const png = execFileSync(
      "adb",
      [...(PHONE_SERIAL ? ["-s", PHONE_SERIAL] : []), "exec-out", "screencap", "-p"],
      {
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    writeFileSync(`${dir}/phone-${stamp}.png`, png);
  } catch (error) {
    console.log(`phone screencap failed: ${String(error)}`);
  }
  const state = await page
    .evaluate(async () => {
      const w = window as unknown as {
        __pcs?: RTCPeerConnection[];
        __wgwRelayTree?: { state: () => unknown };
      };
      const links = [];
      for (const pc of w.__pcs ?? []) {
        const stats: Record<string, unknown>[] = [];
        (await pc.getStats()).forEach((r: Record<string, unknown>) => {
          if (["inbound-rtp", "candidate-pair", "data-channel"].includes(String(r.type))) {
            if (r.type !== "candidate-pair" || r.nominated) stats.push(r);
          }
        });
        links.push({ state: pc.connectionState, ice: pc.iceConnectionState, stats });
      }
      const tiles = [...document.querySelectorAll(".meet-peer-tile")].map((tile) => {
        const video = tile.querySelector("video");
        return {
          name: tile.querySelector(".meet-peer-tile__name")?.textContent?.trim(),
          cls: tile.className,
          video: video
            ? {
                cls: video.parentElement?.className,
                paused: video.paused,
                ready: video.readyState,
                frames: video.getVideoPlaybackQuality().totalVideoFrames,
                tracks: (video.srcObject as MediaStream | null)?.getVideoTracks().length ?? 0,
              }
            : null,
        };
      });
      return { url: location.href, tiles, links, tree: w.__wgwRelayTree?.state() ?? null };
    })
    .catch((error: unknown) => ({ error: String(error) }));
  writeFileSync(`${dir}/phone-${stamp}.json`, JSON.stringify(state, null, 2));
}

/** Turn the phone's camera off in the call (a page click: Playwright's tap can hang over CDP). */
export async function phoneCameraOff(page: Page, dumpDir?: string): Promise<void> {
  try {
    const off = page.getByRole("button", { name: "Disable video" }).first();
    await off.waitFor({ state: "attached", timeout: 45_000 });
    await off.dispatchEvent("click", undefined, { timeout: 15_000 });
    await page
      .getByRole("button", { name: "Enable video" })
      .first()
      .waitFor({ state: "attached", timeout: 15_000 });
    // The label can flip while the camera still sends: no live enabled video track, no climbing bytes.
    const sending = () =>
      page.evaluate(async () => {
        let live = 0;
        let bytes = 0;
        for (const pc of (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []) {
          for (const sender of pc.getSenders()) {
            const track = sender.track;
            if (track?.kind === "video" && track.readyState === "live" && track.enabled) live += 1;
          }
          if (pc.connectionState !== "connected") continue;
          (await pc.getStats()).forEach((r: Record<string, unknown>) => {
            if (r.type === "outbound-rtp" && r.kind === "video") bytes += Number(r.bytesSent ?? 0);
          });
        }
        return { live, bytes };
      });
    const until = Date.now() + 20_000;
    let quiet = false;
    while (Date.now() < until) {
      const before = await sending();
      await page.waitForTimeout(1_500);
      const after = await sending();
      if (after.live === 0 && after.bytes - before.bytes < 1_000) {
        quiet = true;
        break;
      }
      if (after.live > 0) {
        // A live track is back: click again if the button shows the camera on.
        const again = page.getByRole("button", { name: "Disable video" }).first();
        if (await again.count()) await again.dispatchEvent("click", undefined, { timeout: 15_000 });
      }
    }
    if (!quiet) throw new Error("phone camera is still sending video after it was turned off");
  } catch (error) {
    if (dumpDir) await dumpPhone(page, dumpDir);
    const holdS = Number(process.env.WGW_MEET_MEASURE_HOLD_S ?? 0);
    if (holdS > 0) await new Promise((resolve) => setTimeout(resolve, holdS * 1000));
    throw error;
  }
}

/** Pin `name`'s tile on the phone (its pin button shows without hover on touch). */
export async function phonePin(page: Page, name: string): Promise<void> {
  const pin = page.getByRole("button", { name: `Pin ${name}`, exact: true }).first();
  await pin.waitFor({ state: "attached", timeout: 30_000 });
  await pin.dispatchEvent("click");
  await page
    .getByRole("button", { name: `Unpin ${name}`, exact: true })
    .first()
    .waitFor({ state: "attached", timeout: 10_000 });
}

/**
 * The phone's clock minus this machine's, ms: the sample with the shortest
 * round trip over CDP out of `rounds`. Set on the page as `__wgwClockOffsetMs`
 * so the latency probe draws and reads on this machine's clock.
 */
export async function syncPhoneClock(
  page: Page,
  rounds = 15,
): Promise<{ offsetMs: number; rttMs: number }> {
  let best = { offsetMs: 0, rttMs: Number.POSITIVE_INFINITY };
  for (let round = 0; round < rounds; round += 1) {
    const sent = Date.now();
    const phone = await page.evaluate(() => Date.now());
    const back = Date.now();
    if (back - sent < best.rttMs)
      best = { offsetMs: phone - (sent + back) / 2, rttMs: back - sent };
  }
  best.offsetMs = Math.round(best.offsetMs);
  await page.evaluate((offset) => {
    (window as unknown as { __wgwClockOffsetMs?: number }).__wgwClockOffsetMs = offset;
  }, best.offsetMs);
  return best;
}

export type PhoneLinks = {
  /** Median over live links of the selected pair's round trip, ms. */
  rttMs: number | null;
  /** Median over inbound audio of the jitter buffer's average delay, ms. */
  audioJitterBufferMs: number | null;
  /** Inbound video decoded by WebRTC (direct RTP): decoder name, fps. */
  rtpVideo: { decoder: string; fps: number }[];
};

/** RTT and audio jitter buffer on the phone's links (WebRTC's own view of the network). */
export async function phoneLinks(page: Page): Promise<PhoneLinks> {
  return page.evaluate(async () => {
    const rtts: number[] = [];
    const jitter: number[] = [];
    const rtpVideo: { decoder: string; fps: number }[] = [];
    for (const pc of (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []) {
      if (pc.connectionState !== "connected") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
          const rtt = Number(r.currentRoundTripTime);
          if (Number.isFinite(rtt)) rtts.push(rtt * 1000);
        }
        if (r.type === "inbound-rtp" && r.kind === "audio") {
          const count = Number(r.jitterBufferEmittedCount);
          if (count > 0) jitter.push((Number(r.jitterBufferDelay) / count) * 1000);
        }
        if (r.type === "inbound-rtp" && r.kind === "video" && Number(r.framesDecoded) > 0) {
          rtpVideo.push({
            decoder: String(r.decoderImplementation ?? "?"),
            fps: Number(r.framesPerSecond ?? 0),
          });
        }
      });
    }
    const median = (values: number[]) => {
      if (!values.length) return null;
      const sorted = [...values].sort((a, b) => a - b);
      return Math.round(sorted[Math.floor(sorted.length / 2)] as number);
    };
    return { rttMs: median(rtts), audioJitterBufferMs: median(jitter), rtpVideo };
  });
}

/**
 * Frames the compositor presented on `name`'s tile, from
 * `requestVideoFrameCallback` metadata (`presentedFrames`, `presentationTime`).
 * The 20 ms freeze sampler of the desktop runs reads a busy phone's main thread
 * as freezes; these counters come from the compositor. A callback that skips
 * frames (presentedFrames up by n) splits its time evenly over those n frames.
 */
export async function startPhoneFrameWatch(page: Page, name: string): Promise<void> {
  await page.evaluate((who) => {
    const w = window as unknown as {
      __phoneFrames?: { at: number[]; shown: number[]; stop: boolean };
    };
    if (w.__phoneFrames) w.__phoneFrames.stop = true;
    // Per callback: when its frame was presented, and how many frames that element presented since its last callback.
    const watch = { at: [] as number[], shown: [] as number[], stop: false };
    w.__phoneFrames = watch;
    let armed: HTMLVideoElement | null = null;
    // Each arm gets a generation: a chain from an earlier arm stops, so frames are never counted twice.
    let generation = 0;
    let last = 0;
    const tileVideo = () => {
      const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
        (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
      );
      return (
        tile?.querySelector<HTMLVideoElement>(".meet-peer-tile__media:not(.sr-only) video") ?? null
      );
    };
    const arm = () => {
      const video = tileVideo();
      if (!video || watch.stop || video === armed) return;
      armed = video;
      generation += 1;
      const mine = generation;
      let previous: number | null = null;
      const next = () =>
        video.requestVideoFrameCallback((_now, meta) => {
          if (watch.stop || mine !== generation) return;
          const shown = previous === null ? 1 : meta.presentedFrames - previous;
          previous = meta.presentedFrames;
          if (shown > 0) {
            watch.at.push(meta.presentationTime);
            watch.shown.push(shown);
          }
          last = performance.now();
          next();
        });
      next();
    };
    arm();
    const timer = setInterval(() => {
      if (watch.stop) return clearInterval(timer);
      if (tileVideo() !== armed) {
        armed = null;
        arm();
      } else if (performance.now() - last > 1000) {
        // Same element, no callback for a second: re-arm (a stopped chain), keeping it.
        armed = null;
        arm();
      }
    }, 500);
  }, name);
}

export type PhoneFrames = { fps: number; freezes: number; longestMs: number; frames: number };

/** Presented frames between page times `from` and `to` (ms, performance.now). */
export async function phoneFrameReport(
  page: Page,
  from: number,
  to: number,
): Promise<PhoneFrames | null> {
  return page.evaluate(
    ({ from, to }) => {
      const watch = (window as unknown as { __phoneFrames?: { at: number[]; shown: number[] } })
        .__phoneFrames;
      if (!watch) return null;
      const order = watch.at.map((at, i) => [at, watch.shown[i] as number] as const);
      order.sort((a, b) => a[0] - b[0]);
      let frames = 0;
      let freezes = 0;
      let longest = 0;
      let prevAt: number | null = null;
      for (const [at, shown] of order) {
        if (at > to) break;
        if (at >= from) {
          frames += shown;
          if (prevAt !== null) {
            const gap = (at - Math.max(prevAt, from)) / shown;
            if (gap > longest) longest = gap;
            if (gap > 500) freezes += 1;
          }
        }
        prevAt = at;
      }
      // The time from the last presented frame to the window's end counts as a gap too.
      if (prevAt !== null && to - prevAt > longest) longest = to - prevAt;
      if (prevAt !== null && to - prevAt > 500) freezes += 1;
      return {
        fps: Math.round((frames / ((to - from) / 1000)) * 10) / 10,
        freezes,
        longestMs: Math.round(longest),
        frames,
      };
    },
    { from, to },
  );
}

/** Whether Chrome is the app in front on the phone (a tab behind the home screen is throttled). */
export function phoneChromeInFront(): boolean {
  try {
    return /topResumedActivity=.*com\.android\.chrome\//.test(
      adb(["shell", "dumpsys activity activities | grep -m1 topResumedActivity"]),
    );
  } catch {
    return false;
  }
}

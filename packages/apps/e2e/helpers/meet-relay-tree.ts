// Shared by the relay tree specs (#2562): the development override, a tap on
// relay frames, the tree's own state, and which track a tile plays.
import type { BrowserContext, Page } from "@playwright/test";
import { api, OWNER } from "./live-matrix";

/** Same key as `MEET_RELAY_DEV_OVERRIDE_KEY` in `meet-relay-stats.ts`. */
const OVERRIDE_KEY = "wgw.dev.meetRelayTree";

export type RelayTreeState = {
  me: string | null;
  relays: Record<string, string[]>;
  /** Children the sender's plan forwards unchanged (#2566). */
  forwarded: string[];
  acked: Record<string, string>;
  relayingFor: string | null;
  served: Record<string, { relay: string; swapped: boolean }>;
  /** On a relay: each child's hybrid state (`re-encode`, `arming`, `forwarding`). */
  hybrid: Record<string, string>;
  /** On a relay: the forwarding worker's last per-child counts. */
  hybridStats: {
    kids: Record<string, { mode: string; forwarded: number; plis: number; firstMs: number | null }>;
    inFrames: Record<string, number>;
  } | null;
};

/** The admin switch "Relay tree for large calls". */
export async function setRelaySwitch(on: boolean): Promise<void> {
  const res = await api(OWNER, "PUT", "/admin/settings", { values: { meet_relay_tree: on } });
  if (res.status !== 200 && res.status !== 204) {
    throw new Error(`set meet_relay_tree: ${res.status} ${JSON.stringify(res.json)}`);
  }
}

/** Remove a Team a spec made; ignores one that is already gone. */
export async function deleteTeam(group: string): Promise<void> {
  await api(OWNER, "DELETE", `/admin/groups/${group}`).catch(() => {});
}

/**
 * Before the page opens: turn the development override (eligibility and
 * budget, not the tree) on or off, and record every relay frame this tab
 * sends on a data channel.
 */
export function relayTreeInit(override: boolean) {
  return async (context: BrowserContext): Promise<void> => {
    await context.addInitScript(
      ({ key, on }) => {
        if (on) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
        const sent: string[] = [];
        (window as unknown as { __relayFrames: string[] }).__relayFrames = sent;
        const send = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: never) {
          const payload: unknown = data;
          let text = "";
          if (typeof payload === "string") text = payload;
          else if (payload instanceof ArrayBuffer) text = new TextDecoder().decode(payload);
          else if (ArrayBuffer.isView(payload)) text = new TextDecoder().decode(payload);
          if (text.includes('"t":"relay-')) {
            sent.push(text);
            // Wall clock, to line frames up with the forwarding worker's gaps.
            const w = window as unknown as { __relayFrameTimes?: number[] };
            (w.__relayFrameTimes ??= []).push(Date.now());
          }
          return send.call(this, data);
        };
      },
      { key: OVERRIDE_KEY, on: override },
    );
  };
}

/** Same key as `MEET_RELAY_HYBRID_DEV_KEY` in `meet-relay-hybrid.ts`. */
const HYBRID_OFF_KEY = "wgw.dev.meetRelayHybrid";

/**
 * Before the page opens: with `off`, a development build keeps the relay
 * tree on but re-encodes for every child (#2566), so the measurement can
 * compare both.
 */
export function hybridInit(off: boolean) {
  return async (context: BrowserContext): Promise<void> => {
    await context.addInitScript(
      ({ key, isOff }) => {
        if (isOff) localStorage.setItem(key, "0");
        else localStorage.removeItem(key);
      },
      { key: HYBRID_OFF_KEY, isOff: off },
    );
  };
}

/** The tree's state on this tab, or null when no tree runs (switch off). */
export async function treeState(page: Page): Promise<RelayTreeState | null> {
  return page.evaluate(
    () =>
      (
        window as unknown as { __wgwRelayTree?: { state: () => RelayTreeState } }
      ).__wgwRelayTree?.state() ?? null,
  );
}

/** Relay frames this tab has sent. */
export async function relayFramesSent(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __relayFrames?: string[] }).__relayFrames ?? [],
  );
}

/** Most video transceivers on any one live connection: 1 today, 2 with a relay slot. */
export async function maxVideoTransceivers(page: Page): Promise<number> {
  return page.evaluate(() => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    let most = 0;
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      const video = pc
        .getTransceivers()
        .filter((t) => t.receiver.track?.kind === "video" && t.currentDirection !== "stopped");
      most = Math.max(most, video.length);
    }
    return most;
  });
}

export type TileSource = {
  /** `direct`: the first video receiver of a connection; `relayed`: a later one (the relay slot). */
  source: "direct" | "relayed" | "none";
  frames: number;
};

/** Where the video in `name`'s tile comes from, and how many frames it has shown. */
export async function tileSource(page: Page, name: string): Promise<TileSource> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who) ?? false,
    );
    const video = tile?.querySelector<HTMLVideoElement>(
      ".meet-peer-tile__media:not(.sr-only) video",
    );
    const track = (video?.srcObject as MediaStream | null)?.getVideoTracks()[0];
    if (!video || !track) return { source: "none" as const, frames: 0 };
    const frames = video.getVideoPlaybackQuality().totalVideoFrames;
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    for (const pc of all) {
      const video = pc.getTransceivers().filter((t) => t.receiver.track?.kind === "video");
      const index = video.findIndex((t) => t.receiver.track === track);
      if (index === 0) return { source: "direct" as const, frames };
      if (index > 0) return { source: "relayed" as const, frames };
    }
    return { source: "none" as const, frames };
  }, name);
}

/** The tile plays `source` video (`any`: direct or relayed) and shows new frames within 600 ms. */
export async function tilePlays(
  page: Page,
  name: string,
  source: "direct" | "relayed" | "any",
): Promise<boolean> {
  const matches = (found: TileSource["source"]) =>
    source === "any" ? found !== "none" : found === source;
  const before = await tileSource(page, name);
  if (!matches(before.source)) return false;
  await page.waitForTimeout(600);
  const after = await tileSource(page, name);
  return matches(after.source) && after.frames > before.frames;
}

/**
 * Pin `name`'s tile. The pin shows once the pointer is over the tile; with ten
 * tiles the grid keeps reflowing while cameras turn off, so a click by position
 * can land on a neighbour's pin. Hover, then click that exact button.
 */
export async function pinTile(page: Page, name: string): Promise<void> {
  const unpin = page.getByRole("button", { name: `Unpin ${name}` }).first();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const pin = page.getByRole("button", { name: `Pin ${name}` }).first();
    const tile = pin.locator("xpath=ancestor::div[contains(@class,'meet-peer-tile')][1]");
    await tile.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await tile.hover({ force: true });
    await pin.evaluate((button) => (button as HTMLButtonElement).click());
    try {
      await unpin.waitFor({ state: "attached", timeout: 5_000 });
      return;
    } catch {
      // The tile moved before the click; try again.
    }
  }
  throw new Error(`could not pin ${name}`);
}

/** Unpin `name`'s tile, so it shrinks back into the grid. */
export async function unpinTile(page: Page, name: string): Promise<void> {
  const unpin = page.getByRole("button", { name: `Unpin ${name}` }).first();
  await unpin.evaluate((button) => (button as HTMLButtonElement).click());
  await page
    .getByRole("button", { name: `Pin ${name}` })
    .first()
    .waitFor({ state: "attached" });
}

/** Close the call's chat panel, so the stage has room for every tile. */
export async function closeCallChat(page: Page): Promise<void> {
  const close = page.getByRole("button", { name: "Close chat" }).filter({ visible: true });
  if (await close.count()) await close.first().click();
}

/** Turn this tab's camera off in the call (a tab whose camera is already off stays so). */
export async function cameraOff(page: Page): Promise<void> {
  const enable = page.getByRole("button", { name: "Enable video" });
  const disable = page.getByRole("button", { name: "Disable video" });
  await enable.or(disable).first().waitFor({ timeout: 30_000 });
  if (await enable.count()) return;
  await disable.click();
  await page.getByRole("button", { name: "Enable video" }).waitFor({ timeout: 15_000 });
}

export type SlotVideo = {
  height: number;
  frames: number;
  fps: number;
  keyFrames: number;
  /** PLI and FIR the far side sent (outbound) or this side sent (inbound). */
  keyRequests: number;
  freezes: number;
  /** Outbound only, for the stall diagnostics: why the encoder holds back, and what went out. */
  limitation?: string;
  sent?: number;
  bytes?: number;
  target?: number;
};

export type VideoLink = {
  local: string;
  remote: string;
  /** The person's own camera transceiver, and the relay slot (#2562), per direction. */
  camera: { out: SlotVideo | null; in: SlotVideo | null };
  slot: { out: SlotVideo | null; in: SlotVideo | null };
  /** The selected candidate pair's available outgoing bitrate, or null. */
  linkBps?: number | null;
};

/** Per live link: camera and relay slot stats, each read from its own sender and receiver. */
export async function videoLinks(page: Page): Promise<VideoLink[]> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const ufrag = (sdp: string | undefined) => /a=ice-ufrag:(\S+)/.exec(sdp ?? "")?.[1] ?? "";
    const read = async (
      endpoint: RTCRtpSender | RTCRtpReceiver,
      type: "outbound-rtp" | "inbound-rtp",
    ): Promise<SlotVideo | null> => {
      let found: SlotVideo | null = null;
      (await endpoint.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type !== type || r.kind !== "video") return;
        found = {
          height: Number(r.frameHeight ?? 0),
          frames: Number((type === "outbound-rtp" ? r.framesEncoded : r.framesDecoded) ?? 0),
          fps: Number(r.framesPerSecond ?? 0),
          keyFrames: Number(
            (type === "outbound-rtp" ? r.keyFramesEncoded : r.keyFramesDecoded) ?? 0,
          ),
          keyRequests: Number(r.pliCount ?? 0) + Number(r.firCount ?? 0),
          freezes: Number(r.freezeCount ?? 0),
          ...(type === "outbound-rtp"
            ? {
                limitation: String(r.qualityLimitationReason ?? ""),
                sent: Number(r.framesSent ?? 0),
                bytes: Number(r.bytesSent ?? 0),
                target: Number(r.targetBitrate ?? 0),
              }
            : {}),
        };
      });
      return found;
    };
    const links: VideoLink[] = [];
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      const video = pc
        .getTransceivers()
        .filter((t) => t.receiver.track?.kind === "video" && t.currentDirection !== "stopped")
        .sort((a, b) => Number(a.mid ?? 99) - Number(b.mid ?? 99));
      if (video.length === 0) continue;
      const [camera, slot] = video;
      let linkBps: number | null = null;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
          linkBps = Number(r.availableOutgoingBitrate ?? 0) || null;
        }
      });
      links.push({
        linkBps,
        local: ufrag(pc.localDescription?.sdp),
        remote: ufrag(pc.remoteDescription?.sdp),
        camera: {
          out: camera ? await read(camera.sender, "outbound-rtp") : null,
          in: camera ? await read(camera.receiver, "inbound-rtp") : null,
        },
        slot: {
          out: slot ? await read(slot.sender, "outbound-rtp") : null,
          in: slot ? await read(slot.receiver, "inbound-rtp") : null,
        },
      });
    }
    return links;
  });
}

/** The link on `from` whose other end is on `to`, as `videoLinks` reads them. */
export function videoLinkBetween(
  from: VideoLink[],
  to: VideoLink[],
): { here: VideoLink; there: VideoLink } | null {
  for (const here of from) {
    const there = to.find((link) => link.local === here.remote && link.remote === here.local);
    if (there) return { here, there };
  }
  return null;
}

/**
 * Start counting the frames `name`'s tile presents, every 20 ms, across
 * element swaps: `stopFrameGaps` returns the longest time without a new frame.
 */
export async function startFrameGaps(page: Page, name: string): Promise<void> {
  await page.evaluate((who) => {
    const w = window as unknown as { __gaps?: { timer: number; last: number; max: number } };
    if (w.__gaps) clearInterval(w.__gaps.timer);
    let element: HTMLVideoElement | null = null;
    let frames = 0;
    const state = { timer: 0, last: performance.now(), max: 0 };
    state.timer = window.setInterval(() => {
      const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
        (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who) ?? false,
      );
      const video =
        tile?.querySelector<HTMLVideoElement>(".meet-peer-tile__media:not(.sr-only) video") ?? null;
      const now = performance.now();
      const count = video?.getVideoPlaybackQuality().totalVideoFrames ?? 0;
      if (video && (video !== element || count > frames)) {
        state.max = Math.max(state.max, now - state.last);
        state.last = now;
      }
      element = video;
      frames = count;
    }, 20);
    w.__gaps = state;
  }, name);
}

export async function stopFrameGaps(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __gaps?: { timer: number; last: number; max: number } };
    const state = w.__gaps;
    if (!state) return -1;
    clearInterval(state.timer);
    delete w.__gaps;
    return Math.round(Math.max(state.max, performance.now() - state.last));
  });
}

/**
 * Clamp this page's new timers to once a second and stop animation frames,
 * the way Chromium throttles a tab in the background. Playwright cannot hide a
 * Chromium page (see `setTabHidden`), so the clamp stands in for it.
 */
export async function throttleLikeBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    const clamp = (ms: number | undefined) => Math.max(1000, ms ?? 0);
    const setI = window.setInterval.bind(window);
    const setT = window.setTimeout.bind(window);
    window.setInterval = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) =>
      setI(fn, clamp(ms), ...rest)) as typeof window.setInterval;
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) =>
      setT(fn, clamp(ms), ...rest)) as typeof window.setTimeout;
    window.requestAnimationFrame = () => 0;
  });
}

/**
 * On a relay: hand the forwarding worker a keyframe request from `kid`, as
 * the relay does when that child's slot reports a new PLI. A real child only
 * sends one after loss, which a local run does not have.
 */
export async function childAsksKeyframe(relay: Page, kid: string): Promise<void> {
  await relay.evaluate((id) => {
    const tree = (
      window as unknown as {
        __wgwRelayTree?: { host: { hybrid: () => { post: (m: object) => void } | null } };
      }
    ).__wgwRelayTree;
    tree?.host.hybrid()?.post({ type: "pli", kid: id });
  }, kid);
}

/** Senders and receivers on this tab's live links that carry an encoded transform (#2566). */
export async function transformsAttached(page: Page): Promise<number> {
  return page.evaluate(() => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    let count = 0;
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      for (const t of pc.getTransceivers()) {
        if ((t.sender as { transform?: unknown }).transform) count += 1;
        if ((t.receiver as { transform?: unknown }).transform) count += 1;
      }
    }
    return count;
  });
}

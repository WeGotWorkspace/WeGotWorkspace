import fs from "node:fs";
import path from "node:path";
import { test, type BrowserContext, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { phoneCallButton } from "./helpers/meet-android-phone";
import { deleteTeam, relayTreeInit, setRelaySwitch } from "./helpers/meet-relay-tree";
import { hintUsers, openCallTab, teamChannel, type CallTab } from "./helpers/meet-video-stats";

/**
 * Why tiles in view get no video (release blocker for the phone layout): a
 * small call, then per link on every tab what the viewer asked for (the last
 * `view` frame it sent on that link's data channel), what the sender heard,
 * the sender's encoding (active, scale, bitrate), and bytes and frames both
 * ways. Links pair up across tabs by ICE ufrag. A diagnosis, not a check.
 *
 * Manual: WGW_MEET_MISSING=1, PEOPLE (5), VIEW desktop|phone, WAIT_MS (20000),
 * TILES (empty: the tile budget decides), CPU_RATE (1: slow the first tab's CPU),
 * BLOCK_MS (0: block the first tab's main thread every 600 ms).
 */

const RUN = process.env.WGW_MEET_MISSING === "1";
const env = (key: string, fallback: string) => process.env[`WGW_MEET_MISSING_${key}`] ?? fallback;
const PEOPLE = Number(env("PEOPLE", "5"));
const VIEW = env("VIEW", "desktop");
const WAIT_MS = Number(env("WAIT_MS", "20000"));
/** Fixed tiles per page (tuning override, bypasses the tile budget); empty = the budget decides. */
const TILES = env("TILES", "");
/** Slow the first tab's CPU this many times (CDP), to force "severe" samples; 1 = off. */
const CPU_RATE = Number(env("CPU_RATE", "1"));
/** Block the first tab's main thread this long every 600 ms (a device far behind); 0 = off. */
const BLOCK_MS = Number(env("BLOCK_MS", "0"));
const OUT = env("OUT", path.join("test-results", "meet-missing-streams.json"));
const VIEWPORT =
  VIEW === "phone" ? { width: 390, height: 664, dpr: 2 } : { width: 1280, height: 800, dpr: 1 };

test.skip(!RUN, "manual diagnosis: set WGW_MEET_MISSING=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=15"],
  },
});

/** Remember which peer connection each data channel belongs to, and its last view frames. */
async function tapViewFrames(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    type Tagged = RTCDataChannel & { __pc?: RTCPeerConnection; __sent?: string; __heard?: string };
    const w = window as unknown as { __dcs?: Tagged[] };
    w.__dcs = [];
    const decoder = new TextDecoder();
    const text = (data: unknown): string | null => {
      if (typeof data === "string") return data;
      if (data instanceof ArrayBuffer) return decoder.decode(data);
      if (ArrayBuffer.isView(data)) return decoder.decode(data);
      return null;
    };
    const isView = (value: string | null) =>
      value !== null && value.includes('"t":"view"') ? value : null;
    const track = (channel: Tagged, pc: RTCPeerConnection) => {
      channel.__pc = pc;
      w.__dcs!.push(channel);
      // Leave binaryType as the app sets it: read a Blob without changing the channel.
      channel.addEventListener("message", (event) => {
        const keep = (value: string | null) => {
          const view = isView(value);
          if (view) channel.__heard = view.slice(view.indexOf("{"));
        };
        if (event.data instanceof Blob) void event.data.text().then(keep);
        else keep(text(event.data));
      });
    };
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (
      this: RTCPeerConnection,
      ...args: Parameters<RTCPeerConnection["createDataChannel"]>
    ) {
      const channel = create.apply(this, args) as Tagged;
      track(channel, this);
      return channel;
    };
    const add = RTCPeerConnection.prototype.addEventListener;
    RTCPeerConnection.prototype.addEventListener = function (
      this: RTCPeerConnection,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "datachannel" && typeof listener === "function") {
        const wrapped = (event: Event) => {
          const pc = event.currentTarget as RTCPeerConnection;
          track((event as RTCDataChannelEvent).channel as Tagged, pc);
          listener.call(pc, event);
        };
        return add.call(this, type, wrapped, options);
      }
      return add.call(this, type, listener, options);
    };
    const ondatachannel = Object.getOwnPropertyDescriptor(
      RTCPeerConnection.prototype,
      "ondatachannel",
    );
    if (ondatachannel?.set) {
      Object.defineProperty(RTCPeerConnection.prototype, "ondatachannel", {
        configurable: true,
        get: ondatachannel.get,
        set(this: RTCPeerConnection, handler: ((event: RTCDataChannelEvent) => void) | null) {
          ondatachannel.set!.call(
            this,
            handler
              ? (event: RTCDataChannelEvent) => {
                  const pc = event.currentTarget as RTCPeerConnection;
                  track(event.channel as Tagged, pc);
                  handler.call(pc, event);
                }
              : null,
          );
        },
      });
    }
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (this: Tagged, data: never) {
      const view = isView(text(data));
      if (view) this.__sent = view.slice(view.indexOf("{"));
      return send.call(this, data);
    };
  });
}

type LinkSample = {
  local: string;
  remote: string;
  state: string;
  viewSent: string | null;
  viewHeard: string | null;
  enc: { active: boolean; scale: number | null; maxBitrate: number | null } | null;
  /** The sender's video track: same as the camera track in the self tile, live, muted. */
  senderTrack: { id: string; state: string; muted: boolean; enabled: boolean } | null;
  out: { bytes: number; frames: number; height: number } | null;
  in: { bytes: number; frames: number; height: number } | null;
  senders: Array<{
    mid: string;
    dir: string;
    track: string | null;
    active: boolean | null;
    scale: number | null;
    outBytes: number;
    outFrames: number;
    inBytes: number;
    inFrames: number;
  }>;
};

async function sample(page: Page): Promise<LinkSample[]> {
  return page.evaluate(async () => {
    const ufrag = (sdp?: string) => /a=ice-ufrag:(\S+)/.exec(sdp ?? "")?.[1] ?? "";
    const w = window as unknown as {
      __pcs?: RTCPeerConnection[];
      __dcs?: Array<
        RTCDataChannel & { __pc?: RTCPeerConnection; __sent?: string; __heard?: string }
      >;
    };
    const out: LinkSample[] = [];
    for (const pc of w.__pcs ?? []) {
      if (pc.connectionState === "closed") continue;
      const channels = (w.__dcs ?? []).filter((dc) => dc.__pc === pc);
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      const encoding = sender?.getParameters().encodings?.[0];
      const row: LinkSample = {
        local: ufrag(pc.localDescription?.sdp),
        remote: ufrag(pc.remoteDescription?.sdp),
        state: pc.connectionState,
        viewSent: channels.map((dc) => dc.__sent).find(Boolean) ?? null,
        viewHeard: channels.map((dc) => dc.__heard).find(Boolean) ?? null,
        enc: encoding
          ? {
              active: encoding.active !== false,
              scale: encoding.scaleResolutionDownBy ?? null,
              maxBitrate: encoding.maxBitrate ?? null,
            }
          : null,
        senderTrack: sender?.track
          ? {
              id: sender.track.id.slice(0, 8),
              state: sender.track.readyState,
              muted: sender.track.muted,
              enabled: sender.track.enabled,
            }
          : null,
        out: null,
        in: null,
        senders: [],
      };
      const stats = await pc.getStats();
      const outByMid = new Map<string, Record<string, unknown>>();
      const inByMid = new Map<string, Record<string, unknown>>();
      stats.forEach((r: Record<string, unknown>) => {
        if (r.kind !== "video") return;
        if (r.type === "outbound-rtp") outByMid.set(String(r.mid ?? ""), r);
        if (r.type === "inbound-rtp") inByMid.set(String(r.mid ?? ""), r);
      });
      row.senders = pc.getTransceivers().flatMap((t) => {
        if (t.sender.track?.kind !== "video" && t.receiver.track?.kind !== "video") return [];
        const enc = t.sender.getParameters().encodings?.[0];
        const o = outByMid.get(t.mid ?? "");
        const i = inByMid.get(t.mid ?? "");
        return [
          {
            mid: t.mid ?? "",
            dir: t.currentDirection ?? t.direction,
            track: t.sender.track ? t.sender.track.id.slice(0, 8) : null,
            active: enc ? enc.active !== false : null,
            scale: enc?.scaleResolutionDownBy ?? null,
            outBytes: Number(o?.bytesSent ?? 0),
            outFrames: Number(o?.framesEncoded ?? 0),
            inBytes: Number(i?.bytesReceived ?? 0),
            inFrames: Number(i?.framesDecoded ?? 0),
          },
        ];
      });
      row.out = {
        bytes: row.senders.reduce((sum, x) => sum + x.outBytes, 0),
        frames: row.senders.reduce((sum, x) => sum + x.outFrames, 0),
        height: 0,
      };
      row.in = {
        bytes: row.senders.reduce((sum, x) => sum + x.inBytes, 0),
        frames: row.senders.reduce((sum, x) => sum + x.inFrames, 0),
        height: 0,
      };
      out.push(row);
    }
    return out;
  });
}

/** The stage's tile budget, its pages and the budget trace (tuning builds only). */
async function stage(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-tile-budget]");
    const scroller = document.querySelector<HTMLElement>(".meet-call-pages__scroller");
    return {
      budget: root?.dataset.tileBudget ?? null,
      layout: document.querySelector<HTMLElement>(".meet-call-expanded")?.dataset.layout ?? null,
      currentPage: scroller?.dataset.currentPage ?? null,
      pages: [...document.querySelectorAll<HTMLElement>(".meet-call-pages__page")].map((ul) =>
        [...ul.querySelectorAll(".meet-call-stage__grid-item")].map(
          (li) =>
            li.querySelector(".meet-peer-tile__name")?.textContent ??
            li.textContent?.slice(0, 20) ??
            "",
        ),
      ),
      roster: [...document.querySelectorAll(".meet-call-stage__grid-item")].length,
      trace: (
        (
          globalThis as {
            __wgwMeetTileBudget?: Array<{ at: number; budget: number; sample: unknown }>;
          }
        ).__wgwMeetTileBudget ?? []
      ).slice(-6),
    };
  });
}

/** Tiles on this page: who, whether a video plays, whether it is in view. */
async function tiles(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".meet-peer-tile")].map((tile) => {
      const video = tile.querySelector("video");
      const rect = tile.getBoundingClientRect();
      return {
        name: tile.querySelector(".meet-peer-tile__name")?.textContent ?? "",
        inView: rect.bottom > 0 && rect.top < innerHeight && rect.width > 2,
        avatar: Boolean(tile.querySelector(".meet-peer-tile__fill")),
        video: video
          ? {
              w: video.videoWidth,
              h: video.videoHeight,
              frames: video.getVideoPlaybackQuality().totalVideoFrames,
              hidden: video.classList.contains("meet-peer-tile__stream--hidden"),
              track: (() => {
                const t = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
                return t ? `${t.id.slice(0, 8)} ${t.readyState}${t.muted ? " muted" : ""}` : null;
              })(),
            }
          : null,
      };
    }),
  );
}

test("missing streams: per link, what was asked, sent and decoded", async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  await setRelaySwitch(false);
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const group = `e2e-missing-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  try {
    for (const user of users) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: { width: VIEWPORT.width, height: VIEWPORT.height },
          dpr: VIEWPORT.dpr,
          beforeOpen: async (context) => {
            await relayTreeInit(false)(context);
            await tapViewFrames(context);
            if (TILES) {
              await context.addInitScript(
                (tiles) => localStorage.setItem("wgw.dev.meetVisibleTiles", tiles),
                TILES,
              );
            }
          },
        }),
      );
    }
    for (const [index, tab] of tabs.entries()) {
      await phoneCallButton(tab.page, index === 0 ? "Meet" : "Join");
    }
    for (const tab of tabs) {
      await tab.page
        .getByRole("button", { name: "Disable audio" })
        .first()
        .evaluate((node) => (node as HTMLButtonElement).click());
    }
    if (CPU_RATE > 1) {
      const cdp = await tabs[0]!.context.newCDPSession(tabs[0]!.page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });
    }
    if (BLOCK_MS > 0) {
      await tabs[0]!.page.evaluate((ms) => {
        window.setInterval(() => {
          const until = performance.now() + ms;
          while (performance.now() < until) {
            // Busy: the page cannot draw or run anything else.
          }
        }, 600);
      }, BLOCK_MS);
    }
    await tabs[0]!.page.waitForTimeout(WAIT_MS);
    const first = await Promise.all(tabs.map((tab) => sample(tab.page)));
    await tabs[0]!.page.waitForTimeout(3000);
    const second = await Promise.all(tabs.map((tab) => sample(tab.page)));
    const shownBefore = await Promise.all(tabs.map((tab) => tiles(tab.page)));
    await tabs[0]!.page.waitForTimeout(2000);
    const shownAfter = await Promise.all(tabs.map((tab) => tiles(tab.page)));
    const shown = shownAfter.map((list, index) =>
      list.map((tile, at) => ({
        ...tile,
        fps: tile.video
          ? (tile.video.frames - (shownBefore[index]![at]?.video?.frames ?? 0)) / 2
          : null,
      })),
    );
    // Who is on the other end of each link: the tab whose local ufrag is our remote one.
    const owner = new Map<string, string>();
    second.forEach((links, index) => {
      for (const link of links) owner.set(link.local, tabs[index]!.user);
    });
    const stages = await Promise.all(tabs.map((tab) => stage(tab.page)));
    const result = tabs.map((tab, index) => ({
      user: tab.user,
      stage: stages[index],
      tiles: shown[index],
      links: second[index]!.map((link) => {
        const was = first[index]!.find((row) => row.local === link.local);
        const rate = (now?: number, then?: number) =>
          Math.round((((now ?? 0) - (then ?? 0)) / 3) * 10) / 10;
        return {
          peer: owner.get(link.remote) ?? link.remote,
          state: link.state,
          viewSent: link.viewSent,
          viewHeard: link.viewHeard,
          enc: link.enc,
          senderTrack: link.senderTrack,
          transceivers: link.senders.map((x) => {
            const then = was?.senders.find((y) => y.mid === x.mid);
            return {
              mid: x.mid,
              dir: x.dir,
              track: x.track,
              active: x.active,
              scale: x.scale,
              outFps: Math.round(((x.outFrames - (then?.outFrames ?? 0)) / 3) * 10) / 10,
              inFps: Math.round(((x.inFrames - (then?.inFrames ?? 0)) / 3) * 10) / 10,
            };
          }),
          outKbps: Math.round((((link.out?.bytes ?? 0) - (was?.out?.bytes ?? 0)) * 8) / 3 / 1000),
          outFps: rate(link.out?.frames, was?.out?.frames),
          outHeight: link.out?.height ?? 0,
          inKbps: Math.round((((link.in?.bytes ?? 0) - (was?.in?.bytes ?? 0)) * 8) / 3 / 1000),
          inFps: rate(link.in?.frames, was?.in?.frames),
          inHeight: link.in?.height ?? 0,
        };
      }),
    }));
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(
      OUT,
      `${JSON.stringify({ people: PEOPLE, view: VIEW, tiles: TILES, cpuRate: CPU_RATE, blockMs: BLOCK_MS, result }, null, 2)}\n`,
    );
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await deleteTeam(group).catch(() => {});
  }
});

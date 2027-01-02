// Shared by the Meet video hint specs (#2463): a Team channel for N people, a
// signed-in call tab that keeps its peer connections, and per-link WebRTC stats
// matched across tabs by ICE ufrag.
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { adminAddTeamMember, adminCreateTeam, adminCreateUser, ensureAdmin } from "./admin-jmap";
import { api, openUser, OWNER, passwordFor } from "./live-matrix";
import { setTeamAdmin } from "./teams-jmap";

/** 200/201, or 400 "already …" for something a previous run created. */
function ensureCreated(res: { status: number; json: unknown }, what: string): void {
  if (res.status === 200 || res.status === 201 || res.status === 204) return;
  const error = (res.json as { error?: string } | null)?.error ?? "";
  if (res.status === 400 && /already/i.test(error)) return;
  throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
}

/** Accounts e2e-hint-1 … e2e-hint-N, created once and reused by later runs. */
export async function hintUsers(count: number): Promise<string[]> {
  const users: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const username = `e2e-hint-${i}`;
    ensureAdmin(
      await adminCreateUser(OWNER, {
        username,
        password: passwordFor(username),
        displayName: `Hint ${i}`,
        email: `${username}@example.test`,
      }),
      `create ${username}`,
      { allowExisting: true },
    );
    users.push(username);
  }
  return users;
}

/** A fresh Team of `members` (owner included) with one channel. */
export async function teamChannel(group: string, members: readonly string[]): Promise<string> {
  ensureAdmin(await adminCreateTeam(OWNER, group, group), "create group", {
    allowExisting: true,
  });
  for (const member of new Set([OWNER, ...members])) {
    ensureAdmin(await adminAddTeamMember(OWNER, group, member), `add ${member}`);
  }
  ensureCreated(await setTeamAdmin(OWNER, group, OWNER, true), "team admin");
  const created = await api(OWNER, "POST", "/chat/channels", {
    name: group,
    kind: "channel",
    groupSlug: group,
  });
  if (created.status !== 201) throw new Error(`Create channel ${created.status}`);
  return (created.json as { id: string }).id;
}

export function tapPeerConnections(): void {
  const connections: RTCPeerConnection[] = [];
  (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs = connections;
  const Native = window.RTCPeerConnection;
  const Tapped = function (this: unknown, ...args: ConstructorParameters<typeof Native>) {
    const connection = new Native(...args);
    connections.push(connection);
    return connection;
  } as unknown as typeof RTCPeerConnection;
  Tapped.prototype = Native.prototype;
  Object.setPrototypeOf(Tapped, Native);
  window.RTCPeerConnection = Tapped;
  // Every view hint this tab sends, with the time it left.
  const views: unknown[] = [];
  (window as unknown as { __views: unknown[] }).__views = views;
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: never) {
    const text =
      typeof data === "string"
        ? data
        : ArrayBuffer.isView(data) || (data as unknown) instanceof ArrayBuffer
          ? new TextDecoder().decode(data as ArrayBuffer)
          : "";
    if (text.includes('"t":"view"')) {
      views.push({ at: Math.round(performance.now()), frame: text });
    }
    return send.call(this, data);
  };
}

/** The view hints a tab has sent so far. */
export async function sentViews(page: Page): Promise<unknown[]> {
  return page.evaluate(() => (window as unknown as { __views?: unknown[] }).__views ?? []);
}

export type CallTab = { user: string; page: Page; context: BrowserContext };

/**
 * A signed-in tab on the channel, camera and mic allowed, that keeps every
 * peer connection it opens. `baseURL` picks the app build (main or branch).
 */
export async function openCallTab(
  browser: Browser,
  user: string,
  channelId: string,
  options: {
    baseURL?: string;
    viewport?: { width: number; height: number };
    dpr?: number;
    /** Runs before the first page opens, for example to add an init script. */
    beforeOpen?: (context: BrowserContext) => Promise<void>;
  } = {},
): Promise<CallTab> {
  const context = await openUser(browser, user, {
    baseURL: options.baseURL,
    viewport: options.viewport,
    deviceScaleFactor: options.dpr,
  });
  await context.grantPermissions(["camera", "microphone"]);
  await context.addInitScript(tapPeerConnections);
  await options.beforeOpen?.(context);
  const page = await context.newPage();
  await page.goto(`/meet/channels/${channelId}`);
  return { user, page, context };
}

export type OutboundVideo = {
  bytes: number;
  width: number;
  height: number;
  framesEncoded: number;
  encodeTime: number;
  keyFrames: number;
  /** Keyframes the receiver asked for (PLI and FIR), for example after loss. */
  keyFrameRequests: number;
};

export type InboundVideo = {
  bytes: number;
  width: number;
  height: number;
  framesDecoded: number;
  decodeTime: number;
  keyFrames: number;
  freezes: number;
  freezeSeconds: number;
};

export type SendParams = {
  scale?: number;
  maxBitrate?: number;
  maxFramerate?: number;
  active?: boolean;
};

export type LinkStats = {
  /** Local and remote ICE ufrag: the same link on the other tab has them swapped. */
  local: string;
  remote: string;
  state: RTCPeerConnectionState;
  out: OutboundVideo | null;
  in: InboundVideo | null;
  /** Audio bytes received over this link. */
  audioBytesIn: number;
  params: SendParams | null;
};

/** One entry per live media connection on this tab. */
export async function linkStats(page: Page): Promise<LinkStats[]> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const ufrag = (sdp: string | undefined) => /a=ice-ufrag:(\S+)/.exec(sdp ?? "")?.[1] ?? "";
    const out: LinkStats[] = [];
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      if (!pc.getTransceivers().some((t) => t.receiver.track?.kind === "video")) continue;
      const entry: LinkStats = {
        local: ufrag(pc.localDescription?.sdp),
        remote: ufrag(pc.remoteDescription?.sdp),
        state: pc.connectionState,
        out: null,
        in: null,
        audioBytesIn: 0,
        params: null,
      };
      const report = await pc.getStats();
      report.forEach((r: Record<string, unknown>) => {
        if (r.type === "outbound-rtp" && r.kind === "video") {
          entry.out = {
            bytes: Number(r.bytesSent ?? 0),
            width: Number(r.frameWidth ?? 0),
            height: Number(r.frameHeight ?? 0),
            framesEncoded: Number(r.framesEncoded ?? 0),
            encodeTime: Number(r.totalEncodeTime ?? 0),
            keyFrames: Number(r.keyFramesEncoded ?? 0),
            keyFrameRequests: Number(r.pliCount ?? 0) + Number(r.firCount ?? 0),
          };
        }
        if (r.type === "inbound-rtp" && r.kind === "audio") {
          entry.audioBytesIn += Number(r.bytesReceived ?? 0);
        }
        if (r.type === "inbound-rtp" && r.kind === "video") {
          entry.in = {
            bytes: Number(r.bytesReceived ?? 0),
            width: Number(r.frameWidth ?? 0),
            height: Number(r.frameHeight ?? 0),
            framesDecoded: Number(r.framesDecoded ?? 0),
            decodeTime: Number(r.totalDecodeTime ?? 0),
            keyFrames: Number(r.keyFramesDecoded ?? 0),
            freezes: Number(r.freezeCount ?? 0),
            freezeSeconds: Number(r.totalFreezesDuration ?? 0),
          };
        }
      });
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      const encoding = sender?.getParameters().encodings?.[0];
      if (encoding) {
        entry.params = {
          scale: encoding.scaleResolutionDownBy,
          maxBitrate: encoding.maxBitrate,
          maxFramerate: encoding.maxFramerate,
          active: encoding.active,
        };
      }
      out.push(entry);
    }
    return out;
  });
}

/** The link on `from` whose other end is on `to`. */
export function linkBetween(
  from: LinkStats[],
  to: LinkStats[],
): { here: LinkStats; there: LinkStats } | null {
  for (const here of from) {
    const there = to.find((link) => link.local === here.remote && link.remote === here.local);
    if (there) return { here, there };
  }
  return null;
}

/** Connected media links on this tab that decode frames. */
export async function decodingLinks(page: Page, minFrames = 10): Promise<number> {
  const links = await linkStats(page);
  return links.filter(
    (link) => link.state === "connected" && (link.in?.framesDecoded ?? 0) > minFrames,
  ).length;
}

/** Click a call button; a cold dev server can still be loading the channel, so reload once. */
export async function clickCallButton(tab: CallTab, name: string): Promise<void> {
  const button = () => tab.page.getByRole("button", { name, exact: true }).first();
  try {
    await button().click({ timeout: 30_000 });
  } catch {
    await tab.page.reload();
    await button().click({ timeout: 30_000 });
  }
  await tab.page.getByRole("button", { name: "Leave" }).waitFor({ timeout: 30_000 });
}

/** The owner starts the call; everyone else joins, one after the other. */
export async function startCall(tabs: readonly CallTab[]): Promise<void> {
  const [first, ...rest] = tabs;
  if (!first) return;
  await clickCallButton(first, "Meet");
  for (const tab of rest) await clickCallButton(tab, "Join");
}

/** Inbound audio bytes over every live connection on this tab. */
export async function inboundAudioBytes(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    let bytes = 0;
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type === "inbound-rtp" && r.kind === "audio") bytes += Number(r.bytesReceived ?? 0);
      });
    }
    return bytes;
  });
}

/**
 * Hide or show a call tab. Chromium under Playwright never reports a page as
 * hidden: not with another tab in front, not with its window minimized, not
 * headed. So the page's visibility state is set here and the event the
 * browser would fire is dispatched; everything after that is the real code.
 */
export async function setTabHidden(tab: CallTab, hidden: boolean): Promise<void> {
  await tab.page.evaluate((value) => {
    const state = value ? "hidden" : "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

export async function visibility(page: Page): Promise<DocumentVisibilityState> {
  return page.evaluate(() => document.visibilityState);
}

/** Why an encoder sends less than asked: capture size and WebRTC's own limit reason, per link. */
export async function encoderLimits(page: Page): Promise<unknown[]> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const out: unknown[] = [];
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      const track = pc.getSenders().find((s) => s.track?.kind === "video")?.track;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type !== "outbound-rtp" || r.kind !== "video") return;
        out.push({
          capture: track ? { w: track.getSettings().width, h: track.getSettings().height } : null,
          sent: { w: r.frameWidth, h: r.frameHeight },
          limit: r.qualityLimitationReason,
          durations: r.qualityLimitationDurations,
          resolutionChanges: r.qualityLimitationResolutionChanges,
          targetBitrate: r.targetBitrate,
        });
      });
    }
    return out;
  });
}

// Shared by the relay tree specs (#2562): the development override, a tap on
// relay frames, the tree's own state, and which track a tile plays.
import type { BrowserContext, Page } from "@playwright/test";
import { adminDeleteTeam } from "./admin-jmap";
import { api, OWNER } from "./live-matrix";

/** Same key as `MEET_RELAY_DEV_OVERRIDE_KEY` in `meet-relay-stats.ts`. */
const OVERRIDE_KEY = "wgw.dev.meetRelayTree";

export type RelayTreeState = {
  me: string | null;
  relays: Record<string, string[]>;
  acked: Record<string, string>;
  relayingFor: string | null;
  served: Record<string, { relay: string; swapped: boolean }>;
  /** The frames carrier (#2634), on development and edge builds. */
  frames: {
    sending: { targets: string[]; encoding: boolean; links: string[] };
    relaying: { source: string | null; kids: string[]; links: string[] };
    planFrames: boolean;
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
  await adminDeleteTeam(OWNER, group).catch(() => {});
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
        const received: string[] = [];
        const w = window as unknown as { __relayFrames: string[]; __relayFramesIn: string[] };
        w.__relayFrames = sent;
        w.__relayFramesIn = received;
        // Relay frames only, with the wall-clock time (ms, last 6 digits) so pages line up.
        const relayText = (payload: unknown): string | null => {
          let text = "";
          if (typeof payload === "string") text = payload;
          else if (payload instanceof ArrayBuffer) text = new TextDecoder().decode(payload);
          else if (ArrayBuffer.isView(payload)) text = new TextDecoder().decode(payload);
          const at = text.indexOf('{"t":"relay-');
          return at < 0 ? null : `${Date.now() % 1_000_000} ${text.slice(at)}`;
        };
        const send = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: never) {
          const text = relayText(data);
          if (text) sent.push(text);
          return send.call(this, data);
        };
        const onmessage = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, "onmessage");
        Object.defineProperty(RTCDataChannel.prototype, "onmessage", {
          ...onmessage,
          set(this: RTCDataChannel, handler: ((event: MessageEvent) => void) | null) {
            const wrapped =
              handler &&
              ((event: MessageEvent) => {
                const text = relayText(event.data);
                if (text) received.push(text);
                handler.call(this, event);
              });
            onmessage?.set?.call(this, wrapped);
          },
        });
      },
      { key: OVERRIDE_KEY, on: override },
    );
  };
}

/** The tree's state on this tab, or null when no tree runs. */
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

/** Relay frames this tab received, each prefixed with the time it arrived. */
export async function relayFramesIn(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __relayFramesIn?: string[] }).__relayFramesIn ?? [],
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
  /**
   * `direct`: the first video receiver of a connection; `relayed`: a later one
   * (the relay slot), or a track that no connection receives: the frames
   * carrier's decoded track (#2634).
   */
  source: "direct" | "relayed" | "none";
  frames: number;
};

/** Where the video in `name`'s tile comes from, and how many frames it has shown. */
export async function tileSource(page: Page, name: string): Promise<TileSource> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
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
    // Not received on any connection: rendered from encoded frames.
    if (track.readyState === "live") return { source: "relayed" as const, frames };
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
  const unpin = page.getByRole("button", { name: `Unpin ${name}`, exact: true }).first();
  // The first person in a call can take over 25 s to reconnect to everyone on
  // a busy Mac; until then their tile is missing and a 15 s locator gives up.
  await page
    .getByRole("button", { name: `Pin ${name}`, exact: true })
    .first()
    .waitFor({ state: "attached", timeout: 60_000 });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const pin = page.getByRole("button", { name: `Pin ${name}`, exact: true }).first();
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

/** Close the call's chat panel, so the stage has room for every tile. */
export async function closeCallChat(page: Page): Promise<void> {
  const close = page.getByRole("button", { name: "Close chat" }).filter({ visible: true });
  if (await close.count()) await close.first().click();
}

/** Turn this tab's camera off in the call. */
export async function cameraOff(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Disable video" }).click();
  await page.getByRole("button", { name: "Enable video" }).waitFor({ timeout: 15_000 });
}

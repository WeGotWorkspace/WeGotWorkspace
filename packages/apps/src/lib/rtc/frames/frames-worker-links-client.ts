import type { FramesFan, FramesFanOutStats } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesLinkRemote } from "@/lib/rtc/frames/frames-link";
import type {
  FramesLinkOutStats,
  FramesOutFrame,
  FramesOutView,
} from "@/lib/rtc/frames/frames-link-out";
import type { FramesReceiverStats, FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import type {
  FramesKeyUpstreamStats,
  FramesUpstreamAskReason,
} from "@/lib/rtc/frames/frames-recovery";
import type { FramesVideoInPath } from "@/lib/rtc/frames/frames-video-in";
import type { FramesVideoInCoreView } from "@/lib/rtc/frames/frames-video-in-core";
import type {
  FramesFaultsCall,
  FramesLinksFromWorker,
  FramesLinksToWorker,
  FramesWorkerFanView,
  FramesWorkerReport,
} from "@/lib/rtc/frames/frames-worker-links";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The page side of the codec worker's frame channels (#2807,
 * `FramesWorkerLinks`). The frames carrier hands each link's `vkey` and
 * `vdelta` to the worker with `transfer`, and then works through stand-ins
 * that look like what it uses on the page:
 *
 * - `remote(link)` for `FramesLink`: announced indexes and one stand-in
 *   sender per outgoing stream;
 * - `newFan` for the sender's and the relay's fan-outs;
 * - `videoInPath` for `FramesVideoIn`, whose receivers and rung gate then run
 *   next to the decoder.
 *
 * The stand-ins send what the page decides and show what the worker last
 * reported (`wl-report`, every 250 ms at most).
 */

/** The part of the codec `Worker` this client uses; a test passes a fake. */
export type FramesLinksPort = {
  postMessage(message: FramesLinksToWorker, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

export type FramesWorkerLinkHandlers = {
  /** `vkey` and `vdelta` are open in the worker. */
  onReady: () => void;
  /** A receiver in the worker asks to send this on the link's `vctl`. */
  onControl: (text: string) => void;
};

const zeroOutStats = (): FramesLinkOutStats => ({
  frames: 0,
  keys: 0,
  bytes: 0,
  paced: [0, 0, 0],
  chain: 0,
  waitKey: 0,
  keyAsks: 0,
  rateKbps: null,
});

const zeroUpstream = (): FramesKeyUpstreamStats => ({
  asks: 0,
  sent: 0,
  absorbed: 0,
  retries: 0,
});

/** The worker's sender of one outgoing stream on one link. */
export class FramesWorkerOut implements FramesOutView {
  waitingForKey = true;
  stats: FramesLinkOutStats = zeroOutStats();
  private queuedBytes = 0;

  constructor(
    private readonly client: FramesWorkerLinksClient,
    readonly link: number,
    readonly idx: number,
  ) {}

  queued(): number {
    return this.queuedBytes;
  }

  keyWanted(_now: number): void {
    this.waitingForKey = true;
    this.client.post({ t: "wl-out-key", link: this.link, idx: this.idx });
  }

  /** @internal */
  apply(view: { waitingForKey: boolean; stats: FramesLinkOutStats; queued: number }): void {
    this.waitingForKey = view.waitingForKey;
    this.stats = view.stats;
    this.queuedBytes = view.queued;
  }
}

/** A fan-out whose `FramesFanOut` runs in the worker. */
export class FramesWorkerFan implements FramesFan {
  stats: FramesFanOutStats = { frames: 0, keyAsks: 0, keyAsksHeld: 0 };
  upstreamStats: FramesKeyUpstreamStats = zeroUpstream();
  /** The worker's last word on its feeding index, ms ago when it reported. */
  last: Pick<FramesWorkerFanView, "lastAgo" | "runAgo"> = { lastAgo: null, runAgo: null };
  private readonly outs = new Map<string, FramesWorkerOut>();

  constructor(
    private readonly client: FramesWorkerLinksClient,
    readonly id: number,
    readonly askUpstream: (reason: FramesUpstreamAskReason) => void,
  ) {
    client.post({ t: "wl-fan-open", fan: id });
  }

  /** Relay: frames of `idx` on `link` feed this fan in the worker; null: none. */
  feed(link: number | null, idx: number | null): void {
    this.client.post({ t: "wl-fan-feed", fan: this.id, link, idx });
  }

  latestKey(): FramesOutFrame | null {
    return null;
  }

  ids(): string[] {
    return [...this.outs.keys()];
  }

  get(id: string): FramesOutView | undefined {
    return this.outs.get(id);
  }

  add(id: string, link: FramesOutView): void {
    // One call, one kind: only the worker's senders reach a worker fan.
    if (!(link instanceof FramesWorkerOut)) return;
    this.outs.set(id, link);
    this.client.post({ t: "wl-fan-add", fan: this.id, id, link: link.link, idx: link.idx });
  }

  remove(id: string): void {
    if (!this.outs.delete(id)) return;
    this.client.post({ t: "wl-fan-remove", fan: this.id, id });
  }

  push(frame: FramesOutFrame): void {
    const { key, layer, seq, ref, pieces } = frame;
    this.client.post({ t: "wl-fan-push", fan: this.id, frame: { key, layer, seq, ref, pieces } });
  }

  askKey(reason: FramesUpstreamAskReason): void {
    this.client.post({ t: "wl-fan-ask", fan: this.id, reason });
  }

  /** The worker ticks its fans on `wl-tick`. */
  tick(): void {}

  reset(): void {
    this.client.post({ t: "wl-fan-reset", fan: this.id });
  }

  clear(): void {
    this.outs.clear();
    this.client.post({ t: "wl-fan-clear", fan: this.id });
  }

  close(): void {
    this.outs.clear();
    this.client.forgetFan(this.id);
    this.client.post({ t: "wl-fan-close", fan: this.id });
  }

  /** @internal */
  keyed(id: string): void {
    const out = this.outs.get(id);
    if (out) out.waitingForKey = false;
  }

  /** @internal */
  apply(view: FramesWorkerFanView): void {
    this.stats = view.stats;
    this.upstreamStats = view.up;
    this.last = { lastAgo: view.lastAgo, runAgo: view.runAgo };
    for (const [id, out] of this.outs) {
      const reported = view.outs[id];
      if (reported) out.apply(reported);
    }
  }
}

/**
 * The frame path of one decode slot in the worker. Which rungs have which
 * index is what this page announced and dropped; the worker's own counters
 * come with each report.
 */
class FramesWorkerVideoInPath implements FramesVideoInPath {
  private readonly idxs = new Map<FramesRung, number>();
  private view: FramesVideoInCoreView = { handed: 0, spanned: 0, shown: null, rungs: [], rx: {} };
  private closed = false;

  constructor(
    private readonly client: FramesWorkerLinksClient,
    private readonly slot: number,
    link: number,
    first: { idx: number; rung: FramesRung },
  ) {
    this.idxs.set(first.rung, first.idx);
    client.post({ t: "wl-in-open", slot, link, idx: first.idx, rung: first.rung });
  }

  get handed(): number {
    return this.view.handed;
  }

  get spanned(): number {
    return this.view.spanned;
  }

  get shownRung(): FramesRung | null {
    return this.view.shown;
  }

  get rungStats(): Record<string, FramesReceiverStats> {
    return this.view.rx;
  }

  idxOf(rung: FramesRung): number | null {
    return this.idxs.get(rung) ?? null;
  }

  rungs(): FramesRung[] {
    return [...this.idxs.keys()];
  }

  announce(info: FramesStreamInfo, rung: FramesRung = 0, idx?: number): void {
    if (this.closed) return;
    if (idx !== undefined) this.idxs.set(rung, idx);
    else if (!this.idxs.has(rung)) return;
    this.client.post({ t: "wl-in-announce", slot: this.slot, info, rung, idx });
  }

  /** Frames go to the worker's receivers; none reach the page. */
  push(): void {}

  want(rung: FramesRung): void {
    this.client.post({ t: "wl-in-want", slot: this.slot, rung });
  }

  dropRung(rung: FramesRung): void {
    if (!this.idxs.delete(rung)) return;
    this.client.post({ t: "wl-in-drop", slot: this.slot, rung });
  }

  /** The worker resets its receivers on a decoder error by itself. */
  decoderError(): void {}

  /** The worker ticks its receivers on `wl-tick`. */
  tick(): void {}

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.client.forgetIn(this.slot);
    this.client.post({ t: "wl-in-close", slot: this.slot });
  }

  /** @internal */
  apply(view: FramesVideoInCoreView): void {
    this.view = view;
  }
}

export class FramesWorkerLinksClient {
  private readonly port: FramesLinksPort;
  private readonly links = new Map<number, FramesWorkerLinkHandlers>();
  private readonly fans = new Map<number, FramesWorkerFan>();
  private readonly ins = new Map<number, FramesWorkerVideoInPath>();
  private readonly reportListeners = new Set<(report: FramesWorkerReport | null) => void>();
  private nextLink = 1;
  private nextFan = 1;
  private readonly listener = (event: MessageEvent): void => this.receive(event.data);

  constructor(port: FramesLinksPort) {
    this.port = port;
    port.addEventListener("message", this.listener);
  }

  /** @internal */
  post(message: FramesLinksToWorker, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }

  /**
   * Hand `key` and `delta` to the worker; their link number, or null when
   * the browser cannot transfer an `RTCDataChannel`. Nothing was sent then,
   * and the channels are still the page's.
   */
  transfer(
    peer: string,
    channels: { key: RTCDataChannel; delta: RTCDataChannel },
    handlers: FramesWorkerLinkHandlers,
    options: { faults: boolean },
  ): number | null {
    const link = this.nextLink++;
    const { key, delta } = channels;
    this.links.set(link, handlers);
    try {
      this.post({ t: "wl-open", link, peer, key, delta, faults: options.faults }, [
        key as unknown as Transferable,
        delta as unknown as Transferable,
      ]);
    } catch {
      // DataCloneError: RTCDataChannel is not transferable in this browser.
      this.links.delete(link);
      return null;
    }
    return link;
  }

  /** `FramesLink`'s view of worker link `link`. */
  remote(link: number): FramesLinkRemote {
    return {
      announce: (idx) => this.post({ t: "wl-announce", link, idx }),
      openOut: (idx) => new FramesWorkerOut(this, link, idx),
      close: () => this.closeLink(link),
    };
  }

  /** Close worker link `link` and its channels; again is a no-op. */
  closeLink(link: number): void {
    if (!this.links.delete(link)) return;
    this.post({ t: "wl-close", link });
  }

  newFan(askUpstream: (reason: FramesUpstreamAskReason) => void): FramesWorkerFan {
    const fan = new FramesWorkerFan(this, this.nextFan++, askUpstream);
    this.fans.set(fan.id, fan);
    return fan;
  }

  /** `FramesVideoIn`'s frame path for decode slot `slot`, fed from worker link `link`. */
  videoInPath(
    slot: number,
    link: number,
    first: { idx: number; rung: FramesRung },
  ): FramesVideoInPath {
    const path = new FramesWorkerVideoInPath(this, slot, link, first);
    this.ins.set(slot, path);
    return path;
  }

  /** The carrier's timer: the worker ticks reassembly, receivers and fans, and reports. */
  tick(): void {
    this.post({ t: "wl-tick" });
  }

  faults(call: FramesFaultsCall): void {
    this.post({ t: "wl-faults", call });
  }

  /** After each report, and after a child link got its keyframe (`null` then). */
  onReport(listener: (report: FramesWorkerReport | null) => void): () => void {
    this.reportListeners.add(listener);
    return () => this.reportListeners.delete(listener);
  }

  /** @internal */
  forgetFan(id: number): void {
    this.fans.delete(id);
  }

  /** @internal */
  forgetIn(slot: number): void {
    this.ins.delete(slot);
  }

  close(): void {
    for (const link of [...this.links.keys()]) this.closeLink(link);
    this.port.removeEventListener("message", this.listener);
    this.reportListeners.clear();
  }

  private receive(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const message = raw as FramesLinksFromWorker;
    switch (message.t) {
      case "wl-ready":
        this.links.get(message.link)?.onReady();
        return;
      case "wl-ctl":
        this.links.get(message.link)?.onControl(message.text);
        return;
      case "wl-fan-up":
        this.fans.get(message.fan)?.askUpstream(message.reason);
        return;
      case "wl-keyed":
        this.fans.get(message.fan)?.keyed(message.id);
        // Never inside the caller's own step: a fake port answers at once.
        queueMicrotask(() => {
          for (const listener of this.reportListeners) listener(null);
        });
        return;
      case "wl-report":
        this.applyReport(message.report);
        return;
    }
  }

  private applyReport(report: FramesWorkerReport): void {
    for (const [slot, view] of Object.entries(report.ins)) this.ins.get(Number(slot))?.apply(view);
    for (const [id, view] of Object.entries(report.fans)) this.fans.get(Number(id))?.apply(view);
    for (const listener of this.reportListeners) listener(report);
  }
}

/** Set to "off" in localStorage to keep the frame channels on the page, for before/after runs. */
export const FRAMES_WORKER_LINKS_SWITCH = "wgw-frames-worker-links";

/**
 * Whether this browser can hand an `RTCDataChannel` to the codec worker:
 * tried once per call on a throwaway channel, so the call picks one path
 * before its first link opens (#2807). A transfer that throws sent nothing.
 */
export function framesCanTransferChannels(port: FramesLinksPort): boolean {
  if (typeof RTCPeerConnection !== "function") return false;
  try {
    if (globalThis.localStorage?.getItem(FRAMES_WORKER_LINKS_SWITCH) === "off") return false;
  } catch {
    // No storage here: the switch counts as on.
  }
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection();
    const channel = pc.createDataChannel("probe", { negotiated: true, id: 1000 });
    port.postMessage({ t: "wl-probe", channel }, [channel as unknown as Transferable]);
    return true;
  } catch {
    return false;
  } finally {
    pc?.close();
  }
}

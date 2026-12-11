import { FramesFanOut, type FramesFanOutStats } from "@/lib/rtc/frames/frames-fan-out";
import { FramesFaultHooks, type FramesFaultsCall } from "@/lib/rtc/frames/frames-faults";
import {
  FramesLinkOut,
  type FramesLinkOutStats,
  type FramesOutFrame,
  type FramesSendChannel,
} from "@/lib/rtc/frames/frames-link-out";
import { FramesReassembler, type FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesDecodeInput, FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import type {
  FramesKeyUpstreamStats,
  FramesUpstreamAskReason,
} from "@/lib/rtc/frames/frames-recovery";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  FramesVideoInCore,
  type FramesVideoInCoreView,
} from "@/lib/rtc/frames/frames-video-in-core";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The frame channels of a call inside the codec worker (#2807). Where the
 * browser can transfer an `RTCDataChannel`, the page hands each link's `vkey`
 * and `vdelta` here before anything reads them, and keeps `vctl`. This class
 * is then the only reader and writer of those channels:
 *
 * - **In:** pieces are reassembled per link (`FramesReassembler`). The page
 *   names which index of a link feeds which decode slot (`wl-in-*`); each slot
 *   runs a `FramesVideoInCore` here (receivers, rung gate) that decodes
 *   straight into the decode half of this worker, so a frame never crosses to
 *   the page. A frame of an index without a route is dropped.
 * - **Relay and own camera out:** the page's fans have their real
 *   `FramesFanOut` here (`wl-fan-*`), with one `FramesLinkOut` per child link
 *   that paces and thins as on the page. A relay fan is fed by an inbound
 *   index (`wl-fan-feed`), so forwarded pieces never leave the worker; the
 *   page's own encoded frames come in with `wl-fan-push`.
 * - **Back to the page:** key asks of the receivers to send on `vctl`
 *   (`wl-ctl`), keyframe asks of a fan to pass upstream (`wl-fan-up`), a
 *   child link's first keyframe after it waited for one (`wl-keyed`, which
 *   ends a rung switch), and on every tick at most every 250 ms what the page
 *   reads for stats, the relay child's stall check and the relay's rung
 *   bookkeeping (`wl-report`).
 *
 * The page decides everything else: trust, rungs, announces, the clock.
 */

export type { FramesFaultsCall };

/** Page → worker. `link`, `slot` and `fan` are numbers the page hands out. */
export type FramesLinksToWorker =
  /** The page tried a transfer to learn whether it works (`framesCanTransferChannels`). */
  | { t: "wl-probe"; channel: RTCDataChannel }
  | {
      t: "wl-open";
      link: number;
      /** The remote's id, for the development fault hooks. */
      peer: string;
      key: RTCDataChannel;
      delta: RTCDataChannel;
      /** Outgoing pieces obey the development fault hooks. */
      faults: boolean;
    }
  | { t: "wl-close"; link: number }
  /** Index `idx` of a link names a stream now, or another one: reassembly starts over. */
  | { t: "wl-announce"; link: number; idx: number }
  /** Decode slot `slot` gets its frames from `link`, first from `idx` as `rung`. */
  | { t: "wl-in-open"; slot: number; link: number; idx: number; rung: FramesRung }
  | {
      t: "wl-in-announce";
      slot: number;
      info: FramesStreamInfo;
      rung: FramesRung;
      idx?: number;
    }
  | { t: "wl-in-want"; slot: number; rung: FramesRung }
  | { t: "wl-in-drop"; slot: number; rung: FramesRung }
  | { t: "wl-in-close"; slot: number }
  | { t: "wl-fan-open"; fan: number }
  /** A relay fan's frames come from `idx` of `link`; null: from no index. */
  | { t: "wl-fan-feed"; fan: number; link: number | null; idx: number | null }
  /** Child `id` gets the fan's stream as index `idx` on `link`. */
  | { t: "wl-fan-add"; fan: number; id: string; link: number; idx: number }
  | { t: "wl-fan-remove"; fan: number; id: string }
  | { t: "wl-fan-push"; fan: number; frame: FramesOutFrame }
  | { t: "wl-fan-ask"; fan: number; reason: FramesUpstreamAskReason }
  | { t: "wl-fan-reset"; fan: number }
  | { t: "wl-fan-clear"; fan: number }
  | { t: "wl-fan-close"; fan: number }
  /** The far side of `link` asked for a keyframe of this side's stream `idx`. */
  | { t: "wl-out-key"; link: number; idx: number }
  | { t: "wl-tick" }
  | { t: "wl-faults"; call: FramesFaultsCall };

/** One child link of a fan, as the page reads it. */
export type FramesWorkerOutView = {
  waitingForKey: boolean;
  stats: FramesLinkOutStats;
  queued: number;
};

export type FramesWorkerFanView = {
  stats: FramesFanOutStats;
  up: FramesKeyUpstreamStats;
  /** Frames of the feeding index passed to the fan, ms ago: the latest, and the current run's first. */
  lastAgo: number | null;
  runAgo: number | null;
  outs: Record<string, FramesWorkerOutView>;
};

export type FramesWorkerReport = {
  ins: Record<number, FramesVideoInCoreView>;
  fans: Record<number, FramesWorkerFanView>;
};

/** Worker → page. */
export type FramesLinksFromWorker =
  | { t: "wl-ready"; link: number }
  /** Send `text` on `link`'s `vctl`. */
  | { t: "wl-ctl"; link: number; text: string }
  | { t: "wl-fan-up"; fan: number; reason: FramesUpstreamAskReason }
  /** Child `id` of `fan` got a keyframe after it waited for one. */
  | { t: "wl-keyed"; fan: number; id: string }
  | { t: "wl-report"; report: FramesWorkerReport };

export type FramesWorkerLinksDeps = {
  post: (message: FramesLinksFromWorker) => void;
  /** Hand one decodable frame to decode slot `slot` of this worker. */
  decode: (slot: number, frame: FramesDecodeInput) => void;
  now?: () => number;
  /** Fault hooks for the development build; made on the first link that asks for them. */
  faults?: () => FramesFaultHooks;
};

/** At most this often the page gets a report. */
export const FRAMES_WORKER_REPORT_MS = 250;

type Link = {
  peer: string;
  key: RTCDataChannel;
  delta: RTCDataChannel;
  /** What `FramesLinkOut` sends on: the channels, or their fault-hook wrappers. */
  sendKey: FramesSendChannel;
  sendDelta: FramesSendChannel;
  reassembler: FramesReassembler;
  onPiece: (event: MessageEvent) => void;
  onOpen: () => void;
  ready: boolean;
};

type Fan = {
  fan: FramesFanOut;
  feed: { link: number; idx: number } | null;
  /** Each child's sender, with the link and index it sends on. */
  outs: Map<string, { link: number; idx: number; out: FramesLinkOut }>;
  lastAt: number | null;
  runAt: number | null;
};

type In = { link: number; core: FramesVideoInCore };

const isLinksMessage = (message: unknown): message is FramesLinksToWorker =>
  typeof message === "object" &&
  message !== null &&
  typeof (message as { t?: unknown }).t === "string" &&
  (message as { t: string }).t.startsWith("wl-");

export class FramesWorkerLinks {
  private readonly deps: FramesWorkerLinksDeps;
  private readonly now: () => number;
  private readonly links = new Map<number, Link>();
  private readonly fans = new Map<number, Fan>();
  private readonly ins = new Map<number, In>();
  private faultHooks: FramesFaultHooks | null = null;
  private reportedAt = Number.NEGATIVE_INFINITY;

  constructor(deps: FramesWorkerLinksDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
  }

  /** Handles a `wl-*` message; false for any other, which the codec worker passes on. */
  handle(message: unknown): boolean {
    if (!isLinksMessage(message)) return false;
    switch (message.t) {
      case "wl-probe":
        message.channel.close();
        break;
      case "wl-open":
        this.open(message);
        break;
      case "wl-close":
        this.close(message.link);
        break;
      case "wl-announce":
        this.links.get(message.link)?.reassembler.announce(message.idx);
        break;
      case "wl-in-open":
        this.openIn(message.slot, message.link, message.idx, message.rung);
        break;
      case "wl-in-announce":
        this.ins.get(message.slot)?.core.announce(message.info, message.rung, message.idx);
        break;
      case "wl-in-want":
        this.ins.get(message.slot)?.core.want(message.rung);
        break;
      case "wl-in-drop":
        this.ins.get(message.slot)?.core.dropRung(message.rung);
        break;
      case "wl-in-close":
        this.ins.get(message.slot)?.core.close();
        this.ins.delete(message.slot);
        break;
      case "wl-fan-open":
        this.openFan(message.fan);
        break;
      case "wl-fan-feed": {
        const fan = this.fans.get(message.fan);
        if (!fan) break;
        fan.feed =
          message.link === null || message.idx === null
            ? null
            : { link: message.link, idx: message.idx };
        break;
      }
      case "wl-fan-add":
        this.addOut(message.fan, message.id, message.link, message.idx);
        break;
      case "wl-fan-remove":
        this.removeOut(message.fan, message.id);
        break;
      case "wl-fan-push": {
        const fan = this.fans.get(message.fan);
        if (fan) this.push(message.fan, fan, message.frame);
        break;
      }
      case "wl-fan-ask":
        this.fans.get(message.fan)?.fan.askKey(message.reason);
        break;
      case "wl-fan-reset":
        this.fans.get(message.fan)?.fan.reset();
        break;
      case "wl-fan-clear": {
        const fan = this.fans.get(message.fan);
        fan?.fan.clear();
        fan?.outs.clear();
        break;
      }
      case "wl-fan-close":
        this.fans.get(message.fan)?.fan.clear();
        this.fans.delete(message.fan);
        break;
      case "wl-out-key":
        this.outKey(message.link, message.idx);
        break;
      case "wl-tick":
        this.tick();
        break;
      case "wl-faults":
        this.fault(message.call);
        break;
    }
    return true;
  }

  /** The decoder of slot `slot` failed and starts over: its receivers wait for a keyframe. */
  decoderError(slot: number): void {
    this.ins.get(slot)?.core.decoderError();
  }

  /** For tests. */
  get openLinks(): number {
    return this.links.size;
  }

  private open(message: Extract<FramesLinksToWorker, { t: "wl-open" }>): void {
    this.close(message.link);
    const { key, delta } = message;
    key.binaryType = "arraybuffer";
    delta.binaryType = "arraybuffer";
    const linkFaults = message.faults ? this.faults().link(message.peer) : null;
    const id = message.link;
    const link: Link = {
      peer: message.peer,
      key,
      delta,
      sendKey: linkFaults ? linkFaults.wrap(key, { reliable: true }) : key,
      sendDelta: linkFaults ? linkFaults.wrap(delta, { reliable: false }) : delta,
      reassembler: new FramesReassembler(),
      onPiece: (event) => this.piece(id, link, event.data),
      onOpen: () => this.maybeReady(id, link),
      ready: false,
    };
    this.links.set(id, link);
    for (const channel of [key, delta]) {
      channel.addEventListener("message", link.onPiece);
      channel.addEventListener("open", link.onOpen);
    }
    this.maybeReady(id, link);
  }

  private maybeReady(id: number, link: Link): void {
    if (link.ready || this.links.get(id) !== link) return;
    if (link.key.readyState !== "open" || link.delta.readyState !== "open") return;
    link.ready = true;
    this.deps.post({ t: "wl-ready", link: id });
  }

  private close(id: number): void {
    const link = this.links.get(id);
    if (!link) return;
    this.links.delete(id);
    for (const channel of [link.key, link.delta]) {
      channel.removeEventListener("message", link.onPiece);
      channel.removeEventListener("open", link.onOpen);
      try {
        channel.close();
      } catch {
        // Already closed with its connection.
      }
    }
    this.faultHooks?.drop(link.peer);
    for (const fan of this.fans.values()) {
      if (fan.feed?.link === id) fan.feed = null;
      for (const [childId, out] of [...fan.outs]) {
        if (out.link !== id) continue;
        fan.outs.delete(childId);
        fan.fan.remove(childId);
      }
    }
  }

  private openIn(slot: number, linkId: number, idx: number, rung: FramesRung): void {
    this.ins.get(slot)?.core.close();
    const core = new FramesVideoInCore({
      idx,
      rung,
      now: this.now,
      sendControl: (text) => this.deps.post({ t: "wl-ctl", link: linkId, text }),
      decode: (frame) => this.deps.decode(slot, frame),
    });
    this.ins.set(slot, { link: linkId, core });
  }

  private openFan(id: number): void {
    if (this.fans.has(id)) return;
    this.fans.set(id, {
      fan: new FramesFanOut({
        askUpstream: (reason) => this.deps.post({ t: "wl-fan-up", fan: id, reason }),
        now: this.now,
      }),
      feed: null,
      outs: new Map(),
      lastAt: null,
      runAt: null,
    });
  }

  private addOut(fanId: number, childId: string, linkId: number, idx: number): void {
    const fan = this.fans.get(fanId);
    const link = this.links.get(linkId);
    if (!fan || !link) return;
    const out = new FramesLinkOut({
      keyChannel: link.sendKey,
      deltaChannel: link.sendDelta,
      stream: idx,
      askKey: (reason) => fan.fan.askKey(reason),
      latestKey: () => fan.fan.latestKey(),
    });
    fan.outs.set(childId, { link: linkId, idx, out });
    // A new link starts with the retained keyframe when there is one.
    fan.fan.add(childId, out);
    if (!out.waitingForKey) this.deps.post({ t: "wl-keyed", fan: fanId, id: childId });
  }

  private removeOut(fanId: number, childId: string): void {
    const fan = this.fans.get(fanId);
    if (!fan) return;
    fan.outs.delete(childId);
    fan.fan.remove(childId);
  }

  private outKey(linkId: number, idx: number): void {
    const now = this.now();
    for (const fan of this.fans.values()) {
      for (const out of fan.outs.values()) {
        if (out.link === linkId && out.idx === idx) out.out.keyWanted(now);
      }
    }
  }

  private piece(id: number, link: Link, data: unknown): void {
    if (this.links.get(id) !== link) return;
    const now = this.now();
    const frame = link.reassembler.push(data, now);
    if (frame) this.frame(id, frame, now);
  }

  /** A relay forwards what it relays and decodes nothing of it, as on the page. */
  private frame(linkId: number, frame: FramesAssembled, now: number): void {
    let forwarded = false;
    for (const [id, fan] of this.fans) {
      if (fan.feed?.link !== linkId || fan.feed.idx !== frame.stream) continue;
      forwarded = true;
      if (fan.lastAt === null || now - fan.lastAt > FRAMES_TUNING.rungIdleMs) fan.runAt = now;
      fan.lastAt = now;
      this.push(id, fan, frame);
    }
    if (forwarded) return;
    for (const entry of this.ins.values()) {
      if (entry.link !== linkId) continue;
      for (const rung of entry.core.rungs()) {
        if (entry.core.idxOf(rung) === frame.stream) entry.core.push(frame, rung);
      }
    }
  }

  /** Offer a frame to the fan; tell the page which waiting children it gave a keyframe. */
  private push(id: number, fan: Fan, frame: FramesOutFrame): void {
    if (!frame.key) {
      fan.fan.push(frame);
      return;
    }
    const waiting = [...fan.outs].filter(([, entry]) => entry.out.waitingForKey);
    fan.fan.push(frame);
    for (const [childId, entry] of waiting) {
      if (!entry.out.waitingForKey) this.deps.post({ t: "wl-keyed", fan: id, id: childId });
    }
  }

  private tick(): void {
    const now = this.now();
    for (const link of this.links.values()) link.reassembler.expire(now);
    for (const fan of this.fans.values()) fan.fan.tick();
    for (const entry of this.ins.values()) entry.core.tick();
    if (now - this.reportedAt < FRAMES_WORKER_REPORT_MS) return;
    this.reportedAt = now;
    this.deps.post({ t: "wl-report", report: this.report(now) });
  }

  private report(now: number): FramesWorkerReport {
    const ins: FramesWorkerReport["ins"] = {};
    for (const [slot, entry] of this.ins) ins[slot] = entry.core.view();
    const fans: FramesWorkerReport["fans"] = {};
    for (const [id, fan] of this.fans) {
      const outs: Record<string, FramesWorkerOutView> = {};
      for (const [childId, { out }] of fan.outs) {
        outs[childId] = {
          waitingForKey: out.waitingForKey,
          stats: { ...out.stats, paced: [...out.stats.paced] },
          queued: out.queued(),
        };
      }
      fans[id] = {
        stats: { ...fan.fan.stats },
        up: { ...fan.fan.upstreamStats },
        lastAgo: fan.lastAt === null ? null : now - fan.lastAt,
        runAgo: fan.runAt === null ? null : now - fan.runAt,
        outs,
      };
    }
    return { ins, fans };
  }

  private faults(): FramesFaultHooks {
    this.faultHooks ??= this.deps.faults?.() ?? new FramesFaultHooks();
    return this.faultHooks;
  }

  private fault(call: FramesFaultsCall): void {
    const hooks = this.faults();
    if (call.op === "loss") hooks.setLoss(call.share, call.peer);
    else if (call.op === "rate") hooks.setRate(call.kbps, call.peer);
    else hooks.cut(call.ms);
  }
}

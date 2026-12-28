import { FramesLinkSetup, type FramesChannels } from "@/lib/rtc/frames/frames-channels";
import { framesPongText, framesWallNow } from "@/lib/rtc/frames/frames-clock";
import { FramesFanOut, type FramesFan } from "@/lib/rtc/frames/frames-fan-out";
import {
  framesDevFaultHooks,
  framesFaultyLink,
  type FramesFaultHooks,
} from "@/lib/rtc/frames/frames-faults";
import {
  FramesWorkerFan,
  type FramesWorkerLinksClient,
} from "@/lib/rtc/frames/frames-worker-links-client";
import {
  FramesLink,
  type FramesClockMessage,
  type FramesInStream,
  type FramesLinkChannels,
} from "@/lib/rtc/frames/frames-link";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesRungWant } from "@/lib/rtc/frames/frames-control";
import {
  FRAMES_RUNG_MAIN,
  FRAMES_RUNG_SMALL,
  FramesRungWish,
  framesRungsOfWant,
  type FramesSlowStep,
} from "@/lib/rtc/frames/frames-rung";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type {
  MeetFramesCodecs,
  MeetFramesHost,
  MeetFramesReceiving,
  MeetFramesSending,
  MeetFramesVideoIn,
} from "@/meet-core/src/meet-frames-adapters";
import {
  framesOpenOut,
  MEET_FRAMES_CAMERA_STALL_MS,
  MEET_FRAMES_TAIL_MS,
  MeetFramesOwnSender,
  type FramesRelayRung,
  type MeetFramesKind,
  type MeetFramesShareSource,
} from "@/meet-core/src/meet-frames-own-sender";
import {
  MeetFramesRelayRungs,
  type MeetFramesRelayStats,
} from "@/meet-core/src/meet-frames-relay-rungs";
import { MeetFramesLipSync } from "@/meet-core/src/meet-frames-lip-sync";
import { FramesLateFan, framesRealFan } from "@/meet-core/src/meet-frames-late-fan";
import { rungForView } from "@/meet-core/src/meet-video-hints";
import type { MeetRelayFramesSource } from "@/meet-core/src/meet-relay-child";

/**
 * Frames carrier of the relay tree (#2634, spec `.agents/specs/2630-meet-video-frames/`
 * "Relay"). One per call, next to the RTP relay slots of #2562. It runs the
 * three roles of the tree for video as encoded frames:
 *
 * - **Sender:** while this tab's plan is in frames mode, the camera is
 *   encoded once and every planned relay gets the same frames, each link
 *   paced on its own. When the tree ends, frames go on for 2 s, so children
 *   swap back to direct video without a gap.
 * - **Relay:** the planned sender's stream is copied, frame by frame as its
 *   pieces arrived, to the children of the accepted plan. Only the stream
 *   index byte changes per link. Nothing is decoded or encoded for them.
 *   The latest keyframe is retained for late joiners, and children's
 *   keyframe asks go upstream at most once per 500 ms.
 * - **Child:** a stream is decoded only when the relay that announced it is
 *   the relay its sender named in `relay-via` over the sender's own
 *   connection (`MeetRelayChild` keeps that). Any other stream is ignored.
 *
 * Links: every remote gets `frames-cap` on its `meet` channel; the three
 * frame channels open once both sides said `ok`. The planner counts only
 * remotes with open frame channels as relays and children in frames mode.
 *
 * Wired in (#2634 with #2635, #2636, #2637):
 *
 * - The codec choice (`FramesCodecSender`) picks the sender's codec and size
 *   from the `frames-cap.dec` of every receiver of its frames (relays and
 *   their children) and the measured encode cost; it switches the running
 *   encoder, or leaves frames for the RTP tree when even the lowest step is
 *   too slow.
 * - Keyframe asks go up through each hop's `FramesKeyUpstream` (inside
 *   `FramesFanOut`): one per 500 ms, retried while no keyframe came down.
 * - Lip sync: a clock to each sender whose frames are decoded here, over this
 *   tab's own link to that sender, and that sender's audio delay
 *   (`MeetFramesLipSync`).
 * - Development builds wrap outgoing frame channels in the recovery e2e's
 *   fault hooks (`__wgwFramesFaults`).
 * - Where the browser can transfer an `RTCDataChannel` (#2807, decided once
 *   per call when the codecs come), every link's `vkey` and `vdelta` go to the
 *   codec worker as soon as they exist. Reassembly, the receivers, decoding
 *   and the fan-outs of the sender and the relay run there
 *   (`FramesWorkerLinks`); this class keeps `vctl` and every decision, and
 *   works through the stand-ins of `FramesWorkerLinksClient`. Elsewhere the
 *   page runs it all as before.
 *
 * Sender role and screen share (#2639): `MeetFramesOwnSender`.
 *
 * Rungs (#2638, spec "Small rung"): each camera rung is its own stream.
 * `MeetFramesOwnRungs` (sender) and `MeetFramesRelayRungs` (relay) give each
 * link the rungs its far side asked for. A child keeps a `FramesRungWish` per
 * sender (view hint, low data, slow link); one decoder serves both rungs. A
 * share has no small rung: it takes the main rung's slot on every hop.
 */

export {
  MEET_FRAMES_CAMERA_STALL_MS,
  MEET_FRAMES_TAIL_MS,
  type MeetFramesKind,
  type MeetFramesShareSource,
};

/** The codec choice and lip sync run about once per second. */
const SLOW_TICK_MS = 1000;

type SetupEntry = { pc: RTCPeerConnection; setup: FramesLinkSetup };

type InState = {
  relay: string;
  /** Camera or share, as last announced (#2639). */
  kind: MeetFramesKind;
  /** The codec last announced for the stream. */
  codec: number | null;
  videoIn: MeetFramesVideoIn;
  track: MediaStreamTrack | null;
  /** The rung this tab asks the relay for. */
  wish: FramesRungWish;
};

export type { MeetFramesHost } from "@/meet-core/src/meet-frames-adapters";

export class MeetFramesCarrier implements MeetRelayFramesSource {
  private codecs: MeetFramesCodecs | null = null;
  private readonly meetOpen = new Set<string>();
  private readonly setups = new Map<string, SetupEntry>();
  private readonly links = new Map<string, FramesLink>();
  private readonly own: MeetFramesOwnSender;
  private relay: MeetFramesRelayRungs | null = null;
  private readonly ins = new Map<string, InState>();
  /** `frames-cap.dec` of each remote that said ok. */
  private readonly decs = new Map<string, readonly FramesCodecId[]>();
  private readonly lipSync: MeetFramesLipSync;
  private readonly faults: FramesFaultHooks | null;
  private readonly wallNow: () => number;
  private slowTickAt = Number.NEGATIVE_INFINITY;
  private stopped = false;
  /** The latest `{t: "rung"}` want per link and sender, kept for a link the router adds later. */
  private readonly rungWants = new Map<string, Map<string, FramesRungWant>>();
  /** This tab's view hint height per sender (device px), null while not shown. */
  private readonly views = new Map<string, number | null>();
  private lowData = false;
  /** The codec worker owns `vkey` and `vdelta` of every link (#2807); null on the page path. */
  private workerLinks: FramesWorkerLinksClient | null = null;
  /** The worker link of each remote whose channels went to the worker. */
  private readonly workerLinkOf = new Map<string, number>();
  private stopReports: (() => void) | null = null;

  constructor(private readonly host: MeetFramesHost) {
    this.wallNow = host.wallNow ?? framesWallNow;
    this.faults = host.faults === undefined ? framesDevFaultHooks() : host.faults;
    this.lipSync = new MeetFramesLipSync({
      wallNow: this.wallNow,
      sendControl: (sender, text) => {
        const link = this.links.get(sender);
        link?.sendControlText(text);
        return Boolean(link);
      },
      audioReceiver: (sender) => host.audioReceiver?.(sender) ?? null,
      extraMs: () => host.audioExtraMs?.() ?? 0,
    });
    this.own = new MeetFramesOwnSender({
      ...host,
      link: (id) => this.links.get(id),
      dec: (id) => this.decs.get(id),
      newFan: (askUpstream) => this.newFan(askUpstream),
      storedRungs: (id) => this.storedRungs(id, host.myId()),
    });
  }

  /** The browser's codecs are known (probes are async): announce `frames-cap` everywhere. */
  setCodecs(codecs: MeetFramesCodecs): void {
    if (this.stopped) {
      codecs.close();
      return;
    }
    this.codecs = codecs;
    this.useWorkerLinks(codecs.links ?? null);
    this.own.setCodecs(codecs);
    for (const id of this.meetOpen) this.announce(id);
    this.host.linksChanged();
  }

  /** This tab can send its own stream (camera, or a live share) as frames now. */
  canSend(): boolean {
    return this.own.canSend();
  }

  /** What the own stream carries: the tree plans a share tree while it is "share". */
  sendingKind(): MeetFramesKind {
    return this.own.sendingKind();
  }

  /** Target bitrate of the own stream: what one relay link costs the sender. */
  sendBitrate(): number {
    return this.own.sendBitrate();
  }

  /** The relay rung the tree priced (#2936), null for the main rung. */
  setRelayRung(rung: FramesRelayRung | null): void {
    this.own.setRelayRung(rung);
  }

  /** The relay rung in force (#2936). */
  relayRung(): FramesRelayRung | null {
    return this.own.relayRungNow();
  }

  /** Frame channels to `remoteId` are open both ways. */
  linkOpen(remoteId: string): boolean {
    return this.links.has(remoteId);
  }

  // Links ------------------------------------------------------------------

  /** The `meet` channel to `remoteId` opened (also on a new connection). */
  channelOpened(remoteId: string): void {
    if (this.stopped) return;
    this.meetOpen.add(remoteId);
    this.announce(remoteId);
  }

  /** A parsed `frames-cap` from `remoteId`, with the connection it came on. */
  handleCap(remoteId: string, cap: MeetFramesCap, pc: RTCPeerConnection): void {
    if (this.stopped) return;
    const setup = this.setupFor(remoteId, pc);
    if (!setup) return;
    if (cap.ok) this.decs.set(remoteId, cap.dec);
    else this.decs.delete(remoteId);
    setup.handleCap(cap);
    if (this.own.hasReceiver(remoteId)) this.own.receiversChanged();
  }

  peerLeft(remoteId: string): void {
    this.meetOpen.delete(remoteId);
    this.decs.delete(remoteId);
    this.rungWants.delete(remoteId);
    this.views.delete(remoteId);
    this.dropSetup(remoteId);
    if (this.relay?.source === remoteId) this.endRelay();
    for (const [sender, entry] of [...this.ins]) {
      if (sender === remoteId || entry.relay === remoteId) this.release(sender);
    }
  }

  stop(): void {
    this.stopped = true;
    this.own.stop();
    this.lipSync.stop();
    this.endRelay();
    for (const sender of [...this.ins.keys()]) this.release(sender);
    for (const id of [...this.setups.keys()]) this.dropSetup(id);
    this.meetOpen.clear();
    this.stopReports?.();
    this.stopReports = null;
    this.workerLinks = null;
    this.codecs?.close();
    this.codecs = null;
  }

  /** Timers: incomplete frames expire, receivers time their gaps and key asks, tails end. */
  tick(): void {
    const now = this.host.now();
    this.workerLinks?.tick();
    for (const link of this.links.values()) link.tick();
    for (const entry of this.ins.values()) entry.videoIn.tick();
    this.relay?.tick();
    this.lipSync.ping();
    if (now - this.slowTickAt >= SLOW_TICK_MS) {
      this.slowTickAt = now;
      this.own.slowTick(now);
      this.rungTick(now);
      void this.lipSync.poll((id) => this.ins.get(id)?.videoIn ?? null);
    }
    this.own.tick(now);
    if (this.relay?.tailUntil != null && now >= this.relay.tailUntil) this.endRelay();
  }

  private announce(remoteId: string): void {
    const codecs = this.codecs;
    const pc = this.host.pc(remoteId);
    if (!codecs || !pc) return;
    this.setupFor(remoteId, pc)?.announce(codecs.cap);
  }

  /** The setup of the current connection to `remoteId`; a replaced connection starts over. */
  private setupFor(remoteId: string, pc: RTCPeerConnection): FramesLinkSetup | null {
    if (this.host.pc(remoteId) !== pc) return null;
    const known = this.setups.get(remoteId);
    if (known?.pc === pc) return known.setup;
    if (known) this.dropSetup(remoteId);
    const setup = new FramesLinkSetup({
      enabled: true,
      pc,
      sendMeet: (text) => this.host.sendMeet(remoteId, text),
      onOpen: (channels) => this.channelsMade(remoteId, setup, channels),
      onClose: () => this.linkClosed(remoteId),
    });
    this.setups.set(remoteId, { pc, setup });
    return setup;
  }

  private dropSetup(remoteId: string): void {
    const entry = this.setups.get(remoteId);
    this.setups.delete(remoteId);
    entry?.setup.close();
    this.linkClosed(remoteId);
  }

  /** The three channels exist; the link starts once all of them are open. */
  private channelsMade(remoteId: string, setup: FramesLinkSetup, channels: FramesChannels): void {
    if (this.workerLinks) {
      this.handOver(remoteId, setup, channels, this.workerLinks);
      return;
    }
    const all = [channels.delta, channels.key, channels.control];
    const ready = (): void => {
      if (this.stopped || this.setups.get(remoteId)?.setup !== setup) return;
      if (setup.channels !== channels || this.links.has(remoteId)) return;
      if (all.some((channel) => channel.readyState !== "open")) return;
      this.linkOpened(remoteId, channels as unknown as FramesLinkChannels);
    };
    for (const channel of all) channel.addEventListener("open", ready);
    ready();
  }

  /**
   * Worker path (#2807): `vkey` and `vdelta` go to the codec worker before
   * anything listens on them; the link starts once `vctl` is open here and
   * the worker said both of its channels are. A transfer that fails on this
   * one link leaves it without frames: one call never mixes both paths.
   */
  private handOver(
    remoteId: string,
    setup: FramesLinkSetup,
    channels: FramesChannels,
    client: FramesWorkerLinksClient,
  ): void {
    let workerReady = false;
    let link: number | null = null;
    const current = (): boolean =>
      link !== null &&
      !this.stopped &&
      this.setups.get(remoteId)?.setup === setup &&
      setup.channels === channels &&
      this.workerLinkOf.get(remoteId) === link;
    const ready = (): void => {
      if (!current() || link === null || this.links.has(remoteId)) return;
      if (!workerReady || channels.control.readyState !== "open") return;
      this.linkOpened(remoteId, channels, link);
    };
    link = client.transfer(
      remoteId,
      { key: channels.key, delta: channels.delta },
      {
        onReady: () => {
          workerReady = true;
          ready();
        },
        onControl: (text) => {
          if (current()) this.links.get(remoteId)?.sendControlText(text);
        },
      },
      { faults: this.faults !== null },
    );
    if (link === null) return;
    this.workerLinkOf.set(remoteId, link);
    channels.control.addEventListener("open", ready);
    ready();
  }

  private linkOpened(
    remoteId: string,
    channels: FramesLinkChannels | FramesChannels,
    workerLink?: number,
  ): void {
    const client = this.workerLinks;
    const data =
      client && workerLink !== undefined
        ? { channels: { control: channels.control }, remote: client.remote(workerLink) }
        : {
            // Development builds: outgoing pieces obey the recovery e2e's faults.
            channels: this.faults
              ? framesFaultyLink(this.faults.link(remoteId), channels as FramesLinkChannels)
              : (channels as FramesLinkChannels),
          };
    const link: FramesLink = new FramesLink({
      ...data,
      now: this.host.now,
      onStream: (stream) => this.streamAnnounced(remoteId, stream),
      onFrame: (idx, frame) => this.frameIn(remoteId, idx, frame),
      onClock: (message) => this.clockMessage(remoteId, link, message),
      onRung: (sender, want) => this.rungWanted(remoteId, sender, want),
    });
    this.links.set(remoteId, link);
    this.relay?.linkOpened(remoteId);
    // A child asks again on a new link: the relay's router starts it on main.
    for (const [sender, entry] of this.ins) {
      if (entry.relay === remoteId && entry.wish.want !== "main")
        link.sendRung(sender, entry.wish.want);
    }
    this.host.linksChanged();
  }

  private linkClosed(remoteId: string): void {
    // A link that never started still holds its channels in the worker.
    const workerLink = this.workerLinkOf.get(remoteId);
    this.workerLinkOf.delete(remoteId);
    if (workerLink !== undefined) this.workerLinks?.closeLink(workerLink);
    const link = this.links.get(remoteId);
    if (!link) return;
    link.close();
    this.links.delete(remoteId);
    this.faults?.drop(remoteId);
    this.own.linkClosed(remoteId);
    this.relay?.linkClosed(remoteId);
    // A child's stream through this relay stalls; its own fallback swaps back.
    this.host.linksChanged();
  }

  // Sender -------------------------------------------------------------------

  /** Lip sync: answer a ping at once on this clock; a pong feeds the clock to that sender. */
  private clockMessage(remoteId: string, link: FramesLink, message: FramesClockMessage): void {
    if (message.t === "ping") link.sendControlText(framesPongText(message.a, this.wallNow()));
    else this.lipSync.pong(remoteId, message.a, message.b);
  }

  /** The relays this tab's plan sends frames to, and everyone who gets them (`MeetFramesOwnSender`). */
  setTargets(ids: readonly string[], receivers: readonly string[] = ids): void {
    this.own.setTargets(ids, receivers);
  }

  /** For the e2e and tests. */
  sending(): MeetFramesSending {
    return this.own.sending();
  }

  /** Open or close the small rung (#2638); `FramesSmallRungSwitch` drives it. */
  setSmall(on: boolean): void {
    this.own.setSmall(on);
  }

  /** A `{t: "rung"}` from `linkId` for `sender`: this tab's camera, or the relay's source. */
  private rungWanted(linkId: string, sender: string, want: FramesRungWant): void {
    let wants = this.rungWants.get(linkId);
    if (!wants) {
      wants = new Map();
      this.rungWants.set(linkId, wants);
    }
    wants.set(sender, want);
    const rungs = framesRungsOfWant(want);
    if (sender === this.host.myId()) {
      this.own.setWant(linkId, rungs);
      return;
    }
    if (this.relay?.source === sender) this.relay.setWant(linkId, rungs);
  }

  /** What `linkId` asked for of `sender` before the router knew it; main otherwise. */
  private storedRungs(linkId: string, sender: string | null): FramesRung[] {
    const want = sender === null ? undefined : this.rungWants.get(linkId)?.get(sender);
    return want ? framesRungsOfWant(want) : [FRAMES_RUNG_MAIN];
  }

  /**
   * A fan on this call's path. The sender's rungs ask before the codecs say
   * which path that is; they get a late fan that picks it on first use.
   */
  private newFan(askUpstream: () => void): FramesFan {
    if (this.codecs) return this.makeFan(askUpstream);
    return new FramesLateFan(() => (this.codecs ? this.makeFan(askUpstream) : null));
  }

  private makeFan(askUpstream: () => void): FramesFan {
    return this.workerLinks
      ? this.workerLinks.newFan(askUpstream)
      : new FramesFanOut({ askUpstream, now: this.host.now });
  }

  /**
   * The codecs came: frame channels go to the codec worker where it can take
   * them (#2807). The development fault hooks then shape pieces there, and
   * the worker's reports stand in for the relay's per-frame bookkeeping.
   */
  private useWorkerLinks(client: FramesWorkerLinksClient | null): void {
    this.workerLinks = client;
    if (!client) return;
    this.faults?.forward((call) => client.faults(call));
    this.stopReports = client.onReport(() => {
      const now = this.host.now();
      this.relay?.reported((fan) => {
        const real = framesRealFan(fan);
        if (!(real instanceof FramesWorkerFan)) return null;
        const { lastAgo, runAgo } = real.last;
        if (lastAgo === null || runAgo === null) return null;
        return { frames: real.stats.frames, lastAt: now - lastAgo, runSince: now - runAgo };
      }, now);
    });
  }

  // Relay ----------------------------------------------------------------------

  /**
   * The relay role as the accepted plan says: forward `source` to `kids`, or
   * nothing (`source` null). A plan that ended keeps the last children for
   * 2 s, so they swap back without a gap.
   */
  setRelay(source: string | null, kids: readonly string[]): void {
    if (source === null) {
      if (this.relay && this.relay.tailUntil === null) {
        this.relay.tailUntil = this.host.now() + MEET_FRAMES_TAIL_MS;
      }
      return;
    }
    if (this.relay && this.relay.source !== source) this.endRelay();
    if (!this.relay) {
      const relay = new MeetFramesRelayRungs(source, {
        link: (id) => this.links.get(id),
        openOut: (kid, key, announce, fan) =>
          framesOpenOut(this.links.get(kid), kid, key, announce, fan),
        newFan: (askUpstream) => this.newFan(askUpstream),
        // Worker path: the worker forwards the source's index by itself.
        fed: (fan, idx) => {
          const real = framesRealFan(fan);
          if (!(real instanceof FramesWorkerFan)) return;
          const link = this.workerLinkOf.get(source);
          real.feed(idx === null || link === undefined ? null : link, idx);
        },
      });
      this.relay = relay;
      for (const stream of this.links.get(source)?.inStreams() ?? []) {
        if (stream.sender === source) relay.announced(stream, this.host.now());
      }
    }
    this.relay.tailUntil = null;
    this.relay.setKids(kids, (kid) => this.storedRungs(kid, source));
  }

  /** Children frames go to now; the health report's `enc`. */
  forwardingCount(): number {
    return this.relay?.links().length ?? 0;
  }

  /** For the e2e and tests. */
  relaying(): MeetFramesRelayStats & {
    /** The source announced the main stream this tab forwards. */
    announced: boolean;
    /** Remotes with open frame channels. */
    open: string[];
    /** The source's index of the main stream this tab forwards. */
    inIdx: number | null;
    /** What the source announced on its link. */
    sourceStreams: { idx: number; sender: string; kind: string; rung?: number }[];
    /** The codec worker holds this call's frame channels (#2807). */
    workerLinks: boolean;
  } {
    const main = this.relay?.mainEntry() ?? null;
    return {
      ...(this.relay?.stats() ?? {
        source: null,
        kids: [],
        links: [],
        keyAsks: null,
        rungs: {},
        askedUp: null,
      }),
      announced: Boolean(main?.announce && main.inIdx !== null),
      open: [...this.links.keys()],
      inIdx: main?.inIdx ?? null,
      sourceStreams: this.relay
        ? (this.links.get(this.relay.source)?.inStreams() ?? []).map(
            ({ idx, sender, kind, rung }) => ({ idx, sender, kind, rung }),
          )
        : [],
      workerLinks: this.workerLinks !== null,
    };
  }

  /** For the e2e and the debug stats: what this tab decodes, and its lip sync. */
  receiving(): Record<string, MeetFramesReceiving> {
    return Object.fromEntries(
      [...this.ins].map(([sender, entry]) => [
        sender,
        {
          relay: entry.relay,
          shown: entry.videoIn.progress,
          sent: entry.videoIn.sent,
          rx: entry.videoIn.rungStats,
          codec: entry.codec,
          lip: this.lipSync.report(sender, entry.videoIn),
          want: entry.wish.want,
          rung: entry.videoIn.shownRung,
        },
      ]),
    );
  }

  private endRelay(): void {
    const relay = this.relay;
    this.relay = null;
    relay?.end();
  }

  // Inbound ----------------------------------------------------------------------

  /**
   * Child role: `sender` named a relay (or none) for this tab. A stream that
   * relay announced before the `relay-via` came is taken now: per rung slot
   * the latest announce, since an older index of the same rung may name a
   * stream the relay stopped (#2728).
   */
  viaChanged(sender: string): void {
    const relay = this.host.trustedRelay(sender);
    const entry = this.ins.get(sender);
    if (entry && entry.relay !== relay) this.release(sender);
    if (relay === null || this.ins.has(sender)) return;
    const latest = new Map<FramesRung, FramesInStream>();
    for (const stream of this.links.get(relay)?.inStreams() ?? []) {
      if (stream.sender === sender) latest.set(slotOf(stream.rung), stream);
    }
    for (const stream of latest.values()) this.childStream(relay, stream);
  }

  /**
   * Child role: the view hint this tab sends `sender` (`meet-view-registry`).
   * A tile 180 px tall or less asks for the small rung.
   */
  setView(sender: string, view: MeetDcView): void {
    const height = view.on ? rungForView(view).height : null;
    this.views.set(sender, height);
    this.ins.get(sender)?.wish.setView(height);
  }

  /**
   * Child role: the link to `sender`'s relay could not carry its stream
   * (`FramesSlowWatch`). Moves to the small rung (`"small"`), or says to fall
   * back to direct video when the small rung is what it gets already.
   */
  slow(sender: string): FramesSlowStep {
    return this.ins.get(sender)?.wish.slow(this.host.now()) ?? "direct";
  }

  /** About once per second: low-data mode, slow holds, and a relay's source that stopped a rung. */
  private rungTick(now: number): void {
    const lowData = this.host.lowData?.() ?? false;
    const lowDataChanged = lowData !== this.lowData;
    this.lowData = lowData;
    for (const entry of this.ins.values()) {
      if (lowDataChanged) entry.wish.setLowData(lowData);
      entry.wish.tick(now);
    }
    this.relay?.checkGone(now);
  }

  private streamAnnounced(linkId: string, stream: FramesInStream): void {
    // An index that now names another stream no longer feeds the old one's decoder.
    for (const [sender, entry] of [...this.ins]) {
      if (entry.relay !== linkId) continue;
      for (const rung of entry.videoIn.rungs()) {
        if (entry.videoIn.idxOf(rung) !== stream.idx) continue;
        if (sender === stream.sender && rung === slotOf(stream.rung)) continue;
        entry.videoIn.dropRung(rung);
      }
      if (entry.videoIn.rungs().length === 0 && sender !== stream.sender) this.release(sender);
    }
    const relay = this.relay;
    if (relay && linkId === relay.source && stream.sender === relay.source) {
      relay.announced(stream, this.host.now());
      return;
    }
    // The source's index now names something else: forward nothing until it announces again.
    if (relay && linkId === relay.source) relay.indexReused(stream.idx);
    // Trust: only the relay the sender named, over the sender's own link.
    if (this.host.trustedRelay(stream.sender) !== linkId) return;
    this.childStream(linkId, stream);
  }

  private childStream(linkId: string, stream: FramesInStream): void {
    const open = this.codecs?.openVideoIn;
    if (!open) return;
    const rung = slotOf(stream.rung);
    let entry = this.ins.get(stream.sender);
    if (entry && entry.relay !== linkId) {
      this.release(stream.sender);
      entry = undefined;
    }
    const info = {
      sender: stream.sender,
      kind: stream.kind,
      codec: stream.codec,
      w: stream.w,
      h: stream.h,
    };
    if (!entry) {
      const link = this.links.get(linkId);
      if (!link) return;
      const sender = stream.sender;
      const videoIn = open({
        idx: stream.idx,
        rung,
        workerLink: this.workerLinkOf.get(linkId),
        sendControl: (text) => link.sendControlText(text),
        // Frames cannot be shown here: the child's start timeout swaps back.
        onFailed: () => this.release(sender),
      });
      const wish = new FramesRungWish({
        onWant: (want) => {
          videoIn.want(want === "small" ? FRAMES_RUNG_SMALL : FRAMES_RUNG_MAIN);
          this.links.get(linkId)?.sendRung(sender, want);
        },
      });
      const made: InState = {
        relay: linkId,
        kind: stream.kind,
        codec: null,
        videoIn,
        track: null,
        wish,
      };
      this.ins.set(sender, made);
      this.lipSync.track(sender);
      void videoIn.track.then((track) => {
        if (this.ins.get(sender) === made) made.track = track;
      });
      // The relay's router starts every child on main: ask now when this tile wants small.
      wish.setLowData(this.lowData);
      wish.setView(this.views.get(sender) ?? null);
      entry = made;
    }
    entry.codec = stream.codec;
    entry.kind = stream.kind;
    entry.videoIn.announce(info, rung, stream.idx);
  }

  private frameIn(linkId: string, idx: number, frame: FramesAssembled): void {
    const relay = this.relay;
    if (relay && linkId === relay.source && relay.frame(idx, frame, this.host.now())) return;
    for (const entry of this.ins.values()) {
      if (entry.relay !== linkId) continue;
      for (const rung of entry.videoIn.rungs()) {
        if (entry.videoIn.idxOf(rung) === idx) entry.videoIn.push(frame, rung);
      }
    }
  }

  // MeetRelayFramesSource ----------------------------------------------------------

  progress(
    sender: string,
    relay: string,
  ): {
    frames: number;
    sent: number;
    track: MediaStreamTrack | null;
    kind: MeetFramesKind;
  } | null {
    const entry = this.ins.get(sender);
    if (!entry || entry.relay !== relay) return null;
    return {
      frames: entry.videoIn.progress,
      sent: entry.videoIn.sent,
      track: entry.track,
      kind: entry.kind,
    };
  }

  release(sender: string): void {
    const entry = this.ins.get(sender);
    if (!entry) return;
    this.ins.delete(sender);
    this.lipSync.untrack(sender);
    entry.videoIn.close();
  }
}

/** The decoder's slot for a stream: small, or main for main and a share (#2639). */
function slotOf(rung: FramesRung): FramesRung {
  return rung === FRAMES_RUNG_SMALL ? FRAMES_RUNG_SMALL : FRAMES_RUNG_MAIN;
}

import type { FramesAudioReceiver } from "@/lib/rtc/frames/frames-audio-sync";
import { FramesLinkSetup, type FramesChannels } from "@/lib/rtc/frames/frames-channels";
import { framesPongText, framesWallNow } from "@/lib/rtc/frames/frames-clock";
import type { FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FramesFanOut } from "@/lib/rtc/frames/frames-fan-out";
import {
  framesDevFaultHooks,
  framesFaultyLink,
  type FramesFaultHooks,
} from "@/lib/rtc/frames/frames-faults";
import {
  FramesLink,
  type FramesClockMessage,
  type FramesInStream,
  type FramesLinkChannels,
  type FramesStreamAnnounce,
} from "@/lib/rtc/frames/frames-link";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesRungWant } from "@/lib/rtc/frames/frames-control";
import {
  FRAMES_RUNG_MAIN,
  FRAMES_RUNG_SMALL,
  FramesRungRouter,
  FramesRungWish,
  FramesSmallRungSwitch,
  framesRungsOfWant,
  framesWantOfRungs,
  type FramesSlowStep,
} from "@/lib/rtc/frames/frames-rung";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type {
  MeetFramesCodecSender,
  MeetFramesCodecs,
  MeetFramesEncodeStream,
  MeetFramesVideoIn,
} from "@/meet-core/src/meet-frames-adapters";
import { MeetFramesLipSync, type MeetLipSyncReport } from "@/meet-core/src/meet-frames-lip-sync";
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
 *
 * Rungs (#2638, spec "Small rung"): each camera rung is its own stream, with
 * its own fan-out and link key at the sender and at the relay.
 *
 * - A `FramesRungRouter` at the sender and at the relay gives each link the
 *   rungs its far side asked for (`{t: "rung"}`), make before break. A relay
 *   asks up for every rung one of its children wants.
 * - The sender's router drives `FramesSmallRungSwitch`, which opens the small
 *   encoder while some link wants it. When the encoder stops the small rung
 *   on its own, links on it go back to main; a relay whose source stops
 *   sending the small rung does the same for its children.
 * - A child keeps a `FramesRungWish` per sender: the small rung for a tile
 *   180 px tall or less (`setView`), in low-data mode, or after a slow link
 *   (`slow`). One decoder and one track serve both rungs; the tile shows the
 *   old rung until the new one's keyframe decodes.
 */

export type MeetFramesHost = {
  now: () => number;
  myId: () => string | null;
  pc: (remoteId: string) => RTCPeerConnection | null;
  /** A text frame on the `meet` channel to one remote. */
  sendMeet: (remoteId: string, text: string) => void;
  /** The camera track the encoder reads, or null while there is none. */
  camera: () => MediaStreamTrack | null;
  /** Child role: the relay `sender` named for this tab, or null. */
  trustedRelay: (sender: string) => string | null;
  /** Frame channels of a link opened or closed: the sender plans again. */
  linksChanged: () => void;
  /** Lip sync: the sender's audio receiver on the direct connection. */
  audioReceiver?: (sender: string) => FramesAudioReceiver | null;
  /** Lip sync: audio delay the stats leave out, ms. */
  audioExtraMs?: () => number;
  /** The wall clock capture times are on; `framesWallNow` by default. */
  wallNow?: () => number;
  /** Fault hooks for the recovery e2e; the development build's own by default. */
  faults?: FramesFaultHooks | null;
  /** Low-data mode: every sender on the small rung (#2638). */
  lowData?: () => boolean;
};

/** How long frames go on after the tree ended (spec "Switching between carriers"). */
export const MEET_FRAMES_TAIL_MS = 2000;

/** The codec choice and lip sync run about once per second. */
const SLOW_TICK_MS = 1000;

/** Every receiver decodes VP8 (`FRAMES_CODEC_TUNING.alwaysDecoded`): a cap not seen yet counts so. */
const ALWAYS_DECODED: readonly FramesCodecId[] = [0];

/** Stream keys on a link: this tab's own camera, and the stream it forwards, per rung. */
const ownKey = (rung: FramesRung): string => (rung === FRAMES_RUNG_MAIN ? "cam" : `cam:${rung}`);
const forwardKey = (sender: string, rung: FramesRung): string =>
  rung === FRAMES_RUNG_MAIN ? `fwd:${sender}` : `fwd:${sender}:${rung}`;

const CAMERA_RUNGS: readonly FramesRung[] = [FRAMES_RUNG_MAIN, FRAMES_RUNG_SMALL];

/**
 * A relay whose source sent a rung before and then nothing for this long takes
 * it as stopped (the sender's small encoder closed): children on it go back
 * to main.
 */
const RUNG_GONE_MS = 1500;

type SetupEntry = { pc: RTCPeerConnection; setup: FramesLinkSetup };

type SenderState = {
  targets: Set<string>;
  /** Everyone who gets this tab's frames: the relays and their children. */
  receivers: string[];
  /** The codec choice; null until the codecs are known, or where this tab cannot send. */
  codec: MeetFramesCodecSender | null;
  /** The tree ended: frames go on to the last targets until then. */
  tailUntil: number | null;
  encoder: MeetFramesEncodeStream | null;
  track: MediaStreamTrack | null;
  /** One fan-out per rung. */
  fans: Map<FramesRung, FramesFanOut>;
  /** Each rung's announce, from its latest frame. */
  announces: Map<FramesRung, FramesStreamAnnounce>;
  /** Which rungs each target gets. */
  router: FramesRungRouter;
  /** Opens the small rung while some target wants it. */
  smallSwitch: FramesSmallRungSwitch;
  /** Encoding failed: the tree uses the RTP carrier for this sender. */
  failed: boolean;
  /** The small rung is wanted (#2638): the encoder runs it and the cost gate counts it. */
  small: boolean;
};

/** One rung of the relay's source. */
type RelayRung = {
  /** The rung's stream index on the source's link, once announced. */
  inIdx: number | null;
  announce: FramesStreamAnnounce | null;
  fan: FramesFanOut;
  /** When its latest frame came; null before the first. */
  lastFrameAt: number | null;
};

type RelayState = {
  source: string;
  kids: Set<string>;
  tailUntil: number | null;
  rungs: Map<FramesRung, RelayRung>;
  /** Which rungs each child gets. */
  router: FramesRungRouter;
  /** The rung want last sent up to the source; null after its link (re)opened. */
  askedUp: FramesRungWant | null;
};

type InState = {
  relay: string;
  /** The codec last announced for the stream. */
  codec: number | null;
  videoIn: MeetFramesVideoIn;
  track: MediaStreamTrack | null;
  /** The rung this tab asks the relay for. */
  wish: FramesRungWish;
};

export class MeetFramesCarrier implements MeetRelayFramesSource {
  private codecs: MeetFramesCodecs | null = null;
  private readonly meetOpen = new Set<string>();
  private readonly setups = new Map<string, SetupEntry>();
  private readonly links = new Map<string, FramesLink>();
  private readonly sender: SenderState;
  private relay: RelayState | null = null;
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
    const fans = new Map<FramesRung, FramesFanOut>(
      CAMERA_RUNGS.map((rung) => [rung, this.newFan(() => this.sender.encoder?.requestKey(rung))]),
    );
    this.sender = {
      targets: new Set(),
      receivers: [],
      codec: null,
      tailUntil: null,
      encoder: null,
      track: null,
      fans,
      announces: new Map(),
      router: new FramesRungRouter({
        add: (id, rung) => this.openOwn(id, rung),
        remove: (id, rung) => {
          fans.get(rung)?.remove(id);
          this.links.get(id)?.closeOut(ownKey(rung));
        },
        waitingForKey: (id, rung) => fans.get(rung)?.get(id)?.waitingForKey ?? true,
        onWanted: (rungs) =>
          this.sender.smallSwitch.setWanted(rungs.has(FRAMES_RUNG_SMALL), host.now()),
      }),
      smallSwitch: new FramesSmallRungSwitch({ setSmall: (on) => this.setSmall(on) }),
      failed: false,
      small: false,
    };
  }

  /** The browser's codecs are known (probes are async): announce `frames-cap` everywhere. */
  setCodecs(codecs: MeetFramesCodecs): void {
    if (this.stopped) {
      codecs.close();
      return;
    }
    this.codecs = codecs;
    if (codecs.openEncoder) {
      this.sender.codec = codecs.openSender({
        switchTo: (step) => this.sender.encoder?.setStep(step) ?? Promise.resolve(false),
        reopen: (step) => this.reopenEncoder(step),
      });
      this.syncReceivers();
    }
    for (const id of this.meetOpen) this.announce(id);
    this.host.linksChanged();
  }

  /** This tab can send its camera as frames now: it encodes, and the codec choice says frames. */
  canSend(): boolean {
    const codec = this.sender.codec;
    return (
      Boolean(this.codecs?.openEncoder) &&
      !this.sender.failed &&
      codec !== null &&
      codec.current().carrier === "frames"
    );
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
    if (this.sender.receivers.includes(remoteId)) this.syncReceivers();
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
    this.sender.codec?.close();
    this.sender.codec = null;
    this.lipSync.stop();
    this.stopSender();
    this.endRelay();
    for (const sender of [...this.ins.keys()]) this.release(sender);
    for (const id of [...this.setups.keys()]) this.dropSetup(id);
    this.meetOpen.clear();
    this.codecs?.close();
    this.codecs = null;
  }

  /** Timers: incomplete frames expire, receivers time their gaps and key asks, tails end. */
  tick(): void {
    const now = this.host.now();
    for (const link of this.links.values()) link.tick();
    for (const entry of this.ins.values()) entry.videoIn.tick();
    const sender = this.sender;
    for (const fan of sender.fans.values()) fan.tick();
    for (const rung of this.relay?.rungs.values() ?? []) rung.fan.tick();
    this.lipSync.ping();
    if (now - this.slowTickAt >= SLOW_TICK_MS) {
      this.slowTickAt = now;
      sender.codec?.tick();
      sender.smallSwitch.tick(now);
      this.rungTick(now);
      void this.lipSync.poll((id) => this.ins.get(id)?.videoIn ?? null);
    }
    if (sender.tailUntil !== null && now >= sender.tailUntil) this.stopSender();
    else if (sender.encoder && sender.track !== this.host.camera()) this.restartEncoder();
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

  private linkOpened(remoteId: string, channels: FramesLinkChannels): void {
    const link: FramesLink = new FramesLink({
      // Development builds: outgoing pieces obey the recovery e2e's faults.
      channels: this.faults ? framesFaultyLink(this.faults.link(remoteId), channels) : channels,
      now: this.host.now,
      onStream: (stream) => this.streamAnnounced(remoteId, stream),
      onFrame: (idx, frame) => this.frameIn(remoteId, idx, frame),
      onClock: (message) => this.clockMessage(remoteId, link, message),
      onRung: (sender, want) => this.rungWanted(remoteId, sender, want),
    });
    this.links.set(remoteId, link);
    if (this.relay?.source === remoteId) this.relay.askedUp = null;
    this.syncRelay();
    // A child asks again on a new link: the relay's router starts it on main.
    for (const [sender, entry] of this.ins) {
      if (entry.relay === remoteId && entry.wish.want !== "main")
        link.sendRung(sender, entry.wish.want);
    }
    this.host.linksChanged();
  }

  private linkClosed(remoteId: string): void {
    const link = this.links.get(remoteId);
    if (!link) return;
    link.close();
    this.links.delete(remoteId);
    this.faults?.drop(remoteId);
    for (const fan of this.sender.fans.values()) fan.remove(remoteId);
    for (const rung of this.relay?.rungs.values() ?? []) {
      rung.fan.remove(remoteId);
      if (this.relay?.source === remoteId) {
        rung.inIdx = null;
        rung.fan.reset();
      }
    }
    // A child's stream through this relay stalls; its own fallback swaps back.
    this.host.linksChanged();
  }

  // Sender -------------------------------------------------------------------

  /** Lip sync: answer a ping at once on this clock; a pong feeds the clock to that sender. */
  private clockMessage(remoteId: string, link: FramesLink, message: FramesClockMessage): void {
    if (message.t === "ping") link.sendControlText(framesPongText(message.a, this.wallNow()));
    else this.lipSync.pong(remoteId, message.a, message.b);
  }

  /**
   * The relays this tab's plan sends frames to, and everyone who gets them
   * (`receivers`: the relays and their children) for the codec choice. Empty
   * ends the tree: frames go on to the last ones for 2 s, then the encoder
   * stops.
   */
  setTargets(ids: readonly string[], receivers: readonly string[] = ids): void {
    const sender = this.sender;
    if (ids.length === 0) {
      if (sender.targets.size > 0 && sender.tailUntil === null) {
        sender.tailUntil = this.host.now() + MEET_FRAMES_TAIL_MS;
      }
      return;
    }
    sender.tailUntil = null;
    const next = new Set(ids);
    for (const id of sender.targets) if (!next.has(id)) this.dropTarget(id);
    const me = this.host.myId();
    for (const id of next) {
      if (!sender.targets.has(id)) sender.router.addLink(id, this.storedRungs(id, me));
    }
    sender.targets = next;
    sender.receivers = [...new Set(receivers)];
    this.syncReceivers();
    this.ensureEncoder();
  }

  /** For the e2e and tests. */
  sending(): {
    targets: string[];
    encoding: boolean;
    links: string[];
    choice: ReturnType<MeetFramesCodecSender["current"]> | null;
    /** `frames-cap.dec` of each receiver the codec choice hears. */
    receivers: Record<string, readonly FramesCodecId[] | null>;
    keyAsks: FramesFanOut["upstreamStats"];
    /** The rungs each target gets (#2638). */
    rungs: Record<string, FramesRung[]>;
    /** The small rung's encoder is open. */
    small: boolean;
  } {
    const main = this.sender.fans.get(FRAMES_RUNG_MAIN) as FramesFanOut;
    return {
      targets: [...this.sender.targets],
      encoding: this.sender.encoder !== null,
      links: unionIds(this.sender.fans.values()),
      choice: this.sender.codec?.current() ?? null,
      receivers: Object.fromEntries(
        this.sender.receivers.map((id) => [id, this.decs.get(id) ?? null]),
      ),
      keyAsks: { ...main.upstreamStats },
      rungs: Object.fromEntries(
        [...this.sender.targets].map((id) => [id, this.sender.router.sending(id)]),
      ),
      small: this.sender.small,
    };
  }

  /** The codec choice hears the `frames-cap.dec` of everyone who gets this tab's frames. */
  private syncReceivers(): void {
    const codec = this.sender.codec;
    if (!codec) return;
    const wasFrames = codec.current().carrier === "frames";
    codec.setReceivers(this.sender.receivers.map((id) => this.decs.get(id) ?? ALWAYS_DECODED));
    if ((codec.current().carrier === "frames") !== wasFrames) this.host.linksChanged();
  }

  private dropTarget(id: string): void {
    this.sender.router.removeLink(id);
  }

  private ensureEncoder(): void {
    const sender = this.sender;
    const open = this.codecs?.openEncoder;
    const track = this.host.camera();
    const step = sender.codec?.startStep() ?? null;
    if (sender.encoder || !open || !track || sender.failed || !step) return;
    if (sender.targets.size === 0) return;
    const encoder = open(step, {
      onFrame: (frame) => {
        if (sender.encoder === encoder) this.ownFrame(frame);
      },
      onStop: (reason) => {
        if (sender.encoder !== encoder) return;
        this.closeOwnStream();
        // An error leaves frames for this call: the tree falls back to the RTP carrier.
        if (reason === "error") {
          sender.failed = true;
          this.host.linksChanged();
        }
      },
      onSmallStop: () => {
        if (sender.encoder === encoder) this.smallStopped();
      },
    });
    sender.encoder = encoder;
    sender.track = track;
    encoder.attach(track);
    if (sender.small) encoder.setSmall(true);
  }

  /**
   * Open or close the small rung (#2638): the encoder runs it and the cost
   * gate counts both rungs. `FramesSmallRungSwitch` calls it while some
   * target wants the small rung.
   */
  setSmall(on: boolean): void {
    const sender = this.sender;
    sender.small = on;
    sender.encoder?.setSmall(on);
    sender.codec?.setSmall(on);
    if (on) return;
    sender.announces.delete(FRAMES_RUNG_SMALL);
    sender.fans.get(FRAMES_RUNG_SMALL)?.reset();
  }

  /** The encoder closed the small rung on its own: every target on it goes back to main. */
  private smallStopped(): void {
    const sender = this.sender;
    sender.smallSwitch.stopped();
    this.setSmall(false);
    sender.router.lost(FRAMES_RUNG_SMALL);
  }

  private restartEncoder(): void {
    this.closeOwnStream();
    this.ensureEncoder();
  }

  /**
   * The codec choice reopens: a step the running encoder could not switch to, or
   * frames came back, or left (null): then frames go on for 2 s as the RTP tree takes over.
   */
  private reopenEncoder(step: FramesSendStep | null): void {
    if (!step && this.sender.encoder && this.sender.targets.size > 0) {
      this.sender.tailUntil ??= this.host.now() + MEET_FRAMES_TAIL_MS;
      this.host.linksChanged();
      return;
    }
    this.closeOwnStream();
    if (step) this.ensureEncoder();
    this.host.linksChanged();
  }

  /** Stop the encoder and every outgoing own stream; targets stay. */
  private closeOwnStream(): void {
    const sender = this.sender;
    const encoder = sender.encoder;
    sender.encoder = null;
    sender.track = null;
    for (const [rung, fan] of sender.fans) {
      for (const id of fan.ids()) this.links.get(id)?.closeOut(ownKey(rung));
      fan.clear();
    }
    sender.announces.clear();
    encoder?.stop();
  }

  private stopSender(): void {
    this.closeOwnStream();
    for (const id of this.sender.targets) this.sender.router.removeLink(id);
    this.sender.targets = new Set();
    this.sender.tailUntil = null;
  }

  private ownFrame(frame: FramesEncodedFrame): void {
    const me = this.host.myId();
    if (!me) return;
    const sender = this.sender;
    const announce: FramesStreamAnnounce = {
      sender: me,
      kind: "camera",
      rung: frame.rung,
      codec: frame.codec,
      w: frame.width,
      h: frame.height,
    };
    sender.codec?.onFrame(frame);
    const fan = sender.fans.get(frame.rung);
    if (!fan) return;
    sender.announces.set(frame.rung, announce);
    for (const id of sender.targets) {
      if (sender.router.sending(id).includes(frame.rung)) this.openOwn(id, frame.rung);
    }
    fan.push(frame);
    // A switch of rung ends on a link once the new rung's keyframe went out there.
    sender.router.settle();
  }

  /** `id` gets this tab's `rung`, once that rung has an announce. */
  private openOwn(id: string, rung: FramesRung): void {
    const announce = this.sender.announces.get(rung);
    const fan = this.sender.fans.get(rung);
    if (announce && fan) this.openOut(id, ownKey(rung), announce, fan);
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
      this.sender.router.setWant(linkId, rungs);
      return;
    }
    const relay = this.relay;
    if (relay?.source === sender && relay.kids.has(linkId)) relay.router.setWant(linkId, rungs);
  }

  /** What `linkId` asked for of `sender` before the router knew it; main otherwise. */
  private storedRungs(linkId: string, sender: string | null): FramesRung[] {
    const want = sender === null ? undefined : this.rungWants.get(linkId)?.get(sender);
    return want ? framesRungsOfWant(want) : [FRAMES_RUNG_MAIN];
  }

  /** Make sure `id` gets stream `key`: announced on its link and added to `fan`. */
  private openOut(
    id: string,
    key: string,
    announce: FramesStreamAnnounce,
    fan: FramesFanOut,
  ): void {
    const link = this.links.get(id);
    if (!link) return;
    if (fan.get(id) && link.out(key)) {
      link.reannounce(key, announce);
      return;
    }
    const out = link.openOut(key, announce, {
      askKey: (reason) => fan.askKey(reason),
      latestKey: () => fan.latestKey(),
    });
    if (out) fan.add(id, out);
  }

  private newFan(askUpstream: () => void): FramesFanOut {
    return new FramesFanOut({ askUpstream, now: this.host.now });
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
      const relay: RelayState = {
        source,
        kids: new Set(),
        tailUntil: null,
        rungs: new Map(),
        router: new FramesRungRouter({
          add: (kid, rung) => this.openForward(relay, kid, rung),
          remove: (kid, rung) => {
            relay.rungs.get(rung)?.fan.remove(kid);
            this.links.get(kid)?.closeOut(forwardKey(relay.source, rung));
          },
          waitingForKey: (kid, rung) => relay.rungs.get(rung)?.fan.get(kid)?.waitingForKey ?? true,
          onWanted: () => this.askUp(relay),
        }),
        askedUp: null,
      };
      this.relay = relay;
      for (const stream of this.links.get(source)?.inStreams() ?? []) {
        if (stream.sender === source && stream.kind === "camera")
          this.sourceAnnounced(relay, stream);
      }
    }
    const relay = this.relay;
    relay.tailUntil = null;
    const next = new Set(kids);
    for (const kid of relay.kids) if (!next.has(kid)) this.dropKid(kid);
    const added = [...next].filter((kid) => !relay.kids.has(kid));
    relay.kids = next;
    for (const kid of added) relay.router.addLink(kid, this.storedRungs(kid, source));
    this.syncRelay();
  }

  /** The relay's rung `rung` of its source, made on first use. */
  private relayRung(relay: RelayState, rung: FramesRung): RelayRung {
    let entry = relay.rungs.get(rung);
    if (!entry) {
      const made: RelayRung = {
        inIdx: null,
        announce: null,
        lastFrameAt: null,
        fan: this.newFan(() => {
          if (made.inIdx !== null) this.links.get(relay.source)?.askKey(made.inIdx);
        }),
      };
      relay.rungs.set(rung, made);
      entry = made;
    }
    return entry;
  }

  /** `kid` gets the source's `rung`, once the source announced it. */
  private openForward(relay: RelayState, kid: string, rung: FramesRung): void {
    const entry = relay.rungs.get(rung);
    if (!entry?.announce || entry.inIdx === null) return;
    this.openOut(kid, forwardKey(relay.source, rung), entry.announce, entry.fan);
  }

  /** Ask the source for every rung a child wants (main when none asked). */
  private askUp(relay: RelayState): void {
    const want = framesWantOfRungs(relay.router.wanted()) ?? "main";
    if (want === relay.askedUp) return;
    const link = this.links.get(relay.source);
    if (!link) return;
    link.sendRung(relay.source, want);
    relay.askedUp = want;
  }

  /** Children frames go to now; the health report's `enc`. */
  forwardingCount(): number {
    return unionIds([...(this.relay?.rungs.values() ?? [])].map((entry) => entry.fan)).length;
  }

  /** For the e2e and tests. */
  relaying(): {
    source: string | null;
    kids: string[];
    links: string[];
    keyAsks: FramesFanOut["upstreamStats"] | null;
    /** The rungs each child gets (#2638). */
    rungs: Record<string, FramesRung[]>;
    /** The rung want last sent up to the source. */
    askedUp: FramesRungWant | null;
  } {
    const relay = this.relay;
    const main = relay?.rungs.get(FRAMES_RUNG_MAIN);
    return {
      source: relay?.source ?? null,
      kids: [...(relay?.kids ?? [])],
      links: unionIds([...(relay?.rungs.values() ?? [])].map((entry) => entry.fan)),
      keyAsks: main ? { ...main.fan.upstreamStats } : null,
      rungs: Object.fromEntries(
        [...(relay?.kids ?? [])].map((kid) => [kid, relay!.router.sending(kid)]),
      ),
      askedUp: relay?.askedUp ?? null,
    };
  }

  /** For the e2e and the debug stats: what this tab decodes, and its lip sync. */
  receiving(): Record<
    string,
    {
      relay: string;
      shown: number;
      codec: number | null;
      lip: MeetLipSyncReport | null;
      /** The rung this tab asks for, and the rung the tile shows (#2638). */
      want: FramesRungWant;
      rung: FramesRung | null;
    }
  > {
    return Object.fromEntries(
      [...this.ins].map(([sender, entry]) => [
        sender,
        {
          relay: entry.relay,
          shown: entry.videoIn.progress,
          codec: entry.codec,
          lip: this.lipSync.report(sender, entry.videoIn),
          want: entry.wish.want,
          rung: entry.videoIn.shownRung,
        },
      ]),
    );
  }

  private dropKid(kid: string): void {
    this.relay?.router.removeLink(kid);
  }

  /** Open the forwarded rungs to every child with open channels, once the source announced them. */
  private syncRelay(): void {
    const relay = this.relay;
    if (!relay) return;
    for (const kid of relay.kids) {
      for (const rung of relay.router.sending(kid)) this.openForward(relay, kid, rung);
    }
    this.askUp(relay);
  }

  private endRelay(): void {
    const relay = this.relay;
    if (!relay) return;
    this.relay = null;
    for (const [rung, entry] of relay.rungs) {
      for (const kid of relay.kids) this.links.get(kid)?.closeOut(forwardKey(relay.source, rung));
      entry.fan.clear();
    }
  }

  // Inbound ----------------------------------------------------------------------

  /**
   * Child role: `sender` named a relay (or none) for this tab. A stream that
   * relay announced before the `relay-via` came is taken now.
   */
  viaChanged(sender: string): void {
    const relay = this.host.trustedRelay(sender);
    const entry = this.ins.get(sender);
    if (entry && entry.relay !== relay) this.release(sender);
    if (relay === null || this.ins.has(sender)) return;
    for (const stream of this.links.get(relay)?.inStreams() ?? []) {
      if (stream.sender === sender && stream.kind === "camera") this.childStream(relay, stream);
    }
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
    const relay = this.relay;
    if (!relay) return;
    for (const [rung, entry] of relay.rungs) {
      if (rung === FRAMES_RUNG_MAIN || entry.lastFrameAt === null) continue;
      if (now - entry.lastFrameAt < RUNG_GONE_MS) continue;
      // The source stopped this rung (its small encoder closed): children go back to main.
      entry.lastFrameAt = null;
      relay.router.lost(rung);
    }
  }

  private streamAnnounced(linkId: string, stream: FramesInStream): void {
    // An index that now names another stream no longer feeds the old one's decoder.
    for (const [sender, entry] of [...this.ins]) {
      if (entry.relay !== linkId) continue;
      for (const rung of entry.videoIn.rungs()) {
        if (entry.videoIn.idxOf(rung) !== stream.idx) continue;
        if (sender === stream.sender && rung === stream.rung) continue;
        entry.videoIn.dropRung(rung);
      }
      if (entry.videoIn.rungs().length === 0 && sender !== stream.sender) this.release(sender);
    }
    const relay = this.relay;
    if (relay && linkId === relay.source && stream.sender === relay.source) {
      if (stream.kind === "camera") this.sourceAnnounced(relay, stream);
      return;
    }
    if (relay && linkId === relay.source) {
      // The source's index now names something else: forward nothing until it announces again.
      for (const entry of relay.rungs.values()) {
        if (entry.inIdx !== stream.idx) continue;
        entry.inIdx = null;
        entry.fan.reset();
      }
    }
    if (stream.kind !== "camera") return;
    // Trust: only the relay the sender named, over the sender's own link.
    if (this.host.trustedRelay(stream.sender) !== linkId) return;
    this.childStream(linkId, stream);
  }

  private sourceAnnounced(relay: RelayState, stream: FramesInStream): void {
    const entry = this.relayRung(relay, stream.rung);
    // Another index from the source is another stream: the retained keyframe no longer fits.
    if (entry.inIdx !== stream.idx) entry.fan.reset();
    entry.inIdx = stream.idx;
    entry.announce = announceOf(stream);
    // An index that moved from one rung to the other no longer names the old rung.
    for (const [rung, other] of relay.rungs) {
      if (rung === stream.rung || other.inIdx !== stream.idx) continue;
      other.inIdx = null;
      other.fan.reset();
    }
    this.syncRelay();
  }

  private childStream(linkId: string, stream: FramesInStream): void {
    const open = this.codecs?.openVideoIn;
    if (!open) return;
    if (stream.rung !== FRAMES_RUNG_MAIN && stream.rung !== FRAMES_RUNG_SMALL) return;
    let entry = this.ins.get(stream.sender);
    if (entry && entry.relay !== linkId) {
      this.release(stream.sender);
      entry = undefined;
    }
    const info = { sender: stream.sender, codec: stream.codec, w: stream.w, h: stream.h };
    if (!entry) {
      const link = this.links.get(linkId);
      if (!link) return;
      const sender = stream.sender;
      const videoIn = open({
        idx: stream.idx,
        rung: stream.rung,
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
      const made: InState = { relay: linkId, codec: null, videoIn, track: null, wish };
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
    entry.videoIn.announce(info, stream.rung, stream.idx);
  }

  private frameIn(linkId: string, idx: number, frame: FramesAssembled): void {
    const relay = this.relay;
    if (relay && linkId === relay.source) {
      for (const entry of relay.rungs.values()) {
        if (entry.inIdx !== idx) continue;
        entry.lastFrameAt = this.host.now();
        entry.fan.push(frame);
        // A child's switch of rung ends once the new rung's keyframe went out to it.
        relay.router.settle();
        return;
      }
    }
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
  ): { frames: number; track: MediaStreamTrack | null } | null {
    const entry = this.ins.get(sender);
    if (!entry || entry.relay !== relay) return null;
    return { frames: entry.videoIn.progress, track: entry.track };
  }

  release(sender: string): void {
    const entry = this.ins.get(sender);
    if (!entry) return;
    this.ins.delete(sender);
    this.lipSync.untrack(sender);
    entry.videoIn.close();
  }
}

/** Every link some fan-out sends to, once each. */
function unionIds(fans: Iterable<FramesFanOut>): string[] {
  const ids = new Set<string>();
  for (const fan of fans) for (const id of fan.ids()) ids.add(id);
  return [...ids];
}

function announceOf(stream: FramesInStream): FramesStreamAnnounce {
  const { idx: _idx, ...announce } = stream;
  return announce;
}

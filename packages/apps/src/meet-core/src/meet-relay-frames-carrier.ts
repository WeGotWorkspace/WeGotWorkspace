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
import {
  framesShareCodecTuning,
  framesShareRung,
  sameFramesShareRung,
  type FramesShareRung,
} from "@/lib/rtc/frames/frames-share";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type {
  MeetFramesCodecSender,
  MeetFramesCodecs,
  MeetFramesEncodeStream,
  MeetFramesVideoIn,
} from "@/meet-core/src/meet-frames-adapters";
import { MeetFramesLipSync, type MeetLipSyncReport } from "@/meet-core/src/meet-frames-lip-sync";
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
 * Screen share (#2639, spec "Screen share"): a share replaces the camera on
 * the presenter's video sender, so it also replaces the camera as this tab's
 * one own stream (`kind: "share"`, rung 2). It runs its own codec choice with
 * the share's size and frame rate (`framesShareCodecTuning`), and encodes
 * with the share's rung, bitrate and detail hint. A switch between camera and
 * share is a new encoder: the stream closes and opens again on every link,
 * and receivers and relays start it over.
 */

/** Which of this tab's videos its own stream carries. */
export type MeetFramesKind = "camera" | "share";

/** A live share as the encoder reads it (#2639). */
export type MeetFramesShareSource = {
  track: MediaStreamTrack;
  /** The admin ceiling for a share's height (`effectiveShareProfile`), null when none. */
  ceilingHeight: number | null;
  lowData: boolean;
};

export type MeetFramesHost = {
  now: () => number;
  myId: () => string | null;
  pc: (remoteId: string) => RTCPeerConnection | null;
  /** A text frame on the `meet` channel to one remote. */
  sendMeet: (remoteId: string, text: string) => void;
  /** The camera track the encoder reads, or null while there is none. */
  camera: () => MediaStreamTrack | null;
  /** The live share, which the encoder reads instead of the camera (#2639); null while none. */
  share?: () => MeetFramesShareSource | null;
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
};

/** How long frames go on after the tree ended (spec "Switching between carriers"). */
export const MEET_FRAMES_TAIL_MS = 2000;

/** The codec choice and lip sync run about once per second. */
const SLOW_TICK_MS = 1000;

/** Every receiver decodes VP8 (`FRAMES_CODEC_TUNING.alwaysDecoded`): a cap not seen yet counts so. */
const ALWAYS_DECODED: readonly FramesCodecId[] = [0];

/** Stream keys on a link: this tab's own camera, and the stream it forwards. */
const OWN = "cam";
const forwardKey = (sender: string): string => `fwd:${sender}`;

type SetupEntry = { pc: RTCPeerConnection; setup: FramesLinkSetup };

type SenderState = {
  /** What the own stream carries now (#2639). */
  kind: MeetFramesKind;
  /** The share's rung while `kind` is "share". */
  shareRung: FramesShareRung | null;
  /** The share's codec choice while `kind` is "share"; `codec` stays the camera's. */
  shareCodec: MeetFramesCodecSender | null;
  targets: Set<string>;
  /** Everyone who gets this tab's frames: the relays and their children. */
  receivers: string[];
  /** The codec choice; null until the codecs are known, or where this tab cannot send. */
  codec: MeetFramesCodecSender | null;
  /** The tree ended: frames go on to the last targets until then. */
  tailUntil: number | null;
  encoder: MeetFramesEncodeStream | null;
  track: MediaStreamTrack | null;
  fan: FramesFanOut;
  /** Encoding failed for this kind: the tree uses the RTP carrier (a share: direct video). */
  failed: Set<MeetFramesKind>;
  /** The small rung is wanted (#2638): the encoder runs it and the cost gate counts it. */
  small: boolean;
};

type RelayState = {
  source: string;
  kids: Set<string>;
  tailUntil: number | null;
  /** The source's stream index on the source's link, once announced. */
  inIdx: number | null;
  announce: FramesStreamAnnounce | null;
  fan: FramesFanOut;
};

type InState = {
  relay: string;
  idx: number;
  /** Camera or share, as last announced (#2639). */
  kind: MeetFramesKind;
  /** The codec last announced for the stream. */
  codec: number | null;
  videoIn: MeetFramesVideoIn;
  track: MediaStreamTrack | null;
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
    this.sender = {
      kind: "camera",
      shareRung: null,
      shareCodec: null,
      targets: new Set(),
      receivers: [],
      codec: null,
      tailUntil: null,
      encoder: null,
      track: null,
      fan: this.newFan(() => this.sender.encoder?.requestKey()),
      failed: new Set(),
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
        switchTo: (step) => this.switchStep("camera", step),
        reopen: (step) => {
          if (this.sender.kind === "camera") this.reopenEncoder(step);
        },
      });
      this.syncSource();
      this.syncReceivers();
    }
    for (const id of this.meetOpen) this.announce(id);
    this.host.linksChanged();
  }

  /**
   * This tab can send its own stream (camera, or the share while one is
   * live) as frames now: it encodes, and that stream's codec choice says frames.
   */
  canSend(): boolean {
    this.syncSource();
    const codec = this.activeCodec();
    return (
      Boolean(this.codecs?.openEncoder) &&
      !this.sender.failed.has(this.sender.kind) &&
      codec !== null &&
      codec.current().carrier === "frames"
    );
  }

  /** What the own stream carries: the tree plans a share tree while it is "share". */
  sendingKind(): MeetFramesKind {
    this.syncSource();
    return this.sender.kind;
  }

  /** Target bitrate of the own stream: what one relay link costs the sender. */
  sendBitrate(): number {
    return this.sender.kind === "share" && this.sender.shareRung
      ? this.sender.shareRung.bitrate
      : FRAMES_TUNING.mainBitrate;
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
    this.sender.shareCodec?.close();
    this.sender.shareCodec = null;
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
    sender.fan.tick();
    this.relay?.fan.tick();
    this.lipSync.ping();
    if (now - this.slowTickAt >= SLOW_TICK_MS) {
      this.slowTickAt = now;
      this.activeCodec()?.tick();
      void this.lipSync.poll((id) => this.ins.get(id)?.videoIn ?? null);
    }
    if (sender.tailUntil !== null && now >= sender.tailUntil) this.stopSender();
    else this.syncSource();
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
    });
    this.links.set(remoteId, link);
    this.syncRelay();
    this.host.linksChanged();
  }

  private linkClosed(remoteId: string): void {
    const link = this.links.get(remoteId);
    if (!link) return;
    link.close();
    this.links.delete(remoteId);
    this.faults?.drop(remoteId);
    this.sender.fan.remove(remoteId);
    this.relay?.fan.remove(remoteId);
    if (this.relay?.source === remoteId) {
      this.relay.inIdx = null;
      this.relay.fan.reset();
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
    sender.targets = next;
    sender.receivers = [...new Set(receivers)];
    this.syncReceivers();
    this.ensureEncoder();
  }

  /** For the e2e and tests. */
  sending(): {
    kind: MeetFramesKind;
    /** The cost gate's last p90 encode time per frame, ms (debug stats, e2e). */
    encodeP90Ms: number | null;
    targets: string[];
    encoding: boolean;
    links: string[];
    choice: ReturnType<MeetFramesCodecSender["current"]> | null;
    /** `frames-cap.dec` of each receiver the codec choice hears. */
    receivers: Record<string, readonly FramesCodecId[] | null>;
    keyAsks: FramesFanOut["upstreamStats"];
  } {
    return {
      kind: this.sender.kind,
      encodeP90Ms: this.activeCodec()?.costP90Ms?.() ?? null,
      targets: [...this.sender.targets],
      encoding: this.sender.encoder !== null,
      links: this.sender.fan.ids(),
      choice: this.activeCodec()?.current() ?? null,
      receivers: Object.fromEntries(
        this.sender.receivers.map((id) => [id, this.decs.get(id) ?? null]),
      ),
      keyAsks: { ...this.sender.fan.upstreamStats },
    };
  }

  /** The codec choice hears the `frames-cap.dec` of everyone who gets this tab's frames. */
  private syncReceivers(): void {
    const codec = this.activeCodec();
    if (!codec) return;
    const wasFrames = codec.current().carrier === "frames";
    codec.setReceivers(this.sender.receivers.map((id) => this.decs.get(id) ?? ALWAYS_DECODED));
    if ((codec.current().carrier === "frames") !== wasFrames) this.host.linksChanged();
  }

  private dropTarget(id: string): void {
    this.sender.fan.remove(id);
    this.links.get(id)?.closeOut(OWN);
  }

  /** The codec choice of what the own stream carries now. */
  private activeCodec(): MeetFramesCodecSender | null {
    return this.sender.kind === "share" ? this.sender.shareCodec : this.sender.codec;
  }

  /** The track the own stream reads now: the live share, else the camera. */
  private ownTrack(): MediaStreamTrack | null {
    return this.sender.kind === "share" ? (this.host.share?.()?.track ?? null) : this.host.camera();
  }

  /** A codec choice switches the encoder only while its kind is the one encoding. */
  private switchStep(kind: MeetFramesKind, step: FramesSendStep): Promise<boolean> {
    if (this.sender.kind !== kind) return Promise.resolve(false);
    return this.sender.encoder?.setStep(step) ?? Promise.resolve(false);
  }

  /**
   * Follow the presenter's video (#2639): a share starting or ending, or the
   * share's rung changing (its size, the ceiling, low-data mode), restarts
   * the own stream on a new encoder with the share's own codec choice; a new
   * track of the same kind restarts the encoder.
   */
  private syncSource(): void {
    if (this.stopped) return;
    const sender = this.sender;
    const share = this.host.share?.() ?? null;
    const kind: MeetFramesKind = share ? "share" : "camera";
    let rung: FramesShareRung | null = null;
    if (share) {
      const settings = share.track.getSettings?.() ?? {};
      rung = framesShareRung({
        width: settings.width,
        height: settings.height,
        ceilingHeight: share.ceilingHeight,
        lowData: share.lowData,
      });
    }
    const sameRung =
      rung === null || (sender.shareRung !== null && sameFramesShareRung(rung, sender.shareRung));
    if (kind === sender.kind && sameRung) {
      if (sender.encoder && sender.track !== this.ownTrack()) this.restartEncoder();
      return;
    }
    this.closeOwnStream();
    sender.shareCodec?.close();
    sender.shareCodec = null;
    // A failed share stays on direct video for that share only.
    if (sender.kind === "share") sender.failed.delete("share");
    sender.kind = kind;
    sender.shareRung = rung;
    const codecs = this.codecs;
    if (rung && codecs?.openEncoder) {
      sender.shareCodec = codecs.openSender(
        {
          switchTo: (step) => this.switchStep("share", step),
          reopen: (step) => {
            if (this.sender.kind === "share") this.reopenEncoder(step);
          },
        },
        framesShareCodecTuning(rung),
      );
    }
    this.syncReceivers();
    this.ensureEncoder();
    this.host.linksChanged();
  }

  private ensureEncoder(): void {
    const sender = this.sender;
    const open = this.codecs?.openEncoder;
    const track = this.ownTrack();
    const step = this.activeCodec()?.startStep() ?? null;
    if (sender.encoder || !open || !track || sender.failed.has(sender.kind) || !step) return;
    if (sender.targets.size === 0) return;
    const kind = sender.kind;
    const encoder = open(
      step,
      {
        onFrame: (frame) => {
          if (sender.encoder === encoder) this.ownFrame(frame);
        },
        onStop: (reason) => {
          if (sender.encoder !== encoder) return;
          this.closeOwnStream();
          // An error leaves frames for this call: the tree falls back to the RTP carrier.
          if (reason === "error") {
            sender.failed.add(kind);
            this.host.linksChanged();
          }
        },
        onSmallStop: () => {
          if (sender.encoder === encoder) this.setSmall(false);
        },
      },
      kind === "share" ? (sender.shareRung ?? undefined) : undefined,
    );
    sender.encoder = encoder;
    sender.track = track;
    encoder.attach(track);
    // A share has no small rung: it thins its frame rate, never its sharpness.
    if (sender.small && kind === "camera") encoder.setSmall(true);
  }

  /**
   * Open or close the small rung (#2638): the encoder runs it and the cost
   * gate counts both rungs. Its frames are not forwarded until rung routing.
   */
  setSmall(on: boolean): void {
    this.sender.small = on;
    this.sender.codec?.setSmall(on);
    if (this.sender.kind === "camera") this.sender.encoder?.setSmall(on);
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
    for (const id of sender.fan.ids()) this.links.get(id)?.closeOut(OWN);
    sender.fan.clear();
    encoder?.stop();
  }

  private stopSender(): void {
    this.closeOwnStream();
    this.sender.targets = new Set();
    this.sender.tailUntil = null;
  }

  private ownFrame(frame: FramesEncodedFrame): void {
    const me = this.host.myId();
    if (!me) return;
    const sender = this.sender;
    const announce: FramesStreamAnnounce = {
      sender: me,
      kind: sender.kind,
      rung: frame.rung,
      codec: frame.codec,
      w: frame.width,
      h: frame.height,
    };
    this.activeCodec()?.onFrame(frame);
    // The small rung is not forwarded until rung routing; a share's rung is 2.
    if (frame.rung === 1) return;
    for (const id of sender.targets) this.openOut(id, OWN, announce, sender.fan);
    sender.fan.push(frame);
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
      const inStream = this.links
        .get(source)
        ?.inStreams()
        .find((stream) => stream.sender === source && stream.rung !== 1);
      const relay: RelayState = {
        source,
        kids: new Set(),
        tailUntil: null,
        inIdx: inStream?.idx ?? null,
        announce: inStream ? announceOf(inStream) : null,
        fan: this.newFan(() => {
          if (relay.inIdx !== null) this.links.get(relay.source)?.askKey(relay.inIdx);
        }),
      };
      this.relay = relay;
    }
    const relay = this.relay;
    relay.tailUntil = null;
    const next = new Set(kids);
    for (const kid of relay.kids) if (!next.has(kid)) this.dropKid(kid);
    relay.kids = next;
    this.syncRelay();
  }

  /** Children frames go to now; the health report's `enc`. */
  forwardingCount(): number {
    return this.relay?.fan.ids().length ?? 0;
  }

  /** For the e2e and tests. */
  relaying(): {
    source: string | null;
    kids: string[];
    links: string[];
    keyAsks: FramesFanOut["upstreamStats"] | null;
  } {
    return {
      source: this.relay?.source ?? null,
      kids: [...(this.relay?.kids ?? [])],
      links: this.relay?.fan.ids() ?? [],
      keyAsks: this.relay ? { ...this.relay.fan.upstreamStats } : null,
    };
  }

  /** For the e2e and the debug stats: what this tab decodes, and its lip sync. */
  receiving(): Record<
    string,
    { relay: string; shown: number; codec: number | null; lip: MeetLipSyncReport | null }
  > {
    return Object.fromEntries(
      [...this.ins].map(([sender, entry]) => [
        sender,
        {
          relay: entry.relay,
          shown: entry.videoIn.progress,
          codec: entry.codec,
          lip: this.lipSync.report(sender, entry.videoIn),
        },
      ]),
    );
  }

  private dropKid(kid: string): void {
    const relay = this.relay;
    if (!relay) return;
    relay.fan.remove(kid);
    this.links.get(kid)?.closeOut(forwardKey(relay.source));
  }

  /** Open the forwarded stream to every child with open channels, once the source announced it. */
  private syncRelay(): void {
    const relay = this.relay;
    if (!relay?.announce || relay.inIdx === null) return;
    for (const kid of relay.kids) {
      this.openOut(kid, forwardKey(relay.source), relay.announce, relay.fan);
    }
  }

  private endRelay(): void {
    const relay = this.relay;
    if (!relay) return;
    this.relay = null;
    for (const kid of relay.kids) this.links.get(kid)?.closeOut(forwardKey(relay.source));
    relay.fan.clear();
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
    const stream = this.links
      .get(relay)
      ?.inStreams()
      .find((candidate) => candidate.sender === sender && candidate.rung !== 1);
    if (stream) this.childStream(relay, stream);
  }

  private streamAnnounced(linkId: string, stream: FramesInStream): void {
    // An index that now names another sender no longer feeds the old one's decoder.
    for (const [sender, entry] of [...this.ins]) {
      if (entry.relay === linkId && entry.idx === stream.idx && sender !== stream.sender) {
        this.release(sender);
      }
    }
    const relay = this.relay;
    if (relay && linkId === relay.source && stream.sender === relay.source) {
      if (stream.rung !== 1) this.sourceAnnounced(relay, stream);
      return;
    }
    if (relay && linkId === relay.source && stream.idx === relay.inIdx) {
      // The source's index now names something else: forward nothing until it announces again.
      relay.inIdx = null;
      relay.fan.reset();
    }
    if (stream.rung === 1) return;
    // Trust: only the relay the sender named, over the sender's own link.
    if (this.host.trustedRelay(stream.sender) !== linkId) return;
    this.childStream(linkId, stream);
  }

  private sourceAnnounced(relay: RelayState, stream: FramesInStream): void {
    if (relay.announce && relay.announce.kind !== stream.kind) {
      // Camera to share or back (#2639): a new encoder, its seqs start over. Every
      // child's stream starts over too, from the new stream's first keyframe.
      for (const kid of relay.fan.ids()) this.links.get(kid)?.closeOut(forwardKey(relay.source));
      relay.fan.clear();
    } else if (relay.inIdx !== stream.idx) {
      // Another index from the source is another stream: the retained keyframe no longer fits.
      relay.fan.reset();
    }
    relay.inIdx = stream.idx;
    relay.announce = announceOf(stream);
    this.syncRelay();
  }

  private childStream(linkId: string, stream: FramesInStream): void {
    const open = this.codecs?.openVideoIn;
    if (!open) return;
    let entry = this.ins.get(stream.sender);
    if (entry && (entry.relay !== linkId || entry.idx !== stream.idx)) {
      this.release(stream.sender);
      entry = undefined;
    }
    if (!entry) {
      const link = this.links.get(linkId);
      if (!link) return;
      const sender = stream.sender;
      const videoIn = open({
        idx: stream.idx,
        sendControl: (text) => link.sendControlText(text),
        // Frames cannot be shown here: the child's start timeout swaps back.
        onFailed: () => this.release(sender),
      });
      const made: InState = {
        relay: linkId,
        idx: stream.idx,
        kind: stream.kind,
        codec: null,
        videoIn,
        track: null,
      };
      this.ins.set(sender, made);
      this.lipSync.track(sender);
      void videoIn.track.then((track) => {
        if (this.ins.get(sender) === made) made.track = track;
      });
      entry = made;
    }
    entry.codec = stream.codec;
    entry.kind = stream.kind;
    entry.videoIn.announce({
      sender: stream.sender,
      kind: stream.kind,
      codec: stream.codec,
      w: stream.w,
      h: stream.h,
    });
  }

  private frameIn(linkId: string, idx: number, frame: FramesAssembled): void {
    const relay = this.relay;
    if (relay && linkId === relay.source && idx === relay.inIdx) {
      relay.fan.push(frame);
      return;
    }
    for (const entry of this.ins.values()) {
      if (entry.relay === linkId && entry.idx === idx) entry.videoIn.push(frame);
    }
  }

  // MeetRelayFramesSource ----------------------------------------------------------

  progress(
    sender: string,
    relay: string,
  ): { frames: number; track: MediaStreamTrack | null; kind: MeetFramesKind } | null {
    const entry = this.ins.get(sender);
    if (!entry || entry.relay !== relay) return null;
    return { frames: entry.videoIn.progress, track: entry.track, kind: entry.kind };
  }

  release(sender: string): void {
    const entry = this.ins.get(sender);
    if (!entry) return;
    this.ins.delete(sender);
    this.lipSync.untrack(sender);
    entry.videoIn.close();
  }
}

function announceOf(stream: FramesInStream): FramesStreamAnnounce {
  const { idx: _idx, ...announce } = stream;
  return announce;
}

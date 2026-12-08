import { FramesLinkSetup, type FramesChannels } from "@/lib/rtc/frames/frames-channels";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FramesFanOut } from "@/lib/rtc/frames/frames-fan-out";
import {
  FramesLink,
  type FramesInStream,
  type FramesLinkChannels,
  type FramesStreamAnnounce,
} from "@/lib/rtc/frames/frames-link";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesReceivedFrame, FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import type { MeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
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
 */

/** One encoded camera stream in the codec worker (`FramesSentStream` fits). */
export type MeetFramesEncodeStream = {
  attach(track: MediaStreamTrack): void;
  requestKey(): void;
  stop(): void;
};

/** One incoming stream from frame to track (`FramesVideoIn` fits). */
export type MeetFramesVideoIn = {
  readonly track: Promise<MediaStreamTrack>;
  readonly progress: number;
  announce(info: FramesStreamInfo): void;
  push(frame: FramesReceivedFrame): void;
  tick(): void;
  close(): void;
};

/** What this browser can do with frames; the session builds it from probes, tests from fakes. */
export type MeetFramesCodecs = {
  /** The `frames-cap` this tab announces on every link. */
  cap: MeetFramesCap;
  /** Open the camera encoder, or null where this browser cannot send frames. */
  openEncoder:
    | ((handlers: {
        onFrame: (frame: FramesEncodedFrame) => void;
        onStop: (reason: "stopped" | "ended" | "error") => void;
      }) => MeetFramesEncodeStream)
    | null;
  /** A decoder and renderer for one stream, or null where this browser cannot show frames. */
  openVideoIn:
    | ((options: {
        idx: number;
        sendControl: (text: string) => void;
        onFailed: () => void;
      }) => MeetFramesVideoIn)
    | null;
  close(): void;
};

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
};

/** How long frames go on after the tree ended (spec "Switching between carriers"). */
export const MEET_FRAMES_TAIL_MS = 2000;

/** Stream keys on a link: this tab's own camera, and the stream it forwards. */
const OWN = "cam";
const forwardKey = (sender: string): string => `fwd:${sender}`;

type SetupEntry = { pc: RTCPeerConnection; setup: FramesLinkSetup };

type SenderState = {
  targets: Set<string>;
  /** The tree ended: frames go on to the last targets until then. */
  tailUntil: number | null;
  encoder: MeetFramesEncodeStream | null;
  track: MediaStreamTrack | null;
  fan: FramesFanOut;
  /** Encoding failed: the tree uses the RTP carrier for this sender. */
  failed: boolean;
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
  private stopped = false;

  constructor(private readonly host: MeetFramesHost) {
    this.sender = {
      targets: new Set(),
      tailUntil: null,
      encoder: null,
      track: null,
      fan: this.newFan(() => this.sender.encoder?.requestKey()),
      failed: false,
    };
  }

  /** The browser's codecs are known (probes are async): announce `frames-cap` everywhere. */
  setCodecs(codecs: MeetFramesCodecs): void {
    if (this.stopped) {
      codecs.close();
      return;
    }
    this.codecs = codecs;
    for (const id of this.meetOpen) this.announce(id);
  }

  /** This tab can send its camera as frames now. */
  canSend(): boolean {
    return Boolean(this.codecs?.openEncoder) && !this.sender.failed;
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
    this.setupFor(remoteId, pc)?.handleCap(cap);
  }

  peerLeft(remoteId: string): void {
    this.meetOpen.delete(remoteId);
    this.dropSetup(remoteId);
    if (this.relay?.source === remoteId) this.endRelay();
    for (const [sender, entry] of [...this.ins]) {
      if (sender === remoteId || entry.relay === remoteId) this.release(sender);
    }
  }

  stop(): void {
    this.stopped = true;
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
    const link = new FramesLink({
      channels,
      now: this.host.now,
      onStream: (stream) => this.streamAnnounced(remoteId, stream),
      onFrame: (idx, frame) => this.frameIn(remoteId, idx, frame),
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
    this.sender.fan.remove(remoteId);
    this.relay?.fan.remove(remoteId);
    if (this.relay?.source === remoteId) this.relay.inIdx = null;
    // A child's stream through this relay stalls; its own fallback swaps back.
    this.host.linksChanged();
  }

  // Sender -------------------------------------------------------------------

  /**
   * The relays this tab's plan sends frames to. Empty ends the tree: frames
   * go on to the last ones for 2 s, then the encoder stops.
   */
  setTargets(ids: readonly string[]): void {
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
    this.ensureEncoder();
  }

  /** For the e2e and tests. */
  sending(): { targets: string[]; encoding: boolean; links: string[] } {
    return {
      targets: [...this.sender.targets],
      encoding: this.sender.encoder !== null,
      links: this.sender.fan.ids(),
    };
  }

  private dropTarget(id: string): void {
    this.sender.fan.remove(id);
    this.links.get(id)?.closeOut(OWN);
  }

  private ensureEncoder(): void {
    const sender = this.sender;
    const open = this.codecs?.openEncoder;
    const track = this.host.camera();
    if (sender.encoder || !open || !track || sender.failed) return;
    const encoder = open({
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
    });
    sender.encoder = encoder;
    sender.track = track;
    encoder.attach(track);
  }

  private restartEncoder(): void {
    this.closeOwnStream();
    this.ensureEncoder();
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
      kind: "camera",
      rung: frame.rung,
      codec: frame.codec,
      w: frame.width,
      h: frame.height,
    };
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
        .find((stream) => stream.sender === source && stream.kind === "camera");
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
  relaying(): { source: string | null; kids: string[]; links: string[] } {
    return {
      source: this.relay?.source ?? null,
      kids: [...(this.relay?.kids ?? [])],
      links: this.relay?.fan.ids() ?? [],
    };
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
      .find((candidate) => candidate.sender === sender && candidate.kind === "camera");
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
      if (stream.kind === "camera") this.sourceAnnounced(relay, stream);
      return;
    }
    if (relay && linkId === relay.source && stream.idx === relay.inIdx) {
      // The source's index now names something else: forward nothing until it announces again.
      relay.inIdx = null;
      relay.fan.reset();
    }
    if (stream.kind !== "camera") return;
    // Trust: only the relay the sender named, over the sender's own link.
    if (this.host.trustedRelay(stream.sender) !== linkId) return;
    this.childStream(linkId, stream);
  }

  private sourceAnnounced(relay: RelayState, stream: FramesInStream): void {
    // Another index from the source is another stream: the retained keyframe no longer fits.
    if (relay.inIdx !== stream.idx) relay.fan.reset();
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
      const made: InState = { relay: linkId, idx: stream.idx, videoIn, track: null };
      this.ins.set(sender, made);
      void videoIn.track.then((track) => {
        if (this.ins.get(sender) === made) made.track = track;
      });
      entry = made;
    }
    entry.videoIn.announce({
      sender: stream.sender,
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
  ): { frames: number; track: MediaStreamTrack | null } | null {
    const entry = this.ins.get(sender);
    if (!entry || entry.relay !== relay) return null;
    return { frames: entry.videoIn.progress, track: entry.track };
  }

  release(sender: string): void {
    const entry = this.ins.get(sender);
    if (!entry) return;
    this.ins.delete(sender);
    entry.videoIn.close();
  }
}

function announceOf(stream: FramesInStream): FramesStreamAnnounce {
  const { idx: _idx, ...announce } = stream;
  return announce;
}

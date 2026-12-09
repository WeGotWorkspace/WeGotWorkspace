import type { FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesFanOut } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesLink, FramesStreamAnnounce } from "@/lib/rtc/frames/frames-link";
import {
  framesShareCodecTuning,
  framesShareRung,
  sameFramesShareRung,
  type FramesShareRung,
} from "@/lib/rtc/frames/frames-share";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import type {
  MeetFramesCodecSender,
  MeetFramesCodecs,
  MeetFramesEncodeStream,
} from "@/meet-core/src/meet-frames-adapters";

/**
 * The sender role of the frames carrier (`MeetFramesCarrier`, #2634): this
 * tab's own stream, encoded once and fanned out to the relays of its plan.
 *
 * - The codec choice (`FramesCodecSender`) picks the codec and size from the
 *   `frames-cap.dec` of every receiver (relays and their children) and the
 *   measured encode cost; it switches the running encoder, or leaves frames
 *   for the RTP tree when even the lowest step is too slow.
 * - When the tree ends, frames go on for 2 s, so children swap back to direct
 *   video without a gap.
 * - Screen share (#2639, spec "Screen share"): a share replaces the camera on
 *   the presenter's video sender, so it also replaces the camera as the own
 *   stream (`kind: "share"`, rung 2), with its own codec choice for the
 *   share's size and frame rate (`framesShareCodecTuning`), and the share's
 *   rung, bitrate and detail hint in the encoder. A switch between camera and
 *   share is a new encoder: the stream closes and opens again on every link.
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

export type MeetFramesOwnSenderHost = {
  now: () => number;
  myId: () => string | null;
  camera: () => MediaStreamTrack | null;
  share?: () => MeetFramesShareSource | null;
  /** Frames left or came back, or the stream changed kind: the tree plans again. */
  linksChanged: () => void;
  link: (id: string) => FramesLink | undefined;
  /** `frames-cap.dec` of a remote that said ok. */
  dec: (id: string) => readonly FramesCodecId[] | undefined;
  newFan: (askUpstream: () => void) => FramesFanOut;
};

/** How long frames go on after the tree ended (spec "Switching between carriers"). */
export const MEET_FRAMES_TAIL_MS = 2000;

/** Every receiver decodes VP8 (`FRAMES_CODEC_TUNING.alwaysDecoded`): a cap not seen yet counts so. */
const ALWAYS_DECODED: readonly FramesCodecId[] = [0];

/** Stream key of this tab's own stream on a link. */
const OWN = "cam";

/** Make sure `id` gets stream `key` on `link`: announced and added to `fan`. */
export function framesOpenOut(
  link: FramesLink | undefined,
  id: string,
  key: string,
  announce: FramesStreamAnnounce,
  fan: FramesFanOut,
): void {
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

export class MeetFramesOwnSender {
  private codecs: MeetFramesCodecs | null = null;
  /** What the own stream carries now (#2639). */
  private kind: MeetFramesKind = "camera";
  /** The share's rung while `kind` is "share". */
  private shareRung: FramesShareRung | null = null;
  /** The camera's codec choice; null until the codecs are known, or where this tab cannot send. */
  private codec: MeetFramesCodecSender | null = null;
  /** The share's codec choice while `kind` is "share". */
  private shareCodec: MeetFramesCodecSender | null = null;
  private targets = new Set<string>();
  /** Everyone who gets this tab's frames: the relays and their children. */
  private receivers: string[] = [];
  /** The tree ended: frames go on to the last targets until then. */
  private tailUntil: number | null = null;
  private encoder: MeetFramesEncodeStream | null = null;
  private track: MediaStreamTrack | null = null;
  private readonly fan: FramesFanOut;
  /** Encoding failed for this kind: the tree uses the RTP carrier (a share: direct video). */
  private readonly failed = new Set<MeetFramesKind>();
  /** The small rung is wanted (#2638): the encoder runs it and the cost gate counts it. */
  private small = false;
  private stopped = false;

  constructor(private readonly host: MeetFramesOwnSenderHost) {
    this.fan = host.newFan(() => this.encoder?.requestKey());
  }

  /** The browser's codecs are known: open the camera's codec choice where this tab can encode. */
  setCodecs(codecs: MeetFramesCodecs): void {
    this.codecs = codecs;
    if (!codecs.openEncoder) return;
    this.codec = codecs.openSender({
      switchTo: (step) => this.switchStep("camera", step),
      reopen: (step) => {
        if (this.kind === "camera") this.reopenEncoder(step);
      },
    });
    this.syncSource();
    this.receiversChanged();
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
      !this.failed.has(this.kind) &&
      codec !== null &&
      codec.current().carrier === "frames"
    );
  }

  /** What the own stream carries: the tree plans a share tree while it is "share". */
  sendingKind(): MeetFramesKind {
    this.syncSource();
    return this.kind;
  }

  /** Target bitrate of the own stream: what one relay link costs the sender. */
  sendBitrate(): number {
    return this.kind === "share" && this.shareRung
      ? this.shareRung.bitrate
      : FRAMES_TUNING.mainBitrate;
  }

  /** `id` gets this tab's frames (a relay or a child of one). */
  hasReceiver(id: string): boolean {
    return this.receivers.includes(id);
  }

  /** The link to `id` closed. */
  linkClosed(id: string): void {
    this.fan.remove(id);
  }

  /** Every carrier tick: key asks, the tail, and the source (a share starting or ending). */
  tick(now: number): void {
    this.fan.tick();
    if (this.tailUntil !== null && now >= this.tailUntil) this.stopSending();
    else this.syncSource();
  }

  /** About once per second: the codec choice. */
  slowTick(): void {
    this.activeCodec()?.tick();
  }

  /**
   * The relays this tab's plan sends frames to, and everyone who gets them
   * (`receivers`: the relays and their children) for the codec choice. Empty
   * ends the tree: frames go on to the last ones for 2 s, then the encoder
   * stops.
   */
  setTargets(ids: readonly string[], receivers: readonly string[] = ids): void {
    if (ids.length === 0) {
      if (this.targets.size > 0 && this.tailUntil === null) {
        this.tailUntil = this.host.now() + MEET_FRAMES_TAIL_MS;
      }
      return;
    }
    this.tailUntil = null;
    const next = new Set(ids);
    for (const id of this.targets) {
      if (next.has(id)) continue;
      this.fan.remove(id);
      this.host.link(id)?.closeOut(OWN);
    }
    this.targets = next;
    this.receivers = [...new Set(receivers)];
    this.receiversChanged();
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
      kind: this.kind,
      encodeP90Ms: this.activeCodec()?.costP90Ms?.() ?? null,
      targets: [...this.targets],
      encoding: this.encoder !== null,
      links: this.fan.ids(),
      choice: this.activeCodec()?.current() ?? null,
      receivers: Object.fromEntries(this.receivers.map((id) => [id, this.host.dec(id) ?? null])),
      keyAsks: { ...this.fan.upstreamStats },
    };
  }

  /** The codec choice hears the `frames-cap.dec` of everyone who gets this tab's frames. */
  receiversChanged(): void {
    const codec = this.activeCodec();
    if (!codec) return;
    const wasFrames = codec.current().carrier === "frames";
    codec.setReceivers(this.receivers.map((id) => this.host.dec(id) ?? ALWAYS_DECODED));
    if ((codec.current().carrier === "frames") !== wasFrames) this.host.linksChanged();
  }

  /**
   * Open or close the small rung (#2638): the encoder runs it and the cost
   * gate counts both rungs. Its frames are not forwarded until rung routing.
   */
  setSmall(on: boolean): void {
    this.small = on;
    this.codec?.setSmall(on);
    if (this.kind === "camera") this.encoder?.setSmall(on);
  }

  stop(): void {
    this.stopped = true;
    this.codec?.close();
    this.codec = null;
    this.shareCodec?.close();
    this.shareCodec = null;
    this.stopSending();
  }

  /** The codec choice of what the own stream carries now. */
  private activeCodec(): MeetFramesCodecSender | null {
    return this.kind === "share" ? this.shareCodec : this.codec;
  }

  /** The track the own stream reads now: the live share, else the camera. */
  private ownTrack(): MediaStreamTrack | null {
    return this.kind === "share" ? (this.host.share?.()?.track ?? null) : this.host.camera();
  }

  /** A codec choice switches the encoder only while its kind is the one encoding. */
  private switchStep(kind: MeetFramesKind, step: FramesSendStep): Promise<boolean> {
    if (this.kind !== kind) return Promise.resolve(false);
    return this.encoder?.setStep(step) ?? Promise.resolve(false);
  }

  /**
   * Follow the presenter's video (#2639): a share starting or ending, or the
   * share's rung changing (its size, the ceiling, low-data mode), restarts
   * the own stream on a new encoder with the share's own codec choice; a new
   * track of the same kind restarts the encoder.
   */
  private syncSource(): void {
    if (this.stopped) return;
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
      rung === null || (this.shareRung !== null && sameFramesShareRung(rung, this.shareRung));
    if (kind === this.kind && sameRung) {
      if (this.encoder && this.track !== this.ownTrack()) {
        this.closeOwnStream();
        this.ensureEncoder();
      }
      return;
    }
    this.closeOwnStream();
    this.shareCodec?.close();
    this.shareCodec = null;
    // A failed share stays on direct video for that share only.
    if (this.kind === "share") this.failed.delete("share");
    this.kind = kind;
    this.shareRung = rung;
    const codecs = this.codecs;
    if (rung && codecs?.openEncoder) {
      this.shareCodec = codecs.openSender(
        {
          switchTo: (step) => this.switchStep("share", step),
          reopen: (step) => {
            if (this.kind === "share") this.reopenEncoder(step);
          },
        },
        framesShareCodecTuning(rung),
      );
    }
    this.receiversChanged();
    this.ensureEncoder();
    this.host.linksChanged();
  }

  private ensureEncoder(): void {
    const open = this.codecs?.openEncoder;
    const track = this.ownTrack();
    const step = this.activeCodec()?.startStep() ?? null;
    if (this.encoder || !open || !track || this.failed.has(this.kind) || !step) return;
    if (this.targets.size === 0) return;
    const kind = this.kind;
    const encoder = open(
      step,
      {
        onFrame: (frame) => {
          if (this.encoder === encoder) this.ownFrame(frame);
        },
        onStop: (reason) => {
          if (this.encoder !== encoder) return;
          this.closeOwnStream();
          // An error leaves frames for this call: the tree falls back to the RTP carrier.
          if (reason === "error") {
            this.failed.add(kind);
            this.host.linksChanged();
          }
        },
        onSmallStop: () => {
          if (this.encoder === encoder) this.setSmall(false);
        },
      },
      kind === "share" ? (this.shareRung ?? undefined) : undefined,
    );
    this.encoder = encoder;
    this.track = track;
    encoder.attach(track);
    // A share has no small rung: it thins its frame rate, never its sharpness.
    if (this.small && kind === "camera") encoder.setSmall(true);
  }

  /**
   * The codec choice reopens: a step the running encoder could not switch to, or
   * frames came back, or left (null): then frames go on for 2 s as the RTP tree takes over.
   */
  private reopenEncoder(step: FramesSendStep | null): void {
    if (!step && this.encoder && this.targets.size > 0) {
      this.tailUntil ??= this.host.now() + MEET_FRAMES_TAIL_MS;
      this.host.linksChanged();
      return;
    }
    this.closeOwnStream();
    if (step) this.ensureEncoder();
    this.host.linksChanged();
  }

  /** Stop the encoder and every outgoing own stream; targets stay. */
  private closeOwnStream(): void {
    const encoder = this.encoder;
    this.encoder = null;
    this.track = null;
    for (const id of this.fan.ids()) this.host.link(id)?.closeOut(OWN);
    this.fan.clear();
    encoder?.stop();
  }

  private stopSending(): void {
    this.closeOwnStream();
    this.targets = new Set();
    this.tailUntil = null;
  }

  private ownFrame(frame: FramesEncodedFrame): void {
    const me = this.host.myId();
    if (!me) return;
    const announce: FramesStreamAnnounce = {
      sender: me,
      kind: this.kind,
      rung: frame.rung,
      codec: frame.codec,
      w: frame.width,
      h: frame.height,
    };
    this.activeCodec()?.onFrame(frame);
    // The small rung is not forwarded until rung routing; a share's rung is 2.
    if (frame.rung === 1) return;
    for (const id of this.targets) framesOpenOut(this.host.link(id), id, OWN, announce, this.fan);
    this.fan.push(frame);
  }
}

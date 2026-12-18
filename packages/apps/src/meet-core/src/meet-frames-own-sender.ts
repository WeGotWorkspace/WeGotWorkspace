import type { FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesFan } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesLink, FramesStreamAnnounce } from "@/lib/rtc/frames/frames-link";
import {
  framesShareCodecTuning,
  framesShareRung,
  sameFramesShareRung,
  type FramesShareRung,
} from "@/lib/rtc/frames/frames-share";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";
import type {
  MeetFramesCodecSender,
  MeetFramesCodecs,
  MeetFramesEncodeStep,
  MeetFramesEncodeStream,
  MeetFramesSending,
} from "@/meet-core/src/meet-frames-adapters";
import { MeetFramesOwnRungs } from "@/meet-core/src/meet-frames-own-rungs";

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
 * - Rungs (#2638): the camera's main and small rung are each their own
 *   stream (`MeetFramesOwnRungs`); each target gets the rungs it asked for.
 *   A share has no small rung: it goes to every target as the main stream.
 */

/** One of `FRAMES_TUNING.relayRungs` (#2936). */
export type FramesRelayRung = (typeof FRAMES_TUNING.relayRungs)[number];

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
  /**
   * The camera watchdog found `track` stalled (#2959): open the camera again.
   * A new track from `camera()` brings frames back.
   */
  cameraStalled?: (track: MediaStreamTrack) => void;
  link: (id: string) => FramesLink | undefined;
  /** `frames-cap.dec` of a remote that said ok. */
  dec: (id: string) => readonly FramesCodecId[] | undefined;
  newFan: (askUpstream: () => void) => FramesFan;
  /** The rungs `id` asked for before it became a target (#2638); main when it asked none. */
  storedRungs: (id: string) => FramesRung[];
};

/** How long frames go on after the tree ended (spec "Switching between carriers"). */
export const MEET_FRAMES_TAIL_MS = 2000;

/**
 * The window over which a live camera's encoder output is judged (#2822),
 * counted from the encoder's start. A phone camera starved of buffers stalls
 * or crawls without any error.
 */
export const MEET_FRAMES_CAMERA_STALL_MS = 5000;

/** Fewer frames than this in one window (under 1 fps against a 15 fps cap) leave frames for the call. */
export const MEET_FRAMES_CAMERA_MIN_FRAMES = 5;

/**
 * A stalled encoder whose camera still gives frames (#2959) is replaced by a
 * new one on a fresh capture this many times per call. After that the camera
 * is opened again, as for a stalled camera.
 */
export const MEET_FRAMES_ENCODER_RESTARTS = 2;

/**
 * After a stall the camera is opened again (#2959): frames come back on the
 * new track this many times per call. After that the new track goes on RTP.
 */
export const MEET_FRAMES_CAMERA_RETURNS = 2;

/** What the camera watchdog last found (#2959), for the dev stats beacon. */
export type MeetFramesStall = {
  /** "encoder": camera frames reached the encoder but few came out. "camera": few reached it. */
  kind: "encoder" | "camera";
  /** Camera frames that reached the encoder in the window; null where the encoder cannot tell. */
  framesIn: number | null;
  framesOut: number;
  /** Camera frames the encoder dropped in the window (it was behind); null where it cannot tell. */
  dropped: number | null;
  /** "restart": a new encoder. "camera": the camera is opened again. "rtp": frames ended. */
  action: "restart" | "camera" | "rtp";
  at: number;
};

/**
 * Development builds only, for the weak-phone e2e (#2959): encode time added
 * to each of this tab's own frames before the cost gate hears it, in ms per
 * megapixel coded. A Galaxy A06 pays about 6 ms at 320×180 and 15 ms at
 * 960×540; a Mac with 20 here pays about the same over its own few ms.
 * Unset in every other build.
 */
export const MEET_FRAMES_DEV_COST_KEY = "wgw.dev.meetFramesCostMsPerMpx";

export function meetFramesDevCostMsPerMpx(): number | null {
  if (!import.meta.env.DEV) return null;
  try {
    const raw = globalThis.localStorage?.getItem(MEET_FRAMES_DEV_COST_KEY)?.trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 && value <= 1000 ? value : null;
  } catch {
    return null;
  }
}

/** The page's `visibilitychange`, where there is a document; a no-op elsewhere. */
function listenPageVisibility(onChange: () => void): () => void {
  const doc = globalThis.document as Document | undefined;
  doc?.addEventListener("visibilitychange", onChange);
  return () => doc?.removeEventListener("visibilitychange", onChange);
}

/** Every receiver decodes VP8 (`FRAMES_CODEC_TUNING.alwaysDecoded`): a cap not seen yet counts so. */
const ALWAYS_DECODED: readonly FramesCodecId[] = [0];

/** Make sure `id` gets stream `key` on `link`: announced and added to `fan`. */
export function framesOpenOut(
  link: FramesLink | undefined,
  id: string,
  key: string,
  announce: FramesStreamAnnounce,
  fan: FramesFan,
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
  /** Each camera rung's stream to the targets (#2638); a share rides the main one. */
  private readonly rungs: MeetFramesOwnRungs;
  /** Encoding failed for this kind: the tree uses the RTP carrier (a share: direct video). */
  private readonly failed = new Set<MeetFramesKind>();
  /** The small rung is wanted (#2638): the encoder runs it and the cost gate counts it. */
  private small = false;
  /**
   * The relay rung the tree priced (#2936): the camera's main stream fits
   * inside it and sends its bitrate. The main rung while null.
   */
  private relayRung: FramesRelayRung | null = null;
  private stopped = false;
  /** The camera watchdog (#2822): when the current window of encoder output started. */
  private windowStartAt = 0;
  /** Frames the running encoder gave in the current window. */
  private windowFrames = 0;
  /**
   * The page was hidden or shown since the last tick: the window starts over. A
   * hidden tab's timers and camera may pause, and Chrome freezes only hidden
   * tabs, so a window across that says nothing about the camera.
   */
  private visibilityChanged = false;
  /** Bumped per window, so a late answer of the encoder's input count is dropped. */
  private windowGen = 0;
  /** Camera frames that had reached the encoder when the window started; null until it answered. */
  private windowIn: { framesIn: number; dropped: number } | null = null;
  /** The watchdog waits for the encoder's input count. */
  private judging = false;
  private encoderRestarts = 0;
  private cameraReturns = 0;
  /** The camera track that stalled: a new one brings frames back (#2959). */
  private stalledTrack: MediaStreamTrack | null = null;
  private lastStall: MeetFramesStall | null = null;
  private readonly unlistenVisibility: () => void;
  /** Development builds: encode ms added per megapixel coded (`meetFramesDevCostMsPerMpx`). */
  private readonly devCostMsPerMpx = meetFramesDevCostMsPerMpx();

  constructor(private readonly host: MeetFramesOwnSenderHost) {
    this.rungs = new MeetFramesOwnRungs({
      now: host.now,
      link: host.link,
      openOut: (id, key, announce, fan) => framesOpenOut(host.link(id), id, key, announce, fan),
      newFan: host.newFan,
      requestKey: (rung) => this.encoder?.requestKey(rung),
      setSmall: (on) => this.setSmall(on),
    });
    this.unlistenVisibility = listenPageVisibility(() => {
      this.visibilityChanged = true;
    });
  }

  /** The browser's codecs are known: open the camera's codec choice where this tab can encode. */
  setCodecs(codecs: MeetFramesCodecs): void {
    this.codecs = codecs;
    if (!codecs.openEncoder) return;
    this.codec = codecs.openSender({
      switchTo: (step) => this.switchStep("camera", step),
      reopen: (step) => {
        if (step) this.syncScaled(step);
        if (this.kind === "camera") this.reopenEncoder(step);
      },
    });
    this.syncScaled();
    this.syncSource();
    this.receiversChanged();
  }

  private lastStop: MeetFramesSending["lastStop"] = null;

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
      : (this.relayRung?.bitrate ?? FRAMES_TUNING.mainBitrate);
  }

  /**
   * The relay rung the tree priced (#2936), null for the main rung. The camera
   * encoder switches in place: the codec choice's step, fitted inside the
   * rung, at the rung's bitrate. A share keeps its own rung.
   */
  setRelayRung(rung: FramesRelayRung | null): void {
    const same =
      rung === this.relayRung ||
      (rung !== null &&
        this.relayRung !== null &&
        rung.width === this.relayRung.width &&
        rung.height === this.relayRung.height &&
        rung.bitrate === this.relayRung.bitrate);
    if (same) return;
    this.relayRung = rung;
    // Priced as one stream per relay: no small rung beside a lower relay rung.
    this.rungs.blockSmall(rung !== null);
    this.syncScaled();
    if (this.kind !== "camera" || !this.encoder) return;
    const choice = this.codec?.current();
    if (!choice || choice.carrier !== "frames") return;
    void this.encoder.setStep(this.cameraStep(choice));
  }

  /**
   * Encode times stay out of the cost gate only while the camera encodes below
   * the step's size (#2959): a rung as big as the step is the step's own cost.
   */
  private syncScaled(step: FramesSendStep | null | undefined = this.codec?.startStep()): void {
    if (!step) return;
    const fitted = this.cameraStep(step);
    this.codec?.setScaled?.(fitted.width < step.width || fitted.height < step.height);
  }

  /** The relay rung in force (#2936), for tests and the e2e. */
  relayRungNow(): FramesRelayRung | null {
    return this.relayRung;
  }

  /** A camera step from the codec choice, fitted inside the relay rung (#2936). */
  private cameraStep(step: FramesSendStep): MeetFramesEncodeStep {
    const rung = this.relayRung;
    return {
      codec: step.codec,
      width: rung ? Math.min(step.width, rung.width) : step.width,
      height: rung ? Math.min(step.height, rung.height) : step.height,
      bitrate: rung?.bitrate ?? FRAMES_TUNING.mainBitrate,
    };
  }

  /** `id` gets this tab's frames (a relay or a child of one). */
  hasReceiver(id: string): boolean {
    return this.receivers.includes(id);
  }

  /** The link to `id` closed. */
  linkClosed(id: string): void {
    this.rungs.linkClosed(id);
  }

  /** A `{t: "rung"}` from target `id` for this tab's camera (#2638). */
  setWant(id: string, rungs: FramesRung[]): void {
    this.rungs.setWant(id, rungs);
  }

  /** Every carrier tick: key asks, the tail, and the source (a share starting or ending). */
  tick(now: number): void {
    this.rungs.tick();
    if (this.tailUntil !== null && now >= this.tailUntil) this.stopSending();
    else this.syncSource();
  }

  /** About once per second: the codec choice, the small rung's linger and the camera watchdog. */
  slowTick(now: number): void {
    this.activeCodec()?.tick();
    this.rungs.slowTick(now);
    this.watchCamera(now);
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
    for (const id of this.targets) if (!next.has(id)) this.rungs.removeTarget(id);
    for (const id of next) {
      if (!this.targets.has(id)) this.rungs.addTarget(id, this.host.storedRungs(id));
    }
    this.targets = next;
    this.receivers = [...new Set(receivers)];
    this.receiversChanged();
    this.ensureEncoder();
  }

  /** For the e2e and tests. */
  sending(): MeetFramesSending {
    return {
      kind: this.kind,
      encodeP90Ms: this.activeCodec()?.costP90Ms?.() ?? null,
      targets: [...this.targets],
      encoding: this.encoder !== null,
      links: this.rungs.links(),
      choice: this.activeCodec()?.current() ?? null,
      gate:
        import.meta.env.DEV || import.meta.env.VITE_WGW_MEET_TUNING === "1"
          ? (this.activeCodec()?.gate?.() ?? null)
          : null,
      receivers: Object.fromEntries(this.receivers.map((id) => [id, this.host.dec(id) ?? null])),
      keyAsks: this.rungs.keyAsks,
      rungs: Object.fromEntries([...this.targets].map((id) => [id, this.rungs.sending(id)])),
      small: this.small,
      failed: [...this.failed],
      lastStop: this.lastStop,
      stall: this.lastStall,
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
   * gate counts both rungs. `FramesSmallRungSwitch` calls it while some
   * target wants the small rung.
   */
  setSmall(on: boolean): void {
    this.small = on;
    this.codec?.setSmall(on);
    if (this.kind === "camera") this.encoder?.setSmall(on);
    if (!on) this.rungs.smallClosed();
  }

  stop(): void {
    this.stopped = true;
    this.unlistenVisibility();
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
    if (kind === "camera") this.syncScaled(step);
    if (this.kind !== kind) return Promise.resolve(false);
    const next = kind === "camera" ? this.cameraStep(step) : step;
    return this.encoder?.setStep(next) ?? Promise.resolve(false);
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
      } else if (this.cameraCameBack()) {
        this.ensureEncoder();
        this.host.linksChanged();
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
    // The gate allows a share of the camera's own frame interval (#2961). A
    // higher limit may change the step (or reopen the encoder) before it is read.
    if (!this.encoder && track && this.kind === "camera") {
      this.codec?.setSourceFrameRate?.(track.getSettings?.().frameRate);
    }
    const step = this.activeCodec()?.startStep() ?? null;
    if (this.encoder || !open || !track || this.failed.has(this.kind) || !step) return;
    if (this.targets.size === 0) return;
    const kind = this.kind;
    const encoder = open(
      kind === "camera" ? this.cameraStep(step) : step,
      {
        onFrame: (frame) => {
          if (this.encoder === encoder) this.ownFrame(frame);
        },
        onStop: (reason, message) => {
          if (this.encoder !== encoder) return;
          // Static check: only the dev stats beacon reads it.
          if (import.meta.env.DEV || import.meta.env.VITE_WGW_MEET_TUNING === "1")
            this.lastStop = { kind, reason, message: message ?? null, at: Date.now() };
          this.closeOwnStream();
          // An error leaves frames for this call: the tree falls back to the RTP carrier.
          if (reason === "error") {
            this.failed.add(kind);
            this.host.linksChanged();
          }
        },
        onSmallStop: () => {
          // The encoder closed the small rung on its own: every target on it goes back to main.
          if (this.encoder !== encoder) return;
          this.rungs.smallStopped();
          this.setSmall(false);
        },
      },
      kind === "share" ? (this.shareRung ?? undefined) : undefined,
    );
    this.encoder = encoder;
    this.track = track;
    this.restartWindow(this.host.now());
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
    this.rungs.closeStreams();
    encoder?.stop();
  }

  private stopSending(): void {
    this.closeOwnStream();
    for (const id of this.targets) this.rungs.removeTarget(id);
    this.targets = new Set();
    this.tailUntil = null;
  }

  private restartWindow(now: number): void {
    this.windowStartAt = now;
    this.windowFrames = 0;
    this.windowGen += 1;
    this.windowIn = null;
    const encoder = this.encoder;
    const gen = this.windowGen;
    void encoder?.input?.().then(
      (input) => {
        if (this.encoder === encoder && this.windowGen === gen) this.windowIn = input;
      },
      () => {},
    );
  }

  /**
   * A new camera track replaced the one that stalled (#2959): frames come back
   * for the camera, at most `MEET_FRAMES_CAMERA_RETURNS` times per call.
   */
  private cameraCameBack(): boolean {
    const stalled = this.stalledTrack;
    if (this.kind !== "camera" || !stalled || !this.failed.has("camera")) return false;
    const track = this.host.camera();
    if (!track || track === stalled || track.readyState === "ended") return false;
    this.stalledTrack = null;
    if (this.cameraReturns >= MEET_FRAMES_CAMERA_RETURNS) return false;
    this.cameraReturns += 1;
    this.failed.delete("camera");
    return true;
  }

  /**
   * The camera watchdog (#2822): a live camera (not muted, not disabled) whose
   * encoder gave fewer than `MEET_FRAMES_CAMERA_MIN_FRAMES` frames in a window
   * of at least `MEET_FRAMES_CAMERA_STALL_MS` is stalled. A late tick judges
   * the whole elapsed window: a busy phone whose ticks come late is the case
   * this is for. A muted or disabled camera sends nothing on purpose, and a
   * page that was hidden or shown may have paused: then the window starts over.
   *
   * What stalled decides what happens (#2959). The encoder says how many
   * camera frames reached it in the window. Enough came in: the encoder is
   * stuck, and a new one starts on a fresh capture. Too few came in, or the
   * encoder cannot tell, or new encoders stalled too: the camera is opened
   * again (`cameraStalled`) and frames end until its new track is there.
   */
  private watchCamera(now: number): void {
    const visibilityChanged = this.visibilityChanged;
    this.visibilityChanged = false;
    const track = this.track;
    const encoder = this.encoder;
    if (!encoder || this.kind !== "camera" || !track || this.judging) return;
    if (track.readyState === "ended") return;
    if (track.muted || !track.enabled || visibilityChanged) {
      this.restartWindow(now);
      return;
    }
    const windowMs = now - this.windowStartAt;
    if (windowMs < MEET_FRAMES_CAMERA_STALL_MS) return;
    if (this.windowFrames >= MEET_FRAMES_CAMERA_MIN_FRAMES) {
      this.restartWindow(now);
      return;
    }
    const out = this.windowFrames;
    const base = this.windowIn;
    const gen = this.windowGen;
    if (!encoder.input || base === null) {
      this.stalled(track, { framesIn: null, framesOut: out, dropped: null }, windowMs);
      return;
    }
    this.judging = true;
    void encoder
      .input()
      .then(
        (input) => input,
        () => null,
      )
      .then((input) => {
        this.judging = false;
        if (this.stopped || this.encoder !== encoder || this.windowGen !== gen) return;
        this.stalled(
          track,
          {
            framesIn: input ? input.framesIn - base.framesIn : null,
            framesOut: out,
            dropped: input ? input.dropped - base.dropped : null,
          },
          windowMs,
        );
      });
  }

  private stalled(
    track: MediaStreamTrack,
    counts: Pick<MeetFramesStall, "framesIn" | "framesOut" | "dropped">,
    windowMs: number,
  ): void {
    const fed = counts.framesIn !== null && counts.framesIn >= MEET_FRAMES_CAMERA_MIN_FRAMES;
    const restart = fed && this.encoderRestarts < MEET_FRAMES_ENCODER_RESTARTS;
    const action: MeetFramesStall["action"] = restart
      ? "restart"
      : this.host.cameraStalled
        ? "camera"
        : "rtp";
    this.lastStall = { kind: fed ? "encoder" : "camera", ...counts, action, at: Date.now() };
    const what = fed ? "encoder" : "camera";
    const next = { restart: "new encoder", camera: "reopening the camera", rtp: "direct video" };
    console.warn(
      `[meet] frames: ${what} stalled (${counts.framesIn ?? "?"} camera frames in, ${counts.framesOut} out in ${Math.round(windowMs)} ms), ${next[action]}`,
    );
    this.closeOwnStream();
    if (restart) {
      this.encoderRestarts += 1;
      this.ensureEncoder();
      return;
    }
    this.failed.add("camera");
    this.stalledTrack = track;
    this.host.linksChanged();
    this.host.cameraStalled?.(track);
  }

  /** The frame as the cost gate hears it: a dev build may add a weak phone's cost (#2959). */
  private devCost(frame: FramesEncodedFrame): FramesEncodedFrame {
    const perMpx = this.devCostMsPerMpx;
    if (!perMpx || frame.encodeMs === null) return frame;
    return { ...frame, encodeMs: frame.encodeMs + (perMpx * frame.width * frame.height) / 1e6 };
  }

  private ownFrame(frame: FramesEncodedFrame): void {
    this.windowFrames += 1;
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
    this.activeCodec()?.onFrame(this.devCost(frame));
    this.rungs.push(frame, announce, this.targets);
  }
}

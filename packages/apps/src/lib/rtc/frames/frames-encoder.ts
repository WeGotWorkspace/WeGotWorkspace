import { framesWallClockMs } from "@/lib/rtc/frames/frames-capture";
import type { FramesOutFrame } from "@/lib/rtc/frames/frames-link-out";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  encodeFramePieces,
  FRAMES_CODECS,
  FRAMES_MAX_SENDABLE_BYTES,
  FRAMES_NO_REF,
  type FramesCodecId,
  type FramesLayer,
  type FramesRung,
} from "@/lib/rtc/frames/frames-wire";

/**
 * One sent stream's encoder (#2632, spec "Sender", "Encode", "Keyframes").
 *
 * It runs in any scope: the codec worker hosts it (`frames-encode-host.ts`),
 * and tests drive it with a fake `VideoEncoder`.
 *
 * - One `VideoEncoder`, `latencyMode: "realtime"`, `L1T3` where
 *   `isConfigSupported` accepts it, else one layer.
 * - The coded size fits the camera inside the rung (960×540 for main) and is
 *   never scaled up. A camera that changes size reconfigures at a keyframe
 *   with the config-change flag.
 * - Each output carries its seq (+1 per output), the seq it needs decoded
 *   first (`L1T3`: T0 and T1 refer to the last T0, T2 to the frame before),
 *   its layer from the encoder's own `svc.temporalLayerId`, and the capture
 *   time on the sender's wall clock. It leaves as wire pieces, ready for
 *   `FramesLinkOut`; the link rewrites only the stream index.
 * - Keyframe requests within 300 ms make one keyframe. Realtime rate control
 *   can drop a requested keyframe, so when a later frame comes out as a delta
 *   the encoder asks again on the next frame.
 * - Every `VideoFrame` handed to `encode()` is closed exactly once, also when
 *   it is dropped.
 * - The codec choice (#2637) switches codec and size with `setStep`: the
 *   next frame is a keyframe with the config-change flag. Each output carries
 *   the codec and size it was encoded with, also when it comes out after the
 *   switch, and its encode time for the encode-cost gate.
 */

/** The part of a `VideoFrame` the encoder reads. */
export type FramesFrameLike = {
  readonly timestamp: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  close(): void;
};

/** The part of an `EncodedVideoChunk` the encoder reads. */
export type FramesChunkLike = {
  readonly type: EncodedVideoChunkType;
  readonly timestamp: number;
  readonly byteLength: number;
  copyTo(destination: Uint8Array): void;
};

export type FramesChunkMetadata = { svc?: { temporalLayerId?: number } } | undefined;

/** The part of a `VideoEncoder` the encoder drives. */
export type FramesVideoEncoderLike = {
  readonly state: CodecState;
  readonly encodeQueueSize: number;
  configure(config: VideoEncoderConfig): void;
  encode(frame: FramesFrameLike, options?: VideoEncoderEncodeOptions): void;
  close(): void;
};

export type FramesEncoderInit = {
  output(chunk: FramesChunkLike, metadata: FramesChunkMetadata): void;
  error(error: Error): void;
};

export type FramesEncoderDeps = {
  createEncoder(init: FramesEncoderInit): FramesVideoEncoderLike;
  isConfigSupported(config: VideoEncoderConfig): Promise<{ supported?: boolean }>;
  /** Monotonic ms, for encode time and keyframe coalescing. */
  now(): number;
};

/** One encoded frame, ready for the per-link senders. */
export type FramesEncodedFrame = FramesOutFrame & {
  codec: FramesCodecId;
  rung: FramesRung;
  configChange: boolean;
  /** Sender's wall clock, ms. */
  capture: number;
  /** Coded size. */
  width: number;
  height: number;
  /** Encoded bytes, without headers. */
  byteLength: number;
  /** From `encode()` to this output, ms; null when it was not measured. */
  encodeMs: number | null;
};

/**
 * A codec and the size the camera is fitted into (`FramesSendStep` fits), and
 * the target bitrate (#2936: a relay rung); the encoder's own when absent.
 */
export type FramesEncoderStep = {
  codec: FramesCodecId;
  width: number;
  height: number;
  bitrate?: number;
};

export type FramesEncoderOptions = {
  onFrame(frame: FramesEncodedFrame): void;
  /** The encoder failed and closed itself. */
  onError?(error: Error): void;
  /** VP8 by default; the codec slice (#2637) picks. */
  codec?: FramesCodecId;
  rung?: FramesRung;
  maxWidth?: number;
  maxHeight?: number;
  bitrate?: number;
  framerate?: number;
  /**
   * `VideoEncoderConfig.contentHint` (a share asks for "detail", #2639). A
   * browser that refuses a config with it gets the same config without it.
   */
  contentHint?: string;
  /**
   * The seq this encoder's first output follows (0 by default). A rung that is
   * closed and opened again passes its last one, so its stream's seqs keep
   * growing on every link (#2761).
   */
  afterSeq?: number;
  deps?: Partial<FramesEncoderDeps>;
};

export type FramesEncoderState = "idle" | "configuring" | "ready" | "closed";

export type FramesEncoderStats = {
  state: FramesEncoderState;
  codec: FramesCodecId;
  scalabilityMode: string | null;
  width: number;
  height: number;
  framesIn: number;
  framesOut: number;
  keys: number;
  bytes: number;
  /** Keyframe requests that asked the encoder; coalesced ones are not counted. */
  keyRequests: number;
  /** Requests merged into one within the coalescing window. */
  keyCoalesced: number;
  /** A requested keyframe came out as a delta, so the next frame asked again. */
  keyRetries: number;
  /** Camera frames dropped because the encoder was behind, not ready, or closed. */
  dropped: number;
  /** Encoded frames over what 64 pieces carry; never sent. */
  oversize: number;
  errors: number;
  /** Encode time per frame over the last 3 s, ms; null without samples. */
  encodeMsP50: number | null;
  encodeMsP90: number | null;
};

export type FramesEncoderReady = {
  scalabilityMode: string | null;
  width: number;
  height: number;
};

/** Frames handed to the encoder whose output has not come back yet. */
const MAX_PENDING = 64;
const MAX_SEQ = 0xfffffffe;

type Pending = {
  capture: number;
  start: number;
  index: number;
  codec: FramesCodecId;
  width: number;
  height: number;
  /** The keyframe `applyStep` forced: a step switch, also when codec and size stay the same. */
  switched: boolean;
};

type Size = { width: number; height: number };

function defaultDeps(): FramesEncoderDeps {
  return {
    createEncoder: (init) =>
      new VideoEncoder(init as unknown as VideoEncoderInit) as unknown as FramesVideoEncoderLike,
    isConfigSupported: (config) => VideoEncoder.isConfigSupported(config),
    now: () => performance.now(),
  };
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** The camera size scaled down to fit inside `max`, never up; even sides. */
export function fitFramesSize(width: number, height: number, max: Size): Size {
  if (!(width > 0) || !(height > 0)) return { width: even(max.width), height: even(max.height) };
  const scale = Math.min(1, max.width / width, max.height / height);
  return { width: even(width * scale), height: even(height * scale) };
}

/** The encoder is configured once this many viewers show the sender: one before the tree. */
export function shouldWarmFramesEncoder(viewersShowing: number): boolean {
  return viewersShowing >= FRAMES_TUNING.warmAtViewers;
}

function percentile(sorted: readonly number[], share: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export class FramesEncoder {
  private readonly options: FramesEncoderOptions;
  private readonly deps: FramesEncoderDeps;
  private codec: FramesCodecId;
  private readonly rung: FramesRung;
  private max: Size;
  private encoder: FramesVideoEncoderLike | null = null;
  private config: VideoEncoderConfig | null = null;
  private scalabilityMode: string | null = null;
  private stateValue: FramesEncoderState = "idle";
  /** A switch `setStep` checked; applied before the next frame is encoded. */
  private nextStep: {
    codec: FramesCodecId;
    max: Size;
    config: VideoEncoderConfig;
    bitrate: number | undefined;
  } | null = null;
  /** A step's target bitrate (#2936); the options' bitrate while undefined. */
  private bitrate: number | undefined = undefined;
  /** Bumped per `setStep`, so an older check that resolves late is dropped. */
  private stepGeneration = 0;
  /** The camera's last display size, to fit a new step's config before the next frame. */
  private cameraSize: Size | null = null;

  private readonly pending = new Map<number, Pending>();
  private encodeIndex = 0;
  private seq = 0;
  private lastT0 = FRAMES_NO_REF;
  private lastKey: { codec: FramesCodecId; width: number; height: number } | null = null;

  private forceKey = true;
  /** A step was applied and its keyframe has not come out yet. */
  private stepSwitched = false;
  private keyRequestedAt = Number.NEGATIVE_INFINITY;
  /** Encode index of the frame that last asked for a keyframe; -1 when none is awaited. */
  private keyAskIndex = -1;

  /** Encode time samples: [time it came out, ms]. */
  private samples: Array<[number, number]> = [];
  private readonly counts = {
    framesIn: 0,
    framesOut: 0,
    keys: 0,
    bytes: 0,
    keyRequests: 0,
    keyCoalesced: 0,
    keyRetries: 0,
    dropped: 0,
    oversize: 0,
    errors: 0,
  };

  constructor(options: FramesEncoderOptions) {
    this.options = options;
    this.deps = { ...defaultDeps(), ...options.deps };
    this.codec = options.codec ?? 0;
    this.rung = options.rung ?? 0;
    const after = options.afterSeq ?? 0;
    this.seq = Number.isInteger(after) && after >= 0 && after <= MAX_SEQ ? after : 0;
    this.max = {
      width: options.maxWidth ?? FRAMES_TUNING.mainWidth,
      height: options.maxHeight ?? FRAMES_TUNING.mainHeight,
    };
  }

  /** The seq of the last output; 0 (or `afterSeq`) before the first. */
  get lastSeq(): number {
    return this.seq;
  }

  get state(): FramesEncoderState {
    return this.stateValue;
  }

  /**
   * Set the encoder up before the first frame (warm at 4 viewers). Resolves
   * with what was configured, or null when this browser cannot encode the
   * codec at all; then the encoder is closed.
   */
  async configure(size: Size = this.max): Promise<FramesEncoderReady | null> {
    if (this.stateValue !== "idle") return this.ready();
    this.stateValue = "configuring";
    const fitted = fitFramesSize(size.width, size.height, this.max);
    const config = await this.pickConfig(this.codec, fitted, this.bitrate);
    if (this.stateValue !== "configuring") return null;
    if (!config) {
      this.close();
      return null;
    }
    try {
      const encoder = this.deps.createEncoder({
        output: (chunk, metadata) => this.output(chunk, metadata),
        error: (error) => this.fail(error),
      });
      encoder.configure(config);
      this.encoder = encoder;
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      return null;
    }
    this.config = config;
    this.scalabilityMode = config.scalabilityMode ?? null;
    this.stateValue = "ready";
    this.forceKey = true;
    return this.ready();
  }

  /**
   * Encode one camera frame. Takes ownership of `frame` and closes it, also
   * when it is dropped (not ready yet, closed, or the encoder is behind).
   */
  encode(frame: FramesFrameLike, capture: number): void {
    this.counts.framesIn += 1;
    try {
      const encoder = this.encoder;
      const config = this.config;
      if (this.stateValue !== "ready" || !encoder || !config || encoder.state !== "configured") {
        this.counts.dropped += 1;
        return;
      }
      this.cameraSize = { width: frame.displayWidth, height: frame.displayHeight };
      this.applyStep(encoder);
      this.fitTo(encoder, this.config ?? config, frame);
      if (encoder.encodeQueueSize > FRAMES_TUNING.maxEncodeQueue) {
        // Drop at the source instead of building delay.
        this.counts.dropped += 1;
        return;
      }
      const key = this.forceKey;
      const index = this.encodeIndex++;
      const coded = this.config ?? config;
      const switched = key && this.stepSwitched;
      this.remember(frame.timestamp, {
        capture,
        start: this.deps.now(),
        index,
        codec: this.codec,
        width: coded.width,
        height: coded.height,
        switched,
      });
      encoder.encode(frame, { keyFrame: key });
      if (key) {
        this.forceKey = false;
        this.keyAskIndex = index;
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      frame.close();
    }
  }

  /** Ask for a keyframe. Several asks within 300 ms make one keyframe. */
  requestKey(): void {
    if (this.stateValue === "closed") return;
    const now = this.deps.now();
    if (now - this.keyRequestedAt < FRAMES_TUNING.keyCoalesceMs) {
      this.counts.keyCoalesced += 1;
      return;
    }
    this.keyRequestedAt = now;
    this.counts.keyRequests += 1;
    this.forceKey = true;
  }

  /**
   * Switch to another codec or size (#2637). Resolves true once the new
   * config is checked; the next frame then reconfigures the encoder and is a
   * keyframe with the config-change flag. False when this browser cannot
   * encode it, or a later `setStep` or `close()` replaced it; the encoder
   * then keeps what it had.
   */
  async setStep(step: FramesEncoderStep): Promise<boolean> {
    if (this.stateValue === "closed") return false;
    const generation = ++this.stepGeneration;
    const max = { width: step.width, height: step.height };
    const camera = this.cameraSize ?? this.config ?? max;
    const config = await this.pickConfig(
      step.codec,
      fitFramesSize(camera.width, camera.height, max),
      step.bitrate,
    );
    // A later `setStep` or `close()` bumped the generation.
    if (generation !== this.stepGeneration) return false;
    if (!config) return false;
    if (this.stateValue === "idle") {
      // Not configured yet: `configure()` starts on this step.
      this.codec = step.codec;
      this.max = max;
      this.bitrate = step.bitrate;
      return true;
    }
    this.nextStep = { codec: step.codec, max, config, bitrate: step.bitrate };
    return true;
  }

  stats(): FramesEncoderStats {
    this.trimSamples(this.deps.now());
    const sorted = this.samples.map(([, ms]) => ms).sort((a, b) => a - b);
    const size = this.config ?? this.max;
    return {
      state: this.stateValue,
      codec: this.codec,
      scalabilityMode: this.scalabilityMode,
      width: size.width,
      height: size.height,
      ...this.counts,
      encodeMsP50: percentile(sorted, 0.5),
      encodeMsP90: percentile(sorted, 0.9),
    };
  }

  /** Stop and free the encoder. Outputs still in flight are ignored. */
  close(): void {
    if (this.stateValue === "closed") return;
    this.stateValue = "closed";
    const encoder = this.encoder;
    this.encoder = null;
    this.pending.clear();
    this.samples = [];
    this.nextStep = null;
    this.stepGeneration += 1;
    if (encoder && encoder.state !== "closed") {
      try {
        encoder.close();
      } catch {
        // Already closed by an error.
      }
    }
  }

  private ready(): FramesEncoderReady | null {
    const config = this.config;
    if (!config || this.stateValue !== "ready") return null;
    return { scalabilityMode: this.scalabilityMode, width: config.width, height: config.height };
  }

  /** `L1T3` where this browser accepts it, else one layer; null when neither. */
  private async pickConfig(
    codec: FramesCodecId,
    size: Size,
    bitrate: number | undefined,
  ): Promise<VideoEncoderConfig | null> {
    const base: VideoEncoderConfig = {
      codec: FRAMES_CODECS[codec],
      width: size.width,
      height: size.height,
      bitrate: bitrate ?? this.options.bitrate ?? FRAMES_TUNING.mainBitrate,
      framerate: this.options.framerate ?? FRAMES_TUNING.framerate,
      latencyMode: "realtime",
    };
    const layered = { ...base, scalabilityMode: FRAMES_TUNING.scalabilityMode };
    const hint = this.options.contentHint;
    const candidates = hint
      ? [{ ...layered, contentHint: hint }, { ...base, contentHint: hint }, layered, base]
      : [layered, base];
    for (const candidate of candidates) {
      if (await this.supported(candidate)) return candidate;
    }
    return null;
  }

  /** Apply a checked `setStep` before encoding: reconfigure, and the next frame is a keyframe. */
  private applyStep(encoder: FramesVideoEncoderLike): void {
    const step = this.nextStep;
    if (!step) return;
    this.nextStep = null;
    encoder.configure(step.config);
    this.codec = step.codec;
    this.bitrate = step.bitrate;
    this.max = step.max;
    this.config = step.config;
    this.scalabilityMode = step.config.scalabilityMode ?? null;
    this.forceKey = true;
    this.stepSwitched = true;
  }

  private async supported(config: VideoEncoderConfig): Promise<boolean> {
    try {
      return (await this.deps.isConfigSupported(config)).supported === true;
    } catch {
      return false;
    }
  }

  /** Reconfigure when the camera's fitted size differs; the next frame is a keyframe. */
  private fitTo(
    encoder: FramesVideoEncoderLike,
    config: VideoEncoderConfig,
    frame: FramesFrameLike,
  ): void {
    const fitted = fitFramesSize(frame.displayWidth, frame.displayHeight, this.max);
    if (fitted.width === config.width && fitted.height === config.height) return;
    const next = { ...config, width: fitted.width, height: fitted.height };
    encoder.configure(next);
    this.config = next;
    this.forceKey = true;
  }

  private remember(timestamp: number, entry: Pending): void {
    this.pending.delete(timestamp);
    this.pending.set(timestamp, entry);
    if (this.pending.size > MAX_PENDING) {
      const oldest = this.pending.keys().next().value;
      if (oldest !== undefined) this.pending.delete(oldest);
    }
  }

  private trimSamples(now: number): void {
    const from = now - FRAMES_TUNING.encodeStatsWindowMs;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop][0] < from) drop += 1;
    if (drop > 0) this.samples.splice(0, drop);
  }

  private output(chunk: FramesChunkLike, metadata: FramesChunkMetadata): void {
    if (this.stateValue !== "ready") return;
    const now = this.deps.now();
    const entry = this.pending.get(chunk.timestamp);
    this.pending.delete(chunk.timestamp);
    const encodeMs = entry ? now - entry.start : null;
    if (encodeMs !== null) {
      this.samples.push([now, encodeMs]);
      this.trimSamples(now);
    }

    const key = chunk.type === "key";
    const layerId = metadata?.svc?.temporalLayerId;
    const layered = this.scalabilityMode !== null && typeof layerId === "number";
    const layer = (key || !layered ? 0 : Math.min(2, Math.max(0, layerId))) as FramesLayer;
    const previous = this.seq;
    this.seq = this.seq >= MAX_SEQ ? 1 : this.seq + 1;
    const seq = this.seq;
    let ref: number;
    if (key) ref = FRAMES_NO_REF;
    else if (!layered || layer === 2 || this.lastT0 === FRAMES_NO_REF) ref = previous;
    else ref = this.lastT0;

    // What this output was encoded with: a frame encoded before a switch keeps its codec.
    const current = this.config ?? this.max;
    const codec = entry?.codec ?? this.codec;
    const config = entry ?? { width: current.width, height: current.height };
    let configChange = false;
    if (key) {
      const last = this.lastKey;
      configChange =
        entry?.switched === true ||
        !last ||
        last.codec !== codec ||
        last.width !== config.width ||
        last.height !== config.height;
      this.keyAskIndex = -1;
      this.counts.keys += 1;
    } else if (this.keyAskIndex >= 0 && entry && entry.index >= this.keyAskIndex) {
      // Rate control dropped the requested keyframe: ask again on the next frame.
      this.forceKey = true;
      this.keyAskIndex = -1;
      this.counts.keyRetries += 1;
    }
    if (layer === 0) this.lastT0 = seq;

    if (chunk.byteLength > FRAMES_MAX_SENDABLE_BYTES) {
      // Never sent; the seq stays used, so dependents skip and a keyframe follows.
      this.counts.oversize += 1;
      this.forceKey = true;
      return;
    }
    if (key) {
      // Only a keyframe that goes out counts: after an oversize one, the next
      // keyframe still carries the config change, so receivers and the
      // encode-cost gate see the switch.
      this.lastKey = { codec, width: config.width, height: config.height };
      // Cleared only once the step's keyframe came out as one: when rate control
      // turns it into a delta, the retried keyframe still marks the switch.
      if (entry?.switched) this.stepSwitched = false;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const capture = entry?.capture ?? framesWallClockMs();
    const pieces = encodeFramePieces(
      {
        key,
        configChange,
        layer,
        codec,
        stream: 0,
        rung: this.rung,
        seq,
        ref,
        capture,
      },
      data,
    );
    this.counts.framesOut += 1;
    this.counts.bytes += data.byteLength;
    this.options.onFrame({
      key,
      layer,
      seq,
      ref,
      pieces,
      codec,
      rung: this.rung,
      configChange,
      capture,
      width: config.width,
      height: config.height,
      byteLength: data.byteLength,
      encodeMs,
    });
  }

  private fail(error: Error): void {
    if (this.stateValue === "closed") return;
    this.counts.errors += 1;
    this.close();
    this.options.onError?.(error);
  }
}

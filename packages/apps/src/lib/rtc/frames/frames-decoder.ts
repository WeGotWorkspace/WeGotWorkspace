import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FRAMES_CODECS, isFramesCodecId, type FramesCodecId } from "@/lib/rtc/frames/frames-wire";

/**
 * `VideoDecoder` for one incoming stream (#2633, spec "Decode"). It runs in
 * the codec worker and gets only frames the receiver found decodable.
 *
 * - It is configured only with a codec string from this build's allow-list
 *   (`FRAMES_CODECS`), with `optimizeForLatency: true`.
 * - It is configured at a keyframe, and again at a keyframe with the
 *   config-change flag or another codec. A delta never configures it.
 * - A decoder error, or a decode queue that keeps growing, closes the decoder
 *   and reports it once; the receiver then starts over from a keyframe.
 *   Deltas the page sent before it heard of the failure are dropped without
 *   another report, so a stale report cannot reset a chain that a new
 *   keyframe already started.
 * - Phones decode in software (#2777): their hardware decoders fail beyond
 *   about three streams (Galaxy A23) or slow the page down (Galaxy A06), while
 *   software VP9 holds 29 fps at 8 tiles. A stream whose decoder fails moves
 *   to software for good, from its next keyframe on.
 * - Every decoded `VideoFrame` goes to `onFrame`, which owns it from then on.
 *   After `close`, late output is closed here.
 */

export type FramesVideoDecoderLike = {
  readonly state: CodecState;
  readonly decodeQueueSize: number;
  configure(config: VideoDecoderConfig): void;
  decode(chunk: EncodedVideoChunk): void;
  close(): void;
};

export type FramesDecoderDeps = {
  createDecoder: (init: VideoDecoderInit) => FramesVideoDecoderLike;
  createChunk: (init: EncodedVideoChunkInit) => EncodedVideoChunk;
};

export type FramesDecoderFailure = "codec" | "config" | "decoder" | "queue";

export type FramesDecoderOptions = {
  onFrame: (frame: VideoFrame) => void;
  onError: (why: FramesDecoderFailure) => void;
  /** Start in software (phones, #2777); otherwise only after a failure. */
  preferSoftware?: boolean;
  deps?: FramesDecoderDeps;
};

export type FramesDecoderStats = {
  chunks: number;
  frames: number;
  configures: number;
  errors: number;
};

function browserDeps(): FramesDecoderDeps {
  return {
    createDecoder: (init) => new VideoDecoder(init),
    createChunk: (init) => new EncodedVideoChunk(init),
  };
}

/** The decoder config for an allow-listed codec id, and nothing else. */
export function framesDecoderConfig(
  codec: FramesCodecId,
  width: number,
  height: number,
  software = false,
): VideoDecoderConfig {
  return {
    codec: FRAMES_CODECS[codec],
    optimizeForLatency: true,
    codedWidth: width,
    codedHeight: height,
    ...(software && { hardwareAcceleration: "prefer-software" as const }),
  };
}

/** Whether this browser (page or worker) runs on a phone or tablet. */
export function framesOnMobile(
  nav:
    | { userAgent?: string; userAgentData?: { mobile?: boolean } }
    | undefined = globalThis.navigator as never,
): boolean {
  if (nav?.userAgentData?.mobile === true) return true;
  return /\b(?:Android|iPhone|iPad|Mobile)\b/.test(nav?.userAgent ?? "");
}

export class FramesDecoder {
  private readonly options: FramesDecoderOptions;
  private readonly deps: FramesDecoderDeps;
  private decoder: FramesVideoDecoderLike | null = null;
  private codec: FramesCodecId | null = null;
  private closed = false;
  /** Failed and reported; quiet until the next keyframe. */
  private failed = false;
  /** Configure with `prefer-software`: on phones, and after any decoder failure. */
  private software: boolean;
  readonly stats: FramesDecoderStats = { chunks: 0, frames: 0, configures: 0, errors: 0 };

  constructor(options: FramesDecoderOptions) {
    this.options = options;
    this.deps = options.deps ?? browserDeps();
    this.software = options.preferSoftware ?? false;
  }

  /** Frames waiting in the decoder (0 without one). */
  get queueSize(): number {
    return this.decoder?.decodeQueueSize ?? 0;
  }

  /** Decode one frame. False when it was refused; `onError` then says why. */
  decode(input: FramesDecodeInput): boolean {
    if (this.closed) return false;
    // A keyframe is a fresh start; a delta after a failure is stale.
    if (input.key) this.failed = false;
    else if (this.failed) return false;
    if (!isFramesCodecId(input.codec)) return this.fail("codec");
    if (this.mustConfigure(input) && !this.configure(input)) return false;
    const decoder = this.decoder as FramesVideoDecoderLike;
    if (decoder.decodeQueueSize > FRAMES_TUNING.maxDecodeQueue) return this.fail("queue");
    try {
      decoder.decode(
        this.deps.createChunk({
          type: input.key ? "key" : "delta",
          // Capture time in µs; the lip sync slice reads it back from the frame.
          timestamp: Math.round(input.capture * 1000),
          data: input.data,
        }),
      );
    } catch {
      return this.fail("decoder");
    }
    this.stats.chunks += 1;
    return true;
  }

  close(): void {
    this.closed = true;
    this.drop();
  }

  private mustConfigure(input: FramesDecodeInput): boolean {
    if (!this.decoder || this.decoder.state !== "configured") return true;
    if (!input.key) return false;
    return input.configChange || input.codec !== this.codec;
  }

  private configure(input: FramesDecodeInput): boolean {
    // A delta cannot start a decoder: it needs the keyframe before it.
    if (!input.key) return this.fail("config");
    try {
      this.decoder ??= this.create();
      this.decoder.configure(
        framesDecoderConfig(input.codec, input.width, input.height, this.software),
      );
    } catch {
      return this.fail("config");
    }
    this.codec = input.codec;
    this.stats.configures += 1;
    return true;
  }

  private create(): FramesVideoDecoderLike {
    const decoder: FramesVideoDecoderLike = this.deps.createDecoder({
      output: (frame) => {
        if (this.closed || this.decoder !== decoder) {
          frame.close();
          return;
        }
        this.stats.frames += 1;
        this.options.onFrame(frame);
      },
      error: () => {
        // A replaced decoder's late error is not this stream's.
        if (this.decoder === decoder) this.fail("decoder");
      },
    });
    return decoder;
  }

  private drop(): void {
    const decoder = this.decoder;
    this.decoder = null;
    this.codec = null;
    if (decoder && decoder.state !== "closed") {
      try {
        decoder.close();
      } catch {
        // Closing a broken decoder may throw; it is gone either way.
      }
    }
  }

  private fail(why: FramesDecoderFailure): false {
    this.stats.errors += 1;
    // A broken (hardware) decoder: the next keyframe starts one in software.
    if (why === "decoder" || why === "config") this.software = true;
    this.drop();
    if (this.closed || this.failed) return false;
    this.failed = true;
    this.options.onError(why);
    return false;
  }
}

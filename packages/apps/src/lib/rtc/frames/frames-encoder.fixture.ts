import { vi } from "vitest";
import type {
  FramesChunkLike,
  FramesEncoderDeps,
  FramesEncoderInit,
  FramesFrameLike,
  FramesVideoEncoderLike,
} from "@/lib/rtc/frames/frames-encoder";

/**
 * Test doubles for `frames-encoder.ts`: a `VideoEncoder` that outputs one
 * chunk per frame on demand, and frames that count their `close()` calls.
 */

export class FakeFrame implements FramesFrameLike {
  closes = 0;
  /** Copies made with `clone()` (the small rung's, #2638). */
  readonly clones: FakeFrame[] = [];
  constructor(
    readonly timestamp: number,
    readonly displayWidth = 1280,
    readonly displayHeight = 720,
  ) {}
  clone(): FakeFrame {
    if (this.closes > 0) throw new Error("frame is closed");
    const copy = new FakeFrame(this.timestamp, this.displayWidth, this.displayHeight);
    this.clones.push(copy);
    return copy;
  }
  close(): void {
    this.closes += 1;
  }
}

export type FakeOutput = {
  type?: EncodedVideoChunkType;
  layer?: number;
  bytes?: number;
  /** No `svc` metadata at all. */
  noSvc?: boolean;
};

export class FakeVideoEncoder implements FramesVideoEncoderLike {
  state: CodecState = "unconfigured";
  encodeQueueSize = 0;
  readonly configs: VideoEncoderConfig[] = [];
  /** Frames encoded and not yet output: [timestamp, asked for a keyframe]. */
  readonly queue: Array<{ timestamp: number; keyFrame: boolean }> = [];
  readonly encoded: Array<{ timestamp: number; keyFrame: boolean }> = [];

  constructor(private readonly init: FramesEncoderInit) {}

  configure(config: VideoEncoderConfig): void {
    this.state = "configured";
    this.configs.push(config);
  }

  encode(frame: FramesFrameLike, options?: VideoEncoderEncodeOptions): void {
    const entry = { timestamp: frame.timestamp, keyFrame: options?.keyFrame === true };
    this.queue.push(entry);
    this.encoded.push(entry);
  }

  /** Output the oldest queued frame. A requested keyframe comes out as one unless `type` says otherwise. */
  output(options: FakeOutput = {}): void {
    const entry = this.queue.shift();
    if (!entry) throw new Error("nothing queued");
    const bytes = options.bytes ?? 100;
    const chunk: FramesChunkLike = {
      type: options.type ?? (entry.keyFrame ? "key" : "delta"),
      timestamp: entry.timestamp,
      byteLength: bytes,
      copyTo(destination) {
        destination.fill(7);
      },
    };
    this.init.output(
      chunk,
      options.noSvc ? undefined : { svc: { temporalLayerId: options.layer ?? 0 } },
    );
  }

  fail(message: string): void {
    this.state = "closed";
    this.init.error(new Error(message));
  }

  close(): void {
    this.state = "closed";
  }
}

export type FakeEncoderDeps = FramesEncoderDeps & {
  encoders: FakeVideoEncoder[];
  clock: { now: number };
  /** Configs `isConfigSupported` accepts; all by default. */
  accept: (config: VideoEncoderConfig) => boolean;
};

export function fakeEncoderDeps(
  accept: (config: VideoEncoderConfig) => boolean = () => true,
): FakeEncoderDeps {
  const encoders: FakeVideoEncoder[] = [];
  const clock = { now: 0 };
  const deps: FakeEncoderDeps = {
    encoders,
    clock,
    accept,
    createEncoder: (init) => {
      const encoder = new FakeVideoEncoder(init);
      encoders.push(encoder);
      return encoder;
    },
    isConfigSupported: async (config) => ({ supported: deps.accept(config) }),
    now: () => clock.now,
  };
  return deps;
}

/** A `MediaStreamTrackProcessor` whose readable gives the frames a test pushes. */
export function installFakeProcessor() {
  const controllers: Array<ReadableStreamDefaultController<FakeFrame>> = [];
  const tracks: unknown[] = [];
  class FakeProcessor {
    readonly readable: ReadableStream<FakeFrame>;
    constructor(init: { track: unknown }) {
      tracks.push(init.track);
      this.readable = new ReadableStream<FakeFrame>({
        start: (controller) => {
          controllers.push(controller);
        },
      });
    }
  }
  vi.stubGlobal("MediaStreamTrackProcessor", FakeProcessor);
  return { controllers, tracks };
}

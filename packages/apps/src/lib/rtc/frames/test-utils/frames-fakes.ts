import type { FramesDecoderDeps, FramesVideoDecoderLike } from "@/lib/rtc/frames/frames-decoder";

/**
 * Fakes for WebCodecs and track generators in unit tests (#2633). Node has no
 * `VideoDecoder`; these record what the code under test does with them.
 */

/** Counts every `close()`; a second close of one frame is recorded too. */
export class FakeFrameLedger {
  created = 0;
  closed = 0;
  doubleClosed = 0;

  frame(timestamp = 0, width = 960, height = 540): VideoFrame {
    this.created += 1;
    let open = true;
    const frame = {
      timestamp,
      displayWidth: width,
      displayHeight: height,
      close: () => {
        if (!open) {
          this.doubleClosed += 1;
          return;
        }
        open = false;
        this.closed += 1;
      },
    };
    return frame as unknown as VideoFrame;
  }

  get open(): number {
    return this.created - this.closed;
  }
}

export type FakeDecoder = FramesVideoDecoderLike & {
  init: VideoDecoderInit;
  configs: VideoDecoderConfig[];
  chunks: EncodedVideoChunkInit[];
  /** Emit a decoded frame for every chunk at once (default) or hold them. */
  sync: boolean;
  queue: number;
  flush(): void;
  fail(): void;
};

export function fakeDecoderDeps(ledger: FakeFrameLedger, options: { sync?: boolean } = {}) {
  const decoders: FakeDecoder[] = [];
  const deps: FramesDecoderDeps = {
    createDecoder: (init) => {
      const held: EncodedVideoChunkInit[] = [];
      const decoder: FakeDecoder = {
        init,
        configs: [],
        chunks: [],
        sync: options.sync ?? true,
        queue: 0,
        state: "unconfigured",
        get decodeQueueSize() {
          return this.queue;
        },
        configure(config) {
          if (this.state === "closed") throw new Error("closed");
          this.configs.push(config);
          (this as { state: CodecState }).state = "configured";
        },
        decode(chunk) {
          if (this.state !== "configured") throw new Error("not configured");
          const init = chunk as unknown as EncodedVideoChunkInit;
          this.chunks.push(init);
          if (this.sync) this.init.output(ledger.frame(init.timestamp));
          else {
            held.push(init);
            this.queue += 1;
          }
        },
        close() {
          (this as { state: CodecState }).state = "closed";
        },
        flush() {
          for (const chunk of held.splice(0)) this.init.output(ledger.frame(chunk.timestamp));
          this.queue = 0;
        },
        fail() {
          this.init.error(new DOMException("bad bitstream", "EncodingError"));
        },
      };
      decoders.push(decoder);
      return decoder;
    },
    createChunk: (init) => init as unknown as EncodedVideoChunk,
  };
  return { deps, decoders };
}

/** A generator whose sink takes each frame and closes it, as browsers do. */
export function fakeGenerator(options: { reject?: boolean; hold?: boolean } = {}) {
  const taken: VideoFrame[] = [];
  const release: Array<() => void> = [];
  const track = { kind: "video", stop: () => {}, stopped: false } as unknown as MediaStreamTrack;
  track.stop = () => {
    (track as unknown as { stopped: boolean }).stopped = true;
  };
  const writable = new WritableStream<VideoFrame>(
    {
      write(frame) {
        if (options.reject) return Promise.reject(new Error("sink gone"));
        const take = () => {
          taken.push(frame);
          frame.close();
        };
        if (!options.hold) {
          take();
          return undefined;
        }
        return new Promise<void>((resolve) =>
          release.push(() => {
            take();
            resolve();
          }),
        );
      },
    },
    { highWaterMark: 1 },
  );
  return {
    track,
    writable,
    taken,
    releaseAll() {
      for (const next of release.splice(0)) next();
    },
  };
}

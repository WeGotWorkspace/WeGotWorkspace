import {
  FramesDecoder,
  type FramesDecoderDeps,
  type FramesDecoderFailure,
} from "@/lib/rtc/frames/frames-decoder";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import {
  FramesGeneratorWriter,
  workerGeneratorCtor,
  type FramesTrackGenerator,
} from "@/lib/rtc/frames/frames-render";

/**
 * The decode half of the codec worker (#2633). It holds one `FramesDecoder`
 * per incoming stream and sends each decoded frame either back to the page
 * (`output: "page"`, for `MediaStreamTrackGenerator` or canvas) or into a
 * `VideoTrackGenerator` here, whose track goes to the page once (Safari).
 *
 * It is a plain message handler, so the one codec worker per call can mount
 * it next to the encoder (#2632) with a few lines; `frames-decode-worker.ts`
 * is a worker that runs only this half.
 */

export type FramesDecodeOutput = "page" | "generator";

export type FramesDecodeToWorker =
  | { t: "probe" }
  | { t: "open"; id: number; output: FramesDecodeOutput }
  /** `frame.data` is a view over a buffer transferred with the message. */
  | { t: "decode"; id: number; frame: FramesDecodeInput }
  | { t: "close"; id: number };

export type FramesDecodeFromWorker =
  | { t: "caps"; workerGenerator: boolean }
  | { t: "track"; id: number; track: MediaStreamTrack }
  | { t: "frame"; id: number; frame: VideoFrame }
  | { t: "error"; id: number; why: FramesDecoderFailure | "render" };

export type FramesDecodeWorkerDeps = {
  post: (message: FramesDecodeFromWorker, transfer: Transferable[]) => void;
  decoder?: FramesDecoderDeps;
  /** `VideoTrackGenerator`, where this worker has it. */
  createGenerator?: (() => FramesTrackGenerator) | null;
};

type Stream = { decoder: FramesDecoder; writer: FramesGeneratorWriter | null };

function defaultGenerator(): (() => FramesTrackGenerator) | null {
  const ctor = workerGeneratorCtor();
  return ctor ? () => new ctor() : null;
}

export class FramesDecodeWorkerCore {
  private readonly deps: FramesDecodeWorkerDeps;
  private readonly createGenerator: (() => FramesTrackGenerator) | null;
  private readonly streams = new Map<number, Stream>();

  constructor(deps: FramesDecodeWorkerDeps) {
    this.deps = deps;
    this.createGenerator =
      deps.createGenerator === undefined ? defaultGenerator() : deps.createGenerator;
  }

  get openStreams(): number {
    return this.streams.size;
  }

  handle(message: FramesDecodeToWorker): void {
    switch (message.t) {
      case "probe":
        this.deps.post({ t: "caps", workerGenerator: this.createGenerator !== null }, []);
        return;
      case "open":
        this.open(message.id, message.output);
        return;
      case "decode":
        this.streams.get(message.id)?.decoder.decode(message.frame);
        return;
      case "close":
        this.close(message.id);
        return;
    }
  }

  private open(id: number, output: FramesDecodeOutput): void {
    this.close(id);
    let writer: FramesGeneratorWriter | null = null;
    if (output === "generator") {
      if (!this.createGenerator) {
        this.deps.post({ t: "error", id, why: "render" }, []);
        return;
      }
      let generator: FramesTrackGenerator;
      try {
        generator = this.createGenerator();
      } catch {
        this.deps.post({ t: "error", id, why: "render" }, []);
        return;
      }
      writer = new FramesGeneratorWriter(generator.writable);
      this.deps.post({ t: "track", id, track: generator.track }, [
        generator.track as unknown as Transferable,
      ]);
    }
    const decoder = new FramesDecoder({
      deps: this.deps.decoder,
      onFrame: (frame) => {
        if (writer) writer.write(frame);
        else this.deps.post({ t: "frame", id, frame }, [frame]);
      },
      onError: (why) => this.deps.post({ t: "error", id, why }, []),
    });
    this.streams.set(id, { decoder, writer });
  }

  private close(id: number): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    this.streams.delete(id);
    stream.decoder.close();
    stream.writer?.close();
  }
}

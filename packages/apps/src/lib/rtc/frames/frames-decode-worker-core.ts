import {
  FramesDecoder,
  framesOnMobile,
  type FramesDecoderDeps,
  type FramesDecoderFailure,
} from "@/lib/rtc/frames/frames-decoder";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import { FramesSync, type FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import { FRAMES_SYNC_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  FramesGeneratorWriter,
  workerGeneratorCtor,
  type FramesTrackGenerator,
} from "@/lib/rtc/frames/frames-render";

/**
 * The decode half of the codec worker (#2633). It holds one `FramesDecoder`
 * per incoming stream and sends each decoded frame either back to the page
 * (`output: "page"`, for canvas), into the page's `MediaStreamTrackGenerator`
 * through its transferred `writable` (`output: "writable"`, Chrome: frames
 * never cross the main thread), or into a `VideoTrackGenerator` here, whose
 * track goes to the page once (Safari).
 *
 * It is a plain message handler, so the one codec worker per call can mount
 * it next to the encoder (#2632) with a few lines; `frames-decode-worker.ts`
 * is a worker that runs only this half.
 *
 * Lip sync (#2636): every decoded frame passes a `FramesSync`, which holds it
 * until its time. The page sends the clock offset and the audio delay with
 * `sync`; the worker reports target, delays and the lip sync offset back with
 * `sync-report`, at most every 500 ms per stream.
 */

export type FramesDecodeOutput = "page" | "writable" | "generator";

export type FramesDecodeToWorker =
  | { t: "probe" }
  | {
      t: "open";
      id: number;
      output: FramesDecodeOutput;
      /** `writable`: the page generator's writable, transferred with the message. */
      writable?: WritableStream<VideoFrame>;
    }
  /** `frame.data` is a view over a buffer transferred with the message. */
  | { t: "decode"; id: number; frame: FramesDecodeInput }
  | { t: "close"; id: number }
  /** Sender clock minus page clock, and the sender's audio delay, ms; null while unknown. */
  | { t: "sync"; id: number; offset: number | null; audio: number | null };

export type FramesDecodeFromWorker =
  | { t: "caps"; workerGenerator: boolean }
  | { t: "track"; id: number; track: MediaStreamTrack }
  | { t: "frame"; id: number; frame: VideoFrame }
  | { t: "error"; id: number; why: FramesDecoderFailure | "render" }
  | { t: "sync-report"; id: number; report: FramesSyncReport }
  /**
   * A closed stream's writable is closed: nothing more reaches the page's
   * generator, so the page may stop it (#2822).
   */
  | { t: "closed"; id: number };

/** The worker's clock and timer; a test passes fakes. */
export type FramesWorkerClock = {
  /** Wall clock in ms, the clock capture times are on. */
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type FramesDecodeWorkerDeps = {
  post: (message: FramesDecodeFromWorker, transfer: Transferable[]) => void;
  decoder?: FramesDecoderDeps;
  /** `VideoTrackGenerator`, where this worker has it. */
  createGenerator?: (() => FramesTrackGenerator) | null;
  clock?: FramesWorkerClock;
  /** Decode in software from the start; the default is on phones (#2777). */
  preferSoftware?: boolean;
  /** A slot's decoder failed and starts over; also posted to the page as `error`. */
  onDecoderError?: (id: number, why: FramesDecoderFailure) => void;
};

type Stream = {
  decoder: FramesDecoder;
  writer: FramesGeneratorWriter | null;
  sync: FramesSync<VideoFrame>;
  timer: unknown;
  reportedAt: number;
};

const browserClock: FramesWorkerClock = {
  now: () => performance.timeOrigin + performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function defaultGenerator(): (() => FramesTrackGenerator) | null {
  const ctor = workerGeneratorCtor();
  return ctor ? () => new ctor() : null;
}

export class FramesDecodeWorkerCore {
  private readonly deps: FramesDecodeWorkerDeps;
  private readonly createGenerator: (() => FramesTrackGenerator) | null;
  private readonly clock: FramesWorkerClock;
  private readonly streams = new Map<number, Stream>();
  private readonly software: boolean;

  constructor(deps: FramesDecodeWorkerDeps) {
    this.deps = deps;
    this.software = deps.preferSoftware ?? framesOnMobile();
    this.clock = deps.clock ?? browserClock;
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
        this.open(message.id, message.output, message.writable);
        return;
      case "decode":
        this.decode(message.id, message.frame);
        return;
      case "close":
        this.close(message.id, true);
        return;
      case "sync": {
        const stream = this.streams.get(message.id);
        if (!stream) return;
        stream.sync.setOffset(message.offset);
        stream.sync.setAudioDelay(message.audio);
        this.pump(message.id, stream);
        return;
      }
    }
  }

  /**
   * One frame for slot `id`. The codec worker's frame channels (#2807) call
   * this directly: the decoder copies `frame.data` before it returns, so a view
   * into a piece a relay still passes on is fine.
   */
  decode(id: number, frame: FramesDecodeInput): void {
    this.streams.get(id)?.decoder.decode(frame);
  }

  private open(
    id: number,
    output: FramesDecodeOutput,
    writable?: WritableStream<VideoFrame>,
  ): void {
    this.close(id);
    let writer: FramesGeneratorWriter | null = null;
    if (output === "writable") {
      if (!writable) {
        this.deps.post({ t: "error", id, why: "render" }, []);
        return;
      }
      writer = new FramesGeneratorWriter(writable);
    } else if (output === "generator") {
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
    const sync = new FramesSync<VideoFrame>({
      show: (frame) => {
        if (writer) writer.write(frame);
        else this.deps.post({ t: "frame", id, frame }, [frame]);
      },
    });
    const stream: Stream = {
      decoder: new FramesDecoder({
        deps: this.deps.decoder,
        preferSoftware: this.software,
        onFrame: (frame) => {
          stream.sync.push(frame, this.clock.now());
          this.pump(id, stream);
        },
        onError: (why) => {
          this.deps.post({ t: "error", id, why }, []);
          this.deps.onDecoderError?.(id, why);
        },
      }),
      writer,
      sync,
      timer: null,
      reportedAt: Number.NEGATIVE_INFINITY,
    };
    this.streams.set(id, stream);
  }

  /** Show what is due, report when it is time, and wake up for the next held frame. */
  private pump(id: number, stream: Stream): void {
    if (this.streams.get(id) !== stream) return;
    const now = this.clock.now();
    stream.sync.release(now);
    if (now - stream.reportedAt >= FRAMES_SYNC_TUNING.reportIntervalMs) {
      stream.reportedAt = now;
      const report = { ...stream.sync.report(now), queue: stream.decoder.queueSize };
      this.deps.post({ t: "sync-report", id, report }, []);
    }
    if (stream.timer !== null) this.clock.clearTimeout(stream.timer);
    stream.timer = null;
    const due = stream.sync.nextDue(now);
    if (due === null) return;
    stream.timer = this.clock.setTimeout(
      () => {
        stream.timer = null;
        this.pump(id, stream);
      },
      Math.max(0, due - now),
    );
  }

  /** Close stream `id`; `answer`: tell the page once its writable is closed. */
  private close(id: number, answer = false): void {
    const stream = this.streams.get(id);
    if (!stream) {
      if (answer) this.deps.post({ t: "closed", id }, []);
      return;
    }
    this.streams.delete(id);
    if (stream.timer !== null) this.clock.clearTimeout(stream.timer);
    stream.decoder.close();
    stream.sync.close();
    const closed = stream.writer?.close() ?? Promise.resolve();
    if (answer) void closed.then(() => this.deps.post({ t: "closed", id }, []));
  }
}

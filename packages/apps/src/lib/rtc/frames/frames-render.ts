/**
 * Decoded frames into a `MediaStreamTrack` the existing tile can play
 * (#2633, spec "Render"). The path is picked by feature detection, never by
 * user agent:
 *
 * | Path | Where | Browsers seen in phase 1 |
 * |---|---|---|
 * | `generator-main` | `MediaStreamTrackGenerator` on the page; the codec worker writes into its transferred `writable` | Chrome |
 * | `generator-worker` | `VideoTrackGenerator` in the codec worker, its track back on the page | Safari |
 * | `canvas` | a canvas and `captureStream()` | Firefox |
 *
 * Every renderer owns each frame it is given and closes it exactly once: a
 * generator's sink closes what it took, and a frame it could not take, or one
 * dropped because the sink is behind, is closed here.
 */

export type FramesRenderPath = "generator-main" | "generator-worker" | "canvas";

export type FramesRenderEnv = {
  /** `MediaStreamTrackGenerator` exists on the page. */
  mainGenerator: boolean;
  /** `VideoTrackGenerator` exists in the codec worker (the worker answers a probe). */
  workerGenerator: boolean;
  /** Canvas elements have `captureStream`. */
  canvasCapture: boolean;
};

/** A track generator: `MediaStreamTrackGenerator` (it is the track) or `VideoTrackGenerator`. */
export type FramesTrackGenerator = {
  track: MediaStreamTrack;
  writable: WritableStream<VideoFrame>;
};

type MainGeneratorCtor = new (init: { kind: "video" }) => MediaStreamTrack & {
  writable: WritableStream<VideoFrame>;
};
type WorkerGeneratorCtor = new () => FramesTrackGenerator;

export type FramesRendererStats = {
  written: number;
  /** Frames closed unshown because the sink was behind or gone. */
  dropped: number;
};

/** One stream's render target on the page. */
export type FramesRenderer = {
  readonly path: FramesRenderPath;
  readonly track: MediaStreamTrack;
  readonly stats: FramesRendererStats;
  /** Takes ownership of `frame`. */
  write(frame: VideoFrame): void;
  /**
   * The generator's writable, for the codec worker to write into, while the
   * page has not written yet. After that `write` drops (`stats` stay at 0).
   */
  takeWritable?(): WritableStream<VideoFrame> | null;
  /** Gives the writable back when it could not be transferred; `write` works again. */
  returnWritable?(): void;
  close(): void;
};

/** Writes not yet taken by a generator's sink before new frames are dropped. */
const MAX_PENDING_WRITES = 2;

function mainGeneratorCtor(): MainGeneratorCtor | null {
  const ctor = (globalThis as { MediaStreamTrackGenerator?: MainGeneratorCtor })
    .MediaStreamTrackGenerator;
  return typeof ctor === "function" ? ctor : null;
}

/** `VideoTrackGenerator` where this global scope has it (Safari exposes it in workers). */
export function workerGeneratorCtor(): WorkerGeneratorCtor | null {
  const ctor = (globalThis as { VideoTrackGenerator?: WorkerGeneratorCtor }).VideoTrackGenerator;
  return typeof ctor === "function" ? ctor : null;
}

/** What the page offers; `workerGenerator` comes from the codec worker's probe. */
export function detectFramesRenderEnv(workerGenerator: boolean): FramesRenderEnv {
  const canvasCapture =
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function";
  return { mainGenerator: mainGeneratorCtor() !== null, workerGenerator, canvasCapture };
}

/** The first path this browser offers, or null: then it cannot show frames. */
export function pickFramesRenderPath(env: FramesRenderEnv): FramesRenderPath | null {
  if (env.mainGenerator) return "generator-main";
  if (env.workerGenerator) return "generator-worker";
  if (env.canvasCapture) return "canvas";
  return null;
}

/**
 * Feeds a generator's writable. A frame the sink did not take (an error, a
 * closed track) is closed here; while the sink is behind, new frames are
 * dropped instead of queued without bound.
 */
export class FramesGeneratorWriter {
  private readonly writer: WritableStreamDefaultWriter<VideoFrame>;
  private pending = 0;
  private closed = false;
  readonly stats: FramesRendererStats;

  constructor(
    writable: WritableStream<VideoFrame>,
    stats: FramesRendererStats = { written: 0, dropped: 0 },
  ) {
    this.writer = writable.getWriter();
    this.stats = stats;
  }

  write(frame: VideoFrame): void {
    if (this.closed || this.pending >= MAX_PENDING_WRITES) {
      this.stats.dropped += 1;
      frame.close();
      return;
    }
    this.pending += 1;
    this.writer.write(frame).then(
      () => {
        this.pending -= 1;
        this.stats.written += 1;
      },
      () => {
        this.pending -= 1;
        this.stats.dropped += 1;
        frame.close();
      },
    );
  }

  /**
   * Close the writable. Resolves once the close went through: every frame
   * written before it was handed to the sink. For a writable transferred from
   * the page, that sink posts to the page over the stream's own port, so the
   * frames were sent, not yet taken by the generator; the page's `closed`
   * comes over another port, so this narrows the window but does not order the
   * two strictly (#2822).
   */
  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    return this.writer.close().catch(() => {});
  }
}

/** Chrome: `MediaStreamTrackGenerator` on the main thread. */
export function createMainGeneratorRenderer(ctor = mainGeneratorCtor()): FramesRenderer {
  if (!ctor) throw new Error("MediaStreamTrackGenerator is not available");
  const generator = new ctor({ kind: "video" });
  const stats: FramesRendererStats = { written: 0, dropped: 0 };
  // Made on the first page write, so the writable stays free to transfer until then.
  let writer: FramesGeneratorWriter | null = null;
  let given = false;
  return {
    path: "generator-main",
    track: generator,
    stats,
    write: (frame) => {
      if (given) {
        stats.dropped += 1;
        frame.close();
        return;
      }
      writer ??= new FramesGeneratorWriter(generator.writable, stats);
      writer.write(frame);
    },
    takeWritable: () => {
      if (writer || given) return null;
      given = true;
      return generator.writable;
    },
    returnWritable: () => {
      given = false;
    },
    close: () => {
      writer?.close();
      generator.stop();
    },
  };
}

type CaptureCanvas = Pick<HTMLCanvasElement, "width" | "height" | "getContext" | "captureStream">;

/** Firefox: draw each frame into a canvas and capture it. */
export function createCanvasRenderer(
  canvas: CaptureCanvas = document.createElement("canvas"),
  fps = 30,
): FramesRenderer {
  const context = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!context) throw new Error("2d canvas is not available");
  const track = canvas.captureStream(fps).getVideoTracks()[0];
  if (!track) throw new Error("canvas capture gave no track");
  const stats: FramesRendererStats = { written: 0, dropped: 0 };
  let closed = false;
  return {
    path: "canvas",
    track,
    stats,
    write: (frame) => {
      try {
        if (closed) {
          stats.dropped += 1;
          return;
        }
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        context.drawImage(frame, 0, 0);
        stats.written += 1;
      } catch {
        stats.dropped += 1;
      } finally {
        frame.close();
      }
    },
    close: () => {
      closed = true;
      track.stop();
    },
  };
}

/**
 * Put the frames track into the sender's remote stream in place of its other
 * video, as the relay child swaps tracks (`meet-relay-child.ts`). Returns the
 * tracks it took out, so the caller can swap back on a stall.
 */
export function swapInFramesTrack(
  stream: MediaStream,
  track: MediaStreamTrack,
): MediaStreamTrack[] {
  const others = stream.getVideoTracks().filter((candidate) => candidate !== track);
  for (const other of others) stream.removeTrack(other);
  if (!stream.getTracks().includes(track)) stream.addTrack(track);
  return others;
}

/** Undo `swapInFramesTrack`: the direct track goes back, the frames track out. */
export function swapOutFramesTrack(
  stream: MediaStream,
  track: MediaStreamTrack,
  direct: MediaStreamTrack | null,
): void {
  if (stream.getTracks().includes(track)) stream.removeTrack(track);
  if (direct && !stream.getTracks().includes(direct)) stream.addTrack(direct);
}

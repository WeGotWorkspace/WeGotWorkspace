import {
  readTrackFrames,
  readVideoElementFrames,
  type FramesCapture,
  type FramesCapturePath,
} from "@/lib/rtc/frames/frames-capture";
import type {
  FramesEncodedFrame,
  FramesEncoderReady,
  FramesEncoderStep,
} from "@/lib/rtc/frames/frames-encoder";
import type {
  FramesEncodeReply,
  FramesEncodeRequest,
  FramesEncodeStartOptions,
} from "@/lib/rtc/frames/frames-encode-host";
import type { FramesRungEncoderStats } from "@/lib/rtc/frames/frames-rung-encoder";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The page side of encoding (#2632): opens an encoder in the codec worker,
 * feeds it the camera by the picked capture path, and hands each encoded
 * frame to the per-link senders.
 *
 * - `open()` configures the encoder before the first frame (warm at 4 viewers).
 * - `attach()` starts capture. On `processor-worker` the worker gets a
 *   `track.clone()`; the original stays on the page.
 * - `stop()` (camera off, tree ended) stops capture and frees the encoder in
 *   the worker. An ended track or a worker error stops it too.
 * - `setSmall()` opens or closes the camera's small rung (#2638). Its frames
 *   come to the same `onFrame` with `rung: 1`.
 */

/** The part of a `Worker` (or a `MessagePort`) the client uses. */
export type FramesEncodePort = {
  postMessage(message: FramesEncodeRequest, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

export type FramesStopReason = "stopped" | "ended" | "error";

export type FramesSentStreamOptions = FramesEncodeStartOptions & {
  onFrame(frame: FramesEncodedFrame): void;
  /** Called once, whatever stopped the stream. */
  onStop?(reason: FramesStopReason, message?: string): void;
  /** The small rung stopped on its own (failed, or not encodable); the main rung goes on. */
  onSmallStop?(message: string): void;
};

export type FramesSentStream = {
  readonly id: number;
  /** Resolves when the encoder is configured, or null when it could not be. */
  readonly ready: Promise<FramesEncoderReady | null>;
  /** Start reading the camera. A second call is ignored. */
  attach(track: MediaStreamTrack, path: FramesCapturePath): void;
  /** Ask a rung for a keyframe: the main rung by default. */
  requestKey(rung?: FramesRung): void;
  /** Open or close the small rung (#2638); it follows the main rung's codec. */
  setSmall(on: boolean): void;
  /**
   * Switch codec or size (#2637); the next frame is a keyframe with the
   * config-change flag. Resolves false when the worker could not.
   */
  setStep(step: FramesEncoderStep): Promise<boolean>;
  stats(): Promise<FramesRungEncoderStats | null>;
  stop(): void;
};

type Stream = {
  options: FramesSentStreamOptions;
  resolveReady(ready: FramesEncoderReady | null): void;
  stats: Array<(stats: FramesRungEncoderStats | null) => void>;
  /** Open `setStep` answers by request number; a step's answer may overtake an older one. */
  steps: Map<number, (ok: boolean) => void>;
  finish(reason: FramesStopReason, message?: string): void;
};

export class FramesEncodeClient {
  private readonly port: FramesEncodePort;
  private readonly streams = new Map<number, Stream>();
  private readonly probes: Array<(workerProcessor: boolean) => void> = [];
  private nextId = 1;
  private nextStep = 1;
  private readonly listener = (event: MessageEvent): void => this.receive(event.data);

  constructor(port: FramesEncodePort) {
    this.port = port;
    port.addEventListener("message", this.listener);
  }

  /** Whether the codec worker can read a track itself (Safari's path). */
  probeWorkerCapture(): Promise<boolean> {
    return new Promise((resolve) => {
      this.probes.push(resolve);
      this.post({ t: "enc-probe" });
    });
  }

  open(options: FramesSentStreamOptions): FramesSentStream {
    const id = this.nextId++;
    let capture: FramesCapture | null = null;
    let original: MediaStreamTrack | null = null;
    let stopped = false;
    let resolveReady: (ready: FramesEncoderReady | null) => void = () => undefined;
    const ready = new Promise<FramesEncoderReady | null>((resolve) => {
      resolveReady = resolve;
    });
    const onEnded = (): void => finish("ended");
    const finish = (reason: FramesStopReason, message?: string): void => {
      if (stopped) return;
      stopped = true;
      this.streams.delete(id);
      capture?.stop();
      capture = null;
      original?.removeEventListener("ended", onEnded);
      // The worker stops the clone it holds; harmless when it already stopped.
      this.post({ t: "enc-stop", id });
      resolveReady(null);
      for (const answer of stream.stats.splice(0)) answer(null);
      for (const answer of stream.steps.values()) answer(false);
      stream.steps.clear();
      options.onStop?.(reason, message);
    };
    const stream: Stream = { options, resolveReady, stats: [], steps: new Map(), finish };
    this.streams.set(id, stream);
    this.post({
      t: "enc-start",
      id,
      codec: options.codec,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      bitrate: options.bitrate,
      rung: options.rung,
      framerate: options.framerate,
      contentHint: options.contentHint,
      repeatIdleMs: options.repeatIdleMs,
    });

    const sendFrame = (frame: VideoFrame, at: number): void => {
      if (stopped) {
        frame.close();
        return;
      }
      try {
        this.port.postMessage({ t: "enc-frame", id, frame, capture: at }, [frame]);
      } catch {
        frame.close();
      }
    };

    const startCapture = (track: MediaStreamTrack, path: FramesCapturePath): void => {
      if (stopped) return;
      if (path === "processor-worker") {
        const clone = track.clone();
        try {
          this.port.postMessage({ t: "enc-track", id, track: clone }, [clone]);
        } catch {
          clone.stop();
          finish("error", "track not transferable");
        }
        return;
      }
      const handlers = { onFrame: sendFrame, onEnded };
      capture =
        path === "processor-main"
          ? readTrackFrames(track, handlers)
          : readVideoElementFrames(track, handlers);
    };

    return {
      id,
      ready,
      attach: (track, path) => {
        if (stopped || original) return;
        original = track;
        // `ended` is fired when the source ends (device gone); the app's own
        // `stop()` does not fire it, so turning the camera off calls `stop()`.
        track.addEventListener("ended", onEnded);
        void ready.then((configured) => {
          if (configured) startCapture(track, path);
        });
      },
      requestKey: (rung = 0) => {
        if (!stopped) this.post({ t: "enc-key", id, rung });
      },
      setSmall: (on) => {
        if (!stopped) this.post({ t: "enc-small", id, on });
      },
      setStep: (step) =>
        stopped
          ? Promise.resolve(false)
          : new Promise((resolve) => {
              const n = this.nextStep++;
              stream.steps.set(n, resolve);
              this.post({ t: "enc-step", id, n, ...step });
            }),
      stats: () =>
        stopped
          ? Promise.resolve(null)
          : new Promise((resolve) => {
              stream.stats.push(resolve);
              this.post({ t: "enc-stats", id });
            }),
      stop: () => finish("stopped"),
    };
  }

  /** Stop every stream and stop listening. */
  close(): void {
    for (const stream of [...this.streams.values()]) stream.finish("stopped");
    this.port.removeEventListener("message", this.listener);
    for (const answer of this.probes.splice(0)) answer(false);
  }

  private post(message: FramesEncodeRequest): void {
    this.port.postMessage(message, []);
  }

  private receive(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const data = raw as FramesEncodeReply;
    if (data.t === "enc-probe") {
      const answer = this.probes.shift();
      answer?.(data.workerProcessor === true);
      return;
    }
    if (typeof data.t !== "string" || !data.t.startsWith("enc-")) return;
    const stream = this.streams.get(data.id);
    if (!stream) return;
    switch (data.t) {
      case "enc-ready":
        stream.resolveReady(data.ready);
        break;
      case "enc-out":
        stream.options.onFrame(data.frame);
        break;
      case "enc-stats":
        stream.stats.shift()?.(data.stats);
        break;
      case "enc-step": {
        const answer = stream.steps.get(data.n);
        stream.steps.delete(data.n);
        answer?.(data.ok === true);
        break;
      }
      case "enc-small-stop":
        stream.options.onSmallStop?.(data.message);
        break;
      case "enc-ended":
        stream.finish("ended");
        break;
      case "enc-error":
        stream.finish("error", data.message);
        break;
    }
  }
}

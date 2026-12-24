/**
 * Camera frames as `VideoFrame`s for the encoder (#2632, spec "Sender",
 * "Capture"). The path is picked by feature detection, never by browser name:
 *
 * | Path | Where | Seen in |
 * |---|---|---|
 * | `processor-main`: `MediaStreamTrackProcessor` on the page | main thread | Chrome |
 * | `processor-worker`: a `track.clone()` goes to the codec worker, which reads it there | worker | Safari |
 * | `hidden-video`: hidden `<video>` + `requestVideoFrameCallback` + `new VideoFrame(video)` | main thread | Firefox |
 *
 * The worker path never moves the original track: transferring a track
 * detaches it on the page, and the local preview and the direct WebRTC sender
 * keep using it. Only the clone is stopped when frames stop.
 *
 * The main-thread paths hand each frame to `onFrame`, which owns it and must
 * close it or transfer it. Frames that arrive after `stop()` are closed here.
 */

export type FramesCapturePath = "processor-main" | "processor-worker" | "hidden-video";

export type FramesCaptureSupport = {
  /** `MediaStreamTrackProcessor` on the page. */
  mainProcessor: boolean;
  /** `MediaStreamTrackProcessor` in the codec worker (asked from the worker). */
  workerProcessor: boolean;
  /** `requestVideoFrameCallback` and `new VideoFrame(video)`. */
  videoFrameCallback: boolean;
};

/** A capture time on the sender's wall clock, ms. Relays never touch it. */
export function framesWallClockMs(): number {
  return performance.timeOrigin + performance.now();
}

type ProcessorConstructor = new (init: { track: MediaStreamTrack }) => {
  readonly readable: ReadableStream<VideoFrame>;
};

/** `MediaStreamTrackProcessor` where this scope has it (not in lib.dom). */
export function framesTrackProcessor(): ProcessorConstructor | null {
  const value = (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
  return typeof value === "function" ? (value as ProcessorConstructor) : null;
}

/** What the page offers; the worker's answer comes from the codec worker's probe. */
export function framesMainCaptureSupport(workerProcessor: boolean): FramesCaptureSupport {
  const video =
    typeof HTMLVideoElement === "function" &&
    "requestVideoFrameCallback" in HTMLVideoElement.prototype &&
    typeof VideoFrame === "function";
  return {
    mainProcessor: framesTrackProcessor() !== null,
    workerProcessor,
    videoFrameCallback: video,
  };
}

/** The capture path for this browser, or null when it has none. */
export function pickFramesCapturePath(support: FramesCaptureSupport): FramesCapturePath | null {
  if (support.mainProcessor) return "processor-main";
  if (support.workerProcessor) return "processor-worker";
  if (support.videoFrameCallback) return "hidden-video";
  return null;
}

export type FramesCaptureHandlers = {
  /** Owns `frame`: must close or transfer it. */
  onFrame(frame: VideoFrame, capture: number): void;
  /** The track ended or could not be read. Not called after `stop()`. */
  onEnded(): void;
};

export type FramesCapture = {
  readonly path: FramesCapturePath;
  stop(): void;
};

/**
 * Read a track with a `MediaStreamTrackProcessor` in this scope: the page in
 * Chrome, the codec worker in Safari. Ends when the track ends.
 */
export function readTrackFrames(
  track: MediaStreamTrack,
  handlers: FramesCaptureHandlers,
  path: FramesCapturePath = "processor-main",
): FramesCapture {
  const Processor = framesTrackProcessor();
  if (!Processor) throw new Error("MediaStreamTrackProcessor is not available here");
  const reader = new Processor({ track }).readable.getReader();
  let stopped = false;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (stopped) {
          value.close();
          continue;
        }
        handlers.onFrame(value, framesWallClockMs());
      }
    } catch {
      // A cancelled or failed read ends the capture like an ended track.
    }
    if (!stopped) {
      stopped = true;
      handlers.onEnded();
    }
  })();
  return {
    path,
    stop() {
      if (stopped) return;
      stopped = true;
      void reader.cancel().catch(() => undefined);
    },
  };
}

/** Firefox: a hidden video plays the track and each painted frame becomes a `VideoFrame`. */
export function readVideoElementFrames(
  track: MediaStreamTrack,
  handlers: FramesCaptureHandlers,
  doc: Document = document,
): FramesCapture {
  const video = doc.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("aria-hidden", "true");
  // It must stay in the document and render to get frame callbacks.
  Object.assign(video.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "2px",
    height: "2px",
    opacity: "0.01",
    pointerEvents: "none",
  });
  doc.body.appendChild(video);
  video.srcObject = new MediaStream([track]);
  let stopped = false;
  let lastTimestamp = Number.NEGATIVE_INFINITY;

  const end = (): void => {
    if (stopped) return;
    stop();
    handlers.onEnded();
  };
  const stop = (): void => {
    stopped = true;
    track.removeEventListener("ended", end);
    video.pause();
    video.srcObject = null;
    video.remove();
  };
  const onPaint = (now: number, meta: VideoFrameCallbackMetadata): void => {
    if (stopped) return;
    let timestamp = Math.round(meta.mediaTime * 1e6);
    if (!(timestamp > lastTimestamp)) timestamp = lastTimestamp + 1;
    lastTimestamp = timestamp;
    const when = Number.isFinite(meta.captureTime) ? (meta.captureTime as number) : now;
    let frame: VideoFrame | null = null;
    try {
      frame = new VideoFrame(video, { timestamp });
    } catch {
      // Not decodable yet (no data); the next paint tries again.
    }
    if (frame) handlers.onFrame(frame, performance.timeOrigin + when);
    video.requestVideoFrameCallback(onPaint);
  };
  track.addEventListener("ended", end);
  video.requestVideoFrameCallback(onPaint);
  void video.play().catch(() => end());
  return { path: "hidden-video", stop: () => (stopped ? undefined : stop()) };
}

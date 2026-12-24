import { FramesDecodeClient } from "@/lib/rtc/frames/frames-decode-client";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesRenderPath } from "@/lib/rtc/frames/frames-render";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FramesVideoIn } from "@/lib/rtc/frames/frames-video-in";
import {
  encodeFramePieces,
  FRAMES_NO_REF,
  type FramesFrameMeta,
  type FramesLayer,
} from "@/lib/rtc/frames/frames-wire";

/**
 * Browser harness for the decode path (#2633): a real `VideoEncoder` makes an
 * `L1T3` VP8 stream from a drawn canvas, its frames go through the wire
 * format, the reassembler and `FramesVideoIn` (receiver, codec worker,
 * renderer), and the track plays in a `<video>`. Nothing of Meet is involved.
 */

export type FramesDecodeRun = {
  path: FramesRenderPath;
  encoded: number;
  /** Frames handed to the decoder. */
  decoded: number;
  /** Decoded frames the track generator or canvas took. */
  rendered: number;
  /** The `<video>`'s picture size once it had one; 0 × 0 if it never did. */
  picture: { width: number; height: number };
  keyAsks: number;
  skipped: [number, number, number];
  lost: number;
};

export type FramesDecodeRunOptions = {
  video: HTMLVideoElement;
  path: FramesRenderPath;
  frames: number;
  /** Drop these seqs before the receiver sees them, as a lossy `vdelta` would. */
  drop?: (seq: number, layer: FramesLayer) => boolean;
};

const WIDTH = 320;
const HEIGHT = 180;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until `done` holds or `timeoutMs` passed. */
async function waitFor(done: () => boolean, timeoutMs: number): Promise<void> {
  const until = performance.now() + timeoutMs;
  while (!done() && performance.now() < until) await sleep(20);
}

/**
 * Encode `frames` frames, decode them on `path`, and report what reached the
 * track and the `<video>`. Frame-rate counts are left out on purpose: under a
 * busy test runner they say more about the machine than about the code.
 */
export async function runFramesDecode(options: FramesDecodeRunOptions): Promise<FramesDecodeRun> {
  const { video, path } = options;
  const client = new FramesDecodeClient();
  // The worker answers once its module loaded; a cold dev server can take seconds.
  await client.probe();
  const reassembler = new FramesReassembler();
  let keyWanted = false;
  let keyAsks = 0;
  const videoIn = new FramesVideoIn({
    client,
    path,
    idx: 0,
    now: () => performance.now(),
    sendControl: (text) => {
      if (parseFramesControl(text)?.t !== "key") return;
      keyAsks += 1;
      keyWanted = true;
    },
  });
  video.srcObject = new MediaStream([await videoIn.track]);
  // play() settles only once a frame arrives, so it is not awaited here.
  video.play().catch(() => {});
  reassembler.announce(0);
  videoIn.announce({ sender: "speaker", codec: 0, w: WIDTH, h: HEIGHT });

  const source = new OffscreenCanvas(WIDTH, HEIGHT);
  const draw = source.getContext("2d") as OffscreenCanvasRenderingContext2D;
  let seq = 0;
  let lastT0 = -1;
  let encoded = 0;
  const deliver = (chunk: EncodedVideoChunk, metadata?: EncodedVideoChunkMetadata) => {
    const key = chunk.type === "key";
    const layer = (key ? 0 : (metadata?.svc?.temporalLayerId ?? 0)) as FramesLayer;
    // `L1T3`: T0 refers to the previous T0, T1 to the T0 before it, T2 to the frame before it.
    const ref = key ? FRAMES_NO_REF : layer === 2 ? seq - 1 : lastT0;
    const meta: FramesFrameMeta = {
      key,
      configChange: false,
      layer,
      codec: 0,
      stream: 0,
      rung: 0,
      seq,
      ref,
      capture: performance.timeOrigin + chunk.timestamp / 1000,
    };
    if (layer === 0) lastT0 = seq;
    seq += 1;
    encoded += 1;
    if (!key && options.drop?.(meta.seq, layer)) return;
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const now = performance.now();
    for (const piece of encodeFramePieces(meta, data)) {
      const frame = reassembler.push(piece, now);
      if (frame) videoIn.push(frame);
    }
  };
  const encoder = new VideoEncoder({ output: deliver, error: () => {} });
  encoder.configure({
    codec: "vp8",
    width: WIDTH,
    height: HEIGHT,
    bitrate: 400_000,
    framerate: 30,
    latencyMode: "realtime",
    scalabilityMode: "L1T3",
  });

  for (let index = 0; index < options.frames; index += 1) {
    draw.fillStyle = `hsl(${(index * 12) % 360} 70% 50%)`;
    draw.fillRect(0, 0, WIDTH, HEIGHT);
    draw.fillStyle = "#fff";
    draw.fillRect((index * 4) % WIDTH, 40, 40, 40);
    const frame = new VideoFrame(source, { timestamp: index * 33_333 });
    encoder.encode(frame, { keyFrame: index === 0 || keyWanted });
    keyWanted = false;
    frame.close();
    await encoder.flush();
    videoIn.tick();
    // Real time: the receiver's gap timer and key-ask throttle run on the clock.
    await sleep(33);
  }
  // Frames after a last gap wait for the gap timer.
  await sleep(FRAMES_TUNING.gapWaitMs + 10);
  videoIn.tick();
  encoder.close();
  const stats = videoIn.receiver.stats;
  // Where the worker writes into the generator, the page renderer counts nothing.
  const renderStats = videoIn.workerWrites ? undefined : videoIn.renderer?.stats;
  // The worker answers asynchronously: wait until every decoded frame reached the renderer.
  await waitFor(
    () => !renderStats || renderStats.written + renderStats.dropped >= stats.decoded,
    5_000,
  );
  await waitFor(() => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA, 5_000);
  const run: FramesDecodeRun = {
    path,
    encoded,
    decoded: stats.decoded,
    rendered: renderStats ? renderStats.written : video.getVideoPlaybackQuality().totalVideoFrames,
    picture: { width: video.videoWidth, height: video.videoHeight },
    keyAsks,
    skipped: [...stats.skipped],
    lost: stats.lost,
  };
  videoIn.close();
  client.terminate();
  return run;
}

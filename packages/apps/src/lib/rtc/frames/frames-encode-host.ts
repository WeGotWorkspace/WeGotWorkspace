import {
  framesTrackProcessor,
  framesWallClockMs,
  readTrackFrames,
  type FramesCapture,
} from "@/lib/rtc/frames/frames-capture";
import type {
  FramesEncodedFrame,
  FramesEncoderDeps,
  FramesEncoderReady,
} from "@/lib/rtc/frames/frames-encoder";
import {
  FramesRungEncoder,
  type FramesClonableFrame,
  type FramesRungEncoderStats,
} from "@/lib/rtc/frames/frames-rung-encoder";
import { isFramesCodecId, type FramesCodecId, type FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The encode half of the codec worker (#2632, spec "Encode": one codec
 * worker per call, one `VideoEncoder` per sent stream).
 *
 * The codec worker routes every message to `handle()`; it returns false for
 * a message that is not an encode message, so the decode half can take it.
 * Tests run the host on a `MessageChannel` without a worker.
 *
 * Messages come from this page only, but the host still checks their shape:
 * a wrong message is ignored, and a `VideoFrame` in it is closed.
 *
 * A camera stream is a `FramesRungEncoder`: the main rung, plus the small
 * rung while the page asks for it (`enc-small`, #2638). Outputs of both rungs
 * come back as `enc-out` of the same id; `frame.rung` tells them apart.
 */

export type FramesEncodeStartOptions = {
  codec?: FramesCodecId;
  maxWidth?: number;
  maxHeight?: number;
  bitrate?: number;
  /** The main encoder's rung: 0 (camera) by default, 2 for a share (#2639). */
  rung?: 0 | 2;
  framerate?: number;
  /** One of `FRAMES_CONTENT_HINTS`; anything else is dropped. */
  contentHint?: string;
  /** Send the last frame again after this long without one (a share, #2639); 200–10000 ms. */
  repeatIdleMs?: number;
};

/** `VideoEncoderConfig.contentHint` values a page may ask the worker for. */
const FRAMES_CONTENT_HINTS: readonly string[] = ["detail", "text", "motion"];

/** At most this frame rate is passed to the encoder. */
const MAX_FRAMERATE = 60;

/** Page → worker. `id` names one sent stream on this page. */
export type FramesEncodeRequest =
  | ({ t: "enc-start"; id: number } & FramesEncodeStartOptions)
  | { t: "enc-frame"; id: number; frame: VideoFrame; capture: number }
  | { t: "enc-track"; id: number; track: MediaStreamTrack }
  | { t: "enc-key"; id: number; rung?: FramesRung }
  | { t: "enc-small"; id: number; on: boolean }
  | {
      t: "enc-step";
      id: number;
      n: number;
      codec: FramesCodecId;
      width: number;
      height: number;
      /** The relay rung's bitrate (#2936); the stream's own when absent. */
      bitrate?: number;
    }
  | { t: "enc-stats"; id: number }
  | { t: "enc-stop"; id: number }
  | { t: "enc-probe" };

/** Worker → page. */
export type FramesEncodeReply =
  | { t: "enc-ready"; id: number; ready: FramesEncoderReady }
  | { t: "enc-out"; id: number; frame: FramesEncodedFrame }
  | { t: "enc-stats"; id: number; stats: FramesRungEncoderStats | null }
  /** The small rung stopped on its own; the main rung goes on. */
  | { t: "enc-small-stop"; id: number; message: string }
  | { t: "enc-step"; id: number; n: number; ok: boolean }
  | { t: "enc-ended"; id: number }
  | { t: "enc-error"; id: number; message: string }
  | { t: "enc-probe"; workerProcessor: boolean };

export type FramesEncodePost = (message: FramesEncodeReply, transfer?: Transferable[]) => void;

export type FramesEncodeHost = {
  /** True when `data` was an encode message. */
  handle(data: unknown): boolean;
  /** Stop every stream; the worker is about to go. */
  close(): void;
};

type Entry = {
  encoder: FramesRungEncoder;
  capture: FramesCapture | null;
  track: MediaStreamTrack | null;
  /** The idle-repeat timer of a share (#2639). */
  repeat: ReturnType<typeof setInterval> | null;
};

const MAX_STREAMS = 8;

function isId(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < 2 ** 31;
}

function closeFrameIn(data: Record<string, unknown>): void {
  const frame = data.frame as { close?: unknown } | undefined;
  if (frame && typeof frame.close === "function") (frame as { close(): void }).close();
}

function stopTrackIn(data: Record<string, unknown>): void {
  const track = data.track as { stop?: unknown } | undefined;
  if (track && typeof track.stop === "function") (track as { stop(): void }).stop();
}

function sizeOption(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 4096
    ? (value as number)
    : undefined;
}

export function createFramesEncodeHost(
  post: FramesEncodePost,
  deps?: Partial<FramesEncoderDeps>,
): FramesEncodeHost {
  const streams = new Map<number, Entry>();
  /**
   * The highest seq sent on each rung by any stream: a stream started later
   * goes on from it. Its link index is often the old one, where a relay keeps
   * the old stream's keyframe; a fresh seq 1 would sit behind it (#2761).
   */
  const lastSeqs: Partial<Record<FramesRung, number>> = {};

  const stop = (id: number): void => {
    const entry = streams.get(id);
    if (!entry) return;
    streams.delete(id);
    if (entry.repeat !== null) clearInterval(entry.repeat);
    entry.capture?.stop();
    // The worker holds a clone only; the page keeps the original track.
    entry.track?.stop();
    entry.encoder.close();
  };

  const start = (id: number, data: Record<string, unknown>): void => {
    if (streams.has(id) || streams.size >= MAX_STREAMS) {
      post({ t: "enc-error", id, message: "stream exists or too many streams" });
      return;
    }
    const codec = isFramesCodecId(data.codec) ? data.codec : 0;
    const bitrate =
      Number.isFinite(data.bitrate) && (data.bitrate as number) > 0
        ? (data.bitrate as number)
        : undefined;
    const framerate =
      Number.isFinite(data.framerate) &&
      (data.framerate as number) > 0 &&
      (data.framerate as number) <= MAX_FRAMERATE
        ? (data.framerate as number)
        : undefined;
    const contentHint =
      typeof data.contentHint === "string" && FRAMES_CONTENT_HINTS.includes(data.contentHint)
        ? data.contentHint
        : undefined;
    const repeatIdleMs =
      Number.isFinite(data.repeatIdleMs) &&
      (data.repeatIdleMs as number) >= 200 &&
      (data.repeatIdleMs as number) <= 10_000
        ? (data.repeatIdleMs as number)
        : undefined;
    const encoder = new FramesRungEncoder({
      codec,
      repeatIdleMs,
      rung: data.rung === 2 ? 2 : 0,
      maxWidth: sizeOption(data.maxWidth),
      maxHeight: sizeOption(data.maxHeight),
      bitrate,
      framerate,
      // A share encodes at its own frame rate, not the capture's (#2639).
      maxFramerate: data.rung === 2 ? framerate : undefined,
      contentHint,
      afterSeq: { ...lastSeqs },
      deps,
      onFrame: (frame) => {
        if (frame.seq > (lastSeqs[frame.rung] ?? 0)) lastSeqs[frame.rung] = frame.seq;
        post({ t: "enc-out", id, frame }, [...frame.pieces]);
      },
      onError: (error) => {
        // The config the encoder had: Safari has rejected some of it before (codec, L1T3).
        const s = encoder.stats();
        const config = `${s.codec} ${s.width}x${s.height} ${s.scalabilityMode ?? "one layer"}`;
        stop(id);
        post({
          t: "enc-error",
          id,
          message: `${error.message} [${config}, ${s.framesOut} frames out]`,
        });
      },
      onSmallStop: (message) => post({ t: "enc-small-stop", id, message }),
    });
    const entry: Entry = { encoder, capture: null, track: null, repeat: null };
    if (repeatIdleMs) {
      // A worker timer: a presenter's call tab is often in the background, where page timers slow.
      entry.repeat = setInterval(
        () => encoder.repeatIfIdle(performance.now(), framesWallClockMs()),
        // Often enough to send a capped frame once it is due.
        Math.min(repeatIdleMs / 4, data.rung === 2 && framerate ? 1000 / framerate : Infinity),
      );
    }
    streams.set(id, entry);
    void encoder.configure().then((ready) => {
      if (streams.get(id)?.encoder !== encoder) return;
      if (ready) post({ t: "enc-ready", id, ready });
      else {
        stop(id);
        post({ t: "enc-error", id, message: "codec not supported" });
      }
    });
  };

  const attachTrack = (id: number, data: Record<string, unknown>): void => {
    const entry = streams.get(id);
    const track = data.track as MediaStreamTrack | undefined;
    if (!entry || !track || typeof track.stop !== "function" || entry.track) {
      stopTrackIn(data);
      return;
    }
    entry.track = track;
    if (!framesTrackProcessor()) {
      stop(id);
      post({ t: "enc-error", id, message: "no track processor in the worker" });
      return;
    }
    entry.capture = readTrackFrames(
      track,
      {
        onFrame: (frame, capture) => entry.encoder.encode(frame, capture),
        onEnded: () => {
          if (streams.get(id) !== entry) return;
          stop(id);
          post({ t: "enc-ended", id });
        },
      },
      "processor-worker",
    );
  };

  const handle = (raw: unknown): boolean => {
    if (!raw || typeof raw !== "object") return false;
    const data = raw as Record<string, unknown>;
    const type = data.t;
    if (typeof type !== "string" || !type.startsWith("enc-")) return false;
    if (type === "enc-probe") {
      post({ t: "enc-probe", workerProcessor: framesTrackProcessor() !== null });
      return true;
    }
    const id = data.id;
    if (!isId(id)) {
      closeFrameIn(data);
      stopTrackIn(data);
      return true;
    }
    switch (type) {
      case "enc-start":
        start(id, data);
        break;
      case "enc-frame": {
        const entry = streams.get(id);
        const capture = data.capture;
        if (entry && Number.isFinite(capture) && data.frame) {
          entry.encoder.encode(data.frame as FramesClonableFrame, capture as number);
        } else closeFrameIn(data);
        break;
      }
      case "enc-track":
        attachTrack(id, data);
        break;
      case "enc-key":
        streams.get(id)?.encoder.requestKey(data.rung === 1 ? 1 : 0);
        break;
      case "enc-small":
        streams.get(id)?.encoder.setSmall(data.on === true);
        break;
      case "enc-step": {
        const encoder = streams.get(id)?.encoder;
        const n = isId(data.n) ? data.n : 0;
        const width = sizeOption(data.width);
        const height = sizeOption(data.height);
        if (!encoder || !isFramesCodecId(data.codec) || !width || !height) {
          post({ t: "enc-step", id, n, ok: false });
          break;
        }
        const bitrate =
          Number.isFinite(data.bitrate) && (data.bitrate as number) > 0
            ? (data.bitrate as number)
            : undefined;
        void encoder
          .setStep({ codec: data.codec, width, height, bitrate })
          .then((ok) => post({ t: "enc-step", id, n, ok }));
        break;
      }
      case "enc-stats":
        post({ t: "enc-stats", id, stats: streams.get(id)?.encoder.stats() ?? null });
        break;
      case "enc-stop":
        stop(id);
        break;
      default:
        closeFrameIn(data);
        stopTrackIn(data);
    }
    return true;
  };

  return {
    handle,
    close() {
      for (const id of [...streams.keys()]) stop(id);
    },
  };
}

import {
  framesTrackProcessor,
  readTrackFrames,
  type FramesCapture,
} from "@/lib/rtc/frames/frames-capture";
import {
  FramesEncoder,
  type FramesEncodedFrame,
  type FramesEncoderDeps,
  type FramesEncoderReady,
  type FramesEncoderStats,
} from "@/lib/rtc/frames/frames-encoder";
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
 */

export type FramesEncodeStartOptions = {
  codec?: FramesCodecId;
  rung?: FramesRung;
  maxWidth?: number;
  maxHeight?: number;
  bitrate?: number;
};

/** Page → worker. `id` names one sent stream on this page. */
export type FramesEncodeRequest =
  | ({ t: "enc-start"; id: number } & FramesEncodeStartOptions)
  | { t: "enc-frame"; id: number; frame: VideoFrame; capture: number }
  | { t: "enc-track"; id: number; track: MediaStreamTrack }
  | { t: "enc-key"; id: number }
  | { t: "enc-step"; id: number; n: number; codec: FramesCodecId; width: number; height: number }
  | { t: "enc-stats"; id: number }
  | { t: "enc-stop"; id: number }
  | { t: "enc-probe" };

/** Worker → page. */
export type FramesEncodeReply =
  | { t: "enc-ready"; id: number; ready: FramesEncoderReady }
  | { t: "enc-out"; id: number; frame: FramesEncodedFrame }
  | { t: "enc-stats"; id: number; stats: FramesEncoderStats | null }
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
  encoder: FramesEncoder;
  capture: FramesCapture | null;
  track: MediaStreamTrack | null;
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

  const stop = (id: number): void => {
    const entry = streams.get(id);
    if (!entry) return;
    streams.delete(id);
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
    const rung = data.rung === 1 || data.rung === 2 ? data.rung : 0;
    const bitrate =
      Number.isFinite(data.bitrate) && (data.bitrate as number) > 0
        ? (data.bitrate as number)
        : undefined;
    const encoder = new FramesEncoder({
      codec,
      rung,
      maxWidth: sizeOption(data.maxWidth),
      maxHeight: sizeOption(data.maxHeight),
      bitrate,
      deps,
      onFrame: (frame) => post({ t: "enc-out", id, frame }, [...frame.pieces]),
      onError: (error) => {
        stop(id);
        post({ t: "enc-error", id, message: error.message });
      },
    });
    streams.set(id, { encoder, capture: null, track: null });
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
          entry.encoder.encode(data.frame as VideoFrame, capture as number);
        } else closeFrameIn(data);
        break;
      }
      case "enc-track":
        attachTrack(id, data);
        break;
      case "enc-key":
        streams.get(id)?.encoder.requestKey();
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
        void encoder
          .setStep({ codec: data.codec, width, height })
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

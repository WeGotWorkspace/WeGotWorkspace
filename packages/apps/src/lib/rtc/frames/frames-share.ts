import {
  FRAMES_CODEC_TUNING,
  FRAMES_SHARE_TUNING,
  type FramesCodecTuning,
} from "@/lib/rtc/frames/frames-tuning";

/**
 * The encoded stream of a screen share (#2639, spec "Screen share"): its own
 * rung (2), size, frame rate, bitrate and content hint, and the codec choice
 * that goes with them.
 */

/** What the share's encoder runs; `FramesEncodeStartOptions` takes it as is. */
export type FramesShareRung = {
  rung: 2;
  /** Box the captured screen is fitted into; never scaled up. */
  maxWidth: number;
  maxHeight: number;
  framerate: number;
  bitrate: number;
  contentHint: string;
  /** The encoder sends the last frame again after this long without a new one. */
  repeatIdleMs: number;
};

export type FramesShareInput = {
  /** The capture's size as the track reports it; 0 or missing when unknown. */
  width?: number;
  height?: number;
  /** The admin ceiling for a share's height, null when there is none. */
  ceilingHeight: number | null;
  lowData: boolean;
};

/**
 * The share rung for this capture: the short edge goes down to 720 px or the
 * ceiling, whichever is lower, and never up. The box is that short edge by
 * the longest long edge allowed, the right way round, so the encoder's fit
 * (`fitFramesSize`) keeps the aspect and only the short edge decides.
 */
export function framesShareRung(input: FramesShareInput): FramesShareRung {
  const tuning = FRAMES_SHARE_TUNING;
  const ceiling =
    input.ceilingHeight !== null && input.ceilingHeight > 0
      ? input.ceilingHeight
      : tuning.targetShortEdge;
  const shortEdge = Math.min(tuning.targetShortEdge, ceiling);
  const portrait = (input.height ?? 0) > (input.width ?? 0);
  return {
    rung: 2,
    maxWidth: portrait ? shortEdge : tuning.maxLongEdge,
    maxHeight: portrait ? tuning.maxLongEdge : shortEdge,
    framerate: input.lowData ? tuning.lowDataFramerate : tuning.framerate,
    bitrate: input.lowData ? tuning.lowDataBitrate : tuning.bitrate,
    contentHint: tuning.contentHint,
    repeatIdleMs: tuning.repeatIdleMs,
  };
}

/** Two rungs ask for the same encoder setup: nothing to restart. */
export function sameFramesShareRung(a: FramesShareRung, b: FramesShareRung): boolean {
  return (
    a.maxWidth === b.maxWidth &&
    a.maxHeight === b.maxHeight &&
    a.framerate === b.framerate &&
    a.bitrate === b.bitrate
  );
}

/**
 * The codec choice of a share: the camera's codec order, engine lists and
 * joiner rules, but one size (the share box: a smaller screen would cost the
 * text its sharpness) and the share's frame interval for the encode-cost gate.
 * The ladder is VP9 → VP8 → the RTP path, where the share stays on today's
 * direct path. A still screen sends few frames, so the gate needs fewer
 * samples: half of what the window holds at the share's frame rate.
 */
export function framesShareCodecTuning(rung: FramesShareRung): FramesCodecTuning {
  const size = { width: rung.maxWidth, height: rung.maxHeight };
  const windowFrames = (rung.framerate * FRAMES_CODEC_TUNING.gateWindowMs) / 1000;
  return {
    ...FRAMES_CODEC_TUNING,
    mainSize: size,
    reducedSize: size,
    framerate: rung.framerate,
    probeBitrate: rung.bitrate,
    gateMinSamples: Math.max(4, Math.ceil(windowFrames / 2)),
    // A share's gate stays where it was (#2961 only moved the camera's).
    gateShareOfInterval: 0.4,
  };
}

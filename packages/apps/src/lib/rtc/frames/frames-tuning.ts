import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";

/**
 * Every value of the video frames path in one place (#2630, spec
 * `.agents/specs/2630-meet-video-frames/`). Chunk L retunes these on real
 * devices; nothing else in `src/lib/rtc/frames/` hard-codes a limit.
 */

/** Browser engines the codec pick tells apart. Only encode quality needs this. */
export type FramesEngine = "chromium" | "webkit" | "gecko" | "other";

/**
 * Codec choice and the encode-cost gate (#2637, spec "Codec choice"). Codec
 * ids are wire ids from `FRAMES_CODECS` in `frames-wire.ts`: 0 VP8, 1 VP9.
 */
export const FRAMES_CODEC_TUNING = {
  /**
   * Codec ids, best first. The pick takes the first one every check allows.
   * The last one is the fallback every receiver decodes. AV1 (id 2) would be
   * a new first entry plus its own engine list.
   */
  order: [1, 0] as readonly FramesCodecId[],
  /**
   * Engines whose encoder does well, per codec id; a codec without an entry
   * is fine on every engine. Firefox 161's VP9 levels off near 41.7 dB on
   * camera content, under VP8's 44.8 dB at 900 kbps (#2567), so Gecko sends VP8.
   */
  encodesWell: { 1: ["chromium", "webkit"] } as Readonly<
    Partial<Record<FramesCodecId, readonly FramesEngine[]>>
  >,
  /** Codec ids that must encode with `L1T3` to be picked. */
  needsLayers: [1] as readonly FramesCodecId[],
  /** Codec ids every client decodes; `frames-cap.dec` always lists them. */
  alwaysDecoded: [0] as readonly FramesCodecId[],

  /** Main rung and its first step down. */
  mainSize: { width: 960, height: 540 },
  reducedSize: { width: 640, height: 360 },
  framerate: 30,
  /** Bitrate the capability probes ask about, main rung. */
  probeBitrate: 1_200_000,

  /** Gate: step down when the p90 encode time per frame is above this share of the frame interval… */
  gateShareOfInterval: 0.4,
  /** …over a window this long, once a step has run this long. */
  gateWindowMs: 3000,
  gatePercentile: 0.9,
  /** Gate: fewer samples than this in the window decide nothing. */
  gateMinSamples: 30,
  /** Gate: at most one step up per this many ms. */
  stepUpIntervalMs: 60_000,
  /** A receiver without a codec keeps the sender off it until it has been gone this long. */
  joinerHoldMs: 30_000,

  /** Remembered cost per codec and size: `localStorage` key, and how long an entry counts. */
  costStorageKey: "wgw.rtc.frames.encodeCost.v1",
  costMemoryMs: 24 * 60 * 60 * 1000,
  /** Remembered cost: write the running p90 at most this often. */
  costSaveIntervalMs: 10_000,
} as const;

export const FRAMES_TUNING = {
  /** Wire: a piece is at most this many bytes, header included. Safari loses larger messages. */
  pieceMaxBytes: 16 * 1024,
  /** Wire: one frame travels as at most this many pieces. */
  maxPieces: 64,
  /** Wire: a declared frame length above this is dropped before anything is allocated. */
  maxFrameBytes: 1024 * 1024,

  /** Reassembler: incomplete frames kept per stream; the oldest goes first. */
  maxIncompletePerStream: 8,
  /** Reassembler: an incomplete frame is dropped after this long. */
  incompleteTtlMs: 1000,
  /**
   * Reassembler: bytes held in incomplete frames on one link, all streams
   * together; the oldest frame goes first. Bounds a peer that announces many
   * streams and starts a 1 MB frame on each.
   */
  maxIncompleteBytesPerLink: 4 * 1024 * 1024,
  /**
   * Streams one link may announce. A relay that is also a speaker sends two
   * camera streams; rungs and a share add a few more. Further announces are
   * dropped, so a peer cannot make a receiver per index (#2634).
   */
  maxStreamsPerLink: 8,

  /** `vctl`: a longer control message is dropped before `JSON.parse`. */
  controlMaxBytes: 256,
  /** `frames-cap` on the `meet` channel: same rule. */
  capMaxBytes: 128,

  /** Pacing: the budget is this much of what the link drained lately. */
  budgetMs: 120,
  budgetMinBytes: 4 * 1024,
  budgetMaxBytes: 24 * 1024,
  /** Pacing: a layer is dropped when the queue is above this share of the budget. */
  dropAbove: [3, 1, 0.5] as readonly [t0: number, t1: number, t2: number],
  /** Pacing: weight of a new drain-rate sample (EWMA). */
  rateSampleWeight: 0.2,
  /** Pacing: a rate sample needs at least this much time between two looks. */
  rateSampleMinMs: 20,
  /** Pacing: an idle link forgets a low rate by this factor per sample. */
  rateIdleGrowth: 1.05,

  /** Keyframe asks from one link: at most one per this many ms. */
  keyAskIntervalMs: 500,
  /** Keyframe asks wait until the queue is below this share of the budget. */
  keyAskQueueShare: 0.25,
  /** A link remembers this many recently sent seqs, to tell whether a delta's ref went out. */
  sentSeqMemory: 16,

  /** Encode, main rung: the frame fits inside this size; never scaled up. */
  mainWidth: 960,
  mainHeight: 540,
  /** Encode, main rung: target bitrate. */
  mainBitrate: 1_200_000,
  framerate: 30,
  /** Encode: temporal layers where `isConfigSupported` accepts them. */
  scalabilityMode: "L1T3",
  /** Encode: the encoder is configured once this many viewers show the sender (one before K). */
  warmAtViewers: 4,
  /** Encode: keyframe requests within this window make one keyframe. */
  keyCoalesceMs: 300,
  /** Encode: a camera frame is dropped at the source while the encoder holds more than this. */
  maxEncodeQueue: 2,
  /** Encode: the window of the encode-time p50 and p90. */
  encodeStatsWindowMs: 3000,

  /** Receiver: a missing seq is waited for this long before it counts as lost. */
  gapWaitMs: 40,
  /** Receiver: complete frames held for ordering per stream; the oldest goes first. */
  receiverMaxPending: 32,
  /** Receiver: bytes of complete frames held for ordering per stream; the oldest goes first. */
  receiverMaxPendingBytes: 4 * 1024 * 1024,
  /** Receiver: decoded seqs remembered per stream, to tell whether a delta's ref was decoded. */
  decodedSeqMemory: 64,
  /** Decoder: more chunks than this waiting in `VideoDecoder` resets it and asks for a keyframe. */
  maxDecodeQueue: 16,

  /**
   * Recovery, one hop (#2635): a keyframe wish from downstream stays open this
   * long without a fresh ask. While open and no keyframe passed, the hop asks
   * upstream again, at most once per `keyAskIntervalMs`.
   */
  keyWantTtlMs: 2000,
  /** Recovery: a camera stream with no decoded frame for this long falls back to direct video. */
  stallCameraMs: 1000,
  /** Recovery: same for a share, which sends few frames while the screen is still. */
  stallShareMs: 3000,
  /**
   * Recovery: each stall watch scales its timeout by a random factor in this
   * range (0.9–1.2 s for a camera), so the children of a relay that drops do
   * not all fall back to the sender at the same moment.
   */
  stallJitter: [0.9, 1.2] as readonly [min: number, max: number],
  /** Slow link: decoded frames are counted over this window… */
  slowWindowMs: 1000,
  /**
   * …and the link is slow while that count is below this share of the frame
   * rate. A quarter (T0 only) gives 7–8 frames per 1 s window, so the line
   * sits a little under it.
   */
  slowBelowShare: 0.2,
  /** Slow link: this long below the line moves the child to the small rung or to direct video. */
  slowAfterMs: 3000,
} as const;

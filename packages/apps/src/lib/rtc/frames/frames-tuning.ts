/**
 * Every value of the video frames path in one place (#2630, spec
 * `.agents/specs/2630-meet-video-frames/`). Chunk L retunes these on real
 * devices; nothing else in `src/lib/rtc/frames/` hard-codes a limit.
 */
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
} as const;

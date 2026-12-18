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

  /**
   * Gate: step down when the p90 encode time per frame is above this share of
   * the camera's frame interval (`framesCostLimitMs`)… 60% leaves headroom and
   * fits what real phones encode (#2961): the iPhone 13 codes 960x540 at a p90
   * of 16–18 ms (limit 20 ms at 30 fps), and the Galaxy A06's camera runs at
   * 20 fps (limit 30 ms). A screen share keeps 40% (`framesShareCodecTuning`).
   */
  gateShareOfInterval: 0.6,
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

/**
 * The camera's codec tuning on this device (#2961). A phone on Chromium sends
 * VP8 only: Android phones like the Galaxy A06 have no hardware VP9 or VP8,
 * and software VP8 costs less at every size (p90 11.8 ms at 640x360, where
 * VP9 fits only at 320x180). The ladder is then VP8 at 960x540, then VP8 at
 * 640x360. VP8 is the fallback of the VP9 + VP8 choice, which every receiver
 * decodes. Other phones (the iPhone's VP9 fits the gate) and desktops keep VP9 first.
 */
export function framesCameraTuning(engine: FramesEngine, weakDevice: boolean): FramesCodecTuning {
  if (!weakDevice || engine !== "chromium") return FRAMES_CODEC_TUNING;
  return { ...FRAMES_CODEC_TUNING, order: [0] };
}

/**
 * The shape of `FRAMES_CODEC_TUNING` with plain numbers, so a stream with
 * other sizes or another frame rate (a screen share, #2639) can bring its own.
 */
export type FramesCodecTuning = {
  readonly [K in keyof typeof FRAMES_CODEC_TUNING]: (typeof FRAMES_CODEC_TUNING)[K] extends number
    ? number
    : (typeof FRAMES_CODEC_TUNING)[K] extends { readonly width: number; readonly height: number }
      ? { readonly width: number; readonly height: number }
      : (typeof FRAMES_CODEC_TUNING)[K];
};

/**
 * Screen share on the frames path (#2639, spec "Screen share"). It follows
 * today's share target on the RTP path (`meet-video-sender.ts`): the short
 * edge scaled down to 720 px or the admin ceiling, never up; 8 fps, 4 in
 * low-data mode; the detail hint. `L1T3` thins the frame rate on a slow link,
 * never the sharpness.
 */
export const FRAMES_SHARE_TUNING = {
  /** The short edge is scaled down to this (or the admin ceiling, when lower); never up. */
  targetShortEdge: 720,
  /** The long edge never goes above this, whatever the screen's aspect. */
  maxLongEdge: 3840,
  framerate: 8,
  lowDataFramerate: 4,
  /**
   * Target bitrate. A still screen sends few frames, so most frames are
   * small deltas; a scroll or a slide change gets the room to stay sharp.
   */
  bitrate: 1_200_000,
  /** Low-data mode: today's share there is 180 px (the low-data ceiling) at 4 fps. */
  lowDataBitrate: 150_000,
  /** `VideoEncoderConfig.contentHint` where the browser knows it: text and lines first. */
  contentHint: "detail",
  /**
   * A still screen gives no new frames (the capture only sends changes), so
   * the encoder sends the last one again after this long without one. Relayed
   * viewers then see a frame well within their 3 s share stall rule.
   */
  repeatIdleMs: 1000,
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
  /**
   * Relay rungs (#2936): what the camera's main stream drops to when the
   * sender's uplink budget cannot pay a relay at the main rung, best first.
   * The first is the main rung. The relay tree prices a relay at the best one
   * that fits, and the encoder runs that size and bitrate.
   */
  relayRungs: [
    { width: 960, height: 540, bitrate: 1_200_000 },
    { width: 640, height: 360, bitrate: 500_000 },
    { width: 320, height: 180, bitrate: 150_000 },
  ] as readonly { width: number; height: number; bitrate: number }[],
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
  /**
   * Sluggish link (#2727): slow but not frozen. Over this window a child shows
   * fewer frames than this share of the frame rate (about 20 of 30)… The window
   * is long, so a link that hovers around 17–19 fps does not cross the line
   * now and then and start the wait over.
   */
  sluggishWindowMs: 4000,
  sluggishBelowShare: 0.65,
  /**
   * …and fewer than this share of the frames the sender made in that time (its
   * seq numbers), so a camera that itself runs at 15 fps is not a slow link.
   */
  sluggishSentShare: 0.75,
  /** Sluggish link: this long under both lines moves the child, as a slow link does. */
  sluggishAfterMs: 2000,

  /**
   * Small rung (#2638, spec "Small rung"): a second stream of the camera for
   * small tiles and slow links, in the room codec with the main rung's
   * layers. The frame fits inside this size; never scaled up.
   */
  smallWidth: 320,
  smallHeight: 180,
  /** Small rung: target bitrate. */
  smallBitrate: 150_000,
  /** Small rung: a receiver wants it while its view hint for the sender is this tall or less. */
  smallViewMaxPx: 180,
  /**
   * Small rung: the sender keeps encoding it this long after the last
   * receiver stopped wanting it, so a tile resizing back and forth does not
   * restart the encoder each time.
   */
  smallLingerMs: 5000,
  /** The shown rung sent nothing this long: a keyframe of another rung may take over the tile. */
  rungIdleMs: 500,
  /**
   * Small rung: a receiver moved to it by a slow link tries the main rung
   * again after this long; each slow spell within the hold right after a try
   * doubles it, up to the max.
   */
  rungSlowHoldMs: 30_000,
  rungSlowHoldMaxMs: 240_000,
} as const;

/** Browsers that get their own audio delay correction (#2636). */
export type FramesSyncBrowser = "safari" | "chrome" | "chrome-android" | "firefox" | "other";

/**
 * Lip sync (#2636, spec "Lip sync"). A decoded frame is shown at its capture
 * time on this clock plus a target that covers both the video delay and the
 * audio delay of the sender's WebRTC audio track.
 */
export const FRAMES_SYNC_TUNING = {
  /** Clock: ping the sender this often over the direct link. */
  clockPingIntervalMs: 2000,
  /** Clock: samples older than this are forgotten. */
  clockWindowMs: 30_000,
  /** Clock: the median offset of this many lowest round trips is the estimate. */
  clockBestSamples: 5,
  /** Clock: a slower round trip is not a sample. */
  clockMaxRttMs: 2000,
  /** Clock: pings waiting for a pong; an older one is forgotten. */
  clockMaxOutstanding: 8,

  /** Target: the video delay is this percentile… */
  videoPercentile: 0.9,
  /** …over this window. */
  videoWindowMs: 3000,
  /** Target: added to the video percentile, for decode and render jitter. */
  videoMarginMs: 0,
  /** Target: moves by at most this many ms per second, so the picture never jumps. */
  slewMsPerS: 10,
  /**
   * Target: for this long after the first frame it follows the wanted value at
   * once. The call just started, so the first audio delay need not take
   * seconds to slew in.
   */
  settleMs: 2000,
  /** A frame is never held longer than this after it was decoded. */
  maxHoldMs: 300,
  /** Decoded frames held per stream; the oldest is closed first. */
  maxHeldFrames: 30,
  /** The codec worker reports target, delays and lip sync this often. */
  reportIntervalMs: 500,
  /** Lip sync offset in the report: median of shown frames over this window. */
  lipSyncWindowMs: 3000,

  /** Audio: one Opus packet is captured before it is sent. */
  audioPacketMs: 20,
  /**
   * Audio delay the browser's stats leave out, per browser, added to the
   * stats estimate always (`outputLatency` comes on top where it is above 0).
   * Safari (Mac and iPhone) starts at 60 ms: in the spike (#2567) its stats
   * said 55 ms while the audio played 119 ms after capture, and in this
   * slice's harness its stats said 50 ms while Web Audio heard it after
   * 104 ms, upstream of the sound card (Safari 26 reports an `outputLatency`
   * of 16 ms, so a rule "outputLatency, else the browser value" would drop
   * this). Chrome and Firefox come from the #2640 lip sync harness (heard at
   * the Web Audio tap minus the stats estimate, AC power): Chrome 158 24.7,
   * 15.5, 18.8 and headless Chromium about 19 (6 runs) give 19; Firefox 161
   * 14.5, 11.5, 14.0 give 13. Chrome on Android and other browsers are not
   * measured yet and stay 0.
   */
  audioCorrectionMs: {
    safari: 60,
    chrome: 19,
    "chrome-android": 0,
    firefox: 13,
    other: 0,
  } as Readonly<Record<FramesSyncBrowser, number>>,
  /** Audio hold: raise `jitterBufferTarget` only when video is this much slower. */
  audioHoldMinMs: 15,
  /** Audio hold: never ask the audio jitter buffer for more than this. */
  audioHoldMaxMs: 400,
} as const;

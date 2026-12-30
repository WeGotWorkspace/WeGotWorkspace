import { sharedPeerStats } from "@/lib/rtc/stats";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";

/**
 * Encode governor (#3023): a sender that cannot encode what its viewers ask
 * for keeps a steady frame rate by sending less. On the plain mesh every
 * viewer gets its own encode, so a weak phone that many people pin encodes
 * one large video per viewer and falls to 2–3 fps on all of them. The
 * bandwidth budget does not see this: the uplink is fine, the CPU is not.
 *
 * Every second the governor compares, per link, the frames the camera's
 * encoder produced with what that link asked for (its `maxFramerate`, or the
 * camera's own rate when that is lower). A link is starved when the encoder
 * names `cpu` as its limit, or when it encodes well under its target for a
 * reason other than bandwidth. When enough links are starved for a few
 * seconds, one cap (a height and a frame rate) for every camera link steps
 * down a level; after a quiet spell it steps up again, waiting longer each
 * time a step up brought the pressure back.
 *
 * The cap only ever lowers a link: hints, admin limits and the bandwidth
 * budget still apply on top, and a link without a view hint is not capped.
 */

/** A height (rung, in device pixels of the short edge) and frame rate every camera link stays within. */
export type EncodeCap = { height: number; fps: number };

/**
 * Levels, mildest first. Frame rate goes before size at the top (24 → 15),
 * then size, so the picture stays fluid: steady frames beat a sharp still.
 */
export const ENCODE_CAP_LEVELS: readonly EncodeCap[] = [
  { height: 540, fps: 15 },
  { height: 360, fps: 15 },
  { height: 270, fps: 12 },
  { height: 180, fps: 12 },
  { height: 180, fps: 8 },
];

export const ENCODE_GOVERNOR_TUNING = {
  /** A link is starved below this share of its target frame rate. */
  starveShare: 0.6,
  /** Targets below this many fps are not judged (prefetch, a dark camera). */
  minTargetFps: 5,
  /** Pressure: at least this share of the judged links (and at least one) is starved. */
  pressureShare: 0.34,
  /**
   * A sample whose stats read took longer than this counts as pressure: a page
   * so busy that `getStats` stalls is not keeping up either (seen on the A06).
   */
  slowReadMs: 2500,
  /**
   * The same for the time between two samples (they are taken every second):
   * a page too busy to run the sampler on time is not keeping up either.
   */
  slowGapMs: 4000,
  /** Pressure on this many samples in a row steps down one level. */
  downAfterSamples: 2,
  /** After a step, the encoders settle this long before the next judgement. */
  settleMs: 4000,
  /** Without pressure this long, step up one level. Doubles after a failed step up. */
  upAfterMs: 30_000,
  upAfterMaxMs: 240_000,
  /** Pressure within this long after a step up counts as a failed step up. */
  probeMs: 20_000,
} as const;

/** One link's camera encoder, as `getStats` reports it. */
export type EncodeSample = {
  /** `framesEncoded` of the camera's outbound RTP. */
  frames: number;
  /** The report's timestamp, in ms. */
  at: number;
  /** `qualityLimitationReason`, or null. */
  reason: string | null;
  /** The camera's own frame rate (`media-source.framesPerSecond`), or null. */
  sourceFps: number | null;
};

/** A link whose camera encoding is active, with the frame rate it was asked for. */
export type EncodeLink = { id: string; sample: EncodeSample | null; targetFps: number | null };

export type EncodeGovernorState = {
  /** -1 for no cap, else an index into `ENCODE_CAP_LEVELS`. */
  level: number;
  /** Links judged and starved on the last sample. */
  judged: number;
  starved: number;
};

export class MeetEncodeGovernor {
  private level = -1;
  private previous = new Map<string, EncodeSample>();
  private pressureRun = 0;
  private settleUntil = 0;
  private calmSince: number | null = null;
  private upAfterMs: number = ENCODE_GOVERNOR_TUNING.upAfterMs;
  private probeUntil = 0;
  private last = { judged: 0, starved: 0 };
  private lastAt: number | null = null;

  cap(): EncodeCap | null {
    return this.level < 0 ? null : (ENCODE_CAP_LEVELS[this.level] ?? null);
  }

  state(): EncodeGovernorState {
    return { level: this.level, ...this.last };
  }

  reset(): void {
    this.level = -1;
    this.previous = new Map();
    this.pressureRun = 0;
    this.settleUntil = 0;
    this.calmSince = null;
    this.upAfterMs = ENCODE_GOVERNOR_TUNING.upAfterMs;
    this.probeUntil = 0;
    this.last = { judged: 0, starved: 0 };
    this.lastAt = null;
  }

  /**
   * One sample of every active camera link; `readMs` is how long reading it
   * took. Returns true when the cap changed.
   */
  observe(now: number, links: readonly EncodeLink[], readMs = 0): boolean {
    const { judged, starved } = this.judge(links);
    this.last = { judged, starved };
    const gapMs = this.lastAt === null ? 0 : now - this.lastAt;
    this.lastAt = now;
    if (now < this.settleUntil) return false;
    const slowRead =
      links.length > 0 &&
      (readMs > ENCODE_GOVERNOR_TUNING.slowReadMs || gapMs > ENCODE_GOVERNOR_TUNING.slowGapMs);
    const pressure =
      slowRead ||
      (judged > 0 &&
        starved >= Math.max(1, Math.ceil(judged * ENCODE_GOVERNOR_TUNING.pressureShare)));
    if (pressure) {
      this.calmSince = null;
      this.pressureRun += 1;
      const failedProbe = now < this.probeUntil;
      if (failedProbe) {
        this.upAfterMs = Math.min(this.upAfterMs * 2, ENCODE_GOVERNOR_TUNING.upAfterMaxMs);
      }
      if (failedProbe || this.pressureRun >= ENCODE_GOVERNOR_TUNING.downAfterSamples) {
        return this.step(now, Math.min(this.level + 1, ENCODE_CAP_LEVELS.length - 1));
      }
      return false;
    }
    this.pressureRun = 0;
    if (this.level < 0) return false;
    if (this.calmSince === null) this.calmSince = now;
    if (now - this.calmSince < this.upAfterMs) return false;
    const changed = this.step(now, this.level - 1);
    this.probeUntil = now + ENCODE_GOVERNOR_TUNING.probeMs;
    return changed;
  }

  private step(now: number, level: number): boolean {
    this.pressureRun = 0;
    this.calmSince = null;
    this.probeUntil = 0;
    this.settleUntil = now + ENCODE_GOVERNOR_TUNING.settleMs;
    if (level === this.level) return false;
    this.level = level;
    return true;
  }

  private judge(links: readonly EncodeLink[]): { judged: number; starved: number } {
    const next = new Map<string, EncodeSample>();
    let judged = 0;
    let starved = 0;
    for (const link of links) {
      const sample = link.sample;
      if (!sample) continue;
      next.set(link.id, sample);
      const before = this.previous.get(link.id);
      if (!before) continue;
      const seconds = (sample.at - before.at) / 1000;
      if (seconds < 0.5 || sample.frames < before.frames) continue;
      // Without a `maxFramerate` (a WebKit fallback) the camera's own rate is the target.
      const target = Math.min(link.targetFps ?? Infinity, sample.sourceFps ?? Infinity);
      if (!Number.isFinite(target)) continue;
      if (target < ENCODE_GOVERNOR_TUNING.minTargetFps) continue;
      judged += 1;
      const fps = (sample.frames - before.frames) / seconds;
      if (
        sample.reason === "cpu" ||
        (sample.reason !== "bandwidth" && fps < ENCODE_GOVERNOR_TUNING.starveShare * target)
      ) {
        starved += 1;
      }
    }
    this.previous = next;
    return { judged, starved };
  }
}

type Stat = RTCStats & Record<string, unknown>;

/**
 * The camera encoder's sample on `pc`: the outbound video RTP fed by the
 * camera track (by `mediaSourceId`), or the only outbound video when the
 * browser does not link them. Null without one.
 */
export async function readCameraEncodeSample(
  pc: RTCPeerConnection,
  cameraTrackId: string,
): Promise<EncodeSample | null> {
  const report = await sharedPeerStats(pc);
  let sourceId: string | null = null;
  let sourceFps: number | null = null;
  const outbound: Stat[] = [];
  report.forEach((entry) => {
    const stat = entry as Stat;
    if (stat.type === "media-source" && stat.kind === "video") {
      if (stat.trackIdentifier === cameraTrackId) {
        sourceId = stat.id;
        sourceFps = typeof stat.framesPerSecond === "number" ? stat.framesPerSecond : null;
      }
    } else if (stat.type === "outbound-rtp" && stat.kind === "video") {
      outbound.push(stat);
    }
  });
  const rtp =
    outbound.find((stat) => sourceId !== null && stat.mediaSourceId === sourceId) ??
    (outbound.length === 1 && outbound[0]?.mediaSourceId === undefined ? outbound[0] : undefined);
  if (!rtp || typeof rtp.framesEncoded !== "number") return null;
  return {
    frames: rtp.framesEncoded,
    at: rtp.timestamp,
    reason: typeof rtp.qualityLimitationReason === "string" ? rtp.qualityLimitationReason : null,
    sourceFps,
  };
}

/** The camera sender's first encoding on `pc`: active, and the frame rate it asks for. */
export function cameraEncodingTarget(
  pc: RTCPeerConnection,
  cameraTrackId: string,
): { active: boolean; targetFps: number | null } | null {
  const sender = pc.getSenders().find((candidate) => candidate.track?.id === cameraTrackId);
  if (!sender) return null;
  const encoding = sender.getParameters().encodings?.[0];
  return {
    active: encoding?.active !== false,
    targetFps: typeof encoding?.maxFramerate === "number" ? encoding.maxFramerate : null,
  };
}

/** The live camera track's id in `stream` (not the share), or null. */
export function liveCameraTrackId(
  stream: MediaStream | null | undefined,
  screenTrackId: string | null,
): string | null {
  const track = stream
    ?.getVideoTracks()
    .find((candidate) => candidate.id !== screenTrackId && candidate.readyState === "live");
  return track?.id ?? null;
}

/** Every link whose camera encoding is active, with its encoder sample (`MeetMeshSendBudget`). */
export async function meetCameraEncodeLinks(
  links: ReadonlyArray<{ remoteId: string; pc: RTCPeerConnection }>,
  stream: MediaStream | null | undefined,
  screenTrackId: string | null,
): Promise<EncodeLink[]> {
  const cameraTrackId = liveCameraTrackId(stream, screenTrackId);
  if (!cameraTrackId) return [];
  const out = await Promise.all(
    links.map(async ({ remoteId, pc }): Promise<EncodeLink | null> => {
      if (pc.connectionState !== "connected") return null;
      const target = cameraEncodingTarget(pc, cameraTrackId);
      if (!target?.active) return null;
      const sample = await readCameraEncodeSample(pc, cameraTrackId).catch(() => null);
      return { id: remoteId, sample, targetFps: target.targetFps };
    }),
  );
  return out.filter((link): link is EncodeLink => link !== null);
}

/**
 * The view a hinted camera link is encoded for under the governor's cap: the
 * cap rides on the view's own `maxH` and `maxFps`, so the hint ladder picks
 * the rung at or below the cap and the lower frame rate. A featured view
 * ignores `maxFps`, so it is sent as a plain tile of the same size: still
 * the largest rung its size asks for, never above the cap. The caller keeps
 * the original view for the featured link's ceiling. Only ever lowers.
 */
export function capViewForEncode(
  view: MeetDcView | null | undefined,
  cap: EncodeCap | null | undefined,
): MeetDcView | null | undefined {
  if (!cap || !view?.on) return view;
  const capped = {
    ...view,
    maxH: Math.min(view.maxH ?? cap.height, cap.height),
    maxFps: Math.min(view.maxFps ?? cap.fps, cap.fps),
  };
  // A featured tile this small does not exist; dropping `feat` would make it a prefetch.
  return view.h < VIEW_HINT_TUNING.prefetchBelowCssPx ? capped : { ...capped, feat: false };
}

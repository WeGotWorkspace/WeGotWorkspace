import type {
  FramesDecodeClient,
  FramesDecodeSlotHandlers,
} from "@/lib/rtc/frames/frames-decode-client";
import type { FramesDecoderFailure } from "@/lib/rtc/frames/frames-decoder";
import type {
  FramesKeyAskWhy,
  FramesReceivedFrame,
  FramesReceiver,
  FramesReceiverStats,
  FramesStreamInfo,
} from "@/lib/rtc/frames/frames-receiver";
import {
  createCanvasRenderer,
  createMainGeneratorRenderer,
  type FramesRenderer,
  type FramesRenderPath,
} from "@/lib/rtc/frames/frames-render";
import { FramesVideoInCore } from "@/lib/rtc/frames/frames-video-in-core";
import { rtcDecodeHealth } from "@/lib/rtc/decode-health";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * One incoming video stream from reassembled frame to `MediaStreamTrack`
 * (#2633): receiver → codec worker → renderer. The relay carrier (#2634)
 * creates one per announced stream, feeds it, and swaps `track` into the
 * sender's tile with `swapInFramesTrack` once frames decode.
 *
 * Rungs (#2638): one sender's camera may come as two streams, the main and
 * the small rung, each with its own index and its own `FramesReceiver`. One
 * decoder and one track serve them; `FramesRungGate` hands the decoder the
 * shown rung until a keyframe of the wanted one (`want`) arrives.
 *
 * Lip sync (#2636): the owner keeps a `FramesClock` per sender and a
 * `FramesAudioSync` per sender's audio receiver, and passes both results in
 * with `setSync`. The codec worker holds each decoded frame until its time;
 * `syncReport` is its latest state, for the call's debug stats.
 */

export type FramesVideoInOptions = {
  client: FramesDecodeClient;
  path: FramesRenderPath;
  /** The first stream's index on its link. */
  idx: number;
  /** The first stream's rung; main by default. */
  rung?: FramesRung;
  /** Send one text message on the link's `vctl` channel. */
  sendControl: (text: string) => void;
  now: () => number;
  onKeyAsk?: (why: FramesKeyAskWhy) => void;
  /**
   * Frames cannot be shown here: no `VideoTrackGenerator` in the worker after
   * all (`render`), or the worker failed (`worker`). The caller stays on
   * direct video for this sender.
   */
  onFailed?: (why: "render" | "worker") => void;
  /** Page renderers; a test passes fakes. */
  createRenderer?: (path: "generator-main" | "canvas") => FramesRenderer;
  /**
   * The codec worker reads this stream's link itself (#2807): its frame path
   * for decode slot `slot`. Absent: the page runs the frame path.
   */
  workerPath?: (slot: number, first: { idx: number; rung: FramesRung }) => FramesVideoInPath;
};

function defaultRenderer(path: "generator-main" | "canvas"): FramesRenderer {
  return path === "generator-main" ? createMainGeneratorRenderer() : createCanvasRenderer();
}

/**
 * The frame path of a `FramesVideoIn`: a `FramesVideoInCore` on the page, or
 * a stand-in for the one the codec worker runs next to the decoder (#2807).
 */
export type FramesVideoInPath = Pick<
  FramesVideoInCore,
  | "idxOf"
  | "rungStats"
  | "rungs"
  | "handed"
  | "spanned"
  | "shownRung"
  | "announce"
  | "push"
  | "want"
  | "dropRung"
  | "decoderError"
  | "tick"
  | "close"
> & {
  /** The page's own receiver of the shown rung, for stats; absent when the worker runs it. */
  readonly receiver?: FramesReceiver;
};

/** How long a closed stream waits for the worker's `closed` before it stops the generator anyway. */
export const FRAMES_VIDEO_IN_CLOSE_WAIT_MS = 1000;

export class FramesVideoIn {
  /** Resolves once the track exists: at once on the page paths, after the worker answers on Safari. */
  readonly track: Promise<MediaStreamTrack>;
  /** The page renderer; null on the worker generator path. */
  readonly renderer: FramesRenderer | null;
  private readonly options: FramesVideoInOptions;
  private readonly slot: number;
  private workerTrack: MediaStreamTrack | null = null;
  /** The codec worker writes into the page generator (Chrome): the page renderer's stats stay at 0. */
  readonly workerWrites: boolean;
  private closed = false;
  private readonly path: FramesVideoInPath;
  private standIn: FramesVideoInCore | null = null;
  private lastSync: FramesSyncReport | null = null;

  constructor(options: FramesVideoInOptions) {
    this.options = options;
    const { client, path } = options;
    this.renderer = path === "generator-worker" ? null : this.createRenderer(path);
    let resolveTrack: (track: MediaStreamTrack) => void = () => {};
    this.track = new Promise<MediaStreamTrack>((resolve) => {
      resolveTrack = resolve;
    });
    if (this.renderer) resolveTrack(this.renderer.track);
    const renderer = this.renderer;
    const common = {
      onError: (why: FramesDecoderFailure | "render" | "worker") => this.failed(why),
      onSyncReport: (report: FramesSyncReport) => {
        this.lastSync = report;
        // The Meet tile budget (#2815) reads how this device keeps up.
        rtcDecodeHealth.note(this, {
          decoded: report.shown + report.skipped,
          dropped: report.skipped,
          queue: report.queue,
        });
      },
    };
    // Chrome: the worker writes into the generator itself (#2640), so decoded
    // frames do not cross the main thread. Else the page writes what it gets.
    const writable = renderer?.takeWritable?.() ?? null;
    const direct = writable ? client.openWritable(writable, common) : null;
    if (writable && direct === null) renderer?.returnWritable?.();
    this.workerWrites = direct !== null;
    this.slot = direct ?? this.openSlot(renderer, resolveTrack, common);
    const first = { idx: options.idx, rung: options.rung ?? 0 };
    this.path =
      options.workerPath?.(this.slot, first) ??
      new FramesVideoInCore({
        ...first,
        sendControl: options.sendControl,
        now: options.now,
        onKeyAsk: options.onKeyAsk,
        decode: (frame) => this.options.client.decode(this.slot, frame),
      });
  }

  private openSlot(
    renderer: FramesRenderer | null,
    resolveTrack: (track: MediaStreamTrack) => void,
    common: Pick<FramesDecodeSlotHandlers, "onError" | "onSyncReport">,
  ): number {
    return this.options.client.open(renderer ? "page" : "generator", {
      ...common,
      onFrame: renderer ? (frame) => renderer.write(frame) : undefined,
      onTrack: renderer
        ? undefined
        : (track) => {
            if (this.closed) {
              track.stop();
              return;
            }
            this.workerTrack = track;
            resolveTrack(track);
          },
    });
  }

  /** The receiver of the rung the decoder gets now (else of the first stream), for stats. */
  get receiver(): FramesReceiver {
    return this.path.receiver ?? (this.standIn ??= this.closedCore()).receiver;
  }

  /** The index of `rung`'s stream on the link, or null while it has none. */
  idxOf(rung: FramesRung): number | null {
    return this.path.idxOf(rung);
  }

  /** Each rung's receiver counters, for the debug stats (#2761). */
  get rungStats(): Record<string, FramesReceiverStats> {
    return this.path.rungStats;
  }

  /** The rungs that have a stream here. */
  rungs(): FramesRung[] {
    return this.path.rungs();
  }

  /**
   * A stream of this sender was announced: rung main by default. Another
   * index for a rung starts that rung's receiver over.
   */
  announce(info: FramesStreamInfo, rung: FramesRung = 0, idx?: number): void {
    if (this.closed) return;
    this.path.announce(info, rung, idx);
  }

  push(frame: FramesReceivedFrame, rung: FramesRung = 0): void {
    this.path.push(frame, rung);
  }

  /** The rung the tile should show; the shown one stays until its keyframe decodes. */
  want(rung: FramesRung): void {
    this.path.want(rung);
  }

  /** The rung the decoder gets now; null before the first keyframe. */
  get shownRung(): FramesRung | null {
    return this.path.shownRung;
  }

  /** `rung`'s stream ended on the link. */
  dropRung(rung: FramesRung): void {
    this.path.dropRung(rung);
  }

  /**
   * Frames shown so far: written to the page renderer, or handed to the
   * decoder otherwise. The relay child's stall check watches it.
   */
  get progress(): number {
    return this.renderer && !this.workerWrites ? this.renderer.stats.written : this.path.handed;
  }

  /**
   * How many of the sender's frames the frames handed so far stand for: each
   * adds its seq step from the one before on the same rung. A relay that thins
   * the frame rate for this link leaves gaps, so this grows faster than
   * `progress`; a camera that is slow by itself does not (#2727).
   */
  get sent(): number {
    return this.path.spanned;
  }

  /**
   * Lip sync inputs: the sender's clock minus this page's (`FramesClock.offset`)
   * and the delay of the sender's audio (`FramesAudioSync.delay`), ms. Null
   * while unknown; without an offset frames show as soon as they decode.
   */
  setSync(offset: number | null, audio: number | null): void {
    if (this.closed) return;
    this.options.client.sync(this.slot, offset, audio);
  }

  /** The codec worker's latest lip sync state for this stream; null before the first frame. */
  get syncReport(): FramesSyncReport | null {
    return this.lastSync;
  }

  tick(): void {
    this.path.tick();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    rtcDecodeHealth.forget(this);
    this.path.close();
    const renderer = this.renderer;
    const wait = this.workerWrites && renderer;
    // The worker writes into this generator (#2805): stop it only once the
    // worker closed its writable. Frames still on their way to a stopped
    // generator are never closed; on a phone they hold the camera's buffers
    // until garbage collection, and the camera stalls (#2822).
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      renderer?.close();
      this.workerTrack?.stop();
    };
    const fallback = wait
      ? setTimeout(() => {
          forget();
          finish();
        }, FRAMES_VIDEO_IN_CLOSE_WAIT_MS)
      : undefined;
    const forget = this.options.client.close(this.slot, wait ? finish : undefined);
    if (!wait) finish();
  }

  private createRenderer(path: "generator-main" | "canvas"): FramesRenderer {
    return (this.options.createRenderer ?? defaultRenderer)(path);
  }

  private failed(why: FramesDecoderFailure | "render" | "worker"): void {
    if (this.closed) return;
    if (why === "render" || why === "worker") {
      this.options.onFailed?.(why);
      return;
    }
    // The decoder starts over: every rung waits for a keyframe again.
    this.path.decoderError();
  }

  /** A stand-in for stats after every stream ended. */
  private closedCore(): FramesVideoInCore {
    const core = new FramesVideoInCore({
      idx: -1,
      sendControl: () => {},
      now: this.options.now,
      decode: () => {},
    });
    core.dropRung(0);
    core.close();
    return core;
  }
}

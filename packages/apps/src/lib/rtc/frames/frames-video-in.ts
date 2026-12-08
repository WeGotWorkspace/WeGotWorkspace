import type { FramesDecodeClient } from "@/lib/rtc/frames/frames-decode-client";
import type { FramesDecoderFailure } from "@/lib/rtc/frames/frames-decoder";
import {
  FramesReceiver,
  type FramesKeyAskWhy,
  type FramesReceivedFrame,
  type FramesStreamInfo,
} from "@/lib/rtc/frames/frames-receiver";
import {
  createCanvasRenderer,
  createMainGeneratorRenderer,
  type FramesRenderer,
  type FramesRenderPath,
} from "@/lib/rtc/frames/frames-render";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";

/**
 * One incoming video stream from reassembled frame to `MediaStreamTrack`
 * (#2633): receiver → codec worker → renderer. The relay carrier (#2634)
 * creates one per announced stream, feeds it, and swaps `track` into the
 * sender's tile with `swapInFramesTrack` once frames decode.
 *
 * Lip sync (#2636): the owner keeps a `FramesClock` per sender and a
 * `FramesAudioSync` per sender's audio receiver, and passes both results in
 * with `setSync`. The codec worker holds each decoded frame until its time;
 * `syncReport` is its latest state, for the call's debug stats.
 */

export type FramesVideoInOptions = {
  client: FramesDecodeClient;
  path: FramesRenderPath;
  /** This stream's index on its link. */
  idx: number;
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
};

function defaultRenderer(path: "generator-main" | "canvas"): FramesRenderer {
  return path === "generator-main" ? createMainGeneratorRenderer() : createCanvasRenderer();
}

export class FramesVideoIn {
  readonly receiver: FramesReceiver;
  /** Resolves once the track exists: at once on the page paths, after the worker answers on Safari. */
  readonly track: Promise<MediaStreamTrack>;
  /** The page renderer; null on the worker generator path. */
  readonly renderer: FramesRenderer | null;
  private readonly options: FramesVideoInOptions;
  private readonly slot: number;
  private workerTrack: MediaStreamTrack | null = null;
  private closed = false;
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
    this.slot = client.open(renderer ? "page" : "generator", {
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
      onError: (why) => this.failed(why),
      onSyncReport: (report) => {
        this.lastSync = report;
      },
    });
    this.receiver = new FramesReceiver({
      idx: options.idx,
      sendControl: options.sendControl,
      onKeyAsk: options.onKeyAsk,
      decode: (frame) => client.decode(this.slot, frame),
    });
  }

  announce(info: FramesStreamInfo): void {
    this.receiver.announce(info, this.options.now());
  }

  push(frame: FramesReceivedFrame): void {
    this.receiver.push(frame, this.options.now());
  }

  /**
   * Frames shown so far: written to the page renderer, or handed to the
   * worker's generator on Safari's path. The relay child's stall check
   * watches it.
   */
  get progress(): number {
    return this.renderer ? this.renderer.stats.written : this.receiver.stats.decoded;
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
    this.receiver.tick(this.options.now());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.receiver.close();
    this.options.client.close(this.slot);
    this.renderer?.close();
    this.workerTrack?.stop();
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
    this.receiver.decoderError(this.options.now());
  }
}

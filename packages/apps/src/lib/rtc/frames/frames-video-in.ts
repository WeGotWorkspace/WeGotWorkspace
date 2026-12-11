import type {
  FramesDecodeClient,
  FramesDecodeSlotHandlers,
} from "@/lib/rtc/frames/frames-decode-client";
import type { FramesDecoderFailure } from "@/lib/rtc/frames/frames-decoder";
import {
  FramesReceiver,
  type FramesDecodeInput,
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
import { FramesRungGate } from "@/lib/rtc/frames/frames-rung";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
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
};

function defaultRenderer(path: "generator-main" | "canvas"): FramesRenderer {
  return path === "generator-main" ? createMainGeneratorRenderer() : createCanvasRenderer();
}

/**
 * The sender's frames one handed frame stands for: its seq step on the same
 * rung, 1 after a rung switch or a new stream, at most one second of frames.
 */
function seqStep(
  last: { rung: FramesRung; seq: number } | null,
  rung: FramesRung,
  seq: number,
): number {
  if (!last || last.rung !== rung || seq <= last.seq) return 1;
  return Math.min(seq - last.seq, FRAMES_TUNING.framerate);
}

/** Frames held after a keyframe of another rung (about 2 s of video); more drops the hold. */
const PENDING_FRAMES_MAX = 60;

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
  /** Made once, for stats after every stream ended. */
  private closedStandIn: FramesReceiver | null = null;
  private lastSync: FramesSyncReport | null = null;
  /** One receiver per rung stream, while its stream is announced. */
  private readonly receivers = new Map<FramesRung, FramesReceiver>();
  private readonly gate = new FramesRungGate();
  /** Frames handed to the decoder, over every rung. */
  private handed = 0;
  /** The sender's frames the handed ones span, from their seq steps (#2727). */
  private spanned = 0;
  /** Rung and seq of the frame handed last. */
  private lastHanded: { rung: FramesRung; seq: number } | null = null;
  /**
   * A keyframe of another rung the gate held back because the shown rung is not
   * idle yet, and the frames after it. The encoder sends no second keyframe
   * unprompted, so `tick` hands them over once the shown rung stayed quiet.
   */
  private pending: { rung: FramesRung; frames: FramesDecodeInput[] } | null = null;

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
    this.addReceiver(options.rung ?? 0, options.idx);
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
    const active = this.gate.active;
    const shown = active === null ? undefined : this.receivers.get(active);
    return (
      shown ??
      this.receivers.values().next().value ??
      (this.closedStandIn ??= this.closedReceiver())
    );
  }

  /** The index of `rung`'s stream on the link, or null while it has none. */
  idxOf(rung: FramesRung): number | null {
    return this.receivers.get(rung)?.idx ?? null;
  }

  /** Each rung's receiver counters, for the debug stats (#2761). */
  get rungStats(): Record<string, FramesReceiver["stats"]> {
    return Object.fromEntries(
      [...this.receivers].map(([rung, receiver]) => [String(rung), { ...receiver.stats }]),
    );
  }

  /** The rungs that have a stream here. */
  rungs(): FramesRung[] {
    return [...this.receivers.keys()];
  }

  /**
   * A stream of this sender was announced: rung main by default. Another
   * index for a rung starts that rung's receiver over.
   */
  announce(info: FramesStreamInfo, rung: FramesRung = 0, idx?: number): void {
    if (this.closed) return;
    let receiver = this.receivers.get(rung);
    if (idx !== undefined && receiver && receiver.idx !== idx) {
      receiver.close();
      receiver = undefined;
    }
    if (!receiver) {
      if (idx === undefined) return;
      receiver = this.addReceiver(rung, idx);
    }
    receiver.announce(info, this.options.now());
  }

  push(frame: FramesReceivedFrame, rung: FramesRung = 0): void {
    this.receivers.get(rung)?.push(frame, this.options.now());
  }

  /** The rung the tile should show; the shown one stays until its keyframe decodes. */
  want(rung: FramesRung): void {
    this.gate.want(rung);
  }

  /** The rung the decoder gets now; null before the first keyframe. */
  get shownRung(): FramesRung | null {
    return this.gate.active;
  }

  /** `rung`'s stream ended on the link. */
  dropRung(rung: FramesRung): void {
    const receiver = this.receivers.get(rung);
    this.receivers.delete(rung);
    receiver?.close();
    if (this.pending?.rung === rung) this.pending = null;
  }

  /**
   * Frames shown so far: written to the page renderer, or handed to the
   * worker's generator on Safari's path. The relay child's stall check
   * watches it.
   */
  get progress(): number {
    return this.renderer && !this.workerWrites ? this.renderer.stats.written : this.handed;
  }

  /**
   * How many of the sender's frames the frames handed so far stand for: each
   * adds its seq step from the one before on the same rung. A relay that thins
   * the frame rate for this link leaves gaps, so this grows faster than
   * `progress`; a camera that is slow by itself does not (#2727).
   */
  get sent(): number {
    return this.spanned;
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
    const now = this.options.now();
    for (const receiver of this.receivers.values()) receiver.tick(now);
    this.releasePending(now);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    rtcDecodeHealth.forget(this);
    for (const receiver of this.receivers.values()) receiver.close();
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
    // The decoder starts over: every rung waits for a keyframe again.
    const now = this.options.now();
    for (const receiver of this.receivers.values()) receiver.decoderError(now);
  }

  private addReceiver(rung: FramesRung, idx: number): FramesReceiver {
    const receiver = new FramesReceiver({
      idx,
      sendControl: this.options.sendControl,
      onKeyAsk: this.options.onKeyAsk,
      decode: (frame) => this.decode(rung, frame),
    });
    this.receivers.set(rung, receiver);
    return receiver;
  }

  private decode(rung: FramesRung, frame: FramesDecodeInput): void {
    if (this.pending?.rung === rung) {
      if (frame.key) this.pending.frames = [];
      this.pending.frames.push(frame);
      if (this.pending.frames.length > PENDING_FRAMES_MAX) this.pending = null;
      return;
    }
    const admit = this.gate.admit(rung, frame.key, this.options.now());
    if (admit === "drop") {
      if (frame.key) this.pending = { rung, frames: [frame] };
      return;
    }
    // The shown rung resumed: a held keyframe of another rung is not needed.
    if (this.pending && admit === "pass") this.pending = null;
    this.deliver(rung, frame, admit);
  }

  /** Hand a held keyframe (and what followed) over once the shown rung has been idle long enough. */
  private releasePending(now: number): void {
    const pending = this.pending;
    if (!pending) return;
    const admit = this.gate.admit(pending.rung, true, now);
    if (admit === "drop") return;
    this.pending = null;
    pending.frames.forEach((frame, i) =>
      this.deliver(pending.rung, frame, i === 0 ? admit : "pass"),
    );
  }

  private deliver(rung: FramesRung, frame: FramesDecodeInput, admit: "pass" | "switch"): void {
    this.handed += 1;
    this.spanned += seqStep(this.lastHanded, rung, frame.seq);
    this.lastHanded = { rung, seq: frame.seq };
    // A switch of rung configures the decoder for the new rung's size.
    this.options.client.decode(
      this.slot,
      admit === "switch" ? { ...frame, configChange: true } : frame,
    );
    if (admit !== "switch") return;
    // The old rung is no longer shown: its receiver stops asking for keyframes.
    // The wanted rung's receiver stays while it is still on its way.
    for (const [other, receiver] of this.receivers) {
      if (other === rung || other === this.gate.wanted) continue;
      receiver.close();
      this.receivers.delete(other);
    }
  }

  /** A stand-in for stats after every stream ended. */
  private closedReceiver(): FramesReceiver {
    const receiver = new FramesReceiver({
      idx: -1,
      sendControl: () => {},
      decode: () => {},
    });
    receiver.close();
    return receiver;
  }
}

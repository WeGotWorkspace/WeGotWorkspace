import type {
  FramesLinkOut,
  FramesOutFrame,
  FramesOutView,
} from "@/lib/rtc/frames/frames-link-out";
import {
  FramesKeyUpstream,
  type FramesKeyUpstreamStats,
  type FramesUpstreamAskReason,
} from "@/lib/rtc/frames/frames-recovery";

/**
 * One encoded stream handed to several links (#2634, spec "Relay" and
 * "Per-link sender"). The sender runs one with the encoder upstream; a relay
 * runs one with its parent link upstream.
 *
 * - Frames are passed on whole, as their pieces arrived: a relay never
 *   decodes, re-encodes or splits a frame, and only the stream index byte
 *   changes per link (`FramesLinkOut`).
 * - The latest keyframe is retained, so a link added later (a late joiner)
 *   gets it before any delta.
 * - Each link paces itself: a slow child thins only its own link.
 * - Keyframe asks from the links go upstream through one `FramesKeyUpstream`
 *   (#2635): at most once per 500 ms however many links ask, and again on
 *   `tick` while no keyframe came down since.
 */

export type FramesFanOutOptions = {
  /** Ask upstream (the encoder, or the parent link's `vctl`) for a keyframe. */
  askUpstream: (reason: FramesUpstreamAskReason) => void;
  now: () => number;
};

export type FramesFanOutStats = {
  /** Frames offered to the links. */
  frames: number;
  /** Keyframe asks that went upstream. */
  keyAsks: number;
  /** Keyframe asks from links that the 500 ms throttle held back. */
  keyAsksHeld: number;
};

/**
 * What the owners of a stream (sender rungs, relay rungs) use of its fan-out:
 * a `FramesFanOut`, or a stand-in for the one the codec worker runs (#2807).
 * A call uses one kind for every stream, so a fan only ever gets senders of
 * its own kind: `FramesLinkOut` here, the worker's stand-ins there.
 */
export type FramesFan = {
  readonly upstreamStats: FramesKeyUpstreamStats;
  readonly stats: FramesFanOutStats;
  latestKey(): FramesOutFrame | null;
  ids(): string[];
  get(id: string): FramesOutView | undefined;
  add(id: string, link: FramesOutView): void;
  remove(id: string): void;
  push(frame: FramesOutFrame): void;
  askKey(reason: FramesUpstreamAskReason): void;
  tick(): void;
  reset(): void;
  clear(): void;
  /** The fan is done for good: a codec worker fan frees its state there. */
  close?(): void;
};

export class FramesFanOut implements FramesFan {
  private readonly options: FramesFanOutOptions;
  private readonly links = new Map<string, FramesLinkOut>();
  private retained: FramesOutFrame | null = null;
  private readonly upstream: FramesKeyUpstream;
  readonly stats: FramesFanOutStats = { frames: 0, keyAsks: 0, keyAsksHeld: 0 };

  constructor(options: FramesFanOutOptions) {
    this.options = options;
    this.upstream = new FramesKeyUpstream({
      send: (reason) => {
        this.stats.keyAsks += 1;
        options.askUpstream(reason);
      },
    });
  }

  /** The upstream ask counters (asks, sent, absorbed, retries). */
  get upstreamStats(): FramesKeyUpstreamStats {
    return this.upstream.stats;
  }

  /** The latest keyframe, for a new link to send first. */
  latestKey(): FramesOutFrame | null {
    return this.retained;
  }

  /** Link ids this stream goes to. */
  ids(): string[] {
    return [...this.links.keys()];
  }

  get(id: string): FramesLinkOut | undefined {
    return this.links.get(id);
  }

  /**
   * Add a link. Build its `FramesLinkOut` with `latestKey: () => fanOut.latestKey()`
   * and `askKey: (reason) => fanOut.askKey(reason)`. It sends the retained
   * keyframe at once, or asks upstream for one.
   */
  add(id: string, link: FramesLinkOut): void {
    this.links.set(id, link);
    link.start(this.options.now());
  }

  remove(id: string): void {
    this.links.delete(id);
  }

  /** One whole frame from upstream: retained when it is a keyframe, offered to every link. */
  push(frame: FramesOutFrame): void {
    if (frame.key) {
      this.retained = frame;
      this.upstream.keyPassed();
    }
    this.stats.frames += 1;
    const now = this.options.now();
    for (const link of this.links.values()) link.send(frame, now);
  }

  /**
   * Someone below wants a keyframe: a link, or this hop's own receiver. One
   * ask per 500 ms goes upstream; the rest wait for the keyframe it brings.
   */
  askKey(reason: FramesUpstreamAskReason): void {
    const sent = this.upstream.stats.sent;
    this.upstream.ask(reason, this.options.now());
    if (this.upstream.stats.sent === sent) this.stats.keyAsksHeld += 1;
  }

  /** The owner's timer: ask again while a wish is open and no keyframe came down. */
  tick(): void {
    this.upstream.tick(this.options.now());
  }

  /**
   * The stream starts over (a new upstream stream or link): the retained
   * keyframe no longer fits, and the next ask goes up at once.
   */
  reset(): void {
    this.retained = null;
    this.upstream.reset();
  }

  clear(): void {
    this.links.clear();
    this.retained = null;
    this.upstream.reset();
  }
}

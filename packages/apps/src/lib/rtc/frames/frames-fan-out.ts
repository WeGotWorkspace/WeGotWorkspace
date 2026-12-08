import type {
  FramesKeyAskReason,
  FramesLinkOut,
  FramesOutFrame,
} from "@/lib/rtc/frames/frames-link-out";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";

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
 * - Keyframe asks from the links go upstream at most once per 500 ms, however
 *   many links ask.
 */

export type FramesFanOutOptions = {
  /** Ask upstream (the encoder, or the parent link's `vctl`) for a keyframe. */
  askUpstream: (reason: FramesKeyAskReason) => void;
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

export class FramesFanOut {
  private readonly options: FramesFanOutOptions;
  private readonly links = new Map<string, FramesLinkOut>();
  private retained: FramesOutFrame | null = null;
  private askedAt = Number.NEGATIVE_INFINITY;
  readonly stats: FramesFanOutStats = { frames: 0, keyAsks: 0, keyAsksHeld: 0 };

  constructor(options: FramesFanOutOptions) {
    this.options = options;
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
    if (frame.key) this.retained = frame;
    this.stats.frames += 1;
    const now = this.options.now();
    for (const link of this.links.values()) link.send(frame, now);
  }

  /** A link wants a keyframe. One ask per 500 ms goes upstream. */
  askKey(reason: FramesKeyAskReason): void {
    const now = this.options.now();
    if (now - this.askedAt < FRAMES_TUNING.keyAskIntervalMs) {
      this.stats.keyAsksHeld += 1;
      return;
    }
    this.askedAt = now;
    this.stats.keyAsks += 1;
    this.options.askUpstream(reason);
  }

  /** The stream starts over (a new upstream stream): the retained keyframe no longer fits. */
  reset(): void {
    this.retained = null;
  }

  clear(): void {
    this.links.clear();
    this.retained = null;
  }
}

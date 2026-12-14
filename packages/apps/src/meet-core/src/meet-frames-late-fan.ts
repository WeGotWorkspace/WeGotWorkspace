import type { FramesFan, FramesFanOutStats } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesOutFrame, FramesOutView } from "@/lib/rtc/frames/frames-link-out";
import type {
  FramesKeyUpstreamStats,
  FramesUpstreamAskReason,
} from "@/lib/rtc/frames/frames-recovery";

/**
 * A fan-out made before the call knows where its frame channels live (#2807):
 * the sender's rungs make their fans when the carrier is built, the codecs
 * (and with them the page or worker path) come later. The real fan is made
 * on first use once `make` can tell; until then there is no link to add and
 * no frame to push, so every call is a no-op.
 */
export class FramesLateFan implements FramesFan {
  private real: FramesFan | null = null;

  constructor(private readonly make: () => FramesFan | null) {}

  /** The real fan, made now if the path is known; null before. */
  resolve(): FramesFan | null {
    this.real ??= this.make();
    return this.real;
  }

  get stats(): FramesFanOutStats {
    return this.resolve()?.stats ?? { frames: 0, keyAsks: 0, keyAsksHeld: 0 };
  }

  get upstreamStats(): FramesKeyUpstreamStats {
    return this.resolve()?.upstreamStats ?? { asks: 0, sent: 0, absorbed: 0, retries: 0 };
  }

  latestKey(): FramesOutFrame | null {
    return this.resolve()?.latestKey() ?? null;
  }

  ids(): string[] {
    return this.resolve()?.ids() ?? [];
  }

  get(id: string): FramesOutView | undefined {
    return this.resolve()?.get(id);
  }

  add(id: string, link: FramesOutView): void {
    this.resolve()?.add(id, link);
  }

  remove(id: string): void {
    this.resolve()?.remove(id);
  }

  push(frame: FramesOutFrame): void {
    this.resolve()?.push(frame);
  }

  askKey(reason: FramesUpstreamAskReason): void {
    this.resolve()?.askKey(reason);
  }

  tick(): void {
    this.resolve()?.tick();
  }

  reset(): void {
    this.resolve()?.reset();
  }

  clear(): void {
    this.resolve()?.clear();
  }

  close(): void {
    this.real?.close?.();
  }
}

/** The fan behind `fan`, unwrapping a late one. */
export function framesRealFan(fan: FramesFan): FramesFan | null {
  return fan instanceof FramesLateFan ? fan.resolve() : fan;
}

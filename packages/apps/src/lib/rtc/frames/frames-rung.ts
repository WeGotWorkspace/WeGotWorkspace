import type { FramesRungWant } from "@/lib/rtc/frames/frames-control";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * Which camera rung goes where (#2638, spec "Small rung"). Pure state, no
 * channels: the relay carrier feeds it and acts on what it returns.
 *
 * - **Receiver** (`FramesRungWish`, one per sender it shows): wants the small
 *   rung while its view hint for the sender is 180 px tall or less, in
 *   low-data mode, or after its link could not carry the main rung's T0 for
 *   3 s (`FramesSlowWatch`). It sends `{t: "rung", sender, want}` up its
 *   link whenever `want` changes.
 * - **Sender and relay** (`FramesRungRouter`, one per sender camera they pass
 *   on): each link gets exactly the rungs its far side asked for. A relay's
 *   own link up asks for every rung one of its children wants (`"both"` when
 *   they differ). A switch is make before break: the old rung keeps going on
 *   that link until the new rung's keyframe went out there.
 * - **Sender** (`FramesSmallRungSwitch`): encodes the small rung only while
 *   some link wants it, and a little longer, so a tile resizing back and
 *   forth does not restart the encoder.
 * - **Receiver** (`FramesRungGate`): during a switch both rungs arrive; it
 *   shows the old one until the new one decodes.
 *
 * Each rung of a sender is its own stream: its own seq space, its own index
 * on every link, its own `FramesFanOut` at the sender and at each relay.
 */

export const FRAMES_RUNG_MAIN: FramesRung = 0;
export const FRAMES_RUNG_SMALL: FramesRung = 1;

/** The camera rungs a `{t: "rung"}` want stands for. */
export function framesRungsOfWant(want: FramesRungWant): FramesRung[] {
  if (want === "main") return [FRAMES_RUNG_MAIN];
  if (want === "small") return [FRAMES_RUNG_SMALL];
  return [FRAMES_RUNG_MAIN, FRAMES_RUNG_SMALL];
}

/** The `{t: "rung"}` want for a set of camera rungs; null when it is empty. */
export function framesWantOfRungs(rungs: Iterable<FramesRung>): FramesRungWant | null {
  let main = false;
  let small = false;
  for (const rung of rungs) {
    if (rung === FRAMES_RUNG_MAIN) main = true;
    else if (rung === FRAMES_RUNG_SMALL) small = true;
  }
  if (main && small) return "both";
  if (small) return "small";
  return main ? "main" : null;
}

/**
 * Whether a tile wants the small rung by its size alone. `viewHeightPx` is
 * the hint ladder's height for the tile (`rungForView(view).height` in
 * `meet-video-hints.ts`: device pixels, dpr capped); null while it is not shown.
 */
export function framesViewWantsSmall(viewHeightPx: number | null, lowData = false): boolean {
  if (lowData) return true;
  return viewHeightPx !== null && viewHeightPx <= FRAMES_TUNING.smallViewMaxPx;
}

export type FramesSlowStep = "small" | "direct";

export type FramesRungWishOptions = {
  /** `want` changed: send `{t: "rung", sender, want}` up the link. */
  onWant?(want: "main" | "small"): void;
};

/**
 * One receiver's rung for one sender. Feed it the view hint (`setView`),
 * low-data mode (`setLowData`), each slow report (`slow`) and a tick about
 * once per second.
 *
 * A slow link moves the receiver to the small rung and holds it there for
 * 30 s; then it tries the main rung again. A slow report within one hold of
 * such a try doubles the hold (up to 240 s). A slow report while the small
 * rung is already what it gets returns `"direct"`: the carrier then falls
 * back to direct video (`relay-direct`), as before.
 */
export class FramesRungWish {
  private readonly options: FramesRungWishOptions;
  private viewSmall = false;
  private lowData = false;
  /** On the small rung because of a slow link, until `slowUntil`. */
  private holding = false;
  private slowUntil = 0;
  private hold: number = FRAMES_TUNING.rungSlowHoldMs;
  /** When the receiver last went back to the main rung after a slow hold. */
  private triedMainAt = Number.NEGATIVE_INFINITY;
  private wantValue: "main" | "small" = "main";

  constructor(options: FramesRungWishOptions = {}) {
    this.options = options;
  }

  get want(): "main" | "small" {
    return this.wantValue;
  }

  /** The hint ladder's height for the tile (device px), or null while it is not shown. */
  setView(viewHeightPx: number | null): void {
    this.viewSmall = framesViewWantsSmall(viewHeightPx);
    this.update();
  }

  setLowData(on: boolean): void {
    this.lowData = on;
    this.update();
  }

  /**
   * The link could not carry this sender's stream (`FramesSlowWatch`). Returns
   * what the carrier does: move to the small rung, or fall back to direct video.
   */
  slow(now: number): FramesSlowStep {
    if (this.wantValue === "small") return "direct";
    const retried = now - this.triedMainAt < this.hold;
    this.hold = retried
      ? Math.min(this.hold * 2, FRAMES_TUNING.rungSlowHoldMaxMs)
      : FRAMES_TUNING.rungSlowHoldMs;
    this.holding = true;
    this.slowUntil = now + this.hold;
    this.update();
    return "small";
  }

  /** About once per second: ends a slow hold. */
  tick(now: number): void {
    if (!this.holding || now < this.slowUntil) return;
    this.holding = false;
    this.update();
    if (this.wantValue === "main") this.triedMainAt = now;
  }

  private update(): void {
    const next = this.viewSmall || this.lowData || this.holding ? "small" : "main";
    if (next === this.wantValue) return;
    this.wantValue = next;
    this.options.onWant?.(next);
  }
}

export type FramesRungRouterOptions = {
  /** Start sending `rung` on `link`: add the link to that rung's fan-out. */
  add(link: string, rung: FramesRung): void;
  /** Stop sending `rung` on `link`: remove the link from that rung's fan-out. */
  remove(link: string, rung: FramesRung): void;
  /** True until a keyframe of `rung` went out on `link` (`FramesLinkOut.waitingForKey`). */
  waitingForKey(link: string, rung: FramesRung): boolean;
  /** The rungs any link gets changed: a relay asks up, a sender opens or closes the small rung. */
  onWanted?(rungs: ReadonlySet<FramesRung>): void;
};

type LinkRungs = {
  /** What the far side asked for. */
  want: Set<FramesRung>;
  /** What goes out now: the wanted rungs plus old ones kept until the new keyframes went out. */
  sending: Set<FramesRung>;
};

/**
 * One sender camera passed on to several links, at the sender or at a relay.
 * Every link starts on the main rung; a `{t: "rung"}` from its far side
 * changes that with `setWant`. Call `settle()` after each frame passed to the
 * fan-outs, so a switch completes as soon as the new keyframe went out.
 */
export class FramesRungRouter {
  private readonly options: FramesRungRouterOptions;
  private readonly links = new Map<string, LinkRungs>();
  private wantedKey = "";

  constructor(options: FramesRungRouterOptions) {
    this.options = options;
  }

  /** A new link, on the main rung until its far side asks otherwise. */
  addLink(link: string, rungs: readonly FramesRung[] = [FRAMES_RUNG_MAIN]): void {
    if (this.links.has(link)) return;
    this.links.set(link, { want: new Set(), sending: new Set() });
    this.setWant(link, rungs);
  }

  /** What `link` asks for: one rung for a receiver, the union of its children for a relay. */
  setWant(link: string, rungs: readonly FramesRung[]): void {
    const entry = this.links.get(link);
    if (!entry || rungs.length === 0) return;
    const want = new Set(rungs);
    entry.want = want;
    for (const rung of want) {
      if (entry.sending.has(rung)) continue;
      entry.sending.add(rung);
      this.options.add(link, rung);
    }
    this.settleLink(link, entry);
    this.wantedChanged();
  }

  /** The rungs `link` gets now; during a switch the old one too. */
  sending(link: string): FramesRung[] {
    return [...(this.links.get(link)?.sending ?? [])].sort();
  }

  /**
   * The rungs some link gets: what a relay asks for up its link, or the sender
   * encodes. An old rung a switch keeps going counts too, so the hop above
   * does not stop it before the new keyframe reached every link.
   */
  wanted(): Set<FramesRung> {
    const all = new Set<FramesRung>();
    for (const entry of this.links.values()) for (const rung of entry.sending) all.add(rung);
    return all;
  }

  /** Drop rungs that a switch kept going, on every link whose new keyframe went out. */
  settle(): void {
    let dropped = false;
    for (const [link, entry] of this.links) dropped = this.settleLink(link, entry) || dropped;
    if (dropped) this.wantedChanged();
  }

  /**
   * `rung` stopped at its source (the sender's small encoder closed on its own,
   * or a relay's source no longer sends it): no link gets it any more, and a
   * link that wanted only it goes back to the main rung. There is nothing to
   * wait for, so this is not make before break.
   */
  lost(rung: FramesRung): void {
    for (const [link, entry] of this.links) {
      entry.want.delete(rung);
      if (entry.want.size === 0) entry.want.add(FRAMES_RUNG_MAIN);
      for (const wanted of entry.want) {
        if (entry.sending.has(wanted)) continue;
        entry.sending.add(wanted);
        this.options.add(link, wanted);
      }
      if (entry.sending.delete(rung)) this.options.remove(link, rung);
    }
    this.wantedChanged();
  }

  removeLink(link: string): void {
    const entry = this.links.get(link);
    if (!entry) return;
    this.links.delete(link);
    for (const rung of entry.sending) this.options.remove(link, rung);
    this.wantedChanged();
  }

  /** True when it stopped a rung on `link`. */
  private settleLink(link: string, entry: LinkRungs): boolean {
    const extra = [...entry.sending].filter((rung) => !entry.want.has(rung));
    if (extra.length === 0) return false;
    // Make before break: every wanted rung must have sent its keyframe first.
    for (const rung of entry.want) if (this.options.waitingForKey(link, rung)) return false;
    for (const rung of extra) {
      entry.sending.delete(rung);
      this.options.remove(link, rung);
    }
    return true;
  }

  private wantedChanged(): void {
    const wanted = this.wanted();
    const key = [...wanted].sort().join(",");
    if (key === this.wantedKey) return;
    this.wantedKey = key;
    this.options.onWanted?.(wanted);
  }
}

export type FramesSmallRungSwitchOptions = {
  /** Open (true) or close (false) the small rung's encoder. */
  setSmall(on: boolean): void;
};

/**
 * The sender's small rung: on as soon as a link wants it, off once no link
 * has wanted it for `smallLingerMs`. Call `setWanted` on every change of the
 * router's `wanted()`, and `tick` about once per second.
 */
export class FramesSmallRungSwitch {
  private readonly options: FramesSmallRungSwitchOptions;
  private onValue = false;
  private wantedValue = false;
  private unwantedSince = Number.NEGATIVE_INFINITY;

  constructor(options: FramesSmallRungSwitchOptions) {
    this.options = options;
  }

  get on(): boolean {
    return this.onValue;
  }

  setWanted(wanted: boolean, now: number): void {
    if (wanted === this.wantedValue) return;
    this.wantedValue = wanted;
    if (wanted) {
      if (!this.onValue) {
        this.onValue = true;
        this.options.setSmall(true);
      }
      return;
    }
    this.unwantedSince = now;
    this.tick(now);
  }

  tick(now: number): void {
    if (!this.onValue || this.wantedValue) return;
    if (now - this.unwantedSince < FRAMES_TUNING.smallLingerMs) return;
    this.onValue = false;
    this.options.setSmall(false);
  }

  /** The encoder closed the small rung itself (`onSmallStop`): it is off until wanted anew. */
  stopped(): void {
    this.onValue = false;
    this.wantedValue = false;
  }
}

/** What `FramesRungGate.admit` does with one frame on its way to the decoder. */
export type FramesRungAdmit = "pass" | "switch" | "drop";

/**
 * The receiver's decoder for one sender while rungs switch. Both rungs may
 * arrive for a moment, each through its own `FramesReceiver`; one decoder
 * and one track serve the tile. The rung being shown keeps going until a
 * keyframe of the wanted rung reaches the decoder: that keyframe switches
 * (the decoder configures for its size), and from then on frames of the old
 * rung are dropped. So the tile shows the old rung until the new one decodes.
 *
 * A keyframe of any other rung also switches once the shown rung has sent
 * nothing for `rungIdleMs`: when the sender stopped the small rung on its
 * own, its links went back to main, and the tile takes main rather than
 * freeze.
 */
export class FramesRungGate {
  private wantValue: FramesRung = FRAMES_RUNG_MAIN;
  private activeValue: FramesRung | null = null;
  private activeAt = Number.NEGATIVE_INFINITY;

  /** The rung the decoder gets now; null before the first keyframe. */
  get active(): FramesRung | null {
    return this.activeValue;
  }

  get wanted(): FramesRung {
    return this.wantValue;
  }

  want(rung: FramesRung): void {
    this.wantValue = rung;
  }

  /** A decodable frame of `rung`: pass it on, switch the decoder to it (a keyframe), or drop it. */
  admit(rung: FramesRung, key: boolean, now: number): FramesRungAdmit {
    if (rung === this.activeValue) {
      this.activeAt = now;
      return "pass";
    }
    if (!key) return "drop";
    const idle = now - this.activeAt >= FRAMES_TUNING.rungIdleMs;
    if (this.activeValue !== null && rung !== this.wantValue && !idle) return "drop";
    this.activeValue = rung;
    this.activeAt = now;
    return "switch";
  }
}

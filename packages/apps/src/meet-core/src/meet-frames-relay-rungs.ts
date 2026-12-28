import type { FramesRungWant } from "@/lib/rtc/frames/frames-control";
import type { FramesFan } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesLinkOut } from "@/lib/rtc/frames/frames-link-out";
import type {
  FramesInStream,
  FramesLink,
  FramesStreamAnnounce,
} from "@/lib/rtc/frames/frames-link";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  FRAMES_RUNG_MAIN,
  FRAMES_RUNG_SMALL,
  FramesRungRouter,
  framesWantOfRungs,
} from "@/lib/rtc/frames/frames-rung";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The relay role of the frames carrier for one source (#2634, rungs #2638):
 * each camera rung of the source is its own stream, with its own index on the
 * source's link and its own fan-out to the children. A `FramesRungRouter`
 * gives each child the rungs it asked for, and the relay asks the source for
 * the union (`"main"`, `"small"` or `"both"`).
 *
 * A rung the source sent before and then nothing for `RUNG_GONE_MS` counts as
 * stopped (its small encoder closed, or the sender's send budget blocks it):
 * children on it get main too, and keep their wants, so small comes back to
 * them once the source sends it again.
 *
 * A share (#2639, rung 2) has no small rung: it takes the main slot. A switch
 * between camera and share is a new encoder, so every child's main stream
 * starts over; children only on small get main too while the share lasts.
 */

/** Stream key on a child's link for the source's `rung`. */
export const forwardKey = (sender: string, rung: FramesRung): string =>
  rung === FRAMES_RUNG_MAIN ? `fwd:${sender}` : `fwd:${sender}:${rung}`;

/** A source rung silent this long after frames came counts as stopped. */
const RUNG_GONE_MS = 1500;

type RelayRung = {
  /** The rung's stream index on the source's link, once announced. */
  inIdx: number | null;
  announce: FramesStreamAnnounce | null;
  fan: FramesFan;
  /** When its latest frame came; null before the first. */
  lastFrameAt: number | null;
  /** The worker fan's frame count last taken from its report (#2807). */
  seenFrames: number;
};

export type MeetFramesRelayDeps = {
  link(id: string): FramesLink | undefined;
  /** Make sure `kid` gets stream `key`: announced on its link and added to `fan`. */
  openOut(kid: string, key: string, announce: FramesStreamAnnounce, fan: FramesFan): void;
  newFan(askUpstream: () => void): FramesFan;
  /**
   * `fan` now gets its frames from the source's index `idx`, or from none.
   * Only a codec worker fan needs it (#2807): the worker forwards by itself,
   * and `seen` tells this class about the frames afterwards.
   */
  fed?(fan: FramesFan, idx: number | null): void;
};

export type MeetFramesRelayStats = {
  source: string | null;
  kids: string[];
  links: string[];
  keyAsks: FramesFan["upstreamStats"] | null;
  /** The rungs each child gets (#2638). */
  rungs: Record<string, FramesRung[]>;
  /** The rung want last sent up to the source. */
  askedUp: FramesRungWant | null;
  /** Per child and rung: its link-out counters and what is queued on the link (#2761). */
  linkOut?: Record<string, Record<string, FramesLinkOut["stats"] & { queued: number }>>;
};

export class MeetFramesRelayRungs {
  kids = new Set<string>();
  /** The plan ended: forwarding goes on to the last children until then. */
  tailUntil: number | null = null;
  private readonly rungs = new Map<FramesRung, RelayRung>();
  private readonly router: FramesRungRouter;
  /** Children only on small that get main too, since small went quiet and main keeps coming. */
  private readonly extraMain = new Set<string>();
  /** When main's current run of frames began, without a pause over `rungIdleMs`. */
  private mainSince: number | null = null;
  /** Small went quiet while main kept coming: its children get main too, and keep their small wants. */
  private smallGone = false;
  /** The rung want last sent up to the source; null after its link (re)opened. */
  private askedUp: FramesRungWant | null = null;

  constructor(
    readonly source: string,
    private readonly deps: MeetFramesRelayDeps,
  ) {
    this.router = new FramesRungRouter({
      add: (kid, rung) => this.openForward(kid, rung),
      remove: (kid, rung) => {
        this.rungs.get(rung)?.fan.remove(kid);
        deps.link(kid)?.closeOut(forwardKey(source, rung));
      },
      waitingForKey: (kid, rung) => this.rungs.get(rung)?.fan.get(kid)?.waitingForKey ?? true,
      onWanted: () => this.askUp(),
    });
  }

  /** The planned children; a new one starts on `rungsOf(kid)` (what it asked before), else main. */
  setKids(kids: readonly string[], rungsOf: (kid: string) => FramesRung[]): void {
    const next = new Set(kids);
    for (const kid of this.kids) {
      if (next.has(kid)) continue;
      this.router.removeLink(kid);
      this.dropExtra(kid);
    }
    const added = [...next].filter((kid) => !this.kids.has(kid));
    this.kids = next;
    for (const kid of added) this.router.addLink(kid, rungsOf(kid));
    this.sync();
  }

  /** A `{t: "rung"}` from a child for this source. */
  setWant(kid: string, rungs: FramesRung[]): void {
    if (this.kids.has(kid)) this.router.setWant(kid, rungs);
  }

  /** The source announced one of its streams: a camera rung, or its share in the main slot. */
  announced(stream: FramesInStream, now: number): void {
    const slot = slotOf(stream.rung);
    const entry = this.rung(slot);
    if (entry.announce && entry.announce.kind !== stream.kind) {
      this.kindChanged(entry, now);
    } else if (entry.inIdx !== stream.idx) {
      // Another index from the source is another stream: the retained keyframe no longer fits.
      entry.fan.reset();
    }
    entry.inIdx = stream.idx;
    entry.announce = announceOf(stream);
    this.deps.fed?.(entry.fan, stream.idx);
    // An index that moved from one rung to the other no longer names the old rung.
    for (const [rung, other] of this.rungs) {
      if (rung !== slot && other.inIdx === stream.idx) this.forget(other);
    }
    this.sync();
  }

  /** An index on the source's link now names something else: forward nothing from it. */
  indexReused(idx: number): void {
    for (const entry of this.rungs.values()) if (entry.inIdx === idx) this.forget(entry);
  }

  /** A frame from the source's link; false when it is not one of the source's rungs. */
  frame(idx: number, frame: FramesAssembled, now: number): boolean {
    for (const entry of this.rungs.values()) {
      if (entry.inIdx !== idx) continue;
      const main = this.rungs.get(FRAMES_RUNG_MAIN) === entry;
      // Main came back after a pause (a reconnect, an encoder restart): small may follow a moment later.
      if (
        main &&
        (entry.lastFrameAt === null || now - entry.lastFrameAt > FRAMES_TUNING.rungIdleMs)
      )
        this.mainSince = now;
      entry.lastFrameAt = now;
      if (!main) this.smallGone = false;
      this.passed(main, now, () => entry.fan.push(frame));
      return true;
    }
    return false;
  }

  /**
   * The codec worker forwarded frames (#2807): `read(fan)` gives a rung fan's
   * frames in all, the latest at `lastAt` and the current run without a pause
   * since `runSince`, or null. The same bookkeeping as `frame`, once per
   * worker report instead of per frame; and a child's rung switch ends once
   * the worker says the new rung's keyframe went out to it.
   */
  reported(
    read: (fan: FramesFan) => { frames: number; lastAt: number; runSince: number } | null,
    now: number,
  ): void {
    for (const [rung, entry] of this.rungs) {
      const report = read(entry.fan);
      if (!report || report.frames <= entry.seenFrames) continue;
      entry.seenFrames = report.frames;
      if (entry.inIdx === null) continue;
      const main = rung === FRAMES_RUNG_MAIN;
      // Main's time was cleared (index reused, source link dropped): a new run starts here,
      // also when the worker's run carried on over a pause under `rungIdleMs`.
      if (main && entry.lastFrameAt === null) this.mainSince = report.lastAt;
      else if (main && (this.mainSince === null || report.runSince > this.mainSince))
        this.mainSince = report.runSince;
      entry.lastFrameAt = report.lastAt;
      if (!main) this.smallGone = false;
      if (main) this.forwardMainToSmallKids(now);
      else this.dropExtras();
    }
    this.router.settle();
  }

  private passed(main: boolean, now: number, push: () => void): void {
    if (main) this.forwardMainToSmallKids(now);
    else this.dropExtras();
    push();
    // A child's switch of rung ends once the new rung's keyframe went out to it.
    this.router.settle();
  }

  linkOpened(id: string): void {
    if (id === this.source) this.askedUp = null;
    this.sync();
  }

  linkClosed(id: string): void {
    this.extraMain.delete(id);
    for (const entry of this.rungs.values()) {
      entry.fan.remove(id);
      if (id === this.source) this.forget(entry);
    }
  }

  tick(): void {
    for (const entry of this.rungs.values()) entry.fan.tick();
  }

  /** About once per second: a rung the source stopped keeps its children's want and gets them main too. */
  checkGone(now: number): void {
    // Small counts as stopped only while main keeps arriving: a quiet source or link says nothing.
    const main = this.rungs.get(FRAMES_RUNG_MAIN)?.lastFrameAt;
    if (main === null || main === undefined || now - main >= RUNG_GONE_MS) return;
    // A share has no small rung: its children only on small get main meanwhile.
    if (this.rungs.get(FRAMES_RUNG_MAIN)?.announce?.kind === "share") return;
    // Main only just came back: small may still be on its way.
    if (this.mainSince === null || now - this.mainSince < FRAMES_TUNING.rungIdleMs) return;
    for (const [rung, entry] of this.rungs) {
      if (rung === FRAMES_RUNG_MAIN || entry.lastFrameAt === null) continue;
      if (now - entry.lastFrameAt < RUNG_GONE_MS) continue;
      entry.lastFrameAt = null;
      // The wants stay: the quiet may be the sender's send budget, and small comes back with it.
      this.smallGone = true;
    }
    if (this.smallGone) this.forwardMainToSmallKids(now);
  }

  /**
   * Main arrives while small has been quiet for `rungIdleMs`: the children that
   * get only small take main too, so the tile does not stall before `checkGone`
   * moves them. The router's `sending` is left alone; `settle()` would strip it.
   */
  private forwardMainToSmallKids(now: number): void {
    if (!this.smallGone) {
      const small = this.rungs.get(FRAMES_RUNG_SMALL)?.lastFrameAt;
      if (small === null || small === undefined || now - small < FRAMES_TUNING.rungIdleMs) return;
    }
    for (const kid of this.kids) {
      const sending = this.router.sending(kid);
      if (this.extraMain.has(kid) || sending.includes(FRAMES_RUNG_MAIN)) continue;
      if (!sending.includes(FRAMES_RUNG_SMALL)) continue;
      this.extraMain.add(kid);
      this.openForward(kid, FRAMES_RUNG_MAIN);
    }
  }

  /** Small resumed or was given up: stop the extra main forwards the router does not own. */
  private dropExtras(): void {
    for (const kid of [...this.extraMain]) this.dropExtra(kid);
  }

  private dropExtra(kid: string): void {
    if (!this.extraMain.delete(kid)) return;
    if (this.router.sending(kid).includes(FRAMES_RUNG_MAIN)) return;
    this.rungs.get(FRAMES_RUNG_MAIN)?.fan.remove(kid);
    this.deps.link(kid)?.closeOut(forwardKey(this.source, FRAMES_RUNG_MAIN));
  }

  /** Stop forwarding to every child. */
  end(): void {
    this.extraMain.clear();
    for (const [rung, entry] of this.rungs) {
      for (const kid of this.kids) this.deps.link(kid)?.closeOut(forwardKey(this.source, rung));
      entry.fan.clear();
      entry.fan.close?.();
    }
  }

  /** Children frames go to now. */
  links(): string[] {
    const ids = new Set<string>();
    for (const entry of this.rungs.values()) for (const id of entry.fan.ids()) ids.add(id);
    return [...ids];
  }

  /** Where the main rung stands on the source's link, for the e2e. */
  mainEntry(): { inIdx: number | null; announce: FramesStreamAnnounce | null } | null {
    return this.rungs.get(FRAMES_RUNG_MAIN) ?? null;
  }

  stats(): MeetFramesRelayStats {
    const main = this.rungs.get(FRAMES_RUNG_MAIN);
    return {
      source: this.source,
      kids: [...this.kids],
      links: this.links(),
      keyAsks: main ? { ...main.fan.upstreamStats } : null,
      rungs: Object.fromEntries([...this.kids].map((kid) => [kid, this.router.sending(kid)])),
      askedUp: this.askedUp,
      linkOut: Object.fromEntries(
        [...this.kids].map((kid) => [
          kid,
          Object.fromEntries(
            [...this.rungs].flatMap(([rung, entry]) => {
              const out = entry.fan.get(kid);
              return out ? [[String(rung), { ...out.stats, queued: out.queued() }]] : [];
            }),
          ),
        ]),
      ),
    };
  }

  /** Open the forwarded rungs to every child with open channels, and ask the source. */
  private sync(): void {
    for (const kid of this.kids) {
      for (const rung of this.router.sending(kid)) this.openForward(kid, rung);
    }
    this.askUp();
  }

  private rung(rung: FramesRung): RelayRung {
    let entry = this.rungs.get(rung);
    if (!entry) {
      const made: RelayRung = {
        inIdx: null,
        announce: null,
        lastFrameAt: null,
        seenFrames: 0,
        fan: this.deps.newFan(() => {
          if (made.inIdx !== null) this.deps.link(this.source)?.askKey(made.inIdx);
        }),
      };
      this.rungs.set(rung, made);
      entry = made;
    }
    return entry;
  }

  /**
   * Camera to share or back (#2639): a new encoder, its seqs start over. Every
   * child's main stream starts over too, from the new stream's first keyframe.
   * Small's silence during the share says nothing: it gets a fresh
   * `RUNG_GONE_MS` from now.
   */
  private kindChanged(entry: RelayRung, now: number): void {
    const main = this.rungs.get(FRAMES_RUNG_MAIN) === entry;
    const key = forwardKey(this.source, main ? FRAMES_RUNG_MAIN : FRAMES_RUNG_SMALL);
    for (const kid of entry.fan.ids()) this.deps.link(kid)?.closeOut(key);
    entry.fan.clear();
    if (!main) return;
    this.extraMain.clear();
    this.mainSince = now;
    const small = this.rungs.get(FRAMES_RUNG_SMALL);
    // A small rung given up counts too: its children get the share through the idle forward.
    if (small && (small.lastFrameAt != null || this.smallGone)) small.lastFrameAt = now;
    this.smallGone = false;
  }

  private forget(entry: RelayRung): void {
    entry.inIdx = null;
    entry.lastFrameAt = null;
    entry.fan.reset();
    this.deps.fed?.(entry.fan, null);
  }

  /** `kid` gets the source's `rung`, once the source announced it. */
  private openForward(kid: string, rung: FramesRung): void {
    const entry = this.rungs.get(rung);
    if (!entry?.announce || entry.inIdx === null) return;
    this.deps.openOut(kid, forwardKey(this.source, rung), entry.announce, entry.fan);
  }

  /** Ask the source for every rung a child wants (main when none asked). */
  private askUp(): void {
    const want = framesWantOfRungs(this.router.wanted()) ?? "main";
    if (want === this.askedUp) return;
    const link = this.deps.link(this.source);
    if (!link) return;
    link.sendRung(this.source, want);
    this.askedUp = want;
    // A rung no longer asked for goes quiet on purpose: its old frame time says nothing later.
    if (want === "main") {
      this.smallGone = false;
      for (const [rung, entry] of this.rungs)
        if (rung !== FRAMES_RUNG_MAIN) entry.lastFrameAt = null;
    }
  }
}

/** The slot a source's stream takes: small, or main for main and a share. */
function slotOf(rung: FramesRung): FramesRung {
  return rung === FRAMES_RUNG_SMALL ? FRAMES_RUNG_SMALL : FRAMES_RUNG_MAIN;
}

export function announceOf(stream: FramesInStream): FramesStreamAnnounce {
  const { idx: _idx, ...announce } = stream;
  return announce;
}

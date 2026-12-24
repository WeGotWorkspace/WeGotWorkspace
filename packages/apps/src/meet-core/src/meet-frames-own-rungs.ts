import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesFan } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesLink, FramesStreamAnnounce } from "@/lib/rtc/frames/frames-link";
import {
  FRAMES_RUNG_MAIN,
  FRAMES_RUNG_SMALL,
  FramesRungRouter,
  FramesSmallRungSwitch,
} from "@/lib/rtc/frames/frames-rung";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The sender role's camera rungs (#2638): each rung is its own stream, with
 * its own fan-out and link key (`cam`, `cam:1`). A `FramesRungRouter` gives
 * each target the rungs it asked for, make before break, and drives
 * `FramesSmallRungSwitch`, which opens the small encoder while some target
 * wants it and closes it 5 s after nobody does.
 */

const ownKey = (rung: FramesRung): string => (rung === FRAMES_RUNG_MAIN ? "cam" : `cam:${rung}`);

const CAMERA_RUNGS: readonly FramesRung[] = [FRAMES_RUNG_MAIN, FRAMES_RUNG_SMALL];

export type MeetFramesOwnRungsDeps = {
  now(): number;
  link(id: string): FramesLink | undefined;
  /** Make sure `id` gets stream `key`: announced on its link and added to `fan`. */
  openOut(id: string, key: string, announce: FramesStreamAnnounce, fan: FramesFan): void;
  newFan(askUpstream: () => void): FramesFan;
  /** A keyframe of `rung` from the encoder. */
  requestKey(rung: FramesRung): void;
  /** Open or close the small rung's encoder. */
  setSmall(on: boolean): void;
};

export class MeetFramesOwnRungs {
  private readonly fans: Map<FramesRung, FramesFan>;
  /** Each rung's announce, from its latest frame. */
  private readonly announces = new Map<FramesRung, FramesStreamAnnounce>();
  private readonly router: FramesRungRouter;
  private readonly smallSwitch: FramesSmallRungSwitch;
  /** What each target asked for, kept while the small rung is blocked. */
  private readonly asked = new Map<string, FramesRung[]>();
  private smallBlocked = false;

  constructor(private readonly deps: MeetFramesOwnRungsDeps) {
    const fans = new Map<FramesRung, FramesFan>(
      CAMERA_RUNGS.map((rung) => [rung, deps.newFan(() => deps.requestKey(rung))]),
    );
    this.fans = fans;
    this.router = new FramesRungRouter({
      add: (id, rung) => this.open(id, rung),
      remove: (id, rung) => {
        fans.get(rung)?.remove(id);
        deps.link(id)?.closeOut(ownKey(rung));
      },
      waitingForKey: (id, rung) => fans.get(rung)?.get(id)?.waitingForKey ?? true,
      onWanted: (rungs) => this.smallSwitch.setWanted(rungs.has(FRAMES_RUNG_SMALL), deps.now()),
    });
    this.smallSwitch = new FramesSmallRungSwitch({ setSmall: (on) => deps.setSmall(on) });
  }

  /** A new target, on `rungs` (what it asked before), else main. */
  addTarget(id: string, rungs: FramesRung[]): void {
    this.asked.set(id, rungs);
    this.router.addLink(id, this.allowed(rungs));
  }

  removeTarget(id: string): void {
    this.asked.delete(id);
    this.router.removeLink(id);
  }

  /** A `{t: "rung"}` from a target for this tab's camera. */
  setWant(id: string, rungs: FramesRung[]): void {
    this.asked.set(id, rungs);
    this.router.setWant(id, this.allowed(rungs));
  }

  /**
   * The send budget (#2936): a relay priced below the main rung carries that
   * one stream, so no target gets the small rung on top; one that asked for it
   * gets the main rung, which is no larger then. Unblocked, every target gets
   * what it asked for again.
   */
  blockSmall(blocked: boolean): void {
    if (blocked === this.smallBlocked) return;
    this.smallBlocked = blocked;
    if (blocked) this.router.lost(FRAMES_RUNG_SMALL);
    for (const [id, rungs] of this.asked) this.router.setWant(id, this.allowed(rungs));
  }

  private allowed(rungs: FramesRung[]): FramesRung[] {
    if (!this.smallBlocked) return rungs;
    const kept = rungs.filter((rung) => rung !== FRAMES_RUNG_SMALL);
    return kept.length > 0 ? kept : [FRAMES_RUNG_MAIN];
  }

  /** The rungs `id` gets now. */
  sending(id: string): FramesRung[] {
    return this.router.sending(id);
  }

  /**
   * One encoded frame, to every target that gets its rung. A share (rung 2,
   * #2639) has no small rung: it goes to every target on the main stream.
   */
  push(frame: FramesEncodedFrame, announce: FramesStreamAnnounce, targets: Iterable<string>): void {
    const share = frame.rung !== FRAMES_RUNG_MAIN && frame.rung !== FRAMES_RUNG_SMALL;
    const rung = share ? FRAMES_RUNG_MAIN : frame.rung;
    const fan = this.fans.get(rung);
    if (!fan) return;
    this.announces.set(rung, announce);
    for (const id of targets) {
      if (share || this.router.sending(id).includes(rung)) this.open(id, rung);
    }
    fan.push(frame);
    // A switch of rung ends on a link once the new rung's keyframe went out there.
    this.router.settle();
  }

  /** Key ask timers. */
  tick(): void {
    for (const fan of this.fans.values()) fan.tick();
  }

  /** About once per second: the small rung's linger. */
  slowTick(now: number): void {
    this.smallSwitch.tick(now);
  }

  linkClosed(id: string): void {
    for (const fan of this.fans.values()) fan.remove(id);
  }

  /** The small encoder closed: its retained keyframe and announce no longer fit. */
  smallClosed(): void {
    this.announces.delete(FRAMES_RUNG_SMALL);
    this.fans.get(FRAMES_RUNG_SMALL)?.reset();
  }

  /** The encoder stopped the small rung on its own: every target on it goes back to main. */
  smallStopped(): void {
    this.smallSwitch.stopped();
    this.router.lost(FRAMES_RUNG_SMALL);
  }

  /** The encoder stopped: close every outgoing stream; targets and their wants stay. */
  closeStreams(): void {
    for (const [rung, fan] of this.fans) {
      for (const id of fan.ids()) this.deps.link(id)?.closeOut(ownKey(rung));
      fan.clear();
    }
    this.announces.clear();
  }

  /** Targets frames go to now, over both rungs. */
  links(): string[] {
    const ids = new Set<string>();
    for (const fan of this.fans.values()) for (const id of fan.ids()) ids.add(id);
    return [...ids];
  }

  get keyAsks(): FramesFan["upstreamStats"] {
    return { ...(this.fans.get(FRAMES_RUNG_MAIN) as FramesFan).upstreamStats };
  }

  /** `id` gets this tab's `rung`, once that rung has an announce. */
  private open(id: string, rung: FramesRung): void {
    const announce = this.announces.get(rung);
    const fan = this.fans.get(rung);
    if (announce && fan) this.deps.openOut(id, ownKey(rung), announce, fan);
  }
}

import { useEffect, useRef, useState, type RefObject } from "react";
import { rtcDecodeHealth } from "@/lib/rtc/decode-health";
import { meetTuningAllowed } from "@/meet-core/src/meet-visible-tiles";
import {
  MEET_TILE_BUDGET_TUNING,
  initialMeetTileBudget,
  meetTileBudgetFloor,
  nextMeetTileBudget,
  readMeetTileBudgetDevice,
  startMeetTileBudget,
  type MeetTileBudgetSample,
} from "@/meet-core/src/meet-tile-budget";

/**
 * Development and tuning builds keep the last samples on
 * `window.__wgwMeetTileBudget`, so a real-device test can read why the budget
 * moved.
 */
const TRACE_KEEP = 40;

type TraceEntry = { at: number; sample: MeetTileBudgetSample; budget: number };

function trace(entry: TraceEntry): void {
  if (!meetTuningAllowed()) return;
  const host = globalThis as { __wgwMeetTileBudget?: TraceEntry[] };
  const list = (host.__wgwMeetTileBudget ??= []);
  list.push(entry);
  if (list.length > TRACE_KEEP) list.splice(0, list.length - TRACE_KEEP);
}

/** How long each sample watches the page's own frames (requestAnimationFrame). */
const PROBE_MS = 1000;

type Frames = { decoded: number; dropped: number };

/** The worse drop share of two sources, each counted only with enough frames. */
function worseOf(a: Frames, b: Frames): Frames {
  const ratio = (f: Frames) => {
    const total = f.decoded + f.dropped;
    return total >= MEET_TILE_BUDGET_TUNING.minFrames ? f.dropped / total : -1;
  };
  return ratio(b) > ratio(a) ? b : a;
}

/**
 * Frames the browser drew or dropped in every `<video>` of the stage since the
 * last read (`getVideoPlaybackQuality`, a counter the browser keeps anyway).
 * Works the same for both video paths: both end in a `<video>` element.
 */
function readDrawn(root: HTMLElement | null, seen: WeakMap<HTMLVideoElement, Frames>): Frames {
  const out = { decoded: 0, dropped: 0 };
  for (const video of root?.querySelectorAll("video") ?? []) {
    const quality = video.getVideoPlaybackQuality?.();
    if (!quality) continue;
    const before = seen.get(video);
    const total = quality.totalVideoFrames;
    const dropped = quality.droppedVideoFrames;
    seen.set(video, { decoded: total, dropped });
    if (!before || total < before.decoded) continue;
    out.dropped += Math.max(0, dropped - before.dropped);
    out.decoded += Math.max(0, total - before.decoded - (dropped - before.dropped));
  }
  return out;
}

/**
 * The page's own frame rate and its longest gap between frames, over a short
 * window. A main thread that is busy decoding or laying out shows both.
 */
function probeMainThread(
  ms: number,
  cancelled: () => boolean,
): Promise<{ fps: number; gap: number } | null> {
  if (typeof requestAnimationFrame !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    let first = -1;
    let last = -1;
    let frames = 0;
    let gap = 0;
    const step = (at: number) => {
      if (cancelled()) return resolve(null);
      if (first < 0) first = at;
      else {
        frames += 1;
        gap = Math.max(gap, at - last);
      }
      last = at;
      if (at - first >= ms) {
        resolve({ fps: (frames * 1000) / Math.max(1, at - first), gap });
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/**
 * How many remote video tiles this device may show at once (#2815). Starts
 * from a guess about the device and follows the call: every
 * `MEET_TILE_BUDGET_TUNING.sampleMs` it reads the stats the call already
 * collected (no stats read of its own) and watches the page for one second.
 * Samples are skipped while the tab is hidden: nothing is drawn then.
 */
export function useMeetTileBudget(options: {
  active: boolean;
  /** The stage, whose `<video>` elements are read. */
  root: HTMLElement | null;
  /** Remote video tiles on screen now. */
  shownRef: RefObject<number>;
  /**
   * Whether a new budget may show now. The grid never re-pages under the
   * user's eyes: it waits for page one and a quiet moment, and a held change
   * applies on a later sample.
   */
  canApplyRef?: RefObject<() => boolean>;
}): number {
  const { active, root, shownRef, canApplyRef } = options;
  const [device] = useState(readMeetTileBudgetDevice);
  const [budget, setBudget] = useState(() => initialMeetTileBudget(device));
  const stateRef = useRef(startMeetTileBudget(budget, Date.now(), meetTileBudgetFloor(device)));

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const seen = new WeakMap<HTMLVideoElement, Frames>();
    // Counts from before this stage mounted say nothing about it.
    rtcDecodeHealth.take();
    readDrawn(root, seen);
    const sample = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        rtcDecodeHealth.take();
        return;
      }
      const page = await probeMainThread(PROBE_MS, () => stopped);
      if (stopped) return;
      const decode = rtcDecodeHealth.take();
      const frames = worseOf(decode, readDrawn(root, seen));
      const next: MeetTileBudgetSample = {
        ...frames,
        queueMax: decode.queueMax,
        drawnFps: page?.fps ?? null,
        lagMs: page?.gap ?? null,
        shown: shownRef.current ?? 0,
      };
      const now = Date.now();
      const candidate = nextMeetTileBudget(stateRef.current, next, now);
      // A change the grid cannot show yet stays unapplied: the state keeps the
      // shown budget, so a held change neither steps again nor spends its
      // settle window before the tiles actually change.
      if (candidate.budget !== stateRef.current.budget) {
        if (!(canApplyRef?.current?.() ?? true)) {
          trace({ at: now, sample: next, budget: stateRef.current.budget });
          return;
        }
        setBudget(candidate.budget);
      }
      stateRef.current = candidate;
      trace({ at: now, sample: next, budget: candidate.budget });
    };
    const id = window.setInterval(() => void sample(), MEET_TILE_BUDGET_TUNING.sampleMs);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [active, root, shownRef, canApplyRef]);

  return budget;
}

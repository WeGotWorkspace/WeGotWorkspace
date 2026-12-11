import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import {
  MEET_VISIBLE_TILES_OVERRIDE_EVENT,
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  MEET_VISIBLE_TILES_TUNING,
  meetDeviceClassForWidth,
  meetEveryoneFits,
  meetTuningAllowed,
  meetTilesPerPage,
  meetVisibleTilesOverride,
  nextMeetSpeechTurn,
  selectMeetVisibleTiles,
  type MeetDeviceClass,
  type MeetSpeechTurn,
} from "@/meet-core/src/meet-visible-tiles";

/** Device class of the call stage, from its own width (a side column on a laptop counts as a phone). */
export function useMeetStageDeviceClass(element: HTMLElement | null): MeetDeviceClass {
  // Start from the window (the stage is never wider), so a phone does not
  // mount (and resume) every remote tile before the first measurement.
  const [deviceClass, setDeviceClass] = useState<MeetDeviceClass>(() =>
    typeof window === "undefined" ? "desktop" : meetDeviceClassForWidth(window.innerWidth),
  );
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setDeviceClass(meetDeviceClassForWidth(width));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [element]);
  return deviceClass;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * A real-device tuning override (#2466) applies at once, also while nobody
 * speaks: from this tab's setter, or from another tab (the `storage` event).
 * A key set by hand in this tab is caught by the tick within `tickMs`.
 */
function useMeetVisibleTilesOverrideEvents(bump: (update: (n: number) => number) => void): void {
  useEffect(() => {
    const changed = () => bump((n) => n + 1);
    window.addEventListener(MEET_VISIBLE_TILES_OVERRIDE_EVENT, changed);
    return () => window.removeEventListener(MEET_VISIBLE_TILES_OVERRIDE_EVENT, changed);
  }, [bump]);

  useEffect(() => {
    if (!meetTuningAllowed()) return;
    let seen = meetVisibleTilesOverride();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== MEET_VISIBLE_TILES_OVERRIDE_KEY) return;
      const now = meetVisibleTilesOverride();
      if (now === seen) return;
      seen = now;
      bump((n) => n + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [bump]);
}

/**
 * The remote people that get a video tile on this device (#2465), from the
 * speech levels this stage already samples. Re-checks on a short tick while
 * someone is audio only, so holds expire without a new level sample.
 */
export function useMeetVisibleTiles(options: {
  remoteIds: readonly string[];
  levels: Readonly<Record<string, number>>;
  /**
   * Latest levels, updated on every speech sample even when `levels` did not
   * change. While people are audio only, the speech clock reads it each sample.
   */
  levelsRef?: RefObject<Readonly<Record<string, number>>>;
  /** The pinned person and the presenter, always shown. */
  mandatory: readonly string[];
  /** A featured remote (pin or share) is one of them, so it takes one slot. */
  deviceClass: MeetDeviceClass;
  /** This device's tile budget (#2815); absent: only the stage size limits. */
  budget?: number;
}): string[] {
  const { remoteIds, levels, levelsRef, mandatory, deviceClass } = options;
  const limit = meetTilesPerPage(deviceClass, options.budget ?? Number.POSITIVE_INFINITY);
  const speechRef = useRef<Record<string, MeetSpeechTurn>>({});
  const shownSinceRef = useRef<Record<string, number>>({});
  const visibleRef = useRef<string[]>([]);
  const [visible, setVisible] = useState<string[]>(() => remoteIds.slice(0, limit));
  const [tick, setTick] = useState(0);

  const overflow = !meetEveryoneFits(remoteIds.length, limit);
  // Where tuning is allowed the tick also runs while everyone fits, and only
  // re-renders when the override changed (a key set by hand fires no event).
  const override = meetVisibleTilesOverride();
  const tuning = meetTuningAllowed();
  useEffect(() => {
    if (!overflow && !tuning) return;
    const id = window.setInterval(() => {
      // With `levelsRef` the per-sample clock below re-checks holds without a render.
      const recheck = overflow && !levelsRef;
      if (recheck || meetVisibleTilesOverride() !== override) setTick((n) => n + 1);
    }, MEET_VISIBLE_TILES_TUNING.tickMs);
    return () => window.clearInterval(id);
  }, [overflow, tuning, override, levelsRef]);

  useMeetVisibleTilesOverrideEvents(setTick);

  const remoteKey = remoteIds.join("|");
  const mandatoryKey = mandatory.join("|");
  const decide = (sampled: Readonly<Record<string, number>>) => {
    const now = Date.now();
    const ids = remoteKey ? remoteKey.split("|") : [];
    const speech: Record<string, MeetSpeechTurn> = {};
    for (const id of ids) {
      const speaking = (sampled[id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON;
      speech[id] = nextMeetSpeechTurn(speechRef.current[id], speaking, now);
    }
    speechRef.current = speech;
    const next = selectMeetVisibleTiles({
      remoteIds: ids,
      limit,
      mandatory: mandatoryKey ? mandatoryKey.split("|") : [],
      speech,
      previous: visibleRef.current,
      shownSince: shownSinceRef.current,
      now,
    });
    const shownSince: Record<string, number> = {};
    for (const id of next) shownSince[id] = shownSinceRef.current[id] ?? now;
    shownSinceRef.current = shownSince;
    if (!sameIds(visibleRef.current, next)) {
      visibleRef.current = next;
      setVisible(next);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;

  useEffect(() => {
    decideRef.current(levelsRef?.current ?? levels);
  }, [levels, levelsRef, limit, mandatoryKey, remoteKey, tick]);

  // The levels object changes only when someone starts or stops speaking, which
  // is too coarse for the speech clock (a gap of 400 ms, a promotion of 500 ms).
  // Feed it every speech sample; the set is only stored when it changes.
  useEffect(() => {
    if (!overflow || !levelsRef) return;
    const id = window.setInterval(
      () => decideRef.current(levelsRef.current ?? {}),
      MEET_MINI_PLAYER_LEVEL_SAMPLE_MS,
    );
    return () => window.clearInterval(id);
  }, [overflow, levelsRef]);

  // Everyone fits (never one person hidden): no decision to wait for.
  // Otherwise the last decision, without people who left.
  if (!overflow) return [...remoteIds];
  return visible.filter((id) => remoteIds.includes(id)).slice(0, limit);
}

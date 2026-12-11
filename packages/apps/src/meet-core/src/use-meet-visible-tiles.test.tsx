/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { useMeetVisibleTiles } from "@/meet-core/src/use-meet-visible-tiles";
import {
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  MEET_VISIBLE_TILES_TUNING,
  setMeetVisibleTilesOverride,
} from "@/meet-core/src/meet-visible-tiles";

const remoteIds = ["a", "b", "c", "d", "e"];
const levels = {};
const mandatory: string[] = [];

describe("useMeetVisibleTiles tuning override", () => {
  beforeEach(() => {
    localStorage.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
  });
  afterEach(() => {
    localStorage.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
  });

  const render = () =>
    renderHook(() => useMeetVisibleTiles({ remoteIds, levels, mandatory, deviceClass: "phone" }));

  it("picks up the setter in the same tab", () => {
    const { result } = render();
    expect(result.current).toEqual(remoteIds);
    act(() => {
      setMeetVisibleTilesOverride(2);
    });
    expect(result.current).toEqual(["a", "b"]);
    act(() => {
      setMeetVisibleTilesOverride(null);
    });
    expect(result.current).toEqual(remoteIds);
  });

  it("picks up a storage event for the key", () => {
    const { result } = render();
    localStorage.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "2");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: MEET_VISIBLE_TILES_OVERRIDE_KEY }));
    });
    expect(result.current).toEqual(["a", "b"]);
  });

  it("picks up a key set by hand in this tab on the next tick", () => {
    vi.useFakeTimers();
    try {
      const { result } = render();
      expect(result.current).toEqual(remoteIds);
      localStorage.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "2");
      act(() => {
        vi.advanceTimersByTime(MEET_VISIBLE_TILES_TUNING.tickMs);
      });
      expect(result.current).toEqual(["a", "b"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useMeetVisibleTiles speech cadence", () => {
  it("keeps a turn through a dip inside speechGapMs and promotes after promoteAfterMs", () => {
    vi.useFakeTimers();
    try {
      const ids = ["a", "b", "c", "d", "e", "f", "g"];
      const stable = {};
      const levelsRef = { current: {} as Record<string, number> };
      const { result } = renderHook(() =>
        useMeetVisibleTiles({
          remoteIds: ids,
          levels: stable,
          levelsRef,
          mandatory: [],
          deviceClass: "phone",
          budget: 4,
        }),
      );
      expect(result.current).toEqual(["a", "b", "c", "d"]);
      // Let the minimum shown time pass, so "g" has to earn a slot.
      act(() => {
        vi.advanceTimersByTime(
          MEET_VISIBLE_TILES_TUNING.minShownMs + MEET_VISIBLE_TILES_TUNING.holdMs,
        );
      });
      const sample = (value: number, ms: number) => {
        levelsRef.current = { g: value };
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      };
      sample(1, MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 3);
      // A dip shorter than speechGapMs, then speech again: the turn keeps its start.
      sample(0, MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 3);
      sample(1, MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 2);
      expect(result.current).toContain("g");
    } finally {
      vi.useRealTimers();
    }
  });
});

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { MEET_VISIBLE_TILES_TUNING } from "@/meet-core/src/meet-visible-tiles";
import { useMeetCallGridOrder } from "@/meet-core/src/use-meet-call-grid-order";

const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useMeetCallGridOrder", () => {
  it("gives everyone a place, in join order", () => {
    const levelsRef = { current: {} };
    const { result } = renderHook(() =>
      useMeetCallGridOrder({ remoteIds: ids, firstScreen: 4, pinnedId: null, levelsRef }),
    );
    expect(result.current).toEqual(ids);
  });

  it("moves someone who keeps speaking onto the first screen", () => {
    vi.useFakeTimers();
    const levelsRef = { current: {} as Record<string, number> };
    const { result } = renderHook(() =>
      useMeetCallGridOrder({ remoteIds: ids, firstScreen: 4, pinnedId: null, levelsRef }),
    );
    levelsRef.current = { i: 1 };
    // A short sound does not move tiles.
    act(() => {
      vi.advanceTimersByTime(MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 2);
    });
    expect(result.current.slice(0, 4)).not.toContain("i");
    act(() => {
      vi.advanceTimersByTime(MEET_VISIBLE_TILES_TUNING.promoteAfterMs);
    });
    expect(result.current.slice(0, 4)).toContain("i");
    expect([...result.current].sort()).toEqual([...ids].sort());
  });

  it("keeps the pinned person on the first screen", () => {
    const levelsRef = { current: {} };
    const { result } = renderHook(() =>
      useMeetCallGridOrder({ remoteIds: ids, firstScreen: 4, pinnedId: "i", levelsRef }),
    );
    expect(result.current.slice(0, 4)).toContain("i");
  });
});

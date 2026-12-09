/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMeetVisibleTiles } from "@/meet-core/src/use-meet-visible-tiles";
import {
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  MEET_VISIBLE_TILES_TUNING,
} from "@/meet-core/src/meet-visible-tiles";

const remoteIds = ["a", "b", "c", "d", "e"];
const levels = {};
const mandatory: string[] = [];

describe("useMeetVisibleTiles tuning override", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
  });
  afterEach(() => {
    localStorage.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
    vi.useRealTimers();
  });

  const render = () =>
    renderHook(() => useMeetVisibleTiles({ remoteIds, levels, mandatory, deviceClass: "phone" }));

  it("picks up a same-tab localStorage write without the setter", () => {
    const { result } = render();
    expect(result.current).toEqual(remoteIds);
    localStorage.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "2");
    act(() => {
      vi.advanceTimersByTime(MEET_VISIBLE_TILES_TUNING.tickMs);
    });
    expect(result.current).toEqual(["a", "b"]);
  });

  it("picks up a storage event for the key", () => {
    const { result } = render();
    localStorage.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "2");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: MEET_VISIBLE_TILES_OVERRIDE_KEY }));
    });
    expect(result.current).toEqual(["a", "b"]);
  });
});

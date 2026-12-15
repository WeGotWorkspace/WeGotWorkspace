/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useMeetVisibleTilesOverrideEvents } from "@/meet-core/src/use-meet-stage-device-class";
import {
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  setMeetVisibleTilesOverride,
} from "@/meet-core/src/meet-visible-tiles";

function useOverrideTicks(): number {
  const [tick, setTick] = useState(0);
  useMeetVisibleTilesOverrideEvents(setTick);
  return tick;
}

describe("useMeetVisibleTilesOverrideEvents", () => {
  afterEach(() => {
    localStorage.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
  });

  it("re-renders on the setter in the same tab", () => {
    const { result } = renderHook(useOverrideTicks);
    act(() => {
      setMeetVisibleTilesOverride(2);
    });
    expect(result.current).toBe(1);
    act(() => {
      setMeetVisibleTilesOverride(null);
    });
    expect(result.current).toBe(2);
  });

  it("re-renders on a storage event that changes the key, not on others", () => {
    const { result } = renderHook(useOverrideTicks);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "something-else" }));
    });
    expect(result.current).toBe(0);
    localStorage.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "2");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: MEET_VISIBLE_TILES_OVERRIDE_KEY }));
    });
    expect(result.current).toBe(1);
  });
});

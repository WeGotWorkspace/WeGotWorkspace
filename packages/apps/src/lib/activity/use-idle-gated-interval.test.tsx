/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIdleGatedInterval } from "./use-idle-gated-interval";
import { resetUserActivityForTests, USER_IDLE_AFTER_MS } from "./user-activity";

describe("useIdleGatedInterval (#2284)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetUserActivityForTests(Date.now());
  });
  afterEach(() => {
    resetUserActivityForTests();
    vi.useRealTimers();
  });

  it("ticks while the user is active", () => {
    const tick = vi.fn();
    renderHook(() => useIdleGatedInterval(tick, 60_000, true));
    vi.advanceTimersByTime(60_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("rests while idle and ticks at once on the first input", () => {
    const tick = vi.fn();
    renderHook(() => useIdleGatedInterval(tick, 60_000, true));
    vi.advanceTimersByTime(USER_IDLE_AFTER_MS);
    tick.mockClear();
    vi.advanceTimersByTime(180_000);
    expect(tick).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("keeps ticking while idle when pausing is off", () => {
    const tick = vi.fn();
    renderHook(() => useIdleGatedInterval(tick, 60_000, false));
    vi.advanceTimersByTime(USER_IDLE_AFTER_MS + 120_000);
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});

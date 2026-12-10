// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatMeetElapsed, useMeetElapsedLabel } from "@/meet-core/src/use-meet-elapsed-label";

describe("formatMeetElapsed", () => {
  it("shows minutes and seconds, and hours from one hour on", () => {
    expect(formatMeetElapsed(0)).toBe("00:00");
    expect(formatMeetElapsed(134.9)).toBe("02:14");
    expect(formatMeetElapsed(3725)).toBe("1:02:05");
    expect(formatMeetElapsed(-3)).toBe("00:00");
  });
});

describe("useMeetElapsedLabel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("ticks once a second from the start time", () => {
    const startedAt = Date.now() - 59_000;
    const { result } = renderHook(() => useMeetElapsedLabel(startedAt));
    expect(result.current).toBe("00:59");
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe("01:00");
  });

  it("stays at zero without a start and does not tick", () => {
    const { result } = renderHook(() => useMeetElapsedLabel(null));
    act(() => vi.advanceTimersByTime(5000));
    expect(result.current).toBe("00:00");
    expect(vi.getTimerCount()).toBe(0);
  });
});

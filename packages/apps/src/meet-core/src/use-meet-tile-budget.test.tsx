import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rtcDecodeHealth } from "@/lib/rtc/decode-health";
import { MEET_TILE_BUDGET_TUNING as T } from "@/meet-core/src/meet-tile-budget";
import { useMeetTileBudget } from "@/meet-core/src/use-meet-tile-budget";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** One sample period with heavy drops on one source. */
async function badSample(decoded: { n: number }): Promise<void> {
  decoded.n += 100;
  rtcDecodeHealth.note("peer", { decoded: decoded.n, dropped: decoded.n });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(T.sampleMs);
  });
}

describe("useMeetTileBudget", () => {
  it("holds a lower budget until the grid may re-page, then applies it", async () => {
    vi.useFakeTimers();
    // No page probe in this test: the decode drops alone decide.
    vi.stubGlobal("requestAnimationFrame", undefined);
    // A fixed core count keeps the starting budget (9) the same on every machine.
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(4);
    const shownRef = { current: 9 };
    let allowed = false;
    const canApplyRef = { current: () => allowed };
    const { result } = renderHook(() =>
      useMeetTileBudget({ active: true, root: null, shownRef, canApplyRef }),
    );
    const start = result.current;
    expect(start).toBeGreaterThan(2);
    const decoded = { n: 0 };
    rtcDecodeHealth.note("peer", { decoded: 0, dropped: 0 });
    // Past the settle window, then two bad samples in a row.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(T.settleMs);
    });
    await badSample(decoded);
    await badSample(decoded);
    await badSample(decoded);
    // Held across more settle windows: the state must not step again.
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(T.settleMs);
      });
      await badSample(decoded);
      await badSample(decoded);
    }
    expect(result.current, "the user is on page two: no change under their eyes").toBe(start);

    allowed = true;
    await badSample(decoded);
    expect(result.current, "one step from the shown budget, not several").toBe(start - 2);
  });
});

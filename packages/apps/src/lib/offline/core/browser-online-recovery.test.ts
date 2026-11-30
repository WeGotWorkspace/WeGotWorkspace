// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConnectivitySnapshot,
  reportReachability,
  resetConnectivityHubForTests,
  subscribeBrowserOnline,
} from "@/lib/offline/core/browser-online";
import {
  RECOVERY_TURN_FIRST_DELAY_MS,
  RECOVERY_TURN_SPACING_MS,
  claimRecoveryDelayMs,
} from "@/lib/traffic/recovery-turn";

function setVisibility(state: "visible" | "hidden") {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
}

describe("recovery turns (#2284)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    window.localStorage.clear();
  });

  afterEach(() => {
    resetConnectivityHubForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hands out one turn per tab, a spacing apart", async () => {
    const delays = [];
    for (let tab = 0; tab < 4; tab += 1) delays.push(await claimRecoveryDelayMs());
    expect(delays[0]).toBeGreaterThanOrEqual(RECOVERY_TURN_FIRST_DELAY_MS);
    for (let tab = 1; tab < delays.length; tab += 1) {
      expect(delays[tab]! - delays[tab - 1]!).toBe(RECOVERY_TURN_SPACING_MS);
    }
  });

  it("a visible tab is back at once", async () => {
    setVisibility("visible");
    const unsubscribe = subscribeBrowserOnline(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("offline"));
    expect(getConnectivitySnapshot()).toBe(false);
    reportReachability(true);
    expect(getConnectivitySnapshot()).toBe(true);
    unsubscribe();
  });

  it("a hidden tab waits for its turn, and a tab shown meanwhile is back at once", async () => {
    setVisibility("visible");
    const unsubscribe = subscribeBrowserOnline(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("offline"));
    setVisibility("hidden");
    reportReachability(true);
    await vi.advanceTimersByTimeAsync(RECOVERY_TURN_FIRST_DELAY_MS - 1);
    expect(getConnectivitySnapshot()).toBe(false);
    // Earlier tests in this file already took turns from the same in-memory schedule.
    await vi.advanceTimersByTimeAsync(RECOVERY_TURN_SPACING_MS * 5);
    expect(getConnectivitySnapshot()).toBe(true);

    window.dispatchEvent(new Event("offline"));
    reportReachability(true);
    expect(getConnectivitySnapshot()).toBe(false);
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(getConnectivitySnapshot()).toBe(true);
    unsubscribe();
  });

  it("a connection lost again while waiting cancels the turn", async () => {
    setVisibility("visible");
    const unsubscribe = subscribeBrowserOnline(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("offline"));
    setVisibility("hidden");
    reportReachability(true);
    window.dispatchEvent(new Event("offline"));
    await vi.advanceTimersByTimeAsync(RECOVERY_TURN_SPACING_MS * 3);
    expect(getConnectivitySnapshot()).toBe(false);
    unsubscribe();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISCONNECT_RESTART_MS,
  IceRecovery,
  REBUILD_AFTER_MS,
  REBUILD_MAX_MS,
  SIGNALING_BACK_MIN_AGE_MS,
} from "@/lib/rtc/session/ice-recovery";

/** The rebuild watchdog (#2937): a link still down after its deadline gets a new connection. */
function watchdog(options: { initiator?: boolean; ageMs?: number } = {}) {
  const connected = new Set<string>();
  const rebuild = vi.fn();
  const restartIce = vi.fn();
  const recovery = new IceRecovery({
    isInitiator: () => options.initiator ?? true,
    remoteNet: () => "unknown",
    localNet: () => undefined,
    alreadyRequested: () => false,
    markRequested: () => undefined,
    restartIce,
    requestRelay: vi.fn(),
    resetRelayFallback: vi.fn(),
    isConnected: (id) => connected.has(id),
    rebuild,
    connectionAgeMs: () => options.ageMs,
  });
  return { recovery, rebuild, restartIce, connected };
}

describe("IceRecovery rebuild", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rebuilds a pair still down after its offer, then backs off", () => {
    const { recovery, rebuild } = watchdog();
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS - 1);
    expect(rebuild).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    // The new offer does not shorten the next, doubled deadline.
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 2 - 1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(rebuild).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(REBUILD_MAX_MS * 4);
    // 48 s, then the 60 s cap.
    expect(rebuild).toHaveBeenCalledTimes(
      2 + 1 + Math.floor((REBUILD_MAX_MS * 4 - 48_000) / 60_000),
    );
  });

  it("keeps backing off when the rebuild drops the pair first, as the mesh does", () => {
    const { recovery, rebuild } = watchdog();
    rebuild.mockImplementation((id: string) => recovery.forget(id));
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 2 - 1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("leaves a pair that connects in time, and starts over after a later drop", () => {
    const { recovery, rebuild, restartIce, connected } = watchdog();
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
    connected.add("peer-a");
    recovery.onConnected("peer-a");
    vi.advanceTimersByTime(REBUILD_MAX_MS * 2);
    expect(rebuild).toHaveBeenCalledTimes(1);
    // The simple case keeps its ICE restart first; the rebuild deadline is the first one again.
    connected.delete("peer-a");
    recovery.onDisconnected("peer-a");
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(restartIce).toHaveBeenCalledWith("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("never rebuilds on the answering side", () => {
    const { recovery, rebuild } = watchdog({ initiator: false });
    recovery.onSignaled("peer-a");
    recovery.restartAll(["peer-a"]);
    recovery.onSignalingBack(["peer-a"]);
    vi.advanceTimersByTime(REBUILD_MAX_MS * 3);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("gives an applied relay its full try before a rebuild", () => {
    const { recovery, rebuild } = watchdog();
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS - 1_000);
    recovery.onRelayApplied("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS - 1);
    expect(rebuild).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  it("rebuilds stuck pairs at once when signaling is back, but not young ones", () => {
    const old = watchdog({ ageMs: SIGNALING_BACK_MIN_AGE_MS + 1 });
    old.recovery.onSignaled("peer-a");
    // Two backed-off rebuilds while the network was gone.
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 3);
    expect(old.rebuild).toHaveBeenCalledTimes(2);
    old.connected.add("peer-b");
    old.recovery.onSignalingBack(["peer-a", "peer-b"]);
    expect(old.rebuild).toHaveBeenCalledTimes(3);
    expect(old.rebuild).toHaveBeenLastCalledWith("peer-a");
    // The backoff starts over: this rebuild counts as the first.
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 2);
    expect(old.rebuild).toHaveBeenCalledTimes(4);

    const young = watchdog({ ageMs: 1_000 });
    young.recovery.onSignalingBack(["peer-a"]);
    expect(young.rebuild).not.toHaveBeenCalled();
  });

  it("forgets a pair that left", () => {
    const { recovery, rebuild } = watchdog();
    recovery.onSignaled("peer-a");
    recovery.forget("peer-a");
    vi.advanceTimersByTime(REBUILD_MAX_MS * 2);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("does nothing without a rebuild port (other channels)", () => {
    const recovery = new IceRecovery({
      isInitiator: () => true,
      remoteNet: () => "unknown",
      localNet: () => undefined,
      alreadyRequested: () => false,
      markRequested: () => undefined,
      restartIce: vi.fn(),
      requestRelay: vi.fn(),
      resetRelayFallback: vi.fn(),
    });
    recovery.onSignaled("peer-a");
    recovery.onSignalingBack(["peer-a"]);
    expect(() => vi.advanceTimersByTime(REBUILD_MAX_MS * 2)).not.toThrow();
  });
});

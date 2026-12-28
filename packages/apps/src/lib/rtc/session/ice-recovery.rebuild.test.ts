import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISCONNECT_RESTART_MS,
  IceRecovery,
  REBUILD_AFTER_MS,
  REBUILD_AFTER_SIGNALING_MS,
  REBUILD_FAILED_MS,
  REBUILD_MAX_MS,
  type RebuildLinkState,
} from "@/lib/rtc/session/ice-recovery";

/** The rebuild watchdog (#2937): a link still down after its deadline gets a new connection. */
function watchdog(options: { initiator?: boolean } = {}) {
  const connected = new Set<string>();
  const links = new Map<string, RebuildLinkState>();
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
    link: (id) => links.get(id),
  });
  return { recovery, rebuild, restartIce, connected, links };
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

  it("rebuilds broken pairs at once when signaling is back, and gives the rest a short deadline", () => {
    const { recovery, rebuild, links, connected } = watchdog();
    links.set("failed", { offerSending: false, broken: true });
    links.set("quiet", { offerSending: false, broken: false });
    links.set("up", { offerSending: false, broken: true });
    connected.add("up");
    for (const id of links.keys()) recovery.onSignaled(id);
    // Backed-off rebuilds while the network was gone: the next ones are far off.
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 3);
    rebuild.mockClear();
    recovery.onSignalingBack(["failed", "quiet", "up"]);
    expect(rebuild.mock.calls).toEqual([["failed"]]);
    // A signal of the quiet pair may have been lost: it is rebuilt soon, not in a minute.
    vi.advanceTimersByTime(REBUILD_AFTER_SIGNALING_MS);
    expect(rebuild.mock.calls).toEqual([["failed"], ["quiet"]]);
    // The backoff starts over for both: the next rebuild is the second one.
    rebuild.mockClear();
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 2);
    expect(rebuild.mock.calls.map(([id]) => id).sort()).toEqual(["failed", "quiet"]);
  });

  it("does not stack rebuilds while the last offer is still being sent", () => {
    const { recovery, rebuild, links } = watchdog();
    links.set("peer-a", { offerSending: true, broken: false });
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 10);
    expect(rebuild).not.toHaveBeenCalled();
    // The offer got out (late, after the outage) and the pair is still down.
    links.set("peer-a", { offerSending: false, broken: false });
    vi.advanceTimersByTime(REBUILD_AFTER_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a failed pair soon, also when the disconnect came first (frozen browser)", () => {
    const { recovery, rebuild, restartIce } = watchdog();
    // After a frozen browser: ICE says disconnected, the connection failed right after.
    recovery.onDisconnected("peer-a");
    recovery.onFailed("peer-a");
    vi.advanceTimersByTime(REBUILD_FAILED_MS);
    expect(restartIce).not.toHaveBeenCalled();
    expect(rebuild).toHaveBeenCalledTimes(1);
    // A rebuilt pair that fails again backs off as usual.
    recovery.onFailed("peer-a");
    vi.advanceTimersByTime(REBUILD_AFTER_MS * 2 - 1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("never rebuilds a failed pair on the answering side", () => {
    const { recovery, rebuild } = watchdog({ initiator: false });
    recovery.onFailed("peer-a");
    vi.advanceTimersByTime(REBUILD_MAX_MS * 2);
    expect(rebuild).not.toHaveBeenCalled();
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

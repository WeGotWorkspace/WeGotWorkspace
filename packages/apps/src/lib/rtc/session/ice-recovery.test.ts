import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IceRecovery,
  RELAY_ASK_MS,
  RELAY_ASK_PHP_MS,
  type IceRecoveryPorts,
} from "@/lib/rtc/session/ice-recovery";

function recoveryWith(relayWaitMs?: IceRecoveryPorts["relayWaitMs"]) {
  const requestRelay = vi.fn();
  const requested = new Set<string>();
  const recovery = new IceRecovery({
    isInitiator: () => true,
    remoteNet: () => "unknown",
    localNet: () => "unknown",
    alreadyRequested: (remoteId) => requested.has(remoteId),
    markRequested: (remoteId) => requested.add(remoteId),
    restartIce: vi.fn(),
    requestRelay,
    resetRelayFallback: vi.fn(),
    relayWaitMs,
  });
  return { recovery, requestRelay };
}

describe("IceRecovery relay wait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks after the default wait when the mesh gives no per-pair wait", () => {
    const { recovery, requestRelay } = recoveryWith();
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(RELAY_ASK_MS - 1);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(requestRelay).toHaveBeenCalledWith("peer-a", "timeout");
  });

  it("keeps 2 s for a pair on a presence link", () => {
    const { recovery, requestRelay } = recoveryWith(() => RELAY_ASK_MS);
    recovery.onSignaled("peer-link");
    vi.advanceTimersByTime(RELAY_ASK_MS);
    expect(requestRelay).toHaveBeenCalledWith("peer-link", "timeout");
  });

  it("waits 5 s for a pair that signals over PHP", () => {
    const { recovery, requestRelay } = recoveryWith(() => RELAY_ASK_PHP_MS);
    recovery.onSignaled("peer-php");
    vi.advanceTimersByTime(RELAY_ASK_PHP_MS - 1);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(requestRelay).toHaveBeenCalledWith("peer-php", "timeout");
  });

  it("does not ask when the pair connects within its wait", () => {
    const { recovery, requestRelay } = recoveryWith(() => RELAY_ASK_PHP_MS);
    recovery.onSignaled("peer-php");
    vi.advanceTimersByTime(RELAY_ASK_PHP_MS - 1_000);
    recovery.onConnected("peer-php");
    vi.advanceTimersByTime(RELAY_ASK_PHP_MS);
    expect(requestRelay).not.toHaveBeenCalled();
    recovery.dispose();
  });

  it("reads the wait again on fire: a pair that moved to PHP waits the rest", () => {
    let wait = RELAY_ASK_MS;
    const { recovery, requestRelay } = recoveryWith(() => wait);
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(1_000);
    wait = RELAY_ASK_PHP_MS; // the link offer fell back to PHP
    vi.advanceTimersByTime(RELAY_ASK_MS - 1_000);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RELAY_ASK_PHP_MS - RELAY_ASK_MS - 1);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(requestRelay).toHaveBeenCalledTimes(1);
  });

  it("uses the per-pair wait after an ICE restart too", () => {
    const { recovery, requestRelay } = recoveryWith(() => RELAY_ASK_PHP_MS);
    recovery.restartAll(["peer-php"]);
    vi.advanceTimersByTime(RELAY_ASK_MS);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RELAY_ASK_PHP_MS - RELAY_ASK_MS);
    expect(requestRelay).toHaveBeenCalledTimes(1);
  });
});

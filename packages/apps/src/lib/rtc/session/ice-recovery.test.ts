import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IceRecovery,
  RELAY_ASK_MS,
  RELAY_ASK_PHP_MS,
  type IceRecoveryPorts,
} from "@/lib/rtc/session/ice-recovery";
import { PEER_LINK_ANSWER_WAIT_MS } from "@/lib/rtc/session/peer-link-signal";

function recoveryWith(
  relayWaitMs?: IceRecoveryPorts["relayWaitMs"],
  isConnected?: IceRecoveryPorts["isConnected"],
) {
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
    isConnected,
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

  it("does not ask when a renegotiation re-arms the wait on a connected pair (#2804)", () => {
    const connected = new Set<string>();
    const { recovery, requestRelay } = recoveryWith(undefined, (id) => connected.has(id));
    recovery.onSignaled("peer-a");
    connected.add("peer-a");
    recovery.onConnected("peer-a");
    // A second offer/answer after the connection is up (a new sender, a data channel).
    recovery.onSignaled("peer-a");
    vi.advanceTimersByTime(RELAY_ASK_MS * 5);
    expect(requestRelay).not.toHaveBeenCalled();
  });

  it("still asks on failure while the wait would skip a connected pair", () => {
    const { recovery, requestRelay } = recoveryWith(undefined, () => true);
    recovery.onFailed("peer-a");
    expect(requestRelay).toHaveBeenCalledWith("peer-a", "failed");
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

  it("asks at 2 s when a link answer shortens the wait armed at 7.5 s", () => {
    let wait = PEER_LINK_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS;
    const { recovery, requestRelay } = recoveryWith(() => wait);
    recovery.onSignaled("peer-link");
    vi.advanceTimersByTime(300);
    wait = RELAY_ASK_MS; // the answer came back over the link
    vi.advanceTimersByTime(RELAY_ASK_MS - 300 - 1);
    expect(requestRelay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(requestRelay).toHaveBeenCalledTimes(1);
  });

  it("asks at once when a link answer lands after the 2 s mark", () => {
    let wait = PEER_LINK_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS;
    const { recovery, requestRelay } = recoveryWith(() => wait);
    recovery.onSignaled("peer-link");
    vi.advanceTimersByTime(2_100);
    expect(requestRelay).not.toHaveBeenCalled();
    wait = RELAY_ASK_MS;
    recovery.onWaitShortened("peer-link");
    expect(requestRelay).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(requestRelay).toHaveBeenCalledTimes(1);
  });

  it("asks 5 s after the PHP dial when the link offer falls back", () => {
    let wait = PEER_LINK_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS;
    const { recovery, requestRelay } = recoveryWith(() => wait);
    recovery.onSignaled("peer-link");
    vi.advanceTimersByTime(2_500);
    wait = RELAY_ASK_PHP_MS; // fell back to PHP at 2.5 s
    vi.advanceTimersByTime(7_500 - 2_500 - 1);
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

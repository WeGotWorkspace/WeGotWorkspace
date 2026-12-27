import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISCONNECT_RESTART_MS,
  IceRecovery,
  REBUILD_FAILED_MS,
  type RebuildLinkState,
} from "@/lib/rtc/session/ice-recovery";
import { HEAL_WAIT_MS, OfferGate } from "@/lib/rtc/session/offer-gate";

/** Recovery behind an offer gate (#2985): what a mesh does during and after an outage. */
function gated(options: { initiator?: boolean; linked?: string[] } = {}) {
  const connected = new Set<string>();
  const links = new Map<string, RebuildLinkState>();
  const kickPoll = vi.fn();
  const gate = new OfferGate({ kickPoll });
  const restartIce = vi.fn();
  const requestRelay = vi.fn();
  const rebuild = vi.fn();
  const failed = vi.fn();
  const dialFailed = vi.fn();
  const dialOk = vi.fn();
  const recovery = new IceRecovery({
    isInitiator: () => options.initiator ?? true,
    remoteNet: () => "unknown",
    localNet: () => "unknown",
    alreadyRequested: () => false,
    markRequested: () => undefined,
    restartIce,
    requestRelay,
    resetRelayFallback: vi.fn(),
    isConnected: (id) => connected.has(id),
    rebuild,
    link: (id) => links.get(id),
    failed,
    dialFailed,
    dialOk,
    gate,
  });
  // The pairs linked before: what follows is recovery, not a first dial.
  for (const id of options.linked ?? ["peer-a", "peer-b"]) recovery.onConnected(id);
  return {
    recovery,
    gate,
    connected,
    links,
    kickPoll,
    restartIce,
    requestRelay,
    rebuild,
    failed,
    dialFailed,
    dialOk,
  };
}

/** What a link going down looks like to the mesh: ICE disconnected, later failed. */
function stall(r: ReturnType<typeof gated>, seconds: number) {
  r.recovery.onDisconnected("peer-a");
  vi.advanceTimersByTime(12_000);
  r.links.set("peer-a", { offerSending: false, broken: true });
  r.recovery.onFailed("peer-a");
  vi.advanceTimersByTime(seconds * 1000 - 12_000);
}

describe("IceRecovery behind the offer gate (#2985)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes no offer, relay ask or rebuild while signaling is down", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    stall(r, 40);
    expect(r.restartIce).not.toHaveBeenCalled();
    expect(r.requestRelay).not.toHaveBeenCalled();
    expect(r.rebuild).not.toHaveBeenCalled();
    expect(r.failed).not.toHaveBeenCalled();
    expect(r.kickPoll).toHaveBeenCalled();
  });

  it("makes no offer after the resume when the link heals by itself", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    stall(r, 40);
    // Resume: the hanging poll answers, the link is back within a second.
    r.gate.noteOk();
    vi.advanceTimersByTime(30);
    r.connected.add("peer-a");
    r.recovery.onConnected("peer-a");
    vi.advanceTimersByTime(60_000);
    expect(r.restartIce).not.toHaveBeenCalled();
    expect(r.requestRelay).not.toHaveBeenCalled();
    expect(r.rebuild).not.toHaveBeenCalled();
    expect(r.failed).not.toHaveBeenCalled();
    // The outage was the network, not the peer: no failed dial counted.
    expect(r.dialFailed).not.toHaveBeenCalled();
  });

  it("recovers a link still down once the heal wait is over, once", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    stall(r, 40);
    r.gate.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS - 1);
    expect(r.restartIce).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(r.restartIce).toHaveBeenCalledTimes(1);
    expect(r.requestRelay).toHaveBeenCalledTimes(1);
    expect(r.failed).toHaveBeenCalledTimes(1);
    // The failed link is rebuilt soon, as after any failure (#2937).
    vi.advanceTimersByTime(REBUILD_FAILED_MS);
    expect(r.rebuild).toHaveBeenCalledTimes(1);
    expect(r.dialFailed).not.toHaveBeenCalled();
  });

  it("restarts as before when signaling answered after the drop", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    vi.advanceTimersByTime(300);
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS - 300);
    expect(r.restartIce).toHaveBeenCalledTimes(1);
  });

  it("counts the drop and the failure of a vanished peer as two failed dials", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    vi.advanceTimersByTime(300);
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
    vi.advanceTimersByTime(10_000);
    r.gate.noteOk();
    r.recovery.onFailed("peer-a");
    // Both state events report `failed`: counted once.
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).toHaveBeenCalledTimes(2);
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 2);
    // Connected again: forgotten.
    r.connected.add("peer-a");
    r.recovery.onConnected("peer-a");
    expect(r.dialOk).toHaveBeenCalledWith("peer-a");
  });

  it("starts a peer that left the room and rejoins with the same id afresh", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    r.gate.noteOk();
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 2);
    // A rebuild (local removal) keeps the count; leaving the room clears it.
    r.recovery.forget("peer-a");
    r.recovery.forget("peer-a", true);
    r.dialFailed.mockClear();
    // Same id joins again, but never links: its failed dial does not count.
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).not.toHaveBeenCalled();
    // It links, then drops for good: counted from one again.
    r.recovery.onConnected("peer-a");
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
  });

  it("counts a drop that only waited for a quick poll answer (an idle mesh)", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    // No poll since the drop: the restart waits for one, which answers quickly.
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(r.restartIce).not.toHaveBeenCalled();
    expect(r.kickPoll).toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    r.gate.noteOk();
    vi.advanceTimersByTime(0);
    expect(r.restartIce).toHaveBeenCalledTimes(1);
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
  });

  it("counts a rebuild after an unanswered restart as the second failed dial", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
    r.gate.noteOk();
    vi.advanceTimersByTime(60_000);
    expect(r.rebuild).toHaveBeenCalled();
    expect(r.dialFailed).toHaveBeenCalledWith("peer-a", 2);
  });

  it("does not count the rebuild of a link broken by a signaling outage", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    r.links.set("peer-a", { offerSending: true, broken: true });
    r.gate.noteFailed();
    vi.advanceTimersByTime(30_000);
    r.gate.noteOk();
    r.recovery.onSignalingBack(["peer-a"]);
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    expect(r.rebuild).toHaveBeenCalledTimes(1);
    expect(r.dialFailed).not.toHaveBeenCalled();
  });

  it("counts a peer that vanished during an outage, from its first rebuild on", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    stall(r, 40);
    r.gate.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS + REBUILD_FAILED_MS);
    // The outage's own failure and rebuild: not the peer's.
    expect(r.rebuild).toHaveBeenCalledTimes(1);
    expect(r.dialFailed).not.toHaveBeenCalled();
    // The rebuilt connection fails over working signaling: that counts at once.
    r.gate.noteOk();
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
    // And its rebuilds go on counting.
    for (let i = 0; i < 6 && r.dialFailed.mock.calls.length < 2; i += 1) {
      r.gate.noteOk();
      vi.advanceTimersByTime(60_000);
    }
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 2);
  });

  it("counts a presence-style pair (no rebuild) that broke in an outage, once signaling is back", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    r.gate.noteFailed();
    vi.advanceTimersByTime(30_000);
    expect(r.dialFailed).not.toHaveBeenCalled();
    r.gate.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    r.recovery.onDisconnected("peer-a");
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
    r.recovery.onFailed("peer-a");
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 2);
  });

  it("counts on the answering side too, which never offers", () => {
    const r = gated({ initiator: false });
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.recovery.onDisconnected("peer-a");
    r.gate.noteOk();
    vi.advanceTimersByTime(DISCONNECT_RESTART_MS);
    expect(r.restartIce).not.toHaveBeenCalled();
    expect(r.dialFailed).toHaveBeenLastCalledWith("peer-a", 1);
  });

  it("restarts every pair after a network change, 2–3 s after signaling answers", () => {
    const r = gated();
    r.gate.noteOk();
    vi.advanceTimersByTime(3_000);
    r.connected.add("peer-a");
    r.recovery.restartAll(["peer-a", "peer-b"]);
    expect(r.restartIce).not.toHaveBeenCalled();
    expect(r.kickPoll).toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    r.gate.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    // A new address: even a pair that still reads connected restarts.
    expect(r.restartIce.mock.calls.map((call) => call[0])).toEqual(["peer-a", "peer-b"]);
  });

  it("does not count failed first dials: a pair still joining keeps the fast dial", () => {
    const r = gated({ linked: [] });
    r.gate.noteOk();
    vi.advanceTimersByTime(5_000);
    // A crowded join: the first connection fails, the rebuild fails again.
    r.links.set("peer-a", { offerSending: false, broken: true });
    r.recovery.onFailed("peer-a");
    vi.advanceTimersByTime(REBUILD_FAILED_MS);
    expect(r.rebuild).toHaveBeenCalledTimes(1);
    // Its rebuild fails too; the next one follows the #2937 backoff.
    r.recovery.onFailed("peer-a");
    vi.advanceTimersByTime(60_000);
    expect(r.rebuild.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(r.dialFailed).not.toHaveBeenCalled();
    // Linked once, a later failure counts.
    r.recovery.onConnected("peer-a");
    vi.advanceTimersByTime(5_000);
    r.recovery.onFailed("peer-a");
    r.gate.noteOk();
    vi.advanceTimersByTime(0);
    expect(r.dialFailed).toHaveBeenCalledWith("peer-a", 1);
  });
});

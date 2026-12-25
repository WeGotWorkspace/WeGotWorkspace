import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HEAL_WAIT_MS,
  OfferGate,
  QUICK_ANSWER_MS,
  RECENT_ANSWER_MS,
  WAIT_KICK_MS,
} from "@/lib/rtc/session/offer-gate";

/** A gate whose pairs linked before: their steps are recovery, not a first dial. */
function gate() {
  const kickPoll = vi.fn();
  const g = new OfferGate({ kickPoll });
  g.noteUp("peer-a");
  g.noteUp("peer-b");
  return { gate: g, kickPoll };
}

describe("OfferGate (#2985)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs a step at once when signaling answered after the drop", () => {
    const { gate: g, kickPoll } = gate();
    g.noteDown("peer-a");
    vi.advanceTimersByTime(300);
    g.noteOk();
    const step = vi.fn();
    expect(g.run("peer-a", "restart", step)).toBe(true);
    expect(step).toHaveBeenCalledWith(false, false);
    expect(kickPoll).not.toHaveBeenCalled();
  });

  it("makes no offer while signaling is down, then waits for the links to heal", () => {
    const { gate: g, kickPoll } = gate();
    g.noteOk();
    vi.advanceTimersByTime(5_000);
    // The network stalls: the link drops and no poll answers.
    g.noteDown("peer-a");
    vi.advanceTimersByTime(2_000);
    const step = vi.fn();
    expect(g.run("peer-a", "restart", step)).toBe(false);
    expect(kickPoll).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(40_000);
    expect(step).not.toHaveBeenCalled();
    // Kicks while waiting stay rare: the poll is hanging anyway.
    expect(kickPoll).toHaveBeenCalledTimes(1 + Math.floor(40_000 / WAIT_KICK_MS));

    // Resume: the hanging poll answers. Nothing for the heal wait.
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS - 1);
    expect(step).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(step).toHaveBeenCalledWith(true, true);
  });

  it("drops the deferred step when the link heals during the wait", () => {
    const { gate: g } = gate();
    g.noteOk();
    vi.advanceTimersByTime(5_000);
    g.noteDown("peer-a");
    const step = vi.fn();
    g.run("peer-a", "restart", step);
    vi.advanceTimersByTime(30_000);
    g.noteOk();
    vi.advanceTimersByTime(800);
    g.noteUp("peer-a");
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    expect(step).not.toHaveBeenCalled();
  });

  it("keeps one step per kind and pair", () => {
    const { gate: g } = gate();
    g.noteFailed();
    g.noteDown("peer-a");
    const first = vi.fn();
    const second = vi.fn();
    const other = vi.fn();
    g.run("peer-a", "failed", first);
    g.run("peer-a", "failed", second);
    g.run("peer-a", "restart", other);
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it("runs at once after a quick answer: signaling was up, the poll had not run yet", () => {
    const { gate: g, kickPoll } = gate();
    g.noteOk();
    vi.advanceTimersByTime(10_000);
    g.noteDown("peer-a");
    const step = vi.fn();
    g.run("peer-a", "failed", step);
    expect(kickPoll).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(QUICK_ANSWER_MS - 1_000);
    g.noteOk();
    vi.advanceTimersByTime(0);
    expect(step).toHaveBeenCalledWith(true, false);
  });

  it("heals after a failed poll even when the answer comes quickly", () => {
    const { gate: g } = gate();
    g.noteOk();
    g.noteDown("peer-a");
    g.noteFailed();
    const step = vi.fn();
    expect(g.run("peer-a", "failed", step)).toBe(false);
    vi.advanceTimersByTime(200);
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS - 1);
    expect(step).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(step).toHaveBeenCalledWith(true, true);
  });

  it("a quick answer during a heal wait does not cut the wait short", () => {
    const { gate: g } = gate();
    g.noteOk();
    g.noteDown("peer-a");
    g.noteFailed();
    const step = vi.fn();
    g.run("peer-a", "failed", step);
    g.noteOk();
    vi.advanceTimersByTime(500);
    g.noteDown("peer-b");
    const other = vi.fn();
    g.run("peer-b", "restart", other);
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS - 501);
    expect(step).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(step).toHaveBeenCalledWith(true, true);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it("a network change restarts every pair, 2–3 s after signaling answers", () => {
    const { gate: g } = gate();
    g.noteOk();
    vi.advanceTimersByTime(1_000);
    g.hold();
    const a = vi.fn();
    const b = vi.fn();
    g.run("peer-a", "network", a);
    g.run("peer-b", "network", b);
    vi.advanceTimersByTime(100);
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS - 1);
    expect(a).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("forgets a pair's steps when its connection closes, but not when it went down", () => {
    const { gate: g } = gate();
    g.noteOk();
    vi.advanceTimersByTime(5_000);
    g.noteDown("peer-a");
    const step = vi.fn();
    g.run("peer-a", "rebuild", step);
    g.forget("peer-a");
    expect(g.ready("peer-a")).toBe(false);
    g.noteOk();
    vi.advanceTimersByTime(HEAL_WAIT_MS);
    expect(step).not.toHaveBeenCalled();
    expect(g.ready("peer-a")).toBe(true);
  });

  it("never holds a pair that has not linked yet: that is a dial, not a recovery", () => {
    const { gate: g, kickPoll } = gate();
    // Joining: no poll answered yet, even a failed poll.
    g.noteFailed();
    g.noteDown("newcomer");
    const step = vi.fn();
    expect(g.run("newcomer", "failed", step)).toBe(true);
    expect(step).toHaveBeenCalledWith(false, false);
    expect(kickPoll).not.toHaveBeenCalled();
    // Once it linked, its next drop is recovery and waits like any other.
    g.noteUp("newcomer");
    g.noteDown("newcomer");
    expect(g.ready("newcomer")).toBe(false);
  });

  it("runs at once when signaling answered just before the drop (a busy join)", () => {
    const { gate: g, kickPoll } = gate();
    g.noteOk();
    vi.advanceTimersByTime(RECENT_ANSWER_MS);
    g.noteDown("peer-a");
    const step = vi.fn();
    expect(g.run("peer-a", "restart", step)).toBe(true);
    expect(step).toHaveBeenCalledWith(false, false);
    expect(kickPoll).not.toHaveBeenCalled();
    // An answer older than that does not: an outage takes longer to drop a link.
    g.noteUp("peer-b");
    vi.advanceTimersByTime(1);
    g.noteDown("peer-b");
    expect(g.ready("peer-b")).toBe(false);
  });

  it("never opens before signaling answered once", () => {
    const { gate: g } = gate();
    expect(g.ready("peer-a")).toBe(false);
    g.noteOk();
    expect(g.ready("peer-a")).toBe(true);
  });
});

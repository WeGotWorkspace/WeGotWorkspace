import { describe, expect, it, vi } from "vitest";

import { ManualClock } from "@/lib/rtc/session/test-utils/manual-clock";
import {
  ROSTER_WAIT_MAX_FRAMES,
  ROSTER_WAIT_MAX_SENDERS,
  ROSTER_WAIT_MS,
  RosterWaitQueue,
} from "@/lib/rtc/session/roster-wait-queue";

function harness() {
  const clock = new ManualClock();
  const kickPoll = vi.fn();
  const onExpired = vi.fn();
  const queue = new RosterWaitQueue<number>({
    scheduleTimeout: clock.scheduleTimeout,
    cancelTimeout: clock.cancelTimeout,
    kickPoll,
    now: () => clock.now,
    onExpired,
  });
  return { clock, kickPoll, onExpired, queue };
}

describe("RosterWaitQueue (#2540 rule 5 bounds)", () => {
  it("releases a sender's frames in order once the roster lists it", () => {
    const { queue } = harness();
    queue.add("x", "s", 1);
    queue.add("x", "s", 2);
    expect(queue.release(new Set(["y"]))).toEqual([]);
    expect(queue.release(new Set(["x"]))).toEqual([[1, 2]]);
    expect(queue.release(new Set(["x"]))).toEqual([]);
  });

  it("bounds unknown senders and frames per channel", () => {
    const { queue } = harness();
    for (let i = 0; i < ROSTER_WAIT_MAX_SENDERS; i += 1)
      expect(queue.add(`x${i}`, "s", i)).toBe(true);
    expect(queue.add("extra", "s", 0)).toBe(false);
    expect(queue.add("extra", "other", 0)).toBe(true);
    for (let i = ROSTER_WAIT_MAX_SENDERS; i < ROSTER_WAIT_MAX_FRAMES; i += 1)
      queue.add("x0", "s", i);
    expect(queue.add("x0", "s", 99)).toBe(false);
  });

  it("drops a sender that is still unknown after the wait", () => {
    const { queue, clock, onExpired } = harness();
    queue.add("x", "s", 1);
    clock.advance(ROSTER_WAIT_MS);
    expect(onExpired).toHaveBeenCalledWith("x", 1);
    expect(queue.release(new Set(["x"]))).toEqual([]);
  });

  it("pulls a poll forward at most once per cycle and once a second", () => {
    const { queue, clock, kickPoll } = harness();
    queue.add("x", "s", 1);
    queue.add("y", "s", 1);
    expect(kickPoll).toHaveBeenCalledTimes(1);
    queue.onPollCycle();
    queue.add("x", "s", 2);
    expect(kickPoll).toHaveBeenCalledTimes(1);
    clock.advance(1_000);
    queue.add("x", "s", 3);
    expect(kickPoll).toHaveBeenCalledTimes(2);
  });
});

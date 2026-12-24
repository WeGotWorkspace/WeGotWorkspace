import { describe, expect, it } from "vitest";
import { FramesClock, framesPongText } from "@/lib/rtc/frames/frames-clock";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";

/**
 * Two clocks that disagree by `skew` ms (sender ahead when positive) and a
 * link with `up` and `down` one-way delays per exchange.
 */
function exchange(
  clock: FramesClock,
  viewerNow: number,
  skew: number,
  up: number,
  down: number,
): boolean {
  const ping = clock.ping(viewerNow);
  if (!ping) return false;
  const message = parseFramesControl(ping);
  if (message?.t !== "ping") throw new Error("not a ping");
  // The sender answers on its own clock when the ping arrives.
  const pong = parseFramesControl(framesPongText(message.a, viewerNow + up + skew));
  if (pong?.t !== "pong") throw new Error("not a pong");
  return clock.pong(pong.a, pong.b, viewerNow + up + down);
}

describe("FramesClock", () => {
  it("has no offset before the first pong", () => {
    const clock = new FramesClock();
    expect(clock.offset).toBeNull();
    expect(clock.toLocal(1000)).toBeNull();
  });

  it("finds a skewed sender clock over a symmetric link", () => {
    const clock = new FramesClock();
    const skew = 123_456.5;
    for (let index = 0; index < 5; index += 1) {
      exchange(clock, 1000 + index * 2000, skew, 10, 10);
    }
    expect(clock.offset).toBeCloseTo(skew, 6);
    expect(clock.rtt).toBe(20);
    // A capture time on the sender's clock lands on this clock.
    expect(clock.toLocal(5000 + skew)).toBeCloseTo(5000, 6);
  });

  it("finds a sender clock that runs behind", () => {
    const clock = new FramesClock();
    exchange(clock, 1000, -40_000, 5, 5);
    expect(clock.offset).toBeCloseTo(-40_000, 6);
  });

  it("pings only every 2 s", () => {
    const clock = new FramesClock();
    expect(clock.ping(0)).not.toBeNull();
    expect(clock.ping(1999)).toBeNull();
    expect(clock.ping(2000)).not.toBeNull();
  });

  it("trusts the lowest round trips: slow, uneven samples do not move it", () => {
    const clock = new FramesClock();
    const skew = 5000;
    // Five quick, even samples…
    for (let index = 0; index < 5; index += 1) exchange(clock, index * 2000, skew, 4, 4);
    // …then a congested stretch where the way back takes 200 ms longer.
    for (let index = 5; index < 12; index += 1) exchange(clock, index * 2000, skew, 4, 204);
    expect(clock.offset).toBeCloseTo(skew, 6);
  });

  it("takes the median of the five best, so one odd quick sample does not win", () => {
    const clock = new FramesClock();
    const skew = 1000;
    exchange(clock, 0, skew, 1, 1);
    // An asymmetric quick sample: 2 ms up, 0 ms back, rtt 2 → offset off by 1 ms.
    exchange(clock, 2000, skew, 2, 0);
    exchange(clock, 4000, skew, 1, 1);
    exchange(clock, 6000, skew, 1, 1);
    exchange(clock, 8000, skew, 1, 1);
    expect(clock.offset).toBeCloseTo(skew, 6);
  });

  it("forgets samples older than 30 s, so a clock that moved is followed", () => {
    const clock = new FramesClock();
    for (let index = 0; index < 5; index += 1) exchange(clock, index * 2000, 100, 2, 2);
    expect(clock.offset).toBeCloseTo(100, 6);
    // The sender's clock stepped by 50 ms (a new page); old samples age out.
    for (let index = 5; index < 30; index += 1) exchange(clock, index * 2000, 150, 3, 3);
    expect(clock.offset).toBeCloseTo(150, 6);
  });

  it("drops a pong for a ping it never sent, or a second pong for one ping", () => {
    const clock = new FramesClock();
    expect(clock.pong(42, 1000, 50)).toBe(false);
    const ping = parseFramesControl(clock.ping(100) as string);
    if (ping?.t !== "ping") throw new Error("not a ping");
    expect(clock.pong(ping.a, 5000, 110)).toBe(true);
    expect(clock.pong(ping.a, 9999, 111)).toBe(false);
    expect(clock.offset).toBeCloseTo(5000 - 105, 6);
  });

  it("drops a pong with an impossible round trip", () => {
    const clock = new FramesClock();
    clock.ping(100);
    expect(clock.pong(100, 0, 90)).toBe(false);
    clock.ping(3000);
    expect(clock.pong(3000, 0, 3000 + 2001)).toBe(false);
    expect(clock.offset).toBeNull();
  });
});

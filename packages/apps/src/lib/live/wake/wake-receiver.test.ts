import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventSourceTransport } from "@/lib/jmap-client/push/event-source-transport";
import {
  RoomWakeReceiver,
  WAKE_BUDGET,
  WAKE_BUDGET_WINDOW_MS,
  WAKE_COPY_WINDOW_MS,
  WAKE_GAP_MS,
} from "./wake-receiver";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RoomWakeReceiver", () => {
  it("uses the shared profile: 2 s gap, 20 early reads a minute", () => {
    expect(WAKE_GAP_MS).toBe(2_000);
    expect(WAKE_BUDGET).toBe(20);
    expect(WAKE_BUDGET_WINDOW_MS).toBe(60_000);
  });

  it("fires the first wake at once and merges later wakes inside the gap into one read at its end", () => {
    const fire = vi.fn();
    const receiver = new RoomWakeReceiver({ fire });
    receiver.admit();
    expect(fire).toHaveBeenCalledTimes(1);

    // From the end of the copy window to 1.5 s: new writes, merged into one trailing read.
    vi.advanceTimersByTime(WAKE_COPY_WINDOW_MS);
    for (let i = 0; i < 50; i++) {
      receiver.admit();
      vi.advanceTimersByTime(10);
    }
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(WAKE_GAP_MS - WAKE_COPY_WINDOW_MS - 500 - 1);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(2);

    // Quiet afterwards: no more reads.
    vi.advanceTimersByTime(10_000);
    expect(fire).toHaveBeenCalledTimes(2);
  });

  it("treats wakes right after a read as copies: N relays of one write cost one early read", () => {
    const fire = vi.fn();
    const receiver = new RoomWakeReceiver({ fire });
    // One collaborator write, relayed by five members over a few milliseconds.
    receiver.admit();
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(20);
      receiver.admit();
    }
    vi.advanceTimersByTime(10_000);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("never fires two reads closer than the gap, whatever the arrival pattern", () => {
    const at: number[] = [];
    const receiver = new RoomWakeReceiver({ fire: () => at.push(Date.now()) });
    const start = Date.now();
    for (let t = 0; t < 30_000; t += 300) {
      vi.setSystemTime(start + t);
      vi.advanceTimersByTime(0);
      receiver.admit();
    }
    vi.advanceTimersByTime(WAKE_GAP_MS);
    for (let i = 1; i < at.length; i++) {
      expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(WAKE_GAP_MS);
    }
    expect(at.length).toBeLessThanOrEqual(30_000 / WAKE_GAP_MS + 1);
  });

  it("allows 20 early reads a minute, ignores wakes above that, and recovers as the window slides", () => {
    const start = Date.now();
    const at: number[] = [];
    const receiver = new RoomWakeReceiver({ fire: () => at.push(Date.now() - start) });
    // A hostile or buggy peer wakes every 2 s for two minutes.
    for (let t = 0; t < 120_000; t += WAKE_GAP_MS) {
      receiver.admit();
      vi.advanceTimersByTime(WAKE_GAP_MS);
    }
    // 20 reads in the first 40 s, then the budget is spent: wakes from 40 s to 58 s are ignored.
    expect(at.filter((t) => t < 60_000)).toHaveLength(WAKE_BUDGET);
    expect(at.filter((t) => t >= 40_000 && t < 60_000)).toEqual([]);
    // At 60 s the first read leaves the window and wakes count again.
    expect(at).toContain(60_000);
    for (const first of at) {
      expect(
        at.filter((t) => t >= first && t < first + WAKE_BUDGET_WINDOW_MS).length,
      ).toBeLessThanOrEqual(WAKE_BUDGET);
    }
  });

  it("drops the wakes it cannot afford instead of saving them for later", () => {
    const fire = vi.fn();
    const receiver = new RoomWakeReceiver({
      fire,
      budget: 2,
      gapMs: 1_000,
      budgetWindowMs: 60_000,
    });
    receiver.admit();
    vi.advanceTimersByTime(1_000);
    receiver.admit();
    expect(fire).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(1_000);
      receiver.admit();
    }
    expect(fire).toHaveBeenCalledTimes(2);
    // After the window no burst of saved wakes arrives; one new wake is one read.
    vi.advanceTimersByTime(60_000);
    expect(fire).toHaveBeenCalledTimes(2);
    receiver.admit();
    expect(fire).toHaveBeenCalledTimes(3);
  });

  it("fires nothing after dispose", () => {
    const fire = vi.fn();
    const receiver = new RoomWakeReceiver({ fire });
    receiver.admit();
    vi.advanceTimersByTime(WAKE_COPY_WINDOW_MS);
    receiver.admit();
    receiver.dispose();
    vi.advanceTimersByTime(WAKE_GAP_MS);
    receiver.admit();
    expect(fire).toHaveBeenCalledTimes(1);
  });
});

describe("an early read and the regular bell read", () => {
  it("pushes the next regular read back by one interval", async () => {
    const at: number[] = [];
    const start = Date.now();
    const fetch = vi.fn(async () => {
      at.push(Date.now() - start);
      return new Response("retry: 3000\n\n", { headers: { "Content-Type": "text/event-stream" } });
    });
    const transport = new EventSourceTransport({
      url: "/jmap/events/*/state/0",
      fetch,
      lastEventId: () => null,
      connectivity: { online: () => true, subscribe: () => () => undefined },
    });
    const stop = transport.start({ deliver: vi.fn(), wake: vi.fn() });
    const receiver = new RoomWakeReceiver({ fire: () => transport.reconnectNow("check-now") });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(at).toEqual([0]);
    // Regular read due at 3 s; a wake at 2 s reads early and the next regular read moves to 5 s.
    receiver.admit();
    await vi.advanceTimersByTimeAsync(0);
    expect(at).toEqual([0, 2_000]);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(at).toEqual([0, 2_000]);
    await vi.advanceTimersByTimeAsync(1);
    expect(at).toEqual([0, 2_000, 5_000]);

    receiver.dispose();
    stop();
  });
});

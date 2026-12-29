import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PENDING_IDS_POLL_INTERVAL_MS,
  sameIdSet,
  usePolledPendingIds,
} from "@/lib/offline/core/use-polled-pending-ids";

async function flushPoll(ms = PENDING_IDS_POLL_INTERVAL_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("sameIdSet", () => {
  it("compares ids, not identity or order", () => {
    expect(sameIdSet(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
    expect(sameIdSet(new Set(["a"]), new Set(["a", "b"]))).toBe(false);
    expect(sameIdSet(new Set(["a", "c"]), new Set(["a", "b"]))).toBe(false);
  });
});

describe("usePolledPendingIds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the same set across polls while the ids do not change", async () => {
    const listIds = vi.fn(async () => ["card-1", "card-2"]);
    const { result } = renderHook(() => usePolledPendingIds("bob", listIds, true));
    await flushPoll(0);
    const first = result.current;
    expect([...first].sort()).toEqual(["card-1", "card-2"]);

    listIds.mockResolvedValue(["card-2", "card-1"]);
    await flushPoll();
    await flushPoll();

    expect(listIds).toHaveBeenCalledTimes(3);
    expect(result.current).toBe(first);
  });

  it("keeps the same empty set while nothing is pending", async () => {
    const listIds = vi.fn(async () => []);
    const { result } = renderHook(() => usePolledPendingIds("bob", listIds, true));
    const initial = result.current;
    await flushPoll(0);
    await flushPoll();

    expect(listIds).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(initial);
  });

  it("hands out a new set once the ids change", async () => {
    const listIds = vi.fn(async () => ["card-1"]);
    const { result } = renderHook(() => usePolledPendingIds("bob", listIds, true));
    await flushPoll(0);
    const first = result.current;

    listIds.mockResolvedValue([]);
    await flushPoll();

    expect(result.current).not.toBe(first);
    expect(result.current.size).toBe(0);
  });

  it("returns an empty set and skips the read without a username", async () => {
    const listIds = vi.fn(async () => ["card-1"]);
    const { result } = renderHook(() => usePolledPendingIds(null, listIds, true));
    await flushPoll();

    expect(result.current.size).toBe(0);
    expect(listIds).not.toHaveBeenCalled();
  });

  it("keeps the last known ids when a read fails", async () => {
    const listIds = vi.fn(async () => ["card-1"]);
    const { result } = renderHook(() => usePolledPendingIds("bob", listIds, true));
    await flushPoll(0);
    const first = result.current;

    listIds.mockRejectedValue(new Error("store closed"));
    await flushPoll();

    expect(result.current).toBe(first);
  });
});

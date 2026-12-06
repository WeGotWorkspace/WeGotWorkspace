import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTrafficJitterSource } from "@/lib/traffic/jitter";
import {
  THREAD_POLL_MS,
  THREAD_PULL_GAP_MS,
  THREAD_PUSH_TYPE,
  useThreadLive,
} from "@/thread-ui/src/use-thread-live";

function fakeHub(connected: boolean) {
  const status = new Set<(connected: boolean) => void>();
  const rings = new Set<(states: Record<string, string>, accountId: string) => unknown>();
  return {
    connected,
    types: [] as string[],
    subscribe(types: string[], listener: (states: Record<string, string>, id: string) => unknown) {
      this.types = types;
      rings.add(listener);
      return () => rings.delete(listener);
    },
    subscribeStatus(listener: (connected: boolean) => void) {
      status.add(listener);
      return () => status.delete(listener);
    },
    setConnected(next: boolean) {
      this.connected = next;
      for (const listener of status) listener(next);
    },
    async ring() {
      const results: unknown[] = [];
      for (const listener of rings) results.push(await listener({ [THREAD_PUSH_TYPE]: "s" }, "a"));
      return results;
    },
  };
}

describe("useThreadLive", () => {
  afterEach(() => {
    vi.useRealTimers();
    setTrafficJitterSource(null);
  });

  it("does not poll while push is healthy, over many intervals", async () => {
    vi.useFakeTimers();
    const pull = vi.fn(async () => undefined);
    renderHook(() => useThreadLive(pull, "task:t1", fakeHub(true)));
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 10);
    expect(pull).not.toHaveBeenCalled();
  });

  it("polls only while push is down, and stops when it returns", async () => {
    vi.useFakeTimers();
    const hub = fakeHub(false);
    const pull = vi.fn(async () => undefined);
    renderHook(() => useThreadLive(pull, "task:t1", hub));
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS);
    expect(pull).toHaveBeenCalledTimes(1);

    act(() => hub.setConnected(true));
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 4);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it("subscribes to ThreadEntry and pulls once per ring", async () => {
    vi.useFakeTimers();
    const hub = fakeHub(true);
    const pull = vi.fn(async () => undefined);
    renderHook(() => useThreadLive(pull, "task:t1", hub));
    expect(hub.types).toEqual(["ThreadEntry"]);

    const ring = hub.ring();
    await vi.advanceTimersByTimeAsync(THREAD_PULL_GAP_MS);
    expect(await ring).toEqual([true]);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it("answers false when the pull fails, so the server offers the state again", async () => {
    const hub = fakeHub(true);
    const pull = vi.fn(async () => {
      throw new Error("offline");
    });
    renderHook(() => useThreadLive(pull, "task:t1", hub));
    expect(await hub.ring()).toEqual([false]);
  });

  it("a hidden tab does not pull on a ring", async () => {
    const hub = fakeHub(true);
    const pull = vi.fn(async () => undefined);
    renderHook(() => useThreadLive(pull, "task:t1", hub));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    expect(await hub.ring()).toEqual([true]);
    visibility.mockRestore();
    expect(pull).not.toHaveBeenCalled();
  });
});

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadSubjectAdapter } from "@/lib/models/thread-types";
import { createThreadMemoryClient } from "@/thread-ui/src/thread-memory-client";
import { useThread } from "@/thread-ui/src/use-thread";
import { setTrafficJitterSource } from "@/lib/traffic/jitter";
import {
  THREAD_POLL_MS,
  THREAD_PULL_GAP_MS,
  THREAD_PUSH_TYPE,
  useThreadLive,
} from "@/thread-ui/src/use-thread-live";

const alice = { id: "alice", displayName: "Alice" };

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

  it("answers false when the real refresh gets no answer, and pulls the entry on the next ring", async () => {
    const hub = fakeHub(true);
    const memory = createThreadMemoryClient(alice, [alice]);
    const subject = { type: "task", id: "t1" };
    const changes = vi.spyOn(memory, "changes").mockRejectedValueOnce(new TypeError("offline"));
    const adapter: ThreadSubjectAdapter = {
      subject,
      scopeId: "s1",
      canPost: true,
      people: [alice],
      me: alice,
    };
    const { result } = renderHook(() => useThread(memory, adapter, hub));
    await waitFor(() => expect(result.current.status).toBe("ready"));

    memory.receive(subject, {
      id: "01J6Y6M0R2V9GKJ4W1T8Q30001",
      kind: "comment",
      parentId: null,
      author: { username: "alice", displayName: "Alice" },
      body: "Late",
      mentions: [],
      reactions: [],
      createdAt: "2026-11-18T12:00:00.000Z",
      editedAt: null,
      deletedAt: null,
      activity: null,
    });
    expect(await hub.ring()).toEqual([false]);
    expect(result.current.roots).toHaveLength(0);

    vi.useFakeTimers();
    const ring = hub.ring();
    await vi.advanceTimersByTimeAsync(THREAD_PULL_GAP_MS);
    expect(await ring).toEqual([true]);
    vi.useRealTimers();
    expect(changes).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(result.current.roots.map((root) => root.entry.body)).toEqual(["Late"]),
    );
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

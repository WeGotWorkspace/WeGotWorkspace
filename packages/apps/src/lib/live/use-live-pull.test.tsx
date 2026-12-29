import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLivePull } from "@/lib/live/use-live-pull";

function fakeHub() {
  const rings = new Set<(states: Record<string, string>, accountId: string) => unknown>();
  return {
    connected: true,
    types: [] as string[],
    subscribe(types: string[], listener: (states: Record<string, string>, id: string) => unknown) {
      this.types = types;
      rings.add(listener);
      return () => rings.delete(listener);
    },
    subscribeStatus: () => () => undefined,
    async ring(states: Record<string, string> = { Project: "s1" }) {
      const results: unknown[] = [];
      for (const listener of rings) results.push(await listener(states, "a"));
      return results;
    },
  };
}

describe("useLivePull", () => {
  afterEach(() => vi.useRealTimers());

  it("hands a ring's states to the pull, then runs afterRing", async () => {
    const hub = fakeHub();
    const order: string[] = [];
    const pull = vi.fn(async () => {
      order.push("pull");
      return true;
    });
    renderHook(() => useLivePull("Projects", pull, { hub, afterRing: () => order.push("after") }));
    expect(hub.types).toEqual(["Project", "ProjectCollaborator"]);
    expect(await hub.ring()).toEqual([true]);
    expect(pull).toHaveBeenCalledWith({ states: { Project: "s1" }, accountId: "a" });
    expect(order).toEqual(["pull", "after"]);
  });

  it("answers idleAnswer and does not pull while not enabled", async () => {
    const hub = fakeHub();
    const pull = vi.fn(async () => true);
    renderHook(() => useLivePull("Projects", pull, { hub, enabled: false, idleAnswer: true }));
    expect(hub.types).toEqual([]);
    expect(pull).not.toHaveBeenCalled();
  });

  it("drops a pending trailing pull on unmount", async () => {
    vi.useFakeTimers();
    const hub = fakeHub();
    const pull = vi.fn(async () => true);
    const { unmount } = renderHook(() => useLivePull("ThreadEntry", pull, { hub }));
    await hub.ring();
    await hub.ring();
    expect(pull).toHaveBeenCalledTimes(1);
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pull).toHaveBeenCalledTimes(1);
  });
});

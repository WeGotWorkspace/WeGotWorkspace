import { describe, expect, it, vi } from "vitest";
import { createContentRunQueue } from "@/lib/offline/core/content-run-queue";

describe("createContentRunQueue", () => {
  it("queues a run's paths per account, with or without a leading slash", () => {
    const queue = createContentRunQueue();
    const run = queue.begin("alice", ["/users/alice/a.md", "users/alice/b.md"]);
    expect(queue.isQueued("alice", "users/alice/a.md")).toBe(true);
    expect(queue.isQueued("alice", "/users/alice/b.md")).toBe(true);
    expect(queue.isQueued("bob", "users/alice/a.md")).toBe(false);
    queue.finishItem(run, "users/alice/a.md");
    expect(queue.isQueued("alice", "/users/alice/a.md")).toBe(false);
    expect([...queue.snapshot("alice")]).toEqual(["users/alice/b.md"]);
    expect(queue.snapshot("bob").size).toBe(0);
    queue.end(run);
    expect(queue.isQueued("alice", "users/alice/b.md")).toBe(false);
  });

  it("lets a replaced run touch nothing of the newer one", () => {
    const queue = createContentRunQueue();
    const first = queue.begin("alice", ["a.md"]);
    const second = queue.begin("alice", ["a.md"]);
    expect(queue.isCurrent(first)).toBe(false);
    queue.finishItem(first, "a.md");
    queue.end(first);
    expect(queue.isQueued("alice", "a.md")).toBe(true);
    queue.end(second);
    expect(queue.isQueued("alice", "a.md")).toBe(false);
  });

  it("tells subscribers when the queue changes, and keeps instances apart", () => {
    const queue = createContentRunQueue();
    const other = createContentRunQueue();
    const listener = vi.fn();
    const unsubscribe = queue.subscribe(listener);
    const run = other.begin("alice", ["a.md"]);
    expect(listener).not.toHaveBeenCalled();
    expect(queue.isQueued("alice", "a.md")).toBe(false);
    queue.begin("alice", ["a.md"]);
    queue.notify();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    other.end(run);
    queue.reset();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

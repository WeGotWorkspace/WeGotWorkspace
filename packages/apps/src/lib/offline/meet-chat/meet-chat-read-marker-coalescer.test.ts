/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReadMarkerCoalescer,
  READ_MARKER_COALESCE_MS,
} from "@/lib/offline/meet-chat/meet-chat-read-marker-coalescer";

describe("createReadMarkerCoalescer (#2986)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends one post per channel for requests within the window, with every id", async () => {
    const send = vi.fn(async (_channel: string, ids: string[]) => ids.length > 0);
    const coalescer = createReadMarkerCoalescer(send);

    const marker = coalescer.request("c1");
    const rows = coalescer.request("c1", ["n1"]);
    const more = coalescer.request("c1", ["n2", "n1"]);
    const other = coalescer.request("c2");
    await vi.advanceTimersByTimeAsync(READ_MARKER_COALESCE_MS);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith("c1", ["n1", "n2"]);
    expect(send).toHaveBeenCalledWith("c2", []);
    await expect(Promise.all([marker, rows, more, other])).resolves.toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("sends at most 100 ids per post and the rest on the next one", async () => {
    const send = vi.fn(async () => true);
    const coalescer = createReadMarkerCoalescer(send);
    const ids = Array.from({ length: 230 }, (_, i) => `n${i}`);

    const carried = coalescer.request("c1", ids);
    await vi.advanceTimersByTimeAsync(READ_MARKER_COALESCE_MS);

    expect(
      send.mock.calls.map((call) => (call as unknown as [string, string[]])[1].length),
    ).toEqual([100, 100, 30]);
    await expect(carried).resolves.toBe(true);
  });

  it("waits for the post in flight before the next one for the same channel", async () => {
    let release: () => void = () => undefined;
    const order: string[] = [];
    const send = vi.fn(async (_channel: string, ids: string[]) => {
      order.push(`start ${ids.join(",")}`);
      if (ids[0] === "n1") await new Promise<void>((resolve) => (release = resolve));
      order.push(`end ${ids.join(",")}`);
      return true;
    });
    const coalescer = createReadMarkerCoalescer(send);

    void coalescer.request("c1", ["n1"]);
    await vi.advanceTimersByTimeAsync(READ_MARKER_COALESCE_MS);
    const second = coalescer.request("c1", ["n2"]);
    await vi.advanceTimersByTimeAsync(READ_MARKER_COALESCE_MS);
    expect(order).toEqual(["start n1"]);
    release();
    await expect(second).resolves.toBe(true);
    expect(order).toEqual(["start n1", "end n1", "start n2", "end n2"]);
  });

  it("resolves false and never rejects when the post fails", async () => {
    const coalescer = createReadMarkerCoalescer(async () => {
      throw new Error("offline");
    });
    const carried = coalescer.request("c1", ["n1"]);
    await vi.advanceTimersByTimeAsync(READ_MARKER_COALESCE_MS);
    await expect(carried).resolves.toBe(false);
  });

  it("sends at once when the page is hidden", async () => {
    const send = vi.fn(async () => true);
    const coalescer = createReadMarkerCoalescer(send);
    void coalescer.request("c1", ["n1"]);
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledOnce();
  });
});

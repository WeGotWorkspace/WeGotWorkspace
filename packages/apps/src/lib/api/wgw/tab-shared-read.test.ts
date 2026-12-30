import { describe, expect, it, vi } from "vitest";
import { createTabSharedRead, invalidateTabReadsOnPush } from "./tab-shared-read";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("createTabSharedRead", () => {
  it("joins a read in flight", async () => {
    const sent = deferred<string>();
    const load = vi.fn(() => sent.promise);
    const read = createTabSharedRead({ load, identity: () => "alice", keepMs: 3_000 });
    const both = Promise.all([read.read(), read.read()]);
    sent.resolve("answer");
    expect(await both).toEqual(["answer", "answer"]);
    expect(load).toHaveBeenCalledOnce();
  });

  it("keeps the answer for keepMs, for the same account only", async () => {
    let time = 0;
    let who = "alice";
    const load = vi.fn(async () => `for-${who}`);
    const read = createTabSharedRead({
      load,
      identity: () => who,
      keepMs: 3_000,
      now: () => time,
    });
    await read.read();
    time = 2_999;
    expect(await read.read()).toBe("for-alice");
    expect(load).toHaveBeenCalledOnce();
    who = "bob";
    expect(await read.read()).toBe("for-bob");
    time = 6_000;
    await read.read();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("never keeps a failure", async () => {
    const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("offline"));
    load.mockResolvedValue("answer");
    const read = createTabSharedRead({ load, identity: () => "alice", keepMs: 3_000 });
    await expect(read.read()).rejects.toThrow("offline");
    expect(await read.read()).toBe("answer");
  });

  it("drops the answer around a write, and does not keep a read from before it", async () => {
    const before = deferred<string>();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(before.promise);
    load.mockResolvedValue("after");
    const read = createTabSharedRead({ load, identity: () => "alice", keepMs: 3_000 });
    const early = read.read();
    await read.afterWrite(async () => undefined);
    before.resolve("before");
    expect(await early).toBe("before");
    expect(await read.read()).toBe("after");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("lets a caller stop waiting without cancelling the read others joined", async () => {
    const sent = deferred<string>();
    const read = createTabSharedRead({
      load: () => sent.promise,
      identity: () => "alice",
      keepMs: 3_000,
    });
    const controller = new AbortController();
    const aborted = read.read({ signal: controller.signal });
    const other = read.read();
    controller.abort();
    await expect(aborted).rejects.toThrow();
    sent.resolve("answer");
    expect(await other).toBe("answer");
  });

  it("drops reads marked dropOnPush when a push arrives, and only those", async () => {
    const pushed = vi.fn(async () => "x");
    const local = vi.fn(async () => "y");
    const onPush = createTabSharedRead({
      load: pushed,
      identity: () => "a",
      keepMs: 3_000,
      dropOnPush: true,
    });
    const notOnPush = createTabSharedRead({ load: local, identity: () => "a", keepMs: 3_000 });
    await onPush.read();
    await notOnPush.read();
    invalidateTabReadsOnPush();
    await onPush.read();
    await notOnPush.read();
    expect(pushed).toHaveBeenCalledTimes(2);
    expect(local).toHaveBeenCalledOnce();
  });
});

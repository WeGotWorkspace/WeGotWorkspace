import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPullCoalescer } from "@/lib/live/pull-coalescer";

describe("createPullCoalescer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(
    options: {
      pull?: () => Promise<boolean | void>;
      hidden?: { value: boolean };
      idle?: { value: boolean };
    } = {},
  ) {
    const pull = vi.fn(options.pull ?? (async () => undefined));
    const hidden = options.hidden ?? { value: false };
    const idle = options.idle ?? { value: false };
    const coalescer = createPullCoalescer({
      pull,
      minGapMs: 60_000,
      idleGapMs: 300_000,
      now: () => Date.now(),
      isHidden: () => hidden.value,
      isIdle: () => idle.value,
    });
    return { pull, coalescer, hidden, idle };
  }

  it("pulls at once on the first ring after a quiet period", async () => {
    const { pull, coalescer } = make();
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it("keeps one trailing pull for any number of rings inside the gap", async () => {
    const { pull, coalescer } = make();
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i += 1) {
      coalescer.ring();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("retries a failed pull on the next gap until it works", async () => {
    let attempts = 0;
    const { pull, coalescer } = make({
      pull: async () => {
        attempts += 1;
        return attempts >= 3;
      },
    });
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(pull).toHaveBeenCalledTimes(3);
  });

  it("treats a throwing pull as failed", async () => {
    let attempts = 0;
    const { pull, coalescer } = make({
      pull: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("offline");
      },
    });
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("a hidden tab only marks dirty and pulls when it becomes visible", async () => {
    const { pull, coalescer, hidden } = make();
    hidden.value = true;
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(pull).not.toHaveBeenCalled();
    hidden.value = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it("an idle tab pulls at most every five minutes", async () => {
    const { pull, coalescer, idle } = make();
    idle.value = true;
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(299_000);
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("a pull made elsewhere counts towards the gap and clears the pending ring", async () => {
    const { pull, coalescer } = make();
    coalescer.noteExternalPull();
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(pull).not.toHaveBeenCalled();
    coalescer.noteExternalPull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pull).not.toHaveBeenCalled();
  });

  it("never lets an older open pull land over a newer ring pull", async () => {
    const landed: string[] = [];
    const resolvers: Array<(v: boolean) => void> = [];
    const { pull, coalescer } = make({
      pull: () => new Promise<boolean>((resolve) => resolvers.push(resolve)),
    });
    const open = coalescer.pullNow({ countsTowardsGap: false });
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
    resolvers[0]!(true);
    landed.push("open");
    await open;
    await vi.advanceTimersByTimeAsync(0);
    // The ring waited for the open pull and then pulled at once (the open pull left the gap alone).
    expect(pull).toHaveBeenCalledTimes(2);
    resolvers[1]!(true);
    landed.push("ring");
    await vi.advanceTimersByTimeAsync(0);
    expect(landed).toEqual(["open", "ring"]);
  });

  it("retries a failed open pull after the gap", async () => {
    let calls = 0;
    const { pull, coalescer } = make({ pull: async () => ++calls > 1 });
    await expect(coalescer.pullNow({ countsTowardsGap: false })).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("an open pull in a hidden tab waits for visibility", async () => {
    const hidden = { value: true };
    const { pull, coalescer } = make({ hidden });
    await coalescer.pullNow({ countsTowardsGap: false });
    expect(pull).not.toHaveBeenCalled();
    hidden.value = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it("stops after dispose", async () => {
    const { pull, coalescer } = make();
    coalescer.ring();
    await vi.advanceTimersByTimeAsync(0);
    coalescer.ring();
    coalescer.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pull).toHaveBeenCalledTimes(1);
  });
});

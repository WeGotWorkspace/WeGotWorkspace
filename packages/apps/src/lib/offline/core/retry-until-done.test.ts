import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ online: true }));
vi.mock("@/lib/offline/core/browser-online", () => ({
  getConnectivitySnapshot: () => state.online,
}));

import { RETRY_UNTIL_DONE_BASE_MS, retryUntilDone } from "@/lib/offline/core/retry-until-done";

const BASE = RETRY_UNTIL_DONE_BASE_MS;

function setup(run: () => Promise<unknown>, done: () => Promise<boolean>) {
  const abort = new AbortController();
  const retry = retryUntilDone({ run, done, signal: abort.signal });
  return { retry, abort };
}

describe("retryUntilDone", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.online = true;
  });
  afterEach(() => vi.useRealTimers());

  it("runs at once, backs off while work is left, and stops for good once done", async () => {
    let left = 3;
    const run = vi.fn(async () => {
      left -= 1;
      if (left > 0) throw new Error("503");
    });
    setup(run, async () => left <= 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(BASE);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(BASE);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(BASE);
    expect(run).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("caps the backoff at a minute", async () => {
    const run = vi.fn(async () => undefined);
    setup(run, async () => false);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const calls = run.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run.mock.calls.length).toBe(calls + 1);
  });

  it("a nudge runs now instead of waiting for the backoff", async () => {
    const run = vi.fn(async () => undefined);
    const { retry } = setup(run, async () => false);
    await vi.advanceTimersByTimeAsync(BASE * 9); // passes at 0, 2, 6, 14 s; the next waits until 30 s
    const calls = run.mock.calls.length;
    retry.nudge();
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls.length).toBe(calls + 1);
  });

  it("nudges in a burst share one pass, and one during a pass adds one more", async () => {
    let release = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { retry } = setup(run, async () => false);
    await vi.advanceTimersByTimeAsync(0);
    retry.nudge();
    retry.nudge();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(0);
    retry.nudge(); // right after the last pass started: shares it
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("once done, a nudge only starts over when work came back", async () => {
    let missing = false;
    const run = vi.fn(async () => {
      missing = false;
    });
    const { retry } = setup(run, async () => !missing);
    await vi.advanceTimersByTimeAsync(BASE);
    expect(run).toHaveBeenCalledTimes(1);
    retry.nudge();
    await vi.advanceTimersByTimeAsync(BASE);
    expect(run).toHaveBeenCalledTimes(1);
    missing = true;
    retry.nudge();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stops offline and after an abort", async () => {
    const run = vi.fn(async () => undefined);
    state.online = false;
    setup(run, async () => false);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);

    state.online = true;
    const { retry, abort } = setup(run, async () => false);
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    retry.nudge();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

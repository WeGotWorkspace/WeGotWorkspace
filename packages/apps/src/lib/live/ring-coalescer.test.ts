import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRingCoalescer } from "./ring-coalescer";

describe("createRingCoalescer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("passes rings straight through with a zero gap", async () => {
    const pull = vi.fn().mockResolvedValue(true);
    const { ring } = createRingCoalescer(pull, 0);
    await ring();
    await ring();
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("pulls at the leading edge and once more at the trailing edge", async () => {
    const pull = vi.fn().mockResolvedValue(true);
    const { ring } = createRingCoalescer(pull, 1000, () => Date.now());
    await ring();
    for (let i = 0; i < 20; i++) await ring();
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pull).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("retries a pull that did not finish on the next gap", async () => {
    const pull = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const { ring } = createRingCoalescer(pull, 1000, () => Date.now());
    await ring();
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("cancels the trailing pull and the retry loop on dispose", async () => {
    const pull = vi.fn().mockResolvedValue(false);
    const { ring, dispose } = createRingCoalescer(pull, 1000, () => Date.now());
    await ring();
    expect(pull).toHaveBeenCalledTimes(1);
    dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pull).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds back while the tab is hidden and pulls once it is visible", async () => {
    const doc = new EventTarget();
    vi.stubGlobal("document", doc);
    let hidden = true;
    const pull = vi.fn().mockResolvedValue(true);
    const { ring, dispose } = createRingCoalescer(
      pull,
      1000,
      () => Date.now(),
      () => hidden,
    );
    await ring();
    await vi.advanceTimersByTimeAsync(5000);
    expect(pull).not.toHaveBeenCalled();
    hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(1);
    dispose();
    vi.unstubAllGlobals();
  });

  it("does not start a second pull while one runs, and pulls again after it", async () => {
    let finish: (ok: boolean) => void = () => undefined;
    const pull = vi
      .fn()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => (finish = resolve)))
      .mockResolvedValue(true);
    const { ring } = createRingCoalescer(pull, 1000, () => Date.now());
    const first = ring();
    await vi.advanceTimersByTimeAsync(3000);
    await ring();
    expect(pull).toHaveBeenCalledTimes(1);
    finish(true);
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(pull).toHaveBeenCalledTimes(2);
  });
});

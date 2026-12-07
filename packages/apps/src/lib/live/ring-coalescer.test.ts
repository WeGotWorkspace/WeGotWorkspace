import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRingCoalescer } from "./ring-coalescer";

describe("createRingCoalescer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("passes rings straight through with a zero gap", async () => {
    const pull = vi.fn().mockResolvedValue(true);
    const ring = createRingCoalescer(pull, 0);
    await ring();
    await ring();
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("pulls at the leading edge and once more at the trailing edge", async () => {
    const pull = vi.fn().mockResolvedValue(true);
    const ring = createRingCoalescer(pull, 1000, () => Date.now());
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
    const ring = createRingCoalescer(pull, 1000, () => Date.now());
    await ring();
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pull).toHaveBeenCalledTimes(2);
  });
});

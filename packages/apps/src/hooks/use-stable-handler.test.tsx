import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStableHandler } from "@/hooks/use-stable-handler";

describe("useStableHandler", () => {
  it("keeps its identity and calls the latest handler", () => {
    const first = vi.fn((value: number) => value + 1);
    const second = vi.fn((value: number) => value + 2);
    const { result, rerender } = renderHook(({ handler }) => useStableHandler(handler), {
      initialProps: { handler: first },
    });
    const stable = result.current;
    expect(stable(1)).toBe(2);

    rerender({ handler: second });
    expect(result.current).toBe(stable);
    expect(stable(1)).toBe(3);
    expect(first).toHaveBeenCalledTimes(1);
  });
});

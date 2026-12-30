import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSharedValue } from "./use-shared-value";

type Row = { id: string; name: string };

describe("useSharedValue", () => {
  it("keeps the rows that did not change between renders", () => {
    const first: Row[] = [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ];
    const { result, rerender } = renderHook(({ rows }) => useSharedValue(rows), {
      initialProps: { rows: first },
    });
    expect(result.current).toBe(first);

    rerender({
      rows: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
    });
    expect(result.current).toBe(first);

    rerender({
      rows: [
        { id: "a", name: "A" },
        { id: "b", name: "B2" },
      ],
    });
    expect(result.current).not.toBe(first);
    expect(result.current[0]).toBe(first[0]);
    expect(result.current[1]).toEqual({ id: "b", name: "B2" });
  });
});

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTagSidebarEntries } from "@/tag/src/use-tag-sidebar-entries";

describe("useTagSidebarEntries", () => {
  it("marks only the active tag as selected", () => {
    const { result } = renderHook(() => useTagSidebarEntries(["a", "b"], "b", vi.fn()));
    expect(result.current.map((e) => [e.tag, e.selected])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it("picks another tag, and clears the filter when the active one is picked again", () => {
    const onPick = vi.fn();
    const { result } = renderHook(() => useTagSidebarEntries(["a", "b"], "b", onPick));
    result.current[0].onSelect();
    expect(onPick).toHaveBeenLastCalledWith("a");
    result.current[1].onSelect();
    expect(onPick).toHaveBeenLastCalledWith(null);
  });
});

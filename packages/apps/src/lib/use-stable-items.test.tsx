/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { Star, Trash2 } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useStableHandler, useStableItems } from "@/lib/use-stable-items";

type Action = {
  id: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  onClick?: () => void;
};
const keyOf = (action: Action) => action.id;

describe("useStableItems", () => {
  it("keeps an action while a new icon element of the same kind is drawn", () => {
    const { result, rerender } = renderHook(
      ({ items }: { items: Action[] }) => useStableItems(items, keyOf),
      {
        initialProps: { items: [{ id: "star", label: "Star", icon: <Star />, onClick: () => {} }] },
      },
    );
    const first = result.current![0];
    rerender({ items: [{ id: "star", label: "Star", icon: <Star />, onClick: () => {} }] });
    expect(result.current![0]).toBe(first);
  });

  it("hands out a new action when its label, state or icon changes", () => {
    const { result, rerender } = renderHook(
      ({ items }: { items: Action[] }) => useStableItems(items, keyOf),
      { initialProps: { items: [{ id: "star", label: "Star", icon: <Star /> }] as Action[] } },
    );
    const first = result.current![0];
    rerender({ items: [{ id: "star", label: "Unstar", icon: <Star />, active: true }] });
    const second = result.current![0];
    expect(second).not.toBe(first);
    expect(second.active).toBe(true);
    rerender({ items: [{ id: "star", label: "Unstar", icon: <Trash2 />, active: true }] });
    expect(result.current![0]).not.toBe(second);
  });

  it("calls the latest handler through the kept action", () => {
    const before = vi.fn();
    const after = vi.fn();
    const { result, rerender } = renderHook(
      ({ onClick }: { onClick: () => void }) =>
        useStableItems([{ id: "a", label: "A", icon: null, onClick }], keyOf),
      { initialProps: { onClick: before } },
    );
    const kept = result.current![0];
    rerender({ onClick: after });
    expect(result.current![0]).toBe(kept);
    kept.onClick?.();
    expect(after).toHaveBeenCalledTimes(1);
    expect(before).not.toHaveBeenCalled();
  });
});

describe("useStableHandler", () => {
  it("stays the same function and calls the latest handler", () => {
    const before = vi.fn();
    const after = vi.fn();
    const { result, rerender } = renderHook(({ fn }) => useStableHandler(fn), {
      initialProps: { fn: before },
    });
    const stable = result.current;
    rerender({ fn: after });
    expect(result.current).toBe(stable);
    stable();
    expect(after).toHaveBeenCalledTimes(1);
  });
});

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLinkedEventOpen } from "@/calendar-core/src/use-linked-event-open";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("useLinkedEventOpen", () => {
  it("opens the event a notification link points at, once it has loaded", () => {
    window.history.replaceState(null, "", "/calendar?event=u-2");
    const open = vi.fn();
    const { rerender } = renderHook(({ events }) => useLinkedEventOpen(events, open), {
      initialProps: { events: [] as { id: string; uid?: string }[] },
    });
    expect(open).not.toHaveBeenCalled();
    rerender({
      events: [
        { id: "e1", uid: "u-1" },
        { id: "e2", uid: "u-2" },
      ],
    });
    expect(open).toHaveBeenCalledWith("e2");
    rerender({ events: [{ id: "e2", uid: "u-2" }] });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens nothing without a link", () => {
    const open = vi.fn();
    renderHook(() => useLinkedEventOpen([{ id: "e1", uid: "u-1" }], open));
    expect(open).not.toHaveBeenCalled();
  });
});

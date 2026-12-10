import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureCalendarLink,
  linkedEventUid,
  linkedInviteUid,
} from "@/calendar-core/src/calendar-route-search";

describe("calendar notification links", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.useRealTimers();
  });

  it("keeps the link after the route redirect rewrites the address, for a short while", () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/calendar?invite=u-1&event=u-2");
    captureCalendarLink();
    window.history.replaceState(null, "", "/calendar/month/2026-12-09");
    expect(linkedInviteUid()).toBe("u-1");
    expect(linkedEventUid()).toBe("u-2");
    vi.advanceTimersByTime(31_000);
    expect(linkedInviteUid()).toBeNull();
    expect(linkedEventUid()).toBeNull();
  });
});

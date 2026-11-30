/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readMeetThreadDisplay,
  subscribeMeetThreadDisplay,
  writeMeetThreadDisplay,
} from "@/lib/meet-thread-display";

afterEach(() => window.localStorage.clear());

describe("meet thread display", () => {
  it("defaults to the side panel", () => {
    expect(readMeetThreadDisplay()).toBe("panel");
  });

  it("stores inline and goes back to the default", () => {
    writeMeetThreadDisplay("inline");
    expect(readMeetThreadDisplay()).toBe("inline");
    writeMeetThreadDisplay("panel");
    expect(readMeetThreadDisplay()).toBe("panel");
  });

  it("ignores a stored value it does not know", () => {
    window.localStorage.setItem("wgw.meet.threadDisplay", "drawer");
    expect(readMeetThreadDisplay()).toBe("panel");
  });

  it("tells subscribers about a change", () => {
    const listener = vi.fn();
    const off = subscribeMeetThreadDisplay(listener);
    writeMeetThreadDisplay("inline");
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });
});

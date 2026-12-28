// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { setLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { useDeviceProfileQuestion } from "@/lib/offline/core/device-profile-question";

describe("device profile question while signed out", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("asks without a profile, and not once the sign-out marker is set", () => {
    expect(renderHook(() => useDeviceProfileQuestion()).result.current.shouldAsk).toBe(true);
    setLoggedOutMarker(true);
    expect(renderHook(() => useDeviceProfileQuestion()).result.current.shouldAsk).toBe(false);
  });
});

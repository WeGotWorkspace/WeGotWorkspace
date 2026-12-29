import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  applyMeetVideoLimits,
  useMeetStoppedCamera,
} from "@/meet-core/src/use-meet-stopped-camera";

function room() {
  return {
    cameraStoppedRef: { current: false },
    setCameraStopped: vi.fn(),
    micOnRef: { current: true },
    videoOnRef: { current: true },
  };
}

describe("useMeetStoppedCamera (#2959)", () => {
  it("keeps the gate stable and blocks while blocked or stopped", () => {
    const r = room();
    const blocked = { current: false };
    const { result, rerender } = renderHook(() => useMeetStoppedCamera(r, blocked));
    const first = result.current.gate;
    rerender();
    expect(result.current.gate).toBe(first);
    expect(first.current).toBe(false);
    r.cameraStoppedRef.current = true;
    expect(first.current).toBe(true);
  });

  it("marks the camera stopped and announces camera off without an effect", () => {
    const r = room();
    const { result } = renderHook(() => useMeetStoppedCamera(r, { current: false }));
    const announce = vi.fn().mockResolvedValue(undefined);
    result.current.announceRef.current = announce;
    result.current.onStopped();
    expect(r.setCameraStopped).toHaveBeenCalledWith(true);
    expect(announce).toHaveBeenCalledWith(true, false);
  });

  it("closes the gate and turns the camera off under the audio ceiling", () => {
    const blocked = { current: false };
    const disabled = vi.fn();
    const setVideoOn = vi.fn();
    applyMeetVideoLimits({ maxVideoProfile: "audio" } as never, blocked, disabled, setVideoOn);
    expect(blocked.current).toBe(true);
    expect(disabled).toHaveBeenCalledWith(true);
    expect(setVideoOn).toHaveBeenCalledWith(false);
    applyMeetVideoLimits({ maxVideoProfile: "p720" } as never, blocked, disabled, setVideoOn);
    expect(blocked.current).toBe(false);
    expect(setVideoOn).toHaveBeenCalledTimes(1);
  });

  it("announces our current media now, through the latest announce", () => {
    const r = room();
    const { result } = renderHook(() => useMeetStoppedCamera(r, { current: false }));
    const announce = vi.fn().mockResolvedValue(undefined);
    result.current.announceNow();
    result.current.announceRef.current = announce;
    result.current.announceNow();
    expect(announce).toHaveBeenCalledWith(true, true);
  });
});

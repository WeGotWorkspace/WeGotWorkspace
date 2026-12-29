/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMeetCameraStop } from "@/meet-core/src/use-meet-camera-stop";

function setup(initial: {
  cameraStopped: boolean;
  videoOn?: boolean;
  openFails?: boolean;
  noCamera?: boolean;
}) {
  const announce = vi.fn(async (_mic: boolean, _camera: boolean) => {});
  const ensureLocalMedia = vi.fn(async () => {
    if (initial.openFails) throw new Error("Camera is busy");
    const track = { readyState: "live" } as MediaStreamTrack;
    return { getVideoTracks: () => (initial.noCamera ? [] : [track]) } as unknown as MediaStream;
  });
  const setError = vi.fn();
  const stoppedTrack = { readyState: "live", enabled: true, stop: vi.fn() };
  const stream = {
    getVideoTracks: () => [stoppedTrack],
    removeTrack: vi.fn(),
  } as unknown as MediaStream;
  const state = { cameraStopped: initial.cameraStopped, videoOn: initial.videoOn ?? true };
  const hook = renderHook(() =>
    useMeetCameraStop({
      room: {
        status: "in-call",
        videoOn: state.videoOn,
        cameraStopped: state.cameraStopped,
        setCameraStopped: (value) => {
          state.cameraStopped = typeof value === "function" ? value(state.cameraStopped) : value;
        },
        setError,
        micOnRef: { current: true },
        videoOnRef: { current: state.videoOn },
      },
      announce,
      ensureLocalMedia,
      getLocalStream: () => stream,
    }),
  );
  return { hook, state, announce, ensureLocalMedia, setError, stoppedTrack };
}

describe("useMeetCameraStop (#2959)", () => {
  it("tells the room the camera is off while it is stopped", () => {
    const { hook, announce } = setup({ cameraStopped: true });
    expect(hook.result.current.cameraStopped).toBe(true);
    expect(announce).toHaveBeenCalledWith(true, false);
  });

  it("restart opens the camera again and tells the room it is on", async () => {
    const { hook, state, announce, ensureLocalMedia } = setup({ cameraStopped: true });
    await act(() => hook.result.current.restartCamera());
    expect(ensureLocalMedia).toHaveBeenCalledTimes(1);
    expect(state.cameraStopped).toBe(false);
    expect(announce).toHaveBeenLastCalledWith(true, true);
  });

  it("announces the camera off when the restart opened none (admin limit)", async () => {
    const { hook, announce } = setup({ cameraStopped: true, noCamera: true });
    await act(() => hook.result.current.restartCamera());
    expect(announce).toHaveBeenLastCalledWith(true, false);
  });

  it("a failed restart keeps the notice and shows the error", async () => {
    const { hook, state, setError } = setup({ cameraStopped: true, openFails: true });
    await act(() => hook.result.current.restartCamera());
    expect(state.cameraStopped).toBe(true);
    expect(setError).toHaveBeenCalledWith("Camera is busy");
  });

  it("a failed restart releases a camera that was already added", async () => {
    const { hook, stoppedTrack } = setup({ cameraStopped: true, openFails: true });
    await act(() => hook.result.current.restartCamera());
    expect(stoppedTrack.stop).toHaveBeenCalled();
  });

  it("turning the camera off clears the stopped state", () => {
    const { hook, state } = setup({ cameraStopped: true, videoOn: false });
    expect(hook.result.current.cameraStopped).toBe(false);
    expect(state.cameraStopped).toBe(false);
  });
});

/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMeetMediaDevices } from "@/meet-core/src/use-meet-media-devices";

function device(kind: MediaDeviceKind, deviceId: string, label: string): MediaDeviceInfo {
  return {
    kind,
    deviceId,
    label,
    groupId: "group",
    toJSON() {
      return { kind, deviceId, label, groupId: "group" };
    },
  };
}

describe("useMeetMediaDevices", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stores audio inputs and audio outputs separately", async () => {
    const enumerateDevices = vi
      .fn()
      .mockResolvedValue([
        device("audioinput", "mic-mac", "Default - MacBook Pro Microphone"),
        device("audiooutput", "spk-teams", "Microsoft Teams Audio Device (Virtual)"),
        device("videoinput", "cam-1", "FaceTime HD Camera"),
      ]);
    vi.stubGlobal("navigator", {
      mediaDevices: {
        enumerateDevices,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const { result } = renderHook(() => useMeetMediaDevices());

    await waitFor(() => {
      expect(result.current.audioInputs.map((entry) => entry.deviceId)).toEqual(["mic-mac"]);
    });
    expect(result.current.audioOutputs.map((entry) => entry.deviceId)).toEqual(["spk-teams"]);
    expect(result.current.videoInputs.map((entry) => entry.deviceId)).toEqual(["cam-1"]);
  });

  it("ignores an older device list that resolves after a newer one", async () => {
    const reads: Array<(devices: MediaDeviceInfo[]) => void> = [];
    vi.stubGlobal("navigator", {
      mediaDevices: {
        enumerateDevices: vi.fn(
          () => new Promise<MediaDeviceInfo[]>((resolve) => reads.push(resolve)),
        ),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const { result } = renderHook(() => useMeetMediaDevices());
    act(() => {
      void result.current.refreshDeviceList();
    });

    await act(async () => {
      reads[1]?.([device("audioinput", "mic-new", "New")]);
      await Promise.resolve();
    });
    await act(async () => {
      reads[0]?.([device("audioinput", "mic-old", "Old")]);
      await Promise.resolve();
    });

    expect(reads).toHaveLength(2);
    expect(result.current.audioInputs.map((entry) => entry.deviceId)).toEqual(["mic-new"]);
  });
});

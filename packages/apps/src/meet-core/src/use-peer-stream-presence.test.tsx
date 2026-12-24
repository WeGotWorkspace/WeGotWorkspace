// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  peerStreamPresenceSignature,
  usePeerStreamPresence,
} from "@/meet-core/src/use-peer-stream-presence";

type FakeTrack = {
  id: string;
  kind: "audio" | "video";
  readyState: "live" | "ended";
  enabled: boolean;
  muted: boolean;
  addEventListener: () => void;
  removeEventListener: () => void;
};

function track(id: string, kind: "audio" | "video"): FakeTrack {
  return {
    id,
    kind,
    readyState: "live",
    enabled: true,
    muted: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

function stream(tracks: FakeTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((entry) => entry.kind === "video"),
    getAudioTracks: () => tracks.filter((entry) => entry.kind === "audio"),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaStream;
}

describe("usePeerStreamPresence", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("does not re-render on the poll while nothing changes", () => {
    const video = track("v1", "video");
    const media = stream([video, track("a1", "audio")]);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return usePeerStreamPresence(media);
    });
    const before = renders;
    act(() => vi.advanceTimersByTime(6000));
    expect(renders).toBe(before);
    expect(result.current).toEqual({ cameraRendering: true, micLive: true });
  });

  it("re-renders on the next poll once the camera turns off without an event", () => {
    const video = track("v1", "video");
    const media = stream([video, track("a1", "audio")]);
    const { result } = renderHook(() => usePeerStreamPresence(media));
    video.enabled = false;
    act(() => vi.advanceTimersByTime(600));
    expect(result.current.cameraRendering).toBe(false);
  });
});

describe("peerStreamPresenceSignature", () => {
  it("changes with the track, its state and the mic, not otherwise", () => {
    const video = track("v1", "video");
    const audio = track("a1", "audio");
    const media = stream([video, audio]);
    const first = peerStreamPresenceSignature(media);
    expect(peerStreamPresenceSignature(media)).toBe(first);
    audio.muted = true;
    expect(peerStreamPresenceSignature(media)).not.toBe(first);
    audio.muted = false;
    expect(peerStreamPresenceSignature(stream([track("v2", "video"), audio]))).not.toBe(first);
    expect(peerStreamPresenceSignature(null)).toBe(":0|:0");
  });
});

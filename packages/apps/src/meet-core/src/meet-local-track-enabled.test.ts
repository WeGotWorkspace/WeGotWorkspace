import { describe, expect, it } from "vitest";
import {
  releaseMeetCamera,
  syncMeetLocalTrackEnabled,
} from "@/meet-core/src/meet-local-track-enabled";

function fakeTrack(kind: "audio" | "video", enabled = true) {
  return { kind, enabled };
}

describe("syncMeetLocalTrackEnabled", () => {
  it("sets audio and video track enabled flags from the current intent", () => {
    const audio = fakeTrack("audio", true);
    const video = fakeTrack("video", true);
    const stream = {
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    } as unknown as MediaStream;

    syncMeetLocalTrackEnabled(stream, { mic: true, video: false });

    expect(audio.enabled).toBe(true);
    expect(video.enabled).toBe(false);
  });

  it("is a no-op without a stream", () => {
    expect(() => syncMeetLocalTrackEnabled(null, { mic: false, video: false })).not.toThrow();
  });
});

describe("releaseMeetCamera", () => {
  function liveTrack(kind: "audio" | "video") {
    const track = { kind, readyState: "live", stop: () => (track.readyState = "ended") };
    return track;
  }

  function stream(tracks: ReturnType<typeof liveTrack>[]) {
    return {
      getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
      getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
      removeTrack: (track: ReturnType<typeof liveTrack>) => tracks.splice(tracks.indexOf(track), 1),
    } as unknown as MediaStream;
  }

  it("stops the camera and takes it out of the stream, keeping the mic", () => {
    const video = liveTrack("video");
    const audio = liveTrack("audio");
    const local = stream([audio, video]);
    expect(releaseMeetCamera(local)).toBe(1);
    expect(video.readyState).toBe("ended");
    expect(local.getVideoTracks()).toHaveLength(0);
    expect(local.getAudioTracks()).toEqual([audio]);
    expect(audio.readyState).toBe("live");
  });

  it("does nothing without a camera track or a stream", () => {
    expect(releaseMeetCamera(stream([liveTrack("audio")]))).toBe(0);
    expect(releaseMeetCamera(null)).toBe(0);
  });
});

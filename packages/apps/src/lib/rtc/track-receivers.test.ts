import { describe, expect, it } from "vitest";
import {
  createRtpLevelState,
  receiverOfTrack,
  rememberTrackReceiver,
  RTP_LEVEL_STALE_TICKS,
  rtpSpeechLevel,
} from "@/lib/rtc/track-receivers";

describe("track receivers", () => {
  it("returns the receiver remembered for a track", () => {
    const track = {} as MediaStreamTrack;
    const receiver = {} as RTCRtpReceiver;
    expect(receiverOfTrack(track)).toBeNull();
    rememberTrackReceiver(track, receiver);
    expect(receiverOfTrack(track)).toBe(receiver);
  });
});

describe("rtpSpeechLevel", () => {
  it("reads the loudest source", () => {
    const state = createRtpLevelState();
    const level = rtpSpeechLevel(
      [
        { audioLevel: 0.1, rtpTimestamp: 10 },
        { audioLevel: 0.4, rtpTimestamp: 10 },
      ],
      state,
    );
    expect(level).toBe(0.4);
  });

  it("is 0 without sources or without an audio level", () => {
    expect(rtpSpeechLevel([], createRtpLevelState())).toBe(0);
    expect(rtpSpeechLevel([{ rtpTimestamp: 1 }], createRtpLevelState())).toBe(0);
  });

  it("drops a level once no new packet arrived for a few samples", () => {
    const state = createRtpLevelState();
    const source = { audioLevel: 0.5, rtpTimestamp: 960 };
    expect(rtpSpeechLevel([source], state)).toBe(0.5);
    for (let tick = 1; tick < RTP_LEVEL_STALE_TICKS; tick += 1) {
      expect(rtpSpeechLevel([source], state)).toBe(0.5);
    }
    expect(rtpSpeechLevel([source], state)).toBe(0);
    expect(rtpSpeechLevel([{ audioLevel: 0.5, rtpTimestamp: 1920 }], state)).toBe(0.5);
  });
});

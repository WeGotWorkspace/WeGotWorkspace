import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberTrackReceiver } from "@/lib/rtc/track-receivers";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import {
  MEET_MINI_PLAYER_LEVEL_SAMPLE_MS,
  useMeetSpeechLevels,
  type MeetSpeechSource,
} from "@/meet-core/src/use-meet-speech-levels";

function audioStream(): MediaStream {
  const track = { kind: "audio", id: Math.random().toString(36), readyState: "live" };
  return {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
}

/** A receiver whose sender plays `level` while `talking`, with a new packet on every read. */
function fakeReceiver() {
  const state = { level: 0, rtp: 0 };
  const receiver = {
    getSynchronizationSources: () => {
      state.rtp += 960;
      return [{ audioLevel: state.level, rtpTimestamp: state.rtp, source: 1, timestamp: 0 }];
    },
  } as unknown as RTCRtpReceiver;
  return { receiver, state };
}

const contexts: number[] = [];

class CountingAudioContext {
  constructor() {
    contexts.push(1);
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return { fftSize: 256, getByteTimeDomainData: (samples: Uint8Array) => samples.fill(128) };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

describe("useMeetSpeechLevels", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    contexts.length = 0;
    vi.stubGlobal("AudioContext", CountingAudioContext);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads remote speech from the receiver without an audio graph", async () => {
    const stream = audioStream();
    const { receiver, state } = fakeReceiver();
    rememberTrackReceiver(stream.getAudioTracks()[0] as MediaStreamTrack, receiver);
    const sources: MeetSpeechSource[] = [{ id: "peer", stream, enabled: true }];
    const { result } = renderHook(() =>
      useMeetSpeechLevels(sources, true, { threshold: MEET_MINI_PLAYER_SPEECH_ON }),
    );
    expect(contexts).toHaveLength(0);
    expect(result.current.peer ?? 0).toBe(0);

    state.level = 0.4;
    await act(async () => {
      vi.advanceTimersByTime(MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 10);
    });
    expect(result.current.peer).toBe(1);

    state.level = 0;
    await act(async () => {
      vi.advanceTimersByTime(MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 30);
    });
    expect(result.current.peer).toBe(0);
  });

  it("keeps one analyser context for a stream without a known receiver", () => {
    const remote = audioStream();
    rememberTrackReceiver(remote.getAudioTracks()[0] as MediaStreamTrack, fakeReceiver().receiver);
    renderHook(() =>
      useMeetSpeechLevels(
        [
          { id: "self", stream: audioStream(), enabled: true },
          { id: "peer", stream: remote, enabled: true },
        ],
        true,
      ),
    );
    expect(contexts).toHaveLength(1);
  });
});

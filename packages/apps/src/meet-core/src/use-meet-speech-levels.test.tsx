/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import {
  MEET_MINI_PLAYER_LEVEL_SAMPLE_MS,
  useMeetSpeechLevels,
} from "@/meet-core/src/use-meet-speech-levels";

/** Loudness the fake analyser reports: 128 is silence, 255 a full swing. */
let loud = 128;

class FakeAudioContext {
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
  createMediaStreamSource() {
    return { connect: () => {}, disconnect: () => {} };
  }
  createAnalyser() {
    return {
      fftSize: 0,
      getByteTimeDomainData: (samples: Uint8Array) => samples.fill(loud),
    };
  }
}

const stream = {
  getAudioTracks: () => [{ id: "a1", readyState: "live" }],
} as unknown as MediaStream;
const sources = [{ id: "ada", stream, enabled: true }];

describe("useMeetSpeechLevels with publish off", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", FakeAudioContext);
    loud = 128;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("only calls onChange on a flip, and catches the state up once it publishes again", () => {
    const changes: Array<Readonly<Record<string, number>>> = [];
    let renders = 0;
    const { result, rerender } = renderHook(
      ({ publish }: { publish: boolean }) => {
        renders += 1;
        return useMeetSpeechLevels(sources, true, {
          threshold: MEET_MINI_PLAYER_SPEECH_ON,
          onChange: (levels) => changes.push(levels),
          publish,
        });
      },
      { initialProps: { publish: false } },
    );
    const settled = renders;
    loud = 255;
    act(() => {
      vi.advanceTimersByTime(MEET_MINI_PLAYER_LEVEL_SAMPLE_MS * 10);
    });
    expect(changes.at(-1)).toEqual({ ada: 1 });
    // Ten samples, one flip, and no render.
    expect(changes.filter((levels) => levels.ada === 1)).toHaveLength(1);
    expect(renders).toBe(settled);
    expect(result.current).toEqual({});

    rerender({ publish: true });
    expect(result.current).toEqual({ ada: 1 });
  });
});

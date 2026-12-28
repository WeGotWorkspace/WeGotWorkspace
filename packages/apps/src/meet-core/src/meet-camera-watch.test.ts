import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meetCameraFramesEncoded, watchMeetCamera } from "./meet-camera-watch";

const TUNING = { everyMs: 1000, stillMs: 4000 };

function track(id = "cam-1"): MediaStreamTrack {
  return { id, readyState: "live", enabled: true, muted: false } as unknown as MediaStreamTrack;
}

function setup(start: MediaStreamTrack = track()) {
  const state = {
    camera: start as MediaStreamTrack | null,
    wanted: true,
    /** Frames per encoder; null: no active encoder. */
    frames: new Map([
      ["a", 0],
      ["b", 0],
    ]) as Map<string, number> | null,
    moving: true,
  };
  const stalled = vi.fn((_track: MediaStreamTrack) => {});
  const stop = watchMeetCamera(
    {
      camera: () => state.camera,
      wanted: () => state.wanted,
      framesEncoded: async () => {
        if (state.frames && state.moving) {
          for (const [id, frames] of state.frames) state.frames.set(id, frames + 30);
        }
        return state.frames ? new Map(state.frames) : null;
      },
      stalled,
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    },
    TUNING,
  );
  return { state, stalled, stop };
}

describe("watchMeetCamera (#2959)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves a camera alone while its encoders code frames", async () => {
    const { stalled, stop } = setup();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stalled).not.toHaveBeenCalled();
    stop();
  });

  it("asks for a reopen once the encoders code nothing for stillMs", async () => {
    const { state, stalled, stop } = setup();
    await vi.advanceTimersByTimeAsync(3000);
    state.moving = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(stalled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(stalled).toHaveBeenCalledTimes(1);
    expect(stalled.mock.calls[0]?.[0]).toBe(state.camera);
    stop();
  });

  it("asks again on every stall; the session camera's budget decides when to give up", async () => {
    const { state, stalled, stop } = setup();
    state.moving = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stalled.mock.calls.length).toBeGreaterThan(2);
    stop();
  });

  it("an encoder the plan pauses is no stall while another one codes", async () => {
    const { state, stalled, stop } = setup();
    await vi.advanceTimersByTimeAsync(3000);
    // "a" has coded far more; once it pauses, the sum falls, but "b" still moves.
    state.frames?.set("a", 10_000);
    await vi.advanceTimersByTimeAsync(1000);
    state.frames?.delete("a");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stalled).not.toHaveBeenCalled();
    stop();
  });

  it("starts over on a new track", async () => {
    const { state, stalled, stop } = setup();
    state.moving = false;
    await vi.advanceTimersByTimeAsync(3000);
    state.camera = track("cam-2");
    await vi.advanceTimersByTimeAsync(3000);
    expect(stalled).not.toHaveBeenCalled();
    stop();
  });

  it("waits while no encoder is active, the camera is off, muted or not wanted", async () => {
    const { state, stalled, stop } = setup();
    state.moving = false;
    state.frames = null;
    await vi.advanceTimersByTimeAsync(10_000);
    state.frames = new Map([["a", 100]]);
    state.wanted = false;
    await vi.advanceTimersByTimeAsync(10_000);
    state.wanted = true;
    state.camera = { ...track(), muted: true } as unknown as MediaStreamTrack;
    await vi.advanceTimersByTimeAsync(10_000);
    state.camera = { ...track(), enabled: false } as unknown as MediaStreamTrack;
    await vi.advanceTimersByTimeAsync(10_000);
    state.camera = null;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stalled).not.toHaveBeenCalled();
    stop();
  });

  it("starts the window over when the page was hidden or shown", async () => {
    const doc = new EventTarget() as EventTarget & { visibilityState: string };
    doc.visibilityState = "visible";
    vi.stubGlobal("document", doc);
    try {
      const { state, stalled, stop } = setup();
      state.moving = false;
      await vi.advanceTimersByTimeAsync(3000);
      doc.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(3000);
      expect(stalled).not.toHaveBeenCalled();
      doc.visibilityState = "hidden";
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stalled).not.toHaveBeenCalled();
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stops reading once stopped", async () => {
    const { state, stalled, stop } = setup();
    state.moving = false;
    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stalled).not.toHaveBeenCalled();
  });
});

describe("meetCameraFramesEncoded (#2959)", () => {
  function pc(
    senders: Array<{
      track: MediaStreamTrack | null;
      stats: Array<Record<string, unknown>>;
      encodings?: Array<{ active?: boolean }>;
    }>,
    connectionState = "connected",
  ): RTCPeerConnection {
    return {
      connectionState,
      getSenders: () =>
        senders.map((sender) => ({
          track: sender.track,
          getParameters: () => ({ encodings: sender.encodings ?? [{ active: true }] }),
          getStats: async () => new Map(sender.stats.map((stat, index) => [String(index), stat])),
        })),
    } as unknown as RTCPeerConnection;
  }

  it("reads the camera's active encoders one by one and skips other tracks and closed links", async () => {
    const camera = track();
    const other = track("share");
    const total = await meetCameraFramesEncoded(
      [
        pc([
          {
            track: camera,
            stats: [{ type: "outbound-rtp", id: "v", active: true, framesEncoded: 100 }],
          },
          {
            track: other,
            stats: [{ type: "outbound-rtp", id: "s", active: true, framesEncoded: 999 }],
          },
        ]),
        pc([{ track: camera, stats: [{ type: "outbound-rtp", id: "v", framesEncoded: 50 }] }]),
        pc(
          [
            {
              track: camera,
              stats: [{ type: "outbound-rtp", id: "v", active: true, framesEncoded: 7 }],
            },
          ],
          "closed",
        ),
      ],
      camera,
    );
    expect(total).toEqual(
      new Map([
        ["0:v", 100],
        ["1:v", 50],
      ]),
    );
  });

  it("is null when every encoding of the sender is paused, whatever the stats say", async () => {
    const camera = track();
    const total = await meetCameraFramesEncoded(
      [
        pc([
          {
            track: camera,
            encodings: [{ active: false }, { active: false }],
            stats: [{ type: "outbound-rtp", id: "v", framesEncoded: 9 }],
          },
        ]),
      ],
      camera,
    );
    expect(total).toBeNull();
  });

  it("skips a link that is not connected", async () => {
    const camera = track();
    const stats = [{ type: "outbound-rtp", id: "v", framesEncoded: 9 }];
    for (const state of ["disconnected", "connecting", "failed"]) {
      expect(
        await meetCameraFramesEncoded([pc([{ track: camera, stats }], state)], camera),
      ).toBeNull();
    }
  });
});

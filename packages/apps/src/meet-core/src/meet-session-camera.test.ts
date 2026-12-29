import { afterEach, describe, expect, it, vi } from "vitest";
import { MEET_CAMERA_REOPEN_BUDGET, MeetSessionCamera } from "@/meet-core/src/meet-session-camera";

type FakeTrack = MediaStreamTrack & { stopped: boolean };

let ids = 0;
function fakeTrack(): FakeTrack {
  const track = {
    id: `cam-${(ids += 1)}`,
    kind: "video",
    enabled: true,
    contentHint: "",
    readyState: "live",
    stopped: false,
    getSettings: () => ({ deviceId: "cam-1" }),
    stop() {
      track.stopped = true;
      track.readyState = "ended";
    },
  };
  return track as unknown as FakeTrack;
}

function fakeStream(...tracks: MediaStreamTrack[]): MediaStream {
  const list = [...tracks];
  return {
    getVideoTracks: () => [...list],
    addTrack: (track: MediaStreamTrack) => list.push(track),
    removeTrack: (track: MediaStreamTrack) => {
      const index = list.indexOf(track);
      if (index >= 0) list.splice(index, 1);
    },
  } as unknown as MediaStream;
}

function setup(options: { openFails?: boolean } = {}) {
  const stream = fakeStream(fakeTrack());
  let now = 0;
  const stopped = vi.fn();
  const replaceVideoTrack = vi.fn(async (_track: MediaStreamTrack) => {});
  const wanted = { current: true };
  const camera = new MeetSessionCamera({
    stream: () => stream,
    localStream: () => stream,
    wanted: () => wanted.current,
    screenTrackId: () => null,
    replaceVideoTrack,
    peerConnections: () => [],
    stopped,
    open: async () => {
      if (options.openFails) throw new Error("NotReadableError");
      return fakeStream(fakeTrack());
    },
    now: () => now,
  });
  const current = () => stream.getVideoTracks()[0] as FakeTrack | undefined;
  return {
    camera,
    stream,
    stopped,
    replaceVideoTrack,
    wanted,
    current,
    advance: (ms: number) => (now += ms),
  };
}

describe("MeetSessionCamera gives up on a camera that keeps stalling (#2959)", () => {
  afterEach(() => vi.restoreAllMocks());
  vi.spyOn(console, "warn").mockImplementation(() => {});

  it("reopens a stalled camera within the budget, then stops it and says so", async () => {
    const { camera, stopped, replaceVideoTrack, current } = setup();
    for (let i = 0; i < MEET_CAMERA_REOPEN_BUDGET.reopens; i += 1) {
      const stalled = current()!;
      await camera.reopen(stalled);
      expect(stalled.stopped).toBe(true);
      expect(current()).not.toBe(stalled);
    }
    expect(replaceVideoTrack).toHaveBeenCalledTimes(MEET_CAMERA_REOPEN_BUDGET.reopens);
    expect(stopped).not.toHaveBeenCalled();

    const last = current()!;
    await camera.reopen(last);
    // Released as camera off does: nothing left to send, so no black picture.
    expect(last.stopped).toBe(true);
    expect(current()).toBeUndefined();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("stops the camera when opening it again fails", async () => {
    const { camera, stopped, current } = setup({ openFails: true });
    const stalled = current()!;
    await camera.reopen(stalled);
    expect(stalled.stopped).toBe(true);
    expect(current()).toBeUndefined();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("a stall now and then in a long call is reopened, not given up", async () => {
    const { camera, stopped, current, advance } = setup();
    for (let i = 0; i < 5; i += 1) {
      await camera.reopen(current()!);
      advance(MEET_CAMERA_REOPEN_BUDGET.windowMs);
    }
    expect(stopped).not.toHaveBeenCalled();
    expect(current()?.readyState).toBe("live");
  });

  it("leaves a camera the user turned off alone", async () => {
    const { camera, stopped, wanted, current } = setup({ openFails: true });
    wanted.current = false;
    await camera.reopen(current()!);
    expect(stopped).not.toHaveBeenCalled();
  });
});

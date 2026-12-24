import { describe, expect, it, vi } from "vitest";
import {
  reopenMeetCamera,
  sendLiveMeetCamera,
  type MeetCameraReopenDeps,
} from "@/meet-core/src/meet-camera-reopen";

type FakeTrack = MediaStreamTrack & { stopped: boolean };

function fakeTrack(id: string, deviceId = "cam-1"): FakeTrack {
  const track = {
    id,
    kind: "video",
    enabled: true,
    contentHint: "",
    readyState: "live",
    stopped: false,
    getSettings: () => ({ deviceId }),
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

function setup(overrides: Partial<MeetCameraReopenDeps> = {}) {
  const stalled = fakeTrack("old");
  stalled.contentHint = "motion";
  const stream = fakeStream(stalled);
  const fresh = fakeTrack("new");
  const deps = {
    stream: () => stream,
    wanted: () => true,
    sharing: () => false,
    open: vi.fn(async (_deviceId: string | undefined) => fakeStream(fresh)),
    replaceVideoTrack: vi.fn(async (_track: MediaStreamTrack) => {}),
    ...overrides,
  };
  return { stalled, stream, fresh, deps };
}

describe("reopenMeetCamera (#2959)", () => {
  it("opens the same camera again and puts the new track in the stalled one's place", async () => {
    const { stalled, stream, fresh, deps } = setup();
    expect(await reopenMeetCamera(stalled, deps)).toBe("reopened");
    expect(deps.open).toHaveBeenCalledWith("cam-1");
    expect(stream.getVideoTracks()).toEqual([fresh]);
    expect(stalled.stopped).toBe(true);
    expect(fresh.contentHint).toBe("motion");
    expect(deps.replaceVideoTrack).toHaveBeenCalledWith(fresh);
  });

  it("reports a failed swap on the senders instead of throwing", async () => {
    const { stalled, stream, fresh, deps } = setup({
      replaceVideoTrack: vi.fn(async () => {
        throw new Error("replaceTrack failed");
      }),
    });
    expect(await reopenMeetCamera(stalled, deps)).toBe("failed");
    expect(stream.getVideoTracks()).toEqual([fresh]);
  });

  it("opens the new track before it stops the stalled one", async () => {
    const { stalled, deps } = setup();
    const open = deps.open;
    deps.open = vi.fn(async (deviceId: string | undefined) => {
      expect(stalled.stopped).toBe(false);
      return open(deviceId);
    });
    expect(await reopenMeetCamera(stalled, deps)).toBe("reopened");
  });

  it("leaves the video slot to a live share", async () => {
    const { stalled, stream, fresh, deps } = setup({ sharing: () => true });
    expect(await reopenMeetCamera(stalled, deps)).toBe("reopened");
    expect(stream.getVideoTracks()).toEqual([fresh]);
    expect(deps.replaceVideoTrack).not.toHaveBeenCalled();
  });

  it("keeps a camera that is turned off disabled", async () => {
    const { stalled, fresh, deps } = setup();
    stalled.enabled = false;
    await reopenMeetCamera(stalled, deps);
    expect(fresh.enabled).toBe(false);
  });

  it("does nothing while the camera is not wanted, or the track is no longer the call's", async () => {
    const off = setup({ wanted: () => false });
    expect(await reopenMeetCamera(off.stalled, off.deps)).toBe("skipped");
    expect(off.deps.open).not.toHaveBeenCalled();
    const gone = setup({ stream: () => null });
    expect(await reopenMeetCamera(gone.stalled, gone.deps)).toBe("skipped");
    const other = setup();
    expect(await reopenMeetCamera(fakeTrack("someone-else"), other.deps)).toBe("skipped");
    expect(other.deps.open).not.toHaveBeenCalled();
  });

  it("stops the new track when the camera went off while it opened", async () => {
    let wanted = true;
    const { stalled, stream, fresh, deps } = setup({ wanted: () => wanted });
    const open = deps.open;
    deps.open = vi.fn(async (deviceId: string | undefined) => {
      wanted = false;
      return open(deviceId);
    });
    expect(await reopenMeetCamera(stalled, deps)).toBe("skipped");
    expect(fresh.stopped).toBe(true);
    expect(stream.getVideoTracks()).toEqual([stalled]);
    expect(stalled.stopped).toBe(false);
    expect(deps.replaceVideoTrack).not.toHaveBeenCalled();
  });

  it("reports a camera that cannot be opened and keeps the old track", async () => {
    const { stalled, stream, deps } = setup({
      open: vi.fn(async () => {
        throw new DOMException("busy", "NotReadableError");
      }),
    });
    expect(await reopenMeetCamera(stalled, deps)).toBe("failed");
    expect(stream.getVideoTracks()).toEqual([stalled]);
    expect(stalled.stopped).toBe(false);
  });
});

describe("sendLiveMeetCamera (#2959)", () => {
  it("sends the remembered camera while it is live", async () => {
    const live = fakeTrack("cam");
    const replace = vi.fn(async (_track: MediaStreamTrack) => {});
    await sendLiveMeetCamera({ current: live }, fakeStream(live), replace);
    expect(replace).toHaveBeenCalledWith(live);
  });

  it("sends the stream's live camera when the remembered one was replaced during a share", async () => {
    const old = fakeTrack("old");
    old.stop();
    const fresh = fakeTrack("new");
    const remembered = { current: old as MediaStreamTrack | null };
    const replace = vi.fn(async (_track: MediaStreamTrack) => {});
    await sendLiveMeetCamera(remembered, fakeStream(fresh), replace);
    expect(replace).toHaveBeenCalledWith(fresh);
    expect(remembered.current).toBe(fresh);
  });

  it("sends nothing when the camera is off", async () => {
    const replace = vi.fn(async (_track: MediaStreamTrack) => {});
    await sendLiveMeetCamera({ current: null }, fakeStream(), replace);
    expect(replace).not.toHaveBeenCalled();
  });
});

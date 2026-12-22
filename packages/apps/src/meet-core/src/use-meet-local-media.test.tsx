/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  useMeetLocalMedia,
  type MeetLocalMediaHolders,
} from "@/meet-core/src/use-meet-local-media";

type MeetRtc = Parameters<typeof useMeetLocalMedia>[0]["meetRtc"];

type FakeTrack = MediaStreamTrack & { enabled: boolean };

function fakeTrack(kind: "audio" | "video", id: string): FakeTrack {
  return { kind, id, enabled: true, stop: vi.fn() } as unknown as FakeTrack;
}

function fakeStream(...tracks: FakeTrack[]): MediaStream {
  const list = [...tracks];
  return {
    getTracks: () => [...list],
    getAudioTracks: () => list.filter((track) => track.kind === "audio"),
    getVideoTracks: () => list.filter((track) => track.kind === "video"),
    addTrack: (track: FakeTrack) => list.push(track),
    removeTrack: (track: FakeTrack) => list.splice(list.indexOf(track), 1),
  } as unknown as MediaStream;
}

describe("useMeetLocalMedia screen share", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubDisplay(getDisplayMedia: () => Promise<MediaStream>) {
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream()),
        getDisplayMedia: vi.fn(getDisplayMedia),
        enumerateDevices: vi.fn(async () => []),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    return (navigator.mediaDevices as unknown as { getDisplayMedia: Mock }).getDisplayMedia;
  }

  it("opens one picker and keeps one stream when start is called twice at once", async () => {
    const picker = deferred<MediaStream>();
    const screen = fakeTrack("video", "screen");
    const getDisplayMedia = stubDisplay(() => picker.promise);
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, mediaHolders));

    await act(async () => {
      const first = result.current.media.startScreenShare();
      const second = result.current.media.startScreenShare();
      picker.resolve(fakeStream(screen));
      await Promise.all([first, second]);
    });

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(mediaHolders.screenStream.current?.getVideoTracks()).toEqual([screen]);
    expect(screen.contentHint).toBe("detail");
  });

  it("does not open a picker while a share is already live", async () => {
    const getDisplayMedia = stubDisplay(async () => fakeStream(fakeTrack("video", "second")));
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    mediaHolders.screenStream.current = fakeStream(fakeTrack("video", "live"));
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, mediaHolders));

    await act(async () => {
      await result.current.media.startScreenShare();
    });

    expect(getDisplayMedia).not.toHaveBeenCalled();
  });

  it("stops every track of the share on stop", async () => {
    stubDisplay(async () => fakeStream());
    const audio = fakeTrack("audio", "screen-audio");
    const video = fakeTrack("video", "screen");
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    mediaHolders.screenStream.current = fakeStream(video, audio);
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, mediaHolders));

    await act(async () => {
      await result.current.media.stopScreenShare();
    });

    expect(video.stop).toHaveBeenCalled();
    expect(audio.stop).toHaveBeenCalled();
    expect(mediaHolders.screenStream.current).toBeNull();
  });

  it("sets the camera track to motion", async () => {
    const camera = fakeTrack("video", "cam");
    stubMediaDevices(async () => fakeStream(fakeTrack("audio", "mic"), camera));
    const { result } = renderHook(() => useHarness({ mic: true, video: true }, holders(null)));

    await act(async () => {
      await result.current.media.ensureLocalMedia();
    });

    expect(camera.contentHint).toBe("motion");
  });
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function stubMediaDevices(getUserMedia: () => Promise<MediaStream>) {
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(getUserMedia),
      enumerateDevices: vi.fn(async () => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
}

function holders(stream: MediaStream | null): MeetLocalMediaHolders {
  return {
    localStream: { current: stream },
    screenStream: { current: null },
    cameraTrack: { current: stream?.getVideoTracks()[0] ?? null },
    selectedMicId: { current: null },
    selectedCamId: { current: null },
  };
}

/** Mirrors `MeetCallStore`: the setter writes the ref synchronously, then renders. */
type HarnessSpies = {
  replaceAudioTrack: Mock<(track: MediaStreamTrack) => Promise<void>>;
  replaceVideoTrack: Mock<(track: MediaStreamTrack) => Promise<void>>;
  announceMediaPresence: Mock<(mic: boolean, camera: boolean, screen?: boolean) => Promise<void>>;
  setError: Mock<(value: string | null) => void>;
};

function harnessSpies(): HarnessSpies {
  return {
    replaceAudioTrack: vi.fn(async () => undefined),
    replaceVideoTrack: vi.fn(async () => undefined),
    announceMediaPresence: vi.fn(async () => undefined),
    setError: vi.fn(),
  };
}

function useHarness(
  initial: { mic: boolean; video: boolean },
  mediaHolders: MeetLocalMediaHolders,
  spies: HarnessSpies = harnessSpies(),
) {
  const micOnRef = useRef(initial.mic);
  const videoOnRef = useRef(initial.video);
  const screenOnRef = useRef(false);
  const [micOn, setMicState] = useState(initial.mic);
  const [videoOn, setVideoState] = useState(initial.video);
  const setMicOn = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    micOnRef.current = typeof value === "function" ? value(micOnRef.current) : value;
    setMicState(micOnRef.current);
  }, []);
  const setVideoOn = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    videoOnRef.current = typeof value === "function" ? value(videoOnRef.current) : value;
    setVideoState(videoOnRef.current);
  }, []);
  const media = useMeetLocalMedia({
    meetRtc: {
      replaceAudioTrack: spies.replaceAudioTrack,
      replaceVideoTrack: spies.replaceVideoTrack,
      setEncodingPrefs: vi.fn(),
    } as unknown as MeetRtc,
    mediaHolders,
    micOn,
    videoOn,
    screenOn: false,
    setMicOn,
    setVideoOn,
    setScreenOn: vi.fn(),
    setError: spies.setError,
    announceMediaPresence: spies.announceMediaPresence,
    micOnRef,
    videoOnRef,
    screenOnRef,
  });
  return { media, setMicOn, setVideoOn, micOn, videoOn };
}

describe("useMeetLocalMedia join without focus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("finishes the join while enumerateDevices() never resolves", async () => {
    // Firefox holds `enumerateDevices()` until the page has focus.
    const enumerateDevices = vi.fn(() => new Promise<MediaDeviceInfo[]>(() => undefined));
    const stream = fakeStream(fakeTrack("audio", "mic"), fakeTrack("video", "cam"));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => stream),
        enumerateDevices,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const mediaHolders = holders(null);
    const { result } = renderHook(() => useHarness({ mic: true, video: true }, mediaHolders));

    let joined: MediaStream | undefined;
    await act(async () => {
      joined = await result.current.media.ensureLocalMedia();
    });

    expect(joined).toBe(stream);
    expect(mediaHolders.localStream.current).toBe(stream);
    expect(enumerateDevices).toHaveBeenCalledTimes(2);
  });

  it("fills the device pickers when the held device list arrives after the join", async () => {
    const held = deferred<MediaDeviceInfo[]>();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => fakeStream(fakeTrack("audio", "mic"))),
        enumerateDevices: vi.fn(() => held.promise),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, holders(null)));

    await act(async () => {
      await result.current.media.ensureLocalMedia();
    });
    expect(result.current.media.audioInputs).toEqual([]);

    await act(async () => {
      held.resolve([mediaDevice("audioinput", "mic-1"), mediaDevice("videoinput", "cam-1")]);
      await held.promise;
    });

    expect(result.current.media.audioInputs.map((entry) => entry.deviceId)).toEqual(["mic-1"]);
    expect(result.current.media.videoInputs.map((entry) => entry.deviceId)).toEqual(["cam-1"]);
  });
});

function mediaDevice(kind: MediaDeviceKind, deviceId: string): MediaDeviceInfo {
  return { kind, deviceId, label: deviceId, groupId: "group", toJSON: () => ({}) };
}

describe("useMeetLocalMedia camera state", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the camera off when it is switched off while the permission prompt is open", async () => {
    const camera = fakeTrack("video", "cam");
    const prompt = deferred<MediaStream>();
    stubMediaDevices(() => prompt.promise);
    const mediaHolders = holders(null);
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, mediaHolders));

    act(() => result.current.media.toggleVideo());
    act(() => result.current.media.toggleVideo());
    await act(async () => {
      prompt.resolve(fakeStream(fakeTrack("audio", "mic"), camera));
      await prompt.promise;
    });

    expect(camera.stop).toHaveBeenCalled();
    expect(mediaHolders.localStream.current?.getVideoTracks()).toEqual([]);
    expect(mediaHolders.cameraTrack.current).toBeNull();
  });

  it("never adds the camera to an audio-only stream when video is switched off during the prompt", async () => {
    const camera = fakeTrack("video", "cam");
    const prompt = deferred<MediaStream>();
    stubMediaDevices(() => prompt.promise);
    const local = fakeStream(fakeTrack("audio", "mic"));
    const mediaHolders = holders(local);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: true, video: false }, mediaHolders, spies),
    );

    act(() => result.current.media.toggleVideo());
    act(() => result.current.media.toggleVideo());
    await act(async () => {
      prompt.resolve(fakeStream(camera));
      await prompt.promise;
    });

    expect(camera.stop).toHaveBeenCalled();
    expect(local.getVideoTracks()).toEqual([]);
    expect(mediaHolders.cameraTrack.current).toBeNull();
    expect(spies.replaceVideoTrack).not.toHaveBeenCalled();
  });

  it("turns a live camera off when video is switched off outside the toggle", () => {
    stubMediaDevices(async () => fakeStream());
    const camera = fakeTrack("video", "cam");
    const mic = fakeTrack("audio", "mic");
    const local = fakeStream(mic, camera);
    const mediaHolders = holders(local);
    const { result } = renderHook(() => useHarness({ mic: true, video: true }, mediaHolders));

    act(() => result.current.setVideoOn(false));
    act(() => result.current.setMicOn(false));

    // The camera is stopped and leaves the stream (#2779); the mic is only disabled.
    expect(camera.stop).toHaveBeenCalled();
    expect(local.getVideoTracks()).toEqual([]);
    expect(mediaHolders.cameraTrack.current).toBeNull();
    expect(mic.enabled).toBe(false);
  });

  it("keeps a switched camera off when video was switched off during the switch", async () => {
    const next = fakeTrack("video", "cam-2");
    const switching = deferred<MediaStream>();
    stubMediaDevices(() => switching.promise);
    const mediaHolders = holders(
      fakeStream(fakeTrack("audio", "mic"), fakeTrack("video", "cam-1")),
    );
    const { result } = renderHook(() => useHarness({ mic: true, video: true }, mediaHolders));

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.media.switchCamera("cam-2");
    });
    act(() => result.current.setVideoOn(false));
    await act(async () => {
      switching.resolve(fakeStream(next));
      await pending;
    });

    expect(next.stop).toHaveBeenCalled();
    expect(mediaHolders.localStream.current?.getVideoTracks()).not.toContain(next);
  });

  it("opens the camera and sends it to peers when turned on after an audio-only join", async () => {
    const camera = fakeTrack("video", "cam");
    const opened = deferred<MediaStream>();
    stubMediaDevices(() => opened.promise);
    const local = fakeStream(fakeTrack("audio", "mic"));
    const mediaHolders = holders(local);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: true, video: false }, mediaHolders, spies),
    );

    act(() => result.current.media.toggleVideo());
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false, video: expect.any(Object) }),
    );
    await act(async () => {
      opened.resolve(fakeStream(camera));
      await opened.promise;
    });

    expect(local.getVideoTracks()).toEqual([camera]);
    expect(mediaHolders.cameraTrack.current).toBe(camera);
    expect(camera.enabled).toBe(true);
    expect(spies.replaceVideoTrack).toHaveBeenCalledWith(camera);
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(true, true);

    act(() => result.current.media.toggleVideo());

    // Off stops the camera (#2779): the OS indicator goes off and nothing is sent.
    expect(camera.stop).toHaveBeenCalled();
    expect(local.getVideoTracks()).toEqual([]);
    expect(mediaHolders.cameraTrack.current).toBeNull();
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(true, false);

    // On again opens a new camera and sends it.
    const again = fakeTrack("video", "cam-again");
    stubMediaDevices(async () => fakeStream(again));
    await act(async () => {
      result.current.media.toggleVideo();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(local.getVideoTracks()).toEqual([again]);
    expect(spies.replaceVideoTrack).toHaveBeenLastCalledWith(again);
  });

  it("turns the toggle back off when the camera cannot be opened", async () => {
    stubMediaDevices(async () => {
      throw new Error("Permission denied");
    });
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: true, video: false }, mediaHolders, spies),
    );

    await act(async () => {
      result.current.media.toggleVideo();
      await Promise.resolve();
    });

    expect(spies.setError).toHaveBeenCalledWith("Permission denied");
    expect(result.current.videoOn).toBe(false);
    expect(spies.announceMediaPresence).not.toHaveBeenCalled();
  });

  it("keeps one camera when two callers open it at the same time", async () => {
    const first = fakeTrack("video", "cam-a");
    const second = fakeTrack("video", "cam-b");
    const prompts = [deferred<MediaStream>(), deferred<MediaStream>()];
    let call = 0;
    stubMediaDevices(() => prompts[call++]!.promise);
    const local = fakeStream(fakeTrack("audio", "mic"));
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: true, video: false }, holders(local), spies),
    );

    let shellCall: Promise<MediaStream> = Promise.resolve(local);
    act(() => {
      result.current.media.toggleVideo();
      // The workspace shell re-runs `ensureLocalMedia` when its identity changes.
      shellCall = result.current.media.ensureLocalMedia();
    });
    await act(async () => {
      prompts[0]!.resolve(fakeStream(first));
      prompts[1]!.resolve(fakeStream(second));
      await shellCall;
    });

    expect(local.getVideoTracks()).toEqual([first]);
    expect(second.stop).toHaveBeenCalled();
    expect(spies.replaceVideoTrack).toHaveBeenCalledTimes(1);
  });

  it("keeps a live screen share on the peers when the camera turns on, and restores the camera after", async () => {
    const camera = fakeTrack("video", "cam");
    stubMediaDevices(async () => fakeStream(camera));
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    const screen = fakeTrack("video", "screen");
    mediaHolders.screenStream.current = fakeStream(screen);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: true, video: false }, mediaHolders, spies),
    );

    await act(async () => {
      result.current.media.toggleVideo();
      await Promise.resolve();
    });

    expect(mediaHolders.cameraTrack.current).toBe(camera);
    expect(spies.replaceVideoTrack).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.media.stopScreenShare();
    });

    expect(screen.stop).toHaveBeenCalled();
    expect(spies.replaceVideoTrack).toHaveBeenCalledWith(camera);
  });
});

describe("useMeetLocalMedia join with mic and camera off (#2951)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubEmptyMediaStream() {
    vi.stubGlobal(
      "MediaStream",
      vi.fn(function MediaStream() {
        return fakeStream();
      }),
    );
  }

  it("joins receive-only without asking the browser for media", async () => {
    stubEmptyMediaStream();
    stubMediaDevices(async () => {
      throw new TypeError("At least one of audio and video must be requested");
    });
    const mediaHolders = holders(null);
    const { result } = renderHook(() => useHarness({ mic: false, video: false }, mediaHolders));

    let stream: MediaStream | null = null;
    await act(async () => {
      stream = await result.current.media.ensureLocalMedia();
    });

    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(stream).not.toBeNull();
    expect(stream!.getTracks()).toEqual([]);
    expect(mediaHolders.localStream.current).toBe(stream);
    expect(mediaHolders.cameraTrack.current).toBeNull();

    // A second call (the retry, or the join after the lobby) keeps the same stream.
    await act(async () => {
      expect(await result.current.media.ensureLocalMedia()).toBe(stream);
    });
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("opens only the mic and sends it when the mic is turned on after that join", async () => {
    stubEmptyMediaStream();
    const mic = fakeTrack("audio", "mic");
    stubMediaDevices(async () => fakeStream(mic));
    const mediaHolders = holders(null);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: false, video: false }, mediaHolders, spies),
    );
    await act(async () => {
      await result.current.media.ensureLocalMedia();
    });

    await act(async () => {
      result.current.media.toggleMic();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ audio: expect.any(Object), video: false }),
    );
    const local = mediaHolders.localStream.current!;
    expect(local.getAudioTracks()).toEqual([mic]);
    expect(local.getVideoTracks()).toEqual([]);
    expect(mic.enabled).toBe(true);
    expect(spies.replaceAudioTrack).toHaveBeenCalledWith(mic);
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(true, false);

    // Off again only mutes: the mic stays open, like a join with the mic on.
    act(() => result.current.media.toggleMic());
    expect(mic.enabled).toBe(false);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(false, false);
  });

  it("opens the camera when it is turned on after that join", async () => {
    stubEmptyMediaStream();
    const camera = fakeTrack("video", "cam");
    stubMediaDevices(async () => fakeStream(camera));
    const mediaHolders = holders(null);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: false, video: false }, mediaHolders, spies),
    );
    await act(async () => {
      await result.current.media.ensureLocalMedia();
    });

    await act(async () => {
      result.current.media.toggleVideo();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false, video: expect.any(Object) }),
    );
    expect(mediaHolders.localStream.current!.getVideoTracks()).toEqual([camera]);
    expect(spies.replaceVideoTrack).toHaveBeenCalledWith(camera);
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(false, true);
  });

  it("turns the mic toggle back off when the mic cannot be opened", async () => {
    stubEmptyMediaStream();
    stubMediaDevices(async () => {
      throw new Error("Permission denied");
    });
    const mediaHolders = holders(null);
    const spies = harnessSpies();
    const { result } = renderHook(() =>
      useHarness({ mic: false, video: false }, mediaHolders, spies),
    );
    await act(async () => {
      await result.current.media.ensureLocalMedia();
    });

    await act(async () => {
      result.current.media.toggleMic();
      await Promise.resolve();
    });

    expect(result.current.micOn).toBe(false);
    expect(spies.setError).toHaveBeenCalledWith("Permission denied");
    expect(spies.announceMediaPresence).not.toHaveBeenCalled();
    expect(spies.replaceAudioTrack).not.toHaveBeenCalled();
  });
});

describe("useMeetLocalMedia camera switch (#3018)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * A phone that can open one camera at a time (Galaxy A06): opening a camera
   * while another is still open is refused with `NotReadableError`, like a
   * camera listed in `broken`.
   */
  function oneCameraPhone(broken: readonly string[] = []) {
    const events: string[] = [];
    const open = new Set<string>();
    const camera = (deviceId: string): FakeTrack => {
      const track = fakeTrack("video", `${deviceId}-${events.length}`);
      (track as unknown as { getSettings: () => MediaTrackSettings }).getSettings = () => ({
        deviceId,
      });
      track.stop = vi.fn(() => {
        if (open.delete(track.id)) events.push(`stop ${deviceId}`);
      });
      open.add(track.id);
      return track;
    };
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const video = constraints.video as MediaTrackConstraints;
      const deviceId = (video.deviceId as { exact: string }).exact;
      events.push(`open ${deviceId}`);
      if (open.size > 0 || broken.includes(deviceId)) {
        // Chrome throws a DOMException, which is an Error there (not in jsdom).
        throw Object.assign(new Error("Could not start video source"), {
          name: "NotReadableError",
        });
      }
      return fakeStream(camera(deviceId));
    });
    stubMediaDevices(getUserMedia as unknown as () => Promise<MediaStream>);
    return { events, camera, getUserMedia };
  }

  function callWith(front: FakeTrack, events: string[]) {
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic"), front));
    const spies = harnessSpies();
    spies.replaceVideoTrack.mockImplementation(async (track) => {
      events.push(`send ${(track.getSettings?.() ?? {}).deviceId}`);
    });
    const hook = renderHook(() => useHarness({ mic: true, video: true }, mediaHolders, spies));
    return { mediaHolders, spies, hook };
  }

  it("stops the old camera before it opens the new one, then sends the new one", async () => {
    const phone = oneCameraPhone();
    const front = phone.camera("front");
    const { mediaHolders, spies, hook } = callWith(front, phone.events);

    await act(async () => {
      await hook.result.current.media.switchCamera("back");
    });

    expect(phone.events).toEqual(["stop front", "open back", "send back"]);
    const [back] = mediaHolders.localStream.current!.getVideoTracks();
    expect(back?.getSettings().deviceId).toBe("back");
    expect(mediaHolders.cameraTrack.current).toBe(back);
    expect(hook.result.current.media.selectedCamId).toBe("back");
    expect(spies.setError).not.toHaveBeenCalled();

    // And back to the front camera the same way.
    phone.events.length = 0;
    await act(async () => {
      await hook.result.current.media.switchCamera("front");
    });
    expect(phone.events).toEqual(["stop back", "open front", "send front"]);
    expect(hook.result.current.media.selectedCamId).toBe("front");
  });

  it("opens the old camera again and keeps it selected when the new one fails", async () => {
    const phone = oneCameraPhone(["back"]);
    const front = phone.camera("front");
    const { mediaHolders, spies, hook } = callWith(front, phone.events);
    await act(async () => {
      await hook.result.current.media.switchCamera("front");
    });
    expect(hook.result.current.media.selectedCamId).toBe("front");

    await act(async () => {
      await hook.result.current.media.switchCamera("back");
    });

    expect(phone.events).toEqual(["stop front", "open back", "open front", "send front"]);
    const [again] = mediaHolders.localStream.current!.getVideoTracks();
    expect(again?.getSettings().deviceId).toBe("front");
    expect(mediaHolders.cameraTrack.current).toBe(again);
    expect(hook.result.current.media.selectedCamId).toBe("front");
    expect(spies.setError).toHaveBeenCalledWith("Could not start video source");
    expect(hook.result.current.videoOn).toBe(true);
  });

  it("turns the camera off when neither camera opens", async () => {
    const phone = oneCameraPhone(["back", "front"]);
    const front = phone.camera("front");
    const { mediaHolders, spies, hook } = callWith(front, phone.events);

    await act(async () => {
      await hook.result.current.media.switchCamera("back");
    });

    expect(mediaHolders.localStream.current!.getVideoTracks()).toEqual([]);
    expect(mediaHolders.cameraTrack.current).toBeNull();
    expect(hook.result.current.videoOn).toBe(false);
    expect(spies.announceMediaPresence).toHaveBeenLastCalledWith(true, false);
  });

  it("keeps the new camera when sending it fails (no session in the lobby)", async () => {
    const phone = oneCameraPhone();
    const front = phone.camera("front");
    const { mediaHolders, spies, hook } = callWith(front, phone.events);
    spies.replaceVideoTrack.mockRejectedValue(new Error("Meet RTC session is not active"));

    await act(async () => {
      await hook.result.current.media.switchCamera("back");
    });

    expect(phone.events).toEqual(["stop front", "open back"]);
    const tracks = mediaHolders.localStream.current!.getVideoTracks();
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.getSettings().deviceId).toBe("back");
    expect(mediaHolders.cameraTrack.current).toBe(tracks[0]);
    expect(hook.result.current.media.selectedCamId).toBe("back");
    expect(hook.result.current.videoOn).toBe(true);
  });

  it("waits for a switch in flight before ensureLocalMedia looks for a camera", async () => {
    const phone = oneCameraPhone();
    const front = phone.camera("front");
    const { mediaHolders, spies, hook } = callWith(front, phone.events);
    spies.replaceVideoTrack.mockRejectedValue(new Error("Meet RTC session is not active"));
    const impl = phone.getUserMedia.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    phone.getUserMedia.mockImplementationOnce(async (constraints) => {
      await gate;
      return impl(constraints);
    });

    let switching!: Promise<void>;
    let ensuring!: Promise<MediaStream>;
    await act(async () => {
      switching = hook.result.current.media.switchCamera("back");
      await Promise.resolve();
      ensuring = hook.result.current.media.ensureLocalMedia();
      await Promise.resolve();
    });
    // Only the switch has asked for a camera while it is held.
    expect(phone.getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await switching;
      await expect(ensuring).resolves.toBe(mediaHolders.localStream.current);
    });

    const tracks = mediaHolders.localStream.current!.getVideoTracks();
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.getSettings().deviceId).toBe("back");
    expect(phone.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("runs two quick taps one after the other", async () => {
    const phone = oneCameraPhone();
    const front = phone.camera("front");
    const { hook } = callWith(front, phone.events);

    await act(async () => {
      await Promise.all([
        hook.result.current.media.switchCamera("back"),
        hook.result.current.media.switchCamera("back"),
      ]);
    });

    expect(phone.events).toEqual(["stop front", "open back", "send back"]);
  });

  it("only remembers the choice while the camera is off", async () => {
    const phone = oneCameraPhone();
    const mediaHolders = holders(fakeStream(fakeTrack("audio", "mic")));
    const { result } = renderHook(() => useHarness({ mic: true, video: false }, mediaHolders));

    await act(async () => {
      await result.current.media.switchCamera("back");
    });

    expect(phone.getUserMedia).not.toHaveBeenCalled();
    expect(result.current.media.selectedCamId).toBe("back");
  });
});

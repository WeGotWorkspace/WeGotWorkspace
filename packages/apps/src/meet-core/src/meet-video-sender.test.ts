import { describe, expect, it, vi } from "vitest";
import { selectedPairIsRelay as selectedPairIsRelayFromStats } from "@/lib/rtc/stats";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import { addRelaySlot } from "@/lib/rtc/session/media-send-slots";
import {
  applyPeerVideoSenders,
  applyVideoSender,
  effectiveSendProfile,
  effectiveShareProfile,
  remoteVideoSuppressed,
  selectedPairIsRelay,
  type SenderApply,
  type VideoLimits,
  videoLimitsFromJoin,
} from "@/meet-core/src/meet-video-sender";

const limits: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "p360" };

describe("selectedPairIsRelay", () => {
  it("re-exports the rtc stats helper", () => {
    expect(selectedPairIsRelay).toBe(selectedPairIsRelayFromStats);
  });
});

describe("videoLimitsFromJoin relay tree switch", () => {
  it("reads the admin relay tree switch from the join limits", () => {
    expect(videoLimitsFromJoin({ limits: { relayTree: true } }).relayTree).toBe(true);
    expect(videoLimitsFromJoin({ limits: { relayTree: false } }).relayTree).toBe(false);
  });

  it("treats a missing or malformed switch as off", () => {
    expect(videoLimitsFromJoin({ limits: { maxVideoProfile: "p360" } }).relayTree).toBe(false);
    expect(videoLimitsFromJoin({ limits: { relayTree: "true" } }).relayTree).toBe(false);
    expect(videoLimitsFromJoin(null).relayTree).toBe(false);
  });
});

describe("effectiveSendProfile", () => {
  it("never exceeds the admin, relay, or low-data cap", () => {
    expect(effectiveSendProfile({ remotePeers: 1, limits, relayed: false, lowData: false })).toBe(
      "p720",
    );
    expect(effectiveSendProfile({ remotePeers: 3, limits, relayed: false, lowData: false })).toBe(
      "p360",
    );
    expect(effectiveSendProfile({ remotePeers: 1, limits, relayed: true, lowData: false })).toBe(
      "p360",
    );
    expect(
      effectiveSendProfile({
        remotePeers: 1,
        limits: { maxVideoProfile: "p270", maxVideoProfileRelay: "p180" },
        relayed: false,
        lowData: false,
      }),
    ).toBe("p270");
    expect(effectiveSendProfile({ remotePeers: 1, limits, relayed: false, lowData: true })).toBe(
      "p180",
    );
  });

  it("restores the direct profile when the pair leaves the relay", () => {
    const relayed = effectiveSendProfile({ remotePeers: 1, limits, relayed: true, lowData: false });
    const direct = effectiveSendProfile({ remotePeers: 1, limits, relayed: false, lowData: false });
    expect(relayed).toBe("p360");
    expect(direct).toBe("p720");
  });
});

describe("remoteVideoSuppressed", () => {
  it("keeps video for the first two peers and avatars the rest", () => {
    const ids = ["c", "a", "b"];
    expect(remoteVideoSuppressed("a", ids, true)).toBe(false);
    expect(remoteVideoSuppressed("b", ids, true)).toBe(false);
    expect(remoteVideoSuppressed("c", ids, true)).toBe(true);
    expect(remoteVideoSuppressed("c", ids, false)).toBe(false);
  });
});

type FakeSettings = { width?: number; height?: number };

function fakeSender(settings: FakeSettings | null, id = "screen") {
  const track = {
    kind: "video",
    id,
    enabled: true,
    contentHint: "",
    getSettings: () => settings ?? {},
  };
  const setParameters = vi.fn(async (_params: RTCRtpSendParameters) => {});
  const sender = {
    track,
    getParameters: () => ({ encodings: [{}] }) as unknown as RTCRtpSendParameters,
    setParameters,
  } as unknown as RTCRtpSender;
  return { sender, setParameters };
}

async function sentEncoding(
  settings: FakeSettings | null,
  apply: Partial<SenderApply> & Pick<SenderApply, "screenMode">,
): Promise<RTCRtpEncodingParameters> {
  const { sender, setParameters } = fakeSender(settings);
  await applyVideoSender(sender, {
    profile: "p360",
    shareProfile: "p720",
    screen: true,
    lowData: false,
    ...apply,
  });
  const params = setParameters.mock.calls[0]?.[0];
  return params?.encodings?.[0] ?? {};
}

const landscape = (height: number): FakeSettings => ({ width: (height * 16) / 9, height });

describe("effectiveShareProfile", () => {
  it("ignores the peer count and keeps every ceiling", () => {
    expect(effectiveShareProfile({ limits, relayed: false, lowData: false })).toBe("p720");
    expect(effectiveShareProfile({ limits, relayed: true, lowData: false })).toBe("p360");
    expect(effectiveShareProfile({ limits, relayed: false, lowData: true })).toBe("p180");
    expect(
      effectiveShareProfile({
        limits: { maxVideoProfile: "p270", maxVideoProfileRelay: "p180" },
        relayed: false,
        lowData: false,
      }),
    ).toBe("p270");
  });
});

describe("applyVideoSender screen share size", () => {
  describe.each(["text", "video"] as const)("%s mode", (screenMode) => {
    it.each([
      [1440, 2],
      [1080, 1.5],
      [720, 1],
    ])("sends a %ip capture at 720p", async (height, scale) => {
      const encoding = await sentEncoding(landscape(height), { screenMode });
      expect(encoding.scaleResolutionDownBy).toBe(scale);
    });

    it("falls back to the 720 reference when the capture height is unknown", async () => {
      expect((await sentEncoding(null, { screenMode })).scaleResolutionDownBy).toBe(1);
      expect((await sentEncoding({ width: 1920 }, { screenMode })).scaleResolutionDownBy).toBe(1);
      const lowData = await sentEncoding(null, {
        screenMode,
        lowData: true,
        profile: "p180",
        shareProfile: "p180",
      });
      expect(lowData.scaleResolutionDownBy).toBe(4);
    });

    it("never scales a capture below 720p up", async () => {
      expect((await sentEncoding(landscape(480), { screenMode })).scaleResolutionDownBy).toBe(1);
    });

    it("sizes a portrait capture by its short edge", async () => {
      const encoding = await sentEncoding({ width: 1080, height: 1920 }, { screenMode });
      expect(encoding.scaleResolutionDownBy).toBe(1.5);
    });

    it("lets the low-data and relay ceilings lower the share", async () => {
      const lowData = await sentEncoding(landscape(1080), {
        screenMode,
        lowData: true,
        profile: "p180",
        shareProfile: "p180",
      });
      expect(lowData.scaleResolutionDownBy).toBe(6);
      expect(lowData.maxFramerate).toBe(4);
      expect(lowData.maxBitrate).toBe(VIDEO_PROFILE_SPECS.p180.maxBitrate);

      const relayed = await sentEncoding(landscape(1080), {
        screenMode,
        profile: "p360",
        shareProfile: "p360",
      });
      expect(relayed.scaleResolutionDownBy).toBe(3);
    });
  });

  it("keeps a text share at 720p whatever the camera's peer-count profile", async () => {
    for (const profile of ["p720", "p360"] as const) {
      const encoding = await sentEncoding(landscape(1080), { screenMode: "text", profile });
      expect(encoding.scaleResolutionDownBy).toBe(1.5);
      expect(encoding.maxFramerate).toBe(8);
      expect(encoding.maxBitrate).toBe(VIDEO_PROFILE_SPECS[profile].maxBitrate);
    }
  });

  it("keeps the motion cap at 24 fps", async () => {
    const encoding = await sentEncoding(landscape(1080), { screenMode: "video" });
    expect(encoding.maxFramerate).toBe(24);
  });

  it("leaves the camera encoding alone", async () => {
    const { sender, setParameters } = fakeSender(landscape(1080), "cam");
    await applyVideoSender(sender, {
      profile: "p360",
      shareProfile: "p720",
      screen: false,
      screenMode: "text",
      lowData: false,
      cameraOn: true,
    });
    const encoding = setParameters.mock.calls[0]?.[0].encodings?.[0];
    expect(encoding).toEqual({
      maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
      maxFramerate: 24,
      scaleResolutionDownBy: 2,
    });
  });
});

describe("applyVideoSender with a view hint", () => {
  const small = { on: true as const, w: 121, h: 76, dpr: 2, feat: false };

  function videoSender(setParameters: (params: RTCRtpSendParameters) => Promise<void>) {
    const track = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const set = vi.fn(setParameters);
    const rtp = {
      track,
      getParameters: () => ({ encodings: [{}] }),
      setParameters: set,
    } as unknown as RTCRtpSender;
    return { track, set, rtp };
  }

  const apply = {
    profile: "p360" as const,
    shareProfile: "p720" as const,
    screen: false,
    screenMode: "text" as const,
    lowData: false,
    cameraOn: true,
    view: small,
  };

  it("keeps resolution and bitrate when the browser ignores maxFramerate", async () => {
    // Some WebKit builds accept the call and drop maxFramerate: nothing is read back.
    const video = videoSender(async () => {});
    await applyVideoSender(video.rtp, apply);
    expect(video.set).toHaveBeenCalledTimes(1);
    const encoding = video.set.mock.calls[0]?.[0].encodings?.[0];
    expect(encoding?.scaleResolutionDownBy).toBe(4);
    expect(encoding?.maxBitrate).toBe(120_000);
  });

  it("retries once without maxFramerate when setParameters rejects", async () => {
    let calls = 0;
    const video = videoSender(async () => {
      calls += 1;
      if (calls === 1) throw new Error("maxFramerate not supported");
    });
    await applyVideoSender(video.rtp, apply);
    expect(video.set).toHaveBeenCalledTimes(2);
    expect(video.set.mock.calls[0]?.[0].encodings?.[0]?.maxFramerate).toBe(12);
    const retry = video.set.mock.calls[1]?.[0].encodings?.[0];
    expect(retry).toEqual({ maxBitrate: 120_000, scaleResolutionDownBy: 4 });
  });

  it("keeps the previous parameters when the retry also rejects", async () => {
    const video = videoSender(async () => {
      throw new Error("not ready");
    });
    await expect(applyVideoSender(video.rtp, apply)).resolves.toBeUndefined();
    expect(video.set).toHaveBeenCalledTimes(2);
    expect(video.track.enabled).toBe(true);
  });

  it("pauses only the video encoding of that link", async () => {
    const video = videoSender(async () => {});
    await applyVideoSender(video.rtp, { ...apply, view: { on: false } });
    expect(video.set).toHaveBeenCalledTimes(1);
    expect(video.set.mock.calls[0]?.[0].encodings?.[0]?.active).toBe(false);
    expect(video.track.enabled).toBe(true);

    await applyVideoSender(video.rtp, apply);
    expect(video.set.mock.calls[1]?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 120_000,
      scaleResolutionDownBy: 4,
    });
  });

  it("never touches the relay slot's sender", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const forwarded = { kind: "video", id: "fwd", enabled: true, contentHint: "" };
    const cameraSet = vi.fn(async (_params: RTCRtpSendParameters) => {});
    const slotSet = vi.fn(async (_params: RTCRtpSendParameters) => {});
    const slotSender = {
      track: forwarded,
      getParameters: () => ({ encodings: [{}] }),
      setParameters: slotSet,
    };
    const pc = {
      addTransceiver: () => ({ sender: slotSender }),
      getSenders: () => [
        { track: camera, getParameters: () => ({ encodings: [{}] }), setParameters: cameraSet },
        slotSender,
      ],
    } as unknown as RTCPeerConnection;
    addRelaySlot(pc);
    await applyPeerVideoSenders(pc, {
      profile: "p360",
      shareProfile: "p720",
      screenMode: "text",
      lowData: false,
      cameraOn: true,
    });
    expect(cameraSet).toHaveBeenCalledTimes(1);
    expect(slotSet).not.toHaveBeenCalled();
  });

  it("never disables the shared camera track or the audio sender for a pause", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const mic = { kind: "audio", id: "mic", enabled: true };
    const videoSet = vi.fn(async (_params: RTCRtpSendParameters) => {});
    const audioSet = vi.fn(async (_params: RTCRtpSendParameters) => {});
    const pc = {
      getSenders: () => [
        { track: camera, getParameters: () => ({ encodings: [{}] }), setParameters: videoSet },
        { track: mic, getParameters: () => ({ encodings: [{}] }), setParameters: audioSet },
      ],
    } as unknown as RTCPeerConnection;
    await applyPeerVideoSenders(pc, {
      profile: "p360",
      shareProfile: "p720",
      screenMode: "text",
      lowData: false,
      cameraOn: true,
      view: { on: false },
    });
    expect(videoSet.mock.calls[0]?.[0].encodings?.[0]?.active).toBe(false);
    expect(camera.enabled).toBe(true);
    expect(audioSet).not.toHaveBeenCalled();
    expect(mic.enabled).toBe(true);
  });
});

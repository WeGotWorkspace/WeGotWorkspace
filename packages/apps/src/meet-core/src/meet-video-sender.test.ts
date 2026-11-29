import { describe, expect, it, vi } from "vitest";
import { selectedPairIsRelay as selectedPairIsRelayFromStats } from "@/lib/rtc/stats";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import {
  applyVideoSender,
  effectiveSendProfile,
  effectiveShareProfile,
  remoteVideoSuppressed,
  selectedPairIsRelay,
  type SenderApply,
  type VideoLimits,
} from "@/meet-core/src/meet-video-sender";

const limits: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "p360" };

describe("selectedPairIsRelay", () => {
  it("re-exports the rtc stats helper", () => {
    expect(selectedPairIsRelay).toBe(selectedPairIsRelayFromStats);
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

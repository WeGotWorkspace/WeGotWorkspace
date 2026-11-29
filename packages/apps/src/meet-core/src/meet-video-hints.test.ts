import { describe, expect, it } from "vitest";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import {
  CAMERA_MAX_FRAMERATE,
  clampHintToCeiling,
  fpsForView,
  hintEncodingForView,
  rungForView,
  viewNeedPx,
} from "@/meet-core/src/meet-video-hints";
import { effectiveSendProfile, type VideoLimits } from "@/meet-core/src/meet-video-sender";

const limits: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "p360" };

function view(w: number, h: number, dpr = 1, feat = false) {
  return { on: true as const, w, h, dpr, feat };
}

function ceiling(input: Partial<Parameters<typeof effectiveSendProfile>[0]>) {
  return effectiveSendProfile({ remotePeers: 1, limits, relayed: false, lowData: false, ...input });
}

describe("rungForView", () => {
  it("picks the smallest rung that covers the tile in contain fit", () => {
    // Docked filmstrip tile from the spec: min(76, 121 × 9/16) × 2 = 136 px → 180.
    expect(viewNeedPx(view(121, 76, 2))).toBeCloseTo(136.1, 1);
    expect(rungForView(view(121, 76, 2)).height).toBe(180);
    // A tall, narrow tile is limited by its width: 100 × 9/16 = 56 px.
    expect(rungForView(view(100, 400)).height).toBe(180);
    // 0.85 × 360 = 306 fits the 360 rung; 0.85 × 330 = 280.5 needs more than 270.
    expect(rungForView(view(640, 360)).height).toBe(360);
    expect(rungForView(view(587, 330)).height).toBe(360);
    // 0.85 × 317 = 269.5 still fits 270.
    expect(rungForView(view(564, 317)).height).toBe(270);
    // Above 720 the rung is 720.
    expect(rungForView(view(4000, 2000, 2)).height).toBe(720);
  });

  it("caps the display ratio at 2", () => {
    // 168.75 × 2 = 337.5 → 360. Without the cap dpr 3 would need 540.
    expect(rungForView(view(300, 169, 2)).height).toBe(360);
    expect(rungForView(view(300, 169, 3)).height).toBe(360);
    expect(rungForView(view(300, 169, 4)).height).toBe(360);
    // A dpr below 1 lowers the need.
    expect(rungForView(view(640, 360, 0.5)).height).toBe(180);
  });

  it("uses the 540p rung for a tile that needs it", () => {
    // Spec example: featured tile 491 × 720 at dpr 2 needs 552 px; 0.85 × 552 = 469 → 540.
    const rung = rungForView(view(491, 720, 2, true));
    expect(rung).toEqual({ height: 540, maxBitrate: 800_000 });
    expect(rungForView(view(960, 540)).height).toBe(540);
  });
});

describe("fpsForView", () => {
  it("caps frame rate at 12, 15 or 24 by tile height", () => {
    expect(fpsForView(view(200, 119))).toBe(12);
    expect(fpsForView(view(200, 120))).toBe(15);
    expect(fpsForView(view(400, 239))).toBe(15);
    expect(fpsForView(view(400, 240))).toBe(CAMERA_MAX_FRAMERATE);
    expect(fpsForView(view(121, 76, 2, true))).toBe(CAMERA_MAX_FRAMERATE);
  });
});

describe("clampHintToCeiling", () => {
  const big = view(1280, 720, 2);

  it("clamps a hint to the peer-count profile", () => {
    // Three remote people: today's profile is 360p.
    const clamped = clampHintToCeiling(
      rungForView(big),
      fpsForView(big),
      ceiling({ remotePeers: 3 }),
    );
    expect(clamped).toEqual({
      height: 360,
      maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
      maxFramerate: CAMERA_MAX_FRAMERATE,
    });
    // A smaller hint stays smaller.
    const small = view(121, 76, 2);
    expect(
      clampHintToCeiling(rungForView(small), fpsForView(small), ceiling({ remotePeers: 3 })),
    ).toEqual({ height: 180, maxBitrate: 120_000, maxFramerate: 12 });
    // One remote person: the 540 rung passes under a 720 ceiling.
    const mid = view(960, 540);
    expect(clampHintToCeiling(rungForView(mid), fpsForView(mid), ceiling({}))?.height).toBe(540);
  });

  it("clamps a hint to the admin limit", () => {
    const admin = ceiling({ limits: { maxVideoProfile: "p270", maxVideoProfileRelay: "p360" } });
    expect(clampHintToCeiling(rungForView(big), fpsForView(big), admin)).toEqual({
      height: 270,
      maxBitrate: VIDEO_PROFILE_SPECS.p270.maxBitrate,
      maxFramerate: CAMERA_MAX_FRAMERATE,
    });
  });

  it("clamps a hint to the relay limit on a relayed link", () => {
    const relay = {
      limits: { maxVideoProfile: "p720", maxVideoProfileRelay: "p180" } as VideoLimits,
    };
    expect(
      clampHintToCeiling(rungForView(big), 24, ceiling({ ...relay, relayed: true }))?.height,
    ).toBe(180);
    expect(
      clampHintToCeiling(rungForView(big), 24, ceiling({ ...relay, relayed: false }))?.height,
    ).toBe(720);
  });

  it("clamps a hint to the low-data limit", () => {
    expect(clampHintToCeiling(rungForView(big), 24, ceiling({ lowData: true }))).toEqual({
      height: 180,
      maxBitrate: VIDEO_PROFILE_SPECS.p180.maxBitrate,
      maxFramerate: CAMERA_MAX_FRAMERATE,
    });
  });

  it("sends no camera under an audio ceiling whatever the hint", () => {
    const admin = ceiling({ limits: { maxVideoProfile: "audio", maxVideoProfileRelay: "audio" } });
    expect(clampHintToCeiling(rungForView(big), 24, admin)).toBeNull();
    const relayAudio = ceiling({
      limits: { maxVideoProfile: "p720", maxVideoProfileRelay: "audio" },
      relayed: true,
    });
    expect(hintEncodingForView(big, relayAudio)).toBe("paused");
    expect(hintEncodingForView({ on: false }, "p720")).toBe("paused");
  });
});

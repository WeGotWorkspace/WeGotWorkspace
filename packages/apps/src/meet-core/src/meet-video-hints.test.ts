import { describe, expect, it } from "vitest";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  CAMERA_MAX_FRAMERATE,
  clampHintToCeiling,
  coverFeaturedTile,
  fitFeaturedView,
  fpsForView,
  hintEncodingForView,
  hintPeerCount,
  rungForView,
  viewerBudgetBps,
  viewerTotalBps,
  viewNeedPx,
  type ViewerCall,
} from "@/meet-core/src/meet-video-hints";
import { MEET_PREFETCH_VIEW } from "@/meet-core/src/use-meet-view-report";
import { viewRegistryHarness } from "@/meet-core/src/test-utils/view-registry-harness";
import { effectiveSendProfile, type VideoLimits } from "@/meet-core/src/meet-video-sender";

const limits: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "p360" };

function view(w: number, h: number, dpr = 1, feat = false) {
  return { on: true as const, w, h, dpr, feat };
}

function ceiling(input: Partial<Parameters<typeof effectiveSendProfile>[0]>) {
  return effectiveSendProfile({ remotePeers: 1, limits, relayed: false, lowData: false, ...input });
}

describe("rungForView", () => {
  it("picks the smallest rung that covers the tile", () => {
    // Docked filmstrip tile: a camera fills it, so max(76, 121 × 9/16) × 2 = 152 px → 180.
    expect(viewNeedPx(view(121, 76, 2))).toBeCloseTo(152, 1);
    expect(rungForView(view(121, 76, 2)).height).toBe(180);
    // A tall, narrow camera tile is covered: the picture is the tile's 400 px.
    expect(rungForView(view(100, 400)).height).toBe(360);
    // Phone grid tile 183 × 274 at dpr 2 needs 548 px → 540.
    expect(viewNeedPx(view(183, 274, 2))).toBe(548);
    expect(rungForView(view(183, 274, 2)).height).toBe(540);
    // A featured tile of unknown orientation may letterbox: it stays sized for the 100 × 9/16 picture.
    expect(viewNeedPx(view(100, 400, 1, true))).toBeCloseTo(56.25, 2);
    expect(rungForView(view(100, 400, 1, true)).height).toBe(180);
    // 0.85 × 360 = 306 fits the 360 rung; 0.85 × 330 = 280.5 needs more than 270.
    expect(rungForView(view(640, 360)).height).toBe(360);
    expect(rungForView(view(587, 330)).height).toBe(360);
    // 0.85 × 317 = 269.5 still fits 270.
    expect(rungForView(view(564, 317)).height).toBe(270);
    // Above 720 the rung is 720.
    expect(rungForView(view(4000, 2000, 2)).height).toBe(720);
  });

  it("sizes a featured camera that fills with cover for the cover picture", () => {
    // Portrait camera on the 491 × 720 stage at dpr 2: cover needs 1440 px → 720.
    const tile = coverFeaturedTile({ w: 491, h: 720 });
    expect(tile.h).toBe(720);
    expect(viewNeedPx({ on: true, ...tile, dpr: 2, feat: true })).toBe(1440);
    expect(rungForView({ on: true, ...tile, dpr: 2, feat: true }).height).toBe(720);
    // A wide tile keeps its width and is as tall as the 16:9 picture at that width.
    const wide = coverFeaturedTile({ w: 1600, h: 600 });
    expect(wide).toEqual({ w: 1600, h: 900 });
    expect(viewNeedPx({ on: true, ...wide, dpr: 1, feat: true })).toBe(900);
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

describe("prefetch view", () => {
  const prefetch = view(MEET_PREFETCH_VIEW.w, MEET_PREFETCH_VIEW.h, 2);

  it("sends 90p at 5 fps under any ceiling that has video", () => {
    expect(hintEncodingForView(prefetch, "p720")).toEqual({
      height: 90,
      maxBitrate: 50_000,
      maxFramerate: 5,
    });
    expect(hintEncodingForView(prefetch, "p180")).toMatchObject({ height: 90, maxFramerate: 5 });
    expect(hintEncodingForView(prefetch, "audio")).toBe("paused");
  });

  it("leaves real tiles, even tiny ones, on the ladder", () => {
    expect(rungForView(view(56, 32)).height).toBe(180);
    expect(fpsForView(view(56, 32))).toBe(12);
    // A featured tile never counts as a prefetch.
    expect(fpsForView(view(48, 27, 2, true))).toBe(CAMERA_MAX_FRAMERATE);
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

describe("featured link (#2464)", () => {
  const big = view(1280, 720, 2);
  const bigFeatured = view(1280, 720, 2, true);

  function linkCeiling(
    linkView: MeetDcView,
    input: Partial<Parameters<typeof effectiveSendProfile>[0]> & { remotePeers: number },
  ) {
    return effectiveSendProfile({
      limits,
      relayed: false,
      lowData: false,
      ...input,
      remotePeers: hintPeerCount(linkView, input.remotePeers),
    });
  }

  it("lets a featured link rise above the peer-count profile up to the admin, relay and low-data limits", () => {
    // Four remote people: a grid tile stays at 360p, the featured tile reaches 720p.
    expect(hintEncodingForView(big, linkCeiling(big, { remotePeers: 4 }))).toMatchObject({
      height: 360,
    });
    expect(
      hintEncodingForView(bigFeatured, linkCeiling(bigFeatured, { remotePeers: 4 })),
    ).toMatchObject({ height: 720, maxBitrate: 1_200_000, maxFramerate: 24 });
    // Every other limit stays per link.
    const adminP360 = { maxVideoProfile: "p360", maxVideoProfileRelay: "p360" } as const;
    expect(
      hintEncodingForView(
        bigFeatured,
        linkCeiling(bigFeatured, { remotePeers: 4, limits: { ...adminP360 } }),
      ),
    ).toMatchObject({ height: 360 });
    const relay = { maxVideoProfile: "p720", maxVideoProfileRelay: "p270" } as const;
    expect(
      hintEncodingForView(
        bigFeatured,
        linkCeiling(bigFeatured, { remotePeers: 4, limits: { ...relay }, relayed: true }),
      ),
    ).toMatchObject({ height: 270 });
    expect(
      hintEncodingForView(bigFeatured, linkCeiling(bigFeatured, { remotePeers: 4, lowData: true })),
    ).toMatchObject({ height: 180 });
    // A featured link that is not shown is paused like any other.
    expect(hintPeerCount({ on: false }, 4)).toBe(4);
  });

  function call(remotePeers: number, maxVideoProfile: VideoLimits["maxVideoProfile"] = "p720") {
    const perLink = effectiveSendProfile({
      remotePeers,
      limits: { maxVideoProfile, maxVideoProfileRelay: maxVideoProfile },
      relayed: false,
      lowData: false,
    });
    const featuredCeiling = effectiveSendProfile({
      remotePeers: 1,
      limits: { maxVideoProfile, maxVideoProfileRelay: maxVideoProfile },
      relayed: false,
      lowData: false,
    });
    return { remotePeers, perLink, featuredCeiling } satisfies ViewerCall;
  }

  it("keeps the viewer total within today's total by lowering only the featured request", () => {
    // Two remote people, both on large tiles: today 2 × 500 kbps.
    const shape = call(2);
    expect(viewerBudgetBps(shape)).toBe(1_000_000);
    const other = view(640, 360, 2);
    const fitted = fitFeaturedView(bigFeatured, [other], shape);
    expect(rungForView(fitted).height).toBe(360);
    expect(fitted.feat).toBe(true);
    expect(fitted.dpr).toBe(2);
    // The largest size that maps to the lower rung: one pixel more maps above it.
    expect(rungForView({ ...fitted, w: fitted.w + 1, h: fitted.h + 1 }).height).toBeGreaterThan(
      360,
    );
    expect(viewerTotalBps(fitted, [other], shape)).toBeLessThanOrEqual(viewerBudgetBps(shape));
    // A featured tile that already fits is untouched.
    const small = view(320, 180, 1, true);
    expect(fitFeaturedView(small, [other], shape)).toEqual(small);
    // Nothing to lower below the bottom rung.
    expect(rungForView(fitFeaturedView(bigFeatured, [big, big, big], call(2))).height).toBe(180);
  });

  it("counts a link that is not shown as zero in the viewer total", () => {
    const shape = call(2);
    // The other person is not shown: 720 (1 200 kbps) is still over 1 000, 540 fits.
    expect(rungForView(fitFeaturedView(bigFeatured, [{ on: false }], shape)).height).toBe(540);
    // The other person sends no view at all: counted at today's 500 kbps.
    expect(rungForView(fitFeaturedView(bigFeatured, [], shape)).height).toBe(360);
    expect(viewerTotalBps(view(320, 180, 1, true), [{ on: false }], shape)).toBe(
      VIDEO_PROFILE_SPECS.p180.maxBitrate,
    );
  });

  it("re-checks the viewer total when another link turns on and lowers the featured request without the hold", () => {
    const { registry, sent, advance } = viewRegistryHarness({
      dpr: 2,
      call: { remotePeers: 2, maxVideoProfile: "p720" },
    });
    const rungOf = (frame: Record<string, unknown> | undefined) =>
      rungForView(frame as unknown as Parameters<typeof rungForView>[0]).height;

    // Bob's channel is open but no tile shows him; Ada is pinned in the docked layout.
    registry.channelOpened("bob");
    const ada = registry.register("ada", { featured: true });
    ada.update({ w: 491, h: 720 });
    advance(150);
    // Until Bob's sender hears "not shown", his link counts at today's 500 kbps.
    expect(sent.at(-1)).toMatchObject({ remoteId: "ada", at: 150 });
    expect(rungOf(sent.at(-1)?.frame)).toBe(360);
    advance(1_850);
    expect(sent.at(-1)).toMatchObject({ remoteId: "bob", frame: { on: false }, at: 2_000 });
    // Room in the total: Ada steps up through the normal 150 ms path.
    advance(150);
    expect(sent.at(-1)).toMatchObject({ remoteId: "ada", at: 2_150 });
    expect(rungOf(sent.at(-1)?.frame)).toBe(540);

    // Bob's tile turns on: his paused link resumes at once and Ada's request
    // drops in the same moment, without the hold.
    advance(2_850);
    const before = sent.length;
    const bob = registry.register("bob", { featured: false });
    bob.update({ w: 640, h: 360 });
    const now = sent.slice(before);
    expect(now.find((f) => f.remoteId === "bob")).toMatchObject({ frame: { on: true }, at: 5_000 });
    const adaNow = now.filter((f) => f.remoteId === "ada").at(-1);
    expect(adaNow).toMatchObject({ at: 5_000 });
    expect(rungOf(adaNow?.frame)).toBe(360);
  });

  it("keeps the featured request when someone leaves while their tile is still mounted", () => {
    const call = { remotePeers: 3, maxVideoProfile: "p720" as const };
    const { registry, sent, advance } = viewRegistryHarness({ dpr: 2, call });
    for (const id of ["ada", "bob", "cara"]) registry.channelOpened(id);
    const ada = registry.register("ada", { featured: true });
    const bob = registry.register("bob", { featured: false });
    const cara = registry.register("cara", { featured: false });
    ada.update({ w: 491, h: 720 });
    bob.update({ w: 121, h: 76 });
    cara.update({ w: 121, h: 76 });
    // Ada's first frame goes out before the others' senders heard their small
    // tiles, so it starts lower and rises once they have.
    advance(1_000);
    const adaFrames = () => sent.filter((entry) => entry.remoteId === "ada");
    const settled = adaFrames().length;
    expect(rungForView(adaFrames().at(-1)!.frame as never).height).toBe(540);

    // Cara leaves before her tile unmounts: she counts as 0 at once, not at today's rate.
    call.remotePeers = 2;
    registry.peerLeft("cara");
    registry.callChanged();
    advance(100);
    cara.unregister();
    advance(5_000);
    expect(adaFrames()).toHaveLength(settled);
  });

  it("matches the worked examples for 3, 4 and 5 people docked and 4 people wide", () => {
    const featured = view(491, 720, 2, true);
    const filmstrip = view(121, 76, 2);
    for (const [people, todayKbps, pinKbps] of [
      [3, 1_000, 920],
      [4, 1_500, 1_040],
      [5, 2_000, 1_160],
    ] as const) {
      const shape = call(people - 1);
      const others = Array.from({ length: people - 2 }, () => filmstrip);
      expect(viewerBudgetBps(shape)).toBe(todayKbps * 1_000);
      const fitted = fitFeaturedView(featured, others, shape);
      expect(fitted).toEqual(featured);
      expect(rungForView(fitted).height).toBe(540);
      expect(viewerTotalBps(fitted, others, shape)).toBe(pinKbps * 1_000);
    }
    // Wide: 4 people, the featured tile reaches 720.
    const shape = call(3);
    const wide = view(1280, 720, 2, true);
    const others = [filmstrip, filmstrip];
    expect(fitFeaturedView(wide, others, shape)).toEqual(wide);
    expect(rungForView(wide).height).toBe(720);
    expect(viewerTotalBps(wide, others, shape)).toBe(1_440_000);
  });
});

import { describe, expect, it, vi } from "vitest";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  applyMeetSendEncodings as applyLinks,
  STALE_OFF_VIEW,
  viewHintForLink,
  type MeetViewHints,
} from "@/meet-core/src/meet-send-encoding";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";
import type { VideoLimits } from "@/meet-core/src/meet-video-sender";

/** Today's callers had one remote per connection; the id does not matter there. */
function applyMeetSendEncodings(
  connections: readonly RTCPeerConnection[],
  ...rest: Parameters<typeof applyLinks> extends [unknown, ...infer R] ? R : never
) {
  return applyLinks(
    connections.map((pc, index) => ({ remoteId: `peer-${index}`, pc })),
    ...rest,
  );
}

const limits: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "p360" };

function stats(relay: boolean): RTCStatsReport {
  const localId = "local";
  return new Map([
    [
      "pair",
      {
        type: "candidate-pair",
        selected: true,
        localCandidateId: localId,
      },
    ],
    ["local", { type: "local-candidate", candidateType: relay ? "relay" : "host" }],
  ]) as unknown as RTCStatsReport;
}

function sender(track = { kind: "video", id: "cam", enabled: true, contentHint: "" }) {
  const setParameters = vi.fn(async (_params: RTCRtpSendParameters) => {});
  return {
    track,
    setParameters,
    rtp: {
      track,
      getParameters: () => ({ encodings: [{}] }),
      setParameters,
    } as unknown as RTCRtpSender,
  };
}

function connection(relay: boolean, video: ReturnType<typeof sender>) {
  const createOffer = vi.fn();
  const pc = {
    getStats: vi.fn(async () => stats(relay)),
    getSenders: () => [video.rtp],
    createOffer,
    iceConnectionState: "connected",
  } as unknown as RTCPeerConnection;
  return { pc, createOffer };
}

describe("applyMeetSendEncodings", () => {
  it("lowers the encoding on a relay pair and restores it when the pair is direct", async () => {
    const video = sender();
    const relayed = connection(true, video);
    await applyMeetSendEncodings([relayed.pc], 1, limits, {
      lowData: false,
      screenMode: "text",
      screenTrackId: null,
    });
    expect(video.setParameters.mock.calls[0]?.[0].encodings?.[0]?.maxBitrate).toBe(
      VIDEO_PROFILE_SPECS.p360.maxBitrate,
    );

    const direct = connection(false, video);
    await applyMeetSendEncodings([direct.pc], 1, limits, {
      lowData: false,
      screenMode: "text",
      screenTrackId: null,
    });
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(
      VIDEO_PROFILE_SPECS.p720.maxBitrate,
    );
    expect(relayed.createOffer).not.toHaveBeenCalled();
    expect(direct.createOffer).not.toHaveBeenCalled();
  });

  it("changes the encoding for low data without a new offer", async () => {
    const video = sender();
    const direct = connection(false, video);
    await applyMeetSendEncodings([direct.pc], 1, limits, {
      lowData: false,
      screenMode: "text",
      screenTrackId: null,
    });
    await applyMeetSendEncodings([direct.pc], 1, limits, {
      lowData: true,
      screenMode: "text",
      screenTrackId: null,
    });
    const lowData = video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0];
    expect(lowData?.maxBitrate).toBe(VIDEO_PROFILE_SPECS.p180.maxBitrate);
    expect(lowData?.scaleResolutionDownBy).toBe(4);
    expect(direct.createOffer).not.toHaveBeenCalled();
  });

  it("keeps a camera the user switched off disabled when the encoding is applied again", async () => {
    const video = sender();
    video.track.enabled = false;
    const direct = connection(false, video);
    await applyMeetSendEncodings([direct.pc], 1, limits, {
      lowData: false,
      screenMode: "text",
      screenTrackId: null,
    });
    expect(video.track.enabled).toBe(false);
  });

  it("resumes a wanted camera once an audio-only relay pair turns direct", async () => {
    const video = sender();
    const audioOverRelay: VideoLimits = { maxVideoProfile: "p720", maxVideoProfileRelay: "audio" };
    const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: null };

    await applyMeetSendEncodings([connection(true, video).pc], 1, audioOverRelay, prefs, true);
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.active).toBe(false);
    expect(video.track.enabled).toBe(true);

    await applyMeetSendEncodings([connection(false, video).pc], 1, audioOverRelay, prefs, true);
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.active).not.toBe(false);
    expect(video.track.enabled).toBe(true);
  });

  it("disables the camera sender when the instance ceiling is audio", async () => {
    const video = sender();
    const direct = connection(false, video);
    await applyMeetSendEncodings(
      [direct.pc],
      1,
      { maxVideoProfile: "audio", maxVideoProfileRelay: "audio" },
      { lowData: false, screenMode: "text", screenTrackId: null },
    );
    expect(video.track.enabled).toBe(false);
    expect(video.setParameters).not.toHaveBeenCalled();
    expect(direct.createOffer).not.toHaveBeenCalled();
  });

  it("sends a text share at 720p in a bigger call and lowers it on a relay pair", async () => {
    const video = sender();
    Object.assign(video.track, {
      id: "screen",
      getSettings: () => ({ width: 1920, height: 1080 }),
    });
    const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: "screen" };

    await applyMeetSendEncodings([connection(false, video).pc], 3, limits, prefs);
    const direct = video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0];
    expect(direct?.scaleResolutionDownBy).toBe(1.5);
    expect(direct?.maxBitrate).toBe(VIDEO_PROFILE_SPECS.p360.maxBitrate);

    await applyMeetSendEncodings([connection(true, video).pc], 3, limits, prefs);
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.scaleResolutionDownBy).toBe(
      3,
    );
  });

  describe("view hints", () => {
    const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: null };
    const small: MeetDcView = { on: true, w: 121, h: 76, dpr: 2, feat: false };

    /** One camera track feeds every connection, as in a real call. */
    function twoLinks() {
      const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
      const a = sender(camera);
      const b = sender(camera);
      const linkA = connection(false, a);
      const linkB = connection(false, b);
      return { camera, a, b, linkA, linkB };
    }

    it("applies a view hint to that connection only", async () => {
      const { a, b, linkA, linkB } = twoLinks();
      const hints: MeetViewHints = new Map([["A", { pc: linkA.pc, view: small }]]);
      await applyLinks(
        [
          { remoteId: "A", pc: linkA.pc },
          { remoteId: "B", pc: linkB.pc },
        ],
        2,
        limits,
        prefs,
        true,
        hints,
      );
      expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
        maxBitrate: 120_000,
        maxFramerate: 12,
        scaleResolutionDownBy: 4,
      });
      expect(b.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
        maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
        maxFramerate: 24,
        scaleResolutionDownBy: 2,
      });
    });

    it("applies a view hint without a new offer", async () => {
      const { a, linkA } = twoLinks();
      const hints: MeetViewHints = new Map([["A", { pc: linkA.pc, view: small }]]);
      await applyLinks([{ remoteId: "A", pc: linkA.pc }], 1, limits, prefs, true, hints);
      expect(a.setParameters).toHaveBeenCalledTimes(1);
      expect(linkA.createOffer).not.toHaveBeenCalled();
    });

    it("applies today's parameters to a link with no view hint", async () => {
      const { a, linkA } = twoLinks();
      const other = connection(false, sender());
      const hints: MeetViewHints = new Map([["B", { pc: other.pc, view: small }]]);
      await applyLinks([{ remoteId: "A", pc: linkA.pc }], 3, limits, prefs, true, hints);
      // Byte for byte what main sends at three remote people.
      expect(a.setParameters.mock.calls.at(-1)?.[0]).toEqual({
        encodings: [{ maxBitrate: 500_000, maxFramerate: 24, scaleResolutionDownBy: 2 }],
      });
    });

    it("ignores a hint stored for a peer connection that was replaced", async () => {
      const { a, linkA } = twoLinks();
      const replaced = connection(false, sender());
      const hints: MeetViewHints = new Map([["A", { pc: replaced.pc, view: small }]]);
      await applyLinks([{ remoteId: "A", pc: linkA.pc }], 1, limits, prefs, true, hints);
      expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
        maxBitrate: VIDEO_PROFILE_SPECS.p720.maxBitrate,
        maxFramerate: 24,
        scaleResolutionDownBy: 1,
      });
    });

    it("keeps a hint that arrived on the new connection before the replacement", async () => {
      const { a, b, linkA, linkB } = twoLinks();
      // The frame came in on the new connection while the mesh still lists the old one.
      const hints: MeetViewHints = new Map([["A", { pc: linkB.pc, view: small }]]);
      await applyLinks([{ remoteId: "A", pc: linkA.pc }], 1, limits, prefs, true, hints);
      expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(1_200_000);
      // The replacement lands: the early hint is still there and applies.
      await applyLinks([{ remoteId: "A", pc: linkB.pc }], 1, limits, prefs, true, hints);
      expect(b.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(120_000);
      expect(hints.get("A")?.pc).toBe(linkB.pc);
    });

    it("uses active false, not the shared camera track, for a per-link audio ceiling", async () => {
      const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
      const relayed = sender(camera);
      const direct = sender(camera);
      const relayLink = connection(true, relayed);
      const directLink = connection(false, direct);
      const audioOverRelay: VideoLimits = {
        maxVideoProfile: "p720",
        maxVideoProfileRelay: "audio",
      };
      await applyLinks(
        [
          { remoteId: "R", pc: relayLink.pc },
          { remoteId: "D", pc: directLink.pc },
        ],
        2,
        audioOverRelay,
        prefs,
        true,
      );
      expect(relayed.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.active).toBe(false);
      expect(direct.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
        maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
        maxFramerate: 24,
        scaleResolutionDownBy: 2,
      });
      expect(camera.enabled).toBe(true);
    });

    it("pauses a link that reports nothing shown and resumes it", async () => {
      const { camera, a, linkA } = twoLinks();
      const hints: MeetViewHints = new Map([["A", { pc: linkA.pc, view: { on: false } }]]);
      await applyLinks([{ remoteId: "A", pc: linkA.pc }], 1, limits, prefs, true, hints);
      expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.active).toBe(false);
      expect(camera.enabled).toBe(true);
    });

    it("lets the screen share follow only active", async () => {
      const screen = { kind: "video", id: "screen", enabled: true, contentHint: "" };
      const share = sender(screen);
      const link = connection(false, share);
      const sharePrefs = { ...prefs, screenTrackId: "screen" };
      await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, sharePrefs, true);
      const today = share.setParameters.mock.calls.at(-1)?.[0];
      const hints: MeetViewHints = new Map([["A", { pc: link.pc, view: small }]]);
      await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, sharePrefs, true, hints);
      expect(share.setParameters.mock.calls.at(-1)?.[0]).toEqual(today);
      hints.set("A", { pc: link.pc, view: { on: false } });
      await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, sharePrefs, true, hints);
      expect(share.setParameters.mock.calls.at(-1)?.[0]).toEqual({
        ...today,
        encodings: [{ ...today?.encodings?.[0], active: false }],
      });
    });
  });
});

describe("stale view hints", () => {
  const pc = {} as RTCPeerConnection;
  const link = { remoteId: "ada", pc };
  const shown: MeetDcView = { on: true, w: 640, h: 360, dpr: 1, feat: false };

  it("keeps a fresh not-shown hint, and counts a stale one as a small shown tile", () => {
    const hints: MeetViewHints = new Map([["ada", { pc, view: { on: false }, at: 1_000 }]]);
    expect(viewHintForLink(link, hints, 1_000 + VIEW_HINT_TUNING.staleOffMs)).toEqual({
      on: false,
    });
    expect(viewHintForLink(link, hints, 1_001 + VIEW_HINT_TUNING.staleOffMs)).toEqual(
      STALE_OFF_VIEW,
    );
  });

  it("never ages a shown view, a hint without a time, or a hint from another connection", () => {
    const late = 1_000_000;
    expect(viewHintForLink(link, new Map([["ada", { pc, view: shown, at: 0 }]]), late)).toEqual(
      shown,
    );
    expect(viewHintForLink(link, new Map([["ada", { pc, view: { on: false } }]]), late)).toEqual({
      on: false,
    });
    const other = { pc: {} as RTCPeerConnection, view: { on: false } as MeetDcView, at: 0 };
    expect(viewHintForLink(link, new Map([["ada", other]]), late)).toBeNull();
  });
});

describe("featured view hints (#2464)", () => {
  const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: null };
  const large = { on: true as const, w: 1280, h: 720, dpr: 2 };

  it("applies the featured exception to that link only", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const a = sender(camera);
    const b = sender(camera);
    const linkA = connection(false, a);
    const linkB = connection(false, b);
    const hints: MeetViewHints = new Map([
      ["A", { pc: linkA.pc, view: { ...large, feat: true } }],
      ["B", { pc: linkB.pc, view: { ...large, feat: false } }],
    ]);
    await applyLinks(
      [
        { remoteId: "A", pc: linkA.pc },
        { remoteId: "B", pc: linkB.pc },
      ],
      4,
      limits,
      prefs,
      true,
      hints,
    );
    // Four remote people: today's 360p for B, the 720 rung for the featured link A.
    expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
      maxBitrate: 1_200_000,
      maxFramerate: 24,
      scaleResolutionDownBy: 1,
    });
    expect(b.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toEqual({
      maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
      maxFramerate: 24,
      scaleResolutionDownBy: 2,
    });

    // A relayed featured link keeps the relay limit.
    const relayed = connection(true, sender(camera));
    const c = relayed.pc.getSenders()[0] as unknown as { setParameters: typeof a.setParameters };
    await applyLinks(
      [{ remoteId: "C", pc: relayed.pc }],
      4,
      limits,
      prefs,
      true,
      new Map([["C", { pc: relayed.pc, view: { ...large, feat: true } }]]),
    );
    expect(c.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
    });
  });
});

describe("direct send budget (#2839)", () => {
  const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: null };
  const pinned = { on: true as const, w: 1280, h: 720, dpr: 2, feat: true };

  it("steps a capped link down to the bottom rung, turns an off link off, leaves the rest", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const [a, b, c] = [sender(camera), sender(camera), sender(camera)];
    const [linkA, linkB, linkC] = [
      connection(false, a),
      connection(false, b),
      connection(false, c),
    ];
    const hints: MeetViewHints = new Map([
      ["A", { pc: linkA.pc, view: pinned }],
      ["B", { pc: linkB.pc, view: pinned }],
      ["C", { pc: linkC.pc, view: pinned }],
    ]);
    await applyLinks(
      [
        { remoteId: "A", pc: linkA.pc },
        { remoteId: "B", pc: linkB.pc },
        { remoteId: "C", pc: linkC.pc },
      ],
      9,
      limits,
      prefs,
      true,
      hints,
      {
        paused: new Set(),
        uplift: new Map(),
        capped: new Map([
          ["B", "small"],
          ["C", "off"],
        ]),
      },
    );
    expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 1_200_000,
    });
    expect(b.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 120_000,
      maxFramerate: 12,
    });
    expect(c.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      active: false,
    });
  });

  it("caps a share on a small link at the bottom rung's bitrate", async () => {
    const video = sender();
    Object.assign(video.track, {
      id: "screen",
      getSettings: () => ({ width: 1920, height: 1080 }),
    });
    const link = connection(false, video);
    const hints: MeetViewHints = new Map([["A", { pc: link.pc, view: pinned }]]);
    await applyLinks(
      [{ remoteId: "A", pc: link.pc }],
      3,
      limits,
      { ...prefs, screenTrackId: "screen" },
      false,
      hints,
      { paused: new Set(), uplift: new Map(), capped: new Map([["A", "small"]]) },
    );
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 120_000,
    });
  });

  it("steps a pinned link down to a hint rung and keeps the featured frame rate", async () => {
    const video = sender();
    const link = connection(false, video);
    const hints: MeetViewHints = new Map([["A", { pc: link.pc, view: pinned }]]);
    await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, prefs, true, hints, {
      paused: new Set(),
      uplift: new Map(),
      capped: new Map(),
      steps: new Map([["A", 500_000]]),
    });
    expect(video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 500_000,
      maxFramerate: 24,
    });
  });

  it("keeps a viewer's frame-rate cap when the budget steps its link down", async () => {
    const video = sender();
    const link = connection(false, video);
    const grid = { on: true, w: 180, h: 320, dpr: 2, feat: false, maxH: 360, maxFps: 15 } as const;
    const hints: MeetViewHints = new Map([["A", { pc: link.pc, view: grid }]]);
    await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, prefs, true, hints, {
      paused: new Set(),
      uplift: new Map(),
      capped: new Map(),
      steps: new Map([["A", 250_000]]),
    });
    const enc = video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0];
    expect(enc?.maxFramerate).toBeLessThanOrEqual(15);
  });

  it("keeps a partial tile's frame-rate cap when the budget caps its link small", async () => {
    const video = sender();
    const link = connection(false, video);
    const partial = { on: true, w: 180, h: 320, dpr: 2, feat: false, maxFps: 10 } as const;
    const hints: MeetViewHints = new Map([["A", { pc: link.pc, view: partial }]]);
    await applyLinks([{ remoteId: "A", pc: link.pc }], 3, limits, prefs, true, hints, {
      paused: new Set(),
      uplift: new Map(),
      capped: new Map([["A", "small"]]),
      steps: new Map(),
    });
    const enc = video.setParameters.mock.calls.at(-1)?.[0].encodings?.[0];
    expect(enc?.maxFramerate).toBeLessThanOrEqual(10);
  });
});

describe("encode cap (#3023)", () => {
  const prefs = { lowData: false, screenMode: "text" as const, screenTrackId: null };
  const pinned = { on: true as const, w: 1280, h: 720, dpr: 2, feat: true };

  it("holds a pinned link within the cap and leaves a link without a hint as today", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const [a, b] = [sender(camera), sender(camera)];
    const [linkA, linkB] = [connection(false, a), connection(false, b)];
    const hints: MeetViewHints = new Map([["A", { pc: linkA.pc, view: pinned }]]);
    await applyLinks(
      [
        { remoteId: "A", pc: linkA.pc },
        { remoteId: "B", pc: linkB.pc },
      ],
      9,
      limits,
      prefs,
      true,
      hints,
      { paused: new Set(), uplift: new Map(), encodeCap: { height: 270, fps: 12 } },
    );
    expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 250_000,
      maxFramerate: 12,
      scaleResolutionDownBy: 720 / 270,
    });
    // No hint: today's profile for 9 peers (360p, 24 fps), whatever the cap.
    expect(b.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: VIDEO_PROFILE_SPECS.p360.maxBitrate,
      maxFramerate: VIEW_HINT_TUNING.fpsLarge,
    });
  });

  it("never raises a link above the admin ceiling", async () => {
    const camera = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const a = sender(camera);
    const linkA = connection(false, a);
    const hints: MeetViewHints = new Map([["A", { pc: linkA.pc, view: pinned }]]);
    await applyLinks(
      [{ remoteId: "A", pc: linkA.pc }],
      9,
      { maxVideoProfile: "p180", maxVideoProfileRelay: "p180" },
      prefs,
      true,
      hints,
      { paused: new Set(), uplift: new Map(), encodeCap: { height: 540, fps: 15 } },
    );
    expect(a.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]).toMatchObject({
      maxBitrate: 120_000,
      maxFramerate: 15,
    });
  });
});

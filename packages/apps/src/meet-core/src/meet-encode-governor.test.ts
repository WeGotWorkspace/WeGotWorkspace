import { describe, expect, it } from "vitest";
import {
  ENCODE_CAP_LEVELS,
  ENCODE_GOVERNOR_TUNING,
  capViewForEncode,
  MeetEncodeGovernor,
  liveCameraTrackId,
  type EncodeLink,
} from "@/meet-core/src/meet-encode-governor";
import { hintEncodingForView } from "@/meet-core/src/meet-video-hints";

/** `count` links that each encoded `fps` over the last second, targets `target`. */
function feed(target: number | null, fps: number, count: number, reason: string | null = "none") {
  const frames = new Map<string, number>();
  let at = 0;
  return (gov: MeetEncodeGovernor, rate = fps, source: number | null = null): boolean => {
    at += 1000;
    const links: EncodeLink[] = [];
    for (let i = 0; i < count; i++) {
      const id = `v${i}`;
      const next = (frames.get(id) ?? 0) + rate;
      frames.set(id, next);
      links.push({
        id,
        targetFps: target,
        sample: { frames: next, at, reason, sourceFps: source },
      });
    }
    return gov.observe(at, links);
  };
}

function seconds(n: number, step: () => boolean): number {
  let changes = 0;
  for (let i = 0; i < n; i++) if (step()) changes += 1;
  return changes;
}

describe("MeetEncodeGovernor", () => {
  it("9 links at 2–3 fps out of 24 step the cap down, one level per settle", () => {
    const gov = new MeetEncodeGovernor();
    const tick = feed(24, 3, 9);
    // First sample has no previous; then three starved samples.
    seconds(4, () => tick(gov));
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS[0]);
    expect(gov.state()).toMatchObject({ judged: 9, starved: 9 });
    // Settle, then three more starved samples: one more level.
    seconds(ENCODE_GOVERNOR_TUNING.settleMs / 1000 + 3, () => tick(gov));
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS[1]);
  });

  it("never goes past the last level", () => {
    const gov = new MeetEncodeGovernor();
    const tick = feed(24, 1, 9);
    seconds(200, () => tick(gov));
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS.at(-1));
  });

  it("a link that keeps up, or is held back by bandwidth, is not starved", () => {
    const gov = new MeetEncodeGovernor();
    const keep = feed(24, 22, 9);
    seconds(10, () => keep(gov));
    expect(gov.cap()).toBeNull();
    const bandwidth = feed(24, 3, 9, "bandwidth");
    seconds(10, () => bandwidth(new MeetEncodeGovernor()));
    const gov2 = new MeetEncodeGovernor();
    seconds(10, () => bandwidth(gov2));
    expect(gov2.cap()).toBeNull();
  });

  it("judges against the camera's own rate: a dark camera at 9 fps is not starved", () => {
    const gov = new MeetEncodeGovernor();
    const tick = feed(24, 9, 9);
    seconds(10, () => tick(gov, 9, 9.5));
    expect(gov.cap()).toBeNull();
    // Without a maxFramerate the camera's rate is the target too.
    const noTarget = feed(null, 4, 9);
    const gov2 = new MeetEncodeGovernor();
    seconds(5, () => noTarget(gov2, 4, 15));
    expect(gov2.cap()).toEqual(ENCODE_CAP_LEVELS[0]);
  });

  it("an encoder naming cpu counts even at full rate; one starved link of nine does not", () => {
    const cpu = feed(15, 15, 3, "cpu");
    const gov = new MeetEncodeGovernor();
    seconds(4, () => cpu(gov));
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS[0]);

    const gov2 = new MeetEncodeGovernor();
    let at = 0;
    for (let s = 1; s <= 10; s++) {
      at += 1000;
      const links: EncodeLink[] = Array.from({ length: 9 }, (_, i) => ({
        id: `v${i}`,
        targetFps: 24,
        sample: { frames: s * (i === 0 ? 2 : 24), at, reason: "none", sourceFps: null },
      }));
      gov2.observe(at, links);
    }
    expect(gov2.cap()).toBeNull();
  });

  it("steps up after a calm spell, and waits twice as long after a failed step up", () => {
    const gov = new MeetEncodeGovernor();
    const starved = feed(24, 3, 9);
    seconds(4, () => starved(gov));
    seconds(ENCODE_GOVERNOR_TUNING.settleMs / 1000 + 3, () => starved(gov));
    expect(gov.state().level).toBe(1);
    // A calm spell steps up one level.
    const calm = (rate: number) => () => starved(gov, rate);
    seconds(
      ENCODE_GOVERNOR_TUNING.settleMs / 1000 + ENCODE_GOVERNOR_TUNING.upAfterMs / 1000 + 1,
      calm(24),
    );
    expect(gov.state().level).toBe(0);
    // Pressure right after the step up: straight back down.
    seconds(ENCODE_GOVERNOR_TUNING.settleMs / 1000 + 1, calm(3));
    expect(gov.state().level).toBe(1);
    // Now the step up waits twice as long.
    seconds(
      ENCODE_GOVERNOR_TUNING.settleMs / 1000 + ENCODE_GOVERNOR_TUNING.upAfterMs / 1000 + 2,
      calm(24),
    );
    expect(gov.state().level).toBe(1);
    seconds(ENCODE_GOVERNOR_TUNING.upAfterMs / 1000, calm(24));
    expect(gov.state().level).toBe(0);
  });

  it("reset clears the cap", () => {
    const gov = new MeetEncodeGovernor();
    const tick = feed(24, 3, 9);
    seconds(4, () => tick(gov));
    gov.reset();
    expect(gov.cap()).toBeNull();
    expect(gov.state().level).toBe(-1);
  });
});

describe("capViewForEncode", () => {
  const pinned = { on: true as const, w: 720, h: 1280, dpr: 2, feat: true };
  const sent = (view: Parameters<typeof capViewForEncode>[0]) => {
    const out = capViewForEncode(view, { height: 270, fps: 12 });
    return out?.on ? hintEncodingForView(out, "p720") : out;
  };
  it("a pinned tile is sent at the cap's rung and frame rate, never above", () => {
    expect(hintEncodingForView(pinned, "p720")).toMatchObject({ height: 720, maxFramerate: 24 });
    expect(sent(pinned)).toEqual({ height: 270, maxBitrate: 250_000, maxFramerate: 12 });
  });
  it("only lowers: a smaller view or a lower viewer cap stays as it is", () => {
    const small = { on: true as const, w: 160, h: 90, dpr: 1, feat: false, maxH: 180, maxFps: 10 };
    expect(sent(small)).toEqual(hintEncodingForView(small, "p720"));
    expect(capViewForEncode(pinned, null)).toBe(pinned);
    expect(capViewForEncode({ on: false }, ENCODE_CAP_LEVELS[0])).toEqual({ on: false });
  });
  it("a prefetch view keeps the prefetch rung", () => {
    const prefetch = { on: true as const, w: 16, h: 9, dpr: 1, feat: false };
    expect(sent(prefetch)).toEqual(hintEncodingForView(prefetch, "p720"));
  });
});

describe("MeetEncodeGovernor slow stats", () => {
  it("a stats read that stalls counts as pressure, even when no link can be judged", () => {
    const gov = new MeetEncodeGovernor();
    const links: EncodeLink[] = [{ id: "v0", targetFps: 24, sample: null }];
    for (let at = 1000; at <= 3000; at += 1000) gov.observe(at, links, 4000);
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS[0]);
    // No camera links: a slow read alone means nothing.
    const idle = new MeetEncodeGovernor();
    for (let at = 1000; at <= 5000; at += 1000) idle.observe(at, [], 4000);
    expect(idle.cap()).toBeNull();
  });

  it("samples that come far apart (a page too busy to run the sampler) count as pressure", () => {
    const gov = new MeetEncodeGovernor();
    const links: EncodeLink[] = [{ id: "v0", targetFps: 24, sample: null }];
    gov.observe(1000, links);
    gov.observe(7000, links);
    gov.observe(13_000, links);
    expect(gov.cap()).toEqual(ENCODE_CAP_LEVELS[0]);
  });
});

describe("liveCameraTrackId", () => {
  it("is the live video track that is not the share", () => {
    const track = (id: string, readyState = "live") => ({ id, readyState }) as MediaStreamTrack;
    const stream = (tracks: MediaStreamTrack[]) =>
      ({ getVideoTracks: () => tracks }) as unknown as MediaStream;
    expect(liveCameraTrackId(stream([track("share"), track("cam")]), "share")).toBe("cam");
    expect(liveCameraTrackId(stream([track("cam", "ended")]), null)).toBeNull();
    expect(liveCameraTrackId(null, null)).toBeNull();
  });
});

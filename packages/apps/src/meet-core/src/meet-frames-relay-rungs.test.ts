import { describe, expect, it, vi } from "vitest";
import type { FramesFan, FramesFanOut } from "@/lib/rtc/frames/frames-fan-out";
import type { FramesInStream, FramesLink } from "@/lib/rtc/frames/frames-link";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";
import { MeetFramesRelayRungs } from "@/meet-core/src/meet-frames-relay-rungs";

/** A fan-out that only remembers who it sends to; every child has its keyframe. */
function fakeFan(): FramesFanOut {
  const ids = new Set<string>();
  return {
    push: () => {},
    remove: (id: string) => ids.delete(id),
    reset: () => {},
    clear: () => ids.clear(),
    tick: () => {},
    ids: () => [...ids],
    get: (id: string) =>
      ids.has(id) ? { waitingForKey: false, stats: { sent: 0 }, queued: () => 0 } : undefined,
    upstreamStats: { asks: 0, sent: 0, absorbed: 0, retries: 0 },
    add: (id: string) => ids.add(id),
  } as unknown as FramesFanOut;
}

function stream(rung: FramesRung, idx: number): FramesInStream {
  return {
    idx,
    sender: "a",
    kind: "camera",
    rung,
    codec: 0,
    w: 320 * (2 - rung),
    h: 180 * (2 - rung),
  };
}

const FRAME = {} as FramesAssembled;

/** Relay of source a to child c; c asked for the small rung and gets it. */
function relayOnSmall() {
  const link = { sendRung: vi.fn(), askKey: vi.fn(), closeOut: vi.fn() };
  const relay = new MeetFramesRelayRungs("a", {
    link: () => link as unknown as FramesLink,
    openOut: (_kid, _key, _announce, fan) => (fan as unknown as { add(id: string): void }).add("c"),
    newFan: fakeFan,
  });
  relay.announced(stream(0, 0), 0);
  relay.setKids(["c"], () => [1]);
  relay.announced(stream(1, 1), 0);
  relay.frame(0, FRAME, 0);
  relay.frame(1, FRAME, 0);
  return { relay, link };
}

describe("MeetFramesRelayRungs: a small rung that went quiet (#2638)", () => {
  it("gives children main too, and keeps their small wants, when small goes quiet and main keeps coming", () => {
    const { relay, link } = relayOnSmall();
    expect(relay.stats().rungs.c).toEqual([1]);
    for (let at = 300; at <= 1800; at += 300) relay.frame(0, FRAME, at);
    relay.checkGone(2000);
    expect(relay.stats().rungs.c).toEqual([1]);
    expect(relay.stats().askedUp).toBe("small");
    expect(link.sendRung).toHaveBeenLastCalledWith("a", "small");
    // Small comes back: the extra main forward stops.
    relay.frame(1, FRAME, 2100);
    expect(link.closeOut).toHaveBeenCalledWith("fwd:a");
    expect(relay.stats().rungs.c).toEqual([1]);
  });

  it("keeps children on small when main only just came back after a pause", () => {
    const { relay } = relayOnSmall();
    // An encoder restart: both rungs pause; main's first frame comes a moment before small's.
    relay.frame(0, FRAME, 1800);
    relay.checkGone(1900);
    expect(relay.stats().rungs.c).toEqual([1]);
  });

  it("keeps children on small when the source's link closes and opens again", () => {
    const { relay } = relayOnSmall();
    relay.linkClosed("a");
    relay.linkOpened("a");
    // Main comes back first; small follows later.
    relay.announced(stream(0, 0), 0);
    relay.frame(0, FRAME, 1800);
    relay.checkGone(2000);
    expect(relay.stats().rungs.c).toContain(1);
  });

  it("keeps children on small when both rungs pause", () => {
    const { relay } = relayOnSmall();
    relay.checkGone(2000);
    expect(relay.stats().rungs.c).toEqual([1]);
    relay.frame(0, FRAME, 2100);
    relay.frame(1, FRAME, 2100);
    relay.checkGone(2500);
    expect(relay.stats().rungs.c).toEqual([1]);
  });

  it("keeps a child on small when it asks again before the source's next small frame", () => {
    const { relay, link } = relayOnSmall();
    relay.setWant("c", [0]);
    expect(link.sendRung).toHaveBeenLastCalledWith("a", "main");
    relay.frame(0, FRAME, 1600);
    relay.setWant("c", [1]);
    expect(link.sendRung).toHaveBeenLastCalledWith("a", "small");
    relay.checkGone(1700);
    expect(relay.stats().rungs.c).toContain(1);
  });

  it("gives small its grace when main's index was reused and the worker's run carried on (#2807)", () => {
    const link = { sendRung: vi.fn(), askKey: vi.fn(), closeOut: vi.fn() };
    const fans: FramesFan[] = [];
    const relay = new MeetFramesRelayRungs("a", {
      link: () => link as unknown as FramesLink,
      openOut: (_kid, _key, _announce, fan) =>
        (fan as unknown as { add(id: string): void }).add("c"),
      newFan: () => {
        const fan = fakeFan();
        fans.push(fan);
        return fan;
      },
    });
    relay.announced(stream(0, 0), 0);
    relay.setKids(["c"], () => [1]);
    relay.announced(stream(1, 1), 0);
    const reports = new Map<FramesFan, { frames: number; lastAt: number; runSince: number }>();
    const read = (fan: FramesFan) => reports.get(fan) ?? null;
    const [main, small] = fans;
    reports.set(main, { frames: 1, lastAt: 0, runSince: 0 });
    reports.set(small, { frames: 1, lastAt: 0, runSince: 0 });
    relay.reported(read, 0);
    // Main's index is reused and a new main stream follows within rungIdleMs: the worker's run goes on.
    relay.indexReused(0);
    relay.announced(stream(0, 0), 1700);
    reports.set(main, { frames: 2, lastAt: 1800, runSince: 0 });
    relay.reported(read, 1800);
    relay.checkGone(2000);
    expect(relay.stats().rungs.c).toEqual([1]);
  });

  it("forwards main to a child only on small once small was quiet for 500 ms", () => {
    const link = { sendRung: vi.fn(), askKey: vi.fn(), closeOut: vi.fn() };
    const opened: string[] = [];
    const relay = new MeetFramesRelayRungs("a", {
      link: () => link as unknown as FramesLink,
      openOut: (kid, key) => opened.push(`${kid}:${key}`),
      newFan: fakeFan,
    });
    relay.announced(stream(0, 0), 0);
    relay.setKids(["c"], () => [1]);
    relay.announced(stream(1, 1), 0);
    relay.frame(0, FRAME, 0);
    relay.frame(1, FRAME, 0);
    expect(opened).toEqual(["c:fwd:a:1"]);
    // Small quiet for 300 ms only: main is not forwarded yet.
    relay.frame(0, FRAME, 300);
    expect(opened).toEqual(["c:fwd:a:1"]);
    // Small quiet for 600 ms and main arrives: c gets main too, its want stays small.
    relay.frame(0, FRAME, 600);
    expect(opened).toEqual(["c:fwd:a:1", "c:fwd:a"]);
    expect(relay.stats().rungs.c).toEqual([1]);
    // A small frame stops the extra forward.
    relay.frame(1, FRAME, 700);
    expect(link.closeOut).toHaveBeenCalledWith("fwd:a");
  });
});

/** The source's share (#2639): rung 2, at `idx`. */
function share(idx: number): FramesInStream {
  return { ...stream(0, idx), kind: "share", rung: 2 as FramesRung, w: 1280, h: 720 };
}

describe("MeetFramesRelayRungs: a share with children on small (#2639, #2638)", () => {
  function relayWithKeys() {
    const link = { sendRung: vi.fn(), askKey: vi.fn(), closeOut: vi.fn() };
    const opened: string[] = [];
    const relay = new MeetFramesRelayRungs("a", {
      link: () => link as unknown as FramesLink,
      openOut: (kid, key, announce, fan) => {
        opened.push(`${kid}:${key}:${announce.kind}`);
        (fan as unknown as { add(id: string): void }).add(kid);
      },
      newFan: fakeFan,
    });
    relay.announced(stream(0, 0), 0);
    relay.setKids(["c", "d"], (kid) => (kid === "c" ? [1] : [0]));
    relay.announced(stream(1, 1), 0);
    relay.frame(0, FRAME, 0);
    relay.frame(1, FRAME, 0);
    return { relay, link, opened };
  }

  it("forwards the share to every child, and keeps a small child's want while it lasts", () => {
    const { relay, link, opened } = relayWithKeys();
    opened.length = 0;
    // The presenter shares: a new encoder on the main slot, every main forward starts over.
    relay.announced(share(0), 100);
    expect(link.closeOut).toHaveBeenCalledWith("fwd:a");
    const shares = () => opened.filter((entry) => entry.endsWith(":share"));
    expect(shares()).toEqual(["d:fwd:a:share"]);
    for (let at = 200; at <= 4000; at += 200) {
      relay.frame(0, FRAME, at);
      relay.checkGone(at);
    }
    // c gets the share too, and still wants small: a share has no small rung.
    expect(shares()).toEqual(["d:fwd:a:share", "c:fwd:a:share"]);
    expect(relay.stats().rungs).toEqual({ c: [1], d: [0] });
  });

  it("gives small back once the camera returns, and keeps main flowing if small stays away", () => {
    const { relay } = relayWithKeys();
    relay.announced(share(0), 100);
    for (let at = 200; at <= 4000; at += 200) relay.frame(0, FRAME, at);
    relay.announced(stream(0, 0), 4000);
    // Camera back, small not yet: no gone verdict from the share's long silence.
    relay.frame(0, FRAME, 4100);
    relay.checkGone(4600);
    expect(relay.stats().rungs.c).toEqual([1]);
    // Small never comes back: gone after its fresh 1.5 s.
    for (let at = 4700; at <= 6000; at += 200) relay.frame(0, FRAME, at);
    relay.checkGone(6000);
    expect(relay.stats().rungs.c).toEqual([1]);
    expect(relay.stats().askedUp).not.toBe("main");
  });

  it("forwards a share to a small child after small was marked gone, then the camera too", () => {
    const { relay, opened } = relayWithKeys();
    for (let at = 300; at <= 1800; at += 300) relay.frame(0, FRAME, at);
    relay.checkGone(2000);
    opened.length = 0;
    relay.announced(share(0), 2100);
    for (let at = 2200; at <= 6000; at += 200) {
      relay.frame(0, FRAME, at);
      relay.checkGone(at);
    }
    expect(opened).toContain("c:fwd:a:share");
    // The camera comes back and small stays away: the child gets its main.
    relay.announced(stream(0, 0), 6000);
    opened.length = 0;
    for (let at = 6100; at <= 9000; at += 200) {
      relay.frame(0, FRAME, at);
      relay.checkGone(at);
    }
    expect(opened).toContain("c:fwd:a:camera");
    expect(relay.stats().rungs.c).toEqual([1]);
  });
});

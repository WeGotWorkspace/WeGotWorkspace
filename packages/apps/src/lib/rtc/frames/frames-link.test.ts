import { describe, expect, it, vi } from "vitest";
import { FRAMES_CHANNELS } from "@/lib/rtc/frames/frames-channels";
import {
  FramesLink,
  type FramesClockMessage,
  type FramesInStream,
  type FramesLinkChannels,
} from "@/lib/rtc/frames/frames-link";
import type { FramesLinkOut } from "@/lib/rtc/frames/frames-link-out";
import type { FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  connectFakePcs,
  FakeFramesPc,
  sentControl,
  testFramePieces,
} from "@/lib/rtc/frames/test-utils/frames-channel-fakes";

const CAMERA = { kind: "camera", rung: 0, codec: 0, w: 960, h: 540 } as const;

function channelsOf(pc: FakeFramesPc): FramesLinkChannels {
  const make = (spec: (typeof FRAMES_CHANNELS)[keyof typeof FRAMES_CHANNELS]) =>
    pc.createDataChannel(spec.label, { ...spec.init }) as unknown as FramesLinkChannels["key"];
  return {
    delta: make(FRAMES_CHANNELS.delta),
    key: make(FRAMES_CHANNELS.key),
    control: make(FRAMES_CHANNELS.control) as unknown as FramesLinkChannels["control"],
  };
}

/** `vctl` messages a side sent, without the `hello` every link starts with. */
function sentNoHello(channel: Parameters<typeof sentControl>[0]) {
  return sentControl(channel).filter((message) => message.t !== "hello");
}

function pair() {
  const now = 50_000;
  const a = new FakeFramesPc();
  const b = new FakeFramesPc();
  connectFakePcs(a, b);
  const aChannels = channelsOf(a);
  const bChannels = channelsOf(b);
  const streams: FramesInStream[] = [];
  const frames: Array<{ idx: number; frame: FramesAssembled }> = [];
  const keyAsks: string[] = [];
  const rungs: Array<[string, string]> = [];
  const clock: FramesClockMessage[] = [];
  const sender = new FramesLink({
    channels: aChannels,
    now: () => now,
    onStream: () => {},
    onFrame: () => {},
    onKeyAsk: (key) => keyAsks.push(key),
    onRung: (from, want) => rungs.push([from, want]),
    onClock: (message) => clock.push(message),
  });
  const receiver = new FramesLink({
    channels: bChannels,
    now: () => now,
    onStream: (stream) => streams.push(stream),
    onFrame: (idx, frame) => frames.push({ idx, frame }),
  });
  return { a, b, sender, receiver, streams, frames, keyAsks, rungs, clock };
}

describe("FramesLink", () => {
  it("announces each outgoing stream on vctl before its pieces, on its own index", () => {
    const fake = pair();
    const askKey = vi.fn();
    const own = fake.sender.openOut("cam", { sender: "relay", ...CAMERA }, { askKey });
    const forwarded = fake.sender.openOut("fwd:alice", { sender: "alice", ...CAMERA }, { askKey });
    expect(own).not.toBeNull();
    expect(forwarded).not.toBeNull();
    expect(fake.sender.outIndex("cam")).toBe(0);
    expect(fake.sender.outIndex("fwd:alice")).toBe(1);
    expect(sentNoHello(fake.a.channel("vctl"))).toEqual([
      { t: "stream", idx: 0, sender: "relay", ...CAMERA },
      { t: "stream", idx: 1, sender: "alice", ...CAMERA },
    ]);
    expect(fake.streams.map((stream) => [stream.idx, stream.sender])).toEqual([
      [0, "relay"],
      [1, "alice"],
    ]);

    const { meta, pieces } = testFramePieces(1, { key: true, bytes: 20_000 });
    (forwarded as FramesLinkOut | null)?.send(
      { key: true, layer: 0, seq: 1, ref: meta.ref, pieces },
      50_000,
    );
    expect(fake.frames).toHaveLength(1);
    expect(fake.frames[0]?.idx).toBe(1);
    expect(fake.frames[0]?.frame.pieces).toHaveLength(pieces.length);
  });

  it("re-announces only when the stream changed, and reuses a freed index", () => {
    const fake = pair();
    const hooks = { askKey: () => {} };
    fake.sender.openOut("cam", { sender: "me", ...CAMERA }, hooks);
    fake.sender.reannounce("cam", { sender: "me", ...CAMERA });
    fake.sender.reannounce("cam", { sender: "me", ...CAMERA, codec: 1 });
    expect(sentNoHello(fake.a.channel("vctl"))).toHaveLength(2);
    fake.sender.closeOut("cam");
    fake.sender.openOut("fwd:x", { sender: "x", ...CAMERA }, hooks);
    expect(fake.sender.outIndex("fwd:x")).toBe(0);
  });

  it("routes a key ask to the stream with that index only", () => {
    const fake = pair();
    const own = vi.fn();
    const forwarded = vi.fn();
    fake.sender.openOut("cam", { sender: "me", ...CAMERA }, { askKey: own });
    fake.sender.openOut("fwd:x", { sender: "x", ...CAMERA }, { askKey: forwarded });
    own.mockClear();
    forwarded.mockClear();
    fake.receiver.askKey(1);
    expect(forwarded).toHaveBeenCalledWith("child");
    expect(own).not.toHaveBeenCalled();
    expect(fake.keyAsks).toEqual(["fwd:x"]);
    // An index the other side never announced is not asked for.
    fake.receiver.askKey(9);
    expect(sentNoHello(fake.b.channel("vctl"))).toEqual([{ t: "key", idx: 1 }]);
  });

  it("hands clock pings and pongs to the owner", () => {
    const fake = pair();
    fake.receiver.sendControl({ t: "ping", a: 12 });
    fake.receiver.sendControl({ t: "pong", a: 12, b: 34 });
    expect(fake.clock).toEqual([
      { t: "ping", a: 12 },
      { t: "pong", a: 12, b: 34 },
    ]);
  });

  it("lists announced streams latest announce last, also after a re-announce (#2728)", () => {
    const fake = pair();
    const hooks = { askKey: () => {} };
    fake.sender.openOut("x", { sender: "p1", ...CAMERA }, hooks);
    fake.sender.openOut("y", { sender: "p2", ...CAMERA }, hooks);
    expect(fake.receiver.inStreams().map((stream) => stream.idx)).toEqual([0, 1]);
    // Index 0 announced again (a codec change, or the far side's hello).
    fake.sender.reannounce("x", { sender: "p1", ...CAMERA, codec: 1 });
    expect(fake.receiver.inStreams().map((stream) => [stream.idx, stream.codec])).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("takes at most maxStreamsPerLink announced streams", () => {
    const fake = pair();
    const hooks = { askKey: () => {} };
    for (let index = 0; index <= FRAMES_TUNING.maxStreamsPerLink; index += 1) {
      fake.sender.openOut(`s${index}`, { sender: `p${index}`, ...CAMERA }, hooks);
    }
    expect(fake.receiver.inStreams()).toHaveLength(FRAMES_TUNING.maxStreamsPerLink);
    expect(fake.receiver.droppedAnnounces).toBe(1);
    // Pieces on the dropped index are dropped before anything is allocated.
    const { pieces } = testFramePieces(1, {
      key: true,
      stream: FRAMES_TUNING.maxStreamsPerLink,
    });
    fake.a.channel("vkey")?.send(pieces[0] as ArrayBuffer);
    expect(fake.frames).toHaveLength(0);
    expect(fake.receiver.reassembler.drops.stream).toBe(1);
  });

  it("drops control messages that are not valid, and stops reading once closed", () => {
    const fake = pair();
    fake.a.channel("vctl")?.send("not json");
    fake.a.channel("vctl")?.send(JSON.stringify({ t: "stream", idx: 300 }));
    expect(fake.streams).toHaveLength(0);
    fake.receiver.close();
    fake.sender.openOut("cam", { sender: "me", ...CAMERA }, { askKey: () => {} });
    expect(fake.streams).toHaveLength(0);
    expect(fake.b.channel("vctl")?.listenerCount("message")).toBe(0);
    expect(fake.b.channel("vkey")?.listenerCount("message")).toBe(0);
  });
});

describe("FramesLink hello (#2729)", () => {
  it("says hello once when it starts", () => {
    const fake = pair();
    expect(sentControl(fake.a.channel("vctl"))).toEqual([{ t: "hello" }]);
    expect(sentControl(fake.b.channel("vctl"))).toEqual([{ t: "hello" }]);
  });

  it("announces its streams again when the far side starts reading after they went out", () => {
    const a = new FakeFramesPc();
    const b = new FakeFramesPc();
    connectFakePcs(a, b);
    const aChannels = channelsOf(a);
    const bChannels = channelsOf(b);
    const sender = new FramesLink({
      channels: aChannels,
      now: () => 0,
      onStream: () => {},
      onFrame: () => {},
    });
    sender.openOut("cam", { sender: "alice", ...CAMERA }, { askKey: () => {} });
    // The announce went out before the far side listened: it is gone.
    const streams: FramesInStream[] = [];
    new FramesLink({
      channels: bChannels,
      now: () => 0,
      onStream: (stream) => streams.push(stream),
      onFrame: () => {},
    });
    expect(streams.map((stream) => [stream.idx, stream.sender])).toEqual([[0, "alice"]]);
    expect(sentNoHello(a.channel("vctl"))).toEqual([
      { t: "stream", idx: 0, sender: "alice", ...CAMERA },
      { t: "stream", idx: 0, sender: "alice", ...CAMERA },
    ]);
  });
});

describe("FramesLink rung wants (#2638)", () => {
  it("hands the far side's rung want to the owner", () => {
    const fake = pair();
    fake.receiver.sendRung("alice", "small");
    fake.receiver.sendRung("alice", "both");
    expect(sentNoHello(fake.b.channel("vctl"))).toEqual([
      { t: "rung", sender: "alice", want: "small" },
      { t: "rung", sender: "alice", want: "both" },
    ]);
    expect(fake.rungs).toEqual([
      ["alice", "small"],
      ["alice", "both"],
    ]);
  });

  it("leaves vkey and vdelta to a remote: announces and senders go there (#2807)", () => {
    const pcA = new FakeFramesPc();
    const pcB = new FakeFramesPc();
    connectFakePcs(pcA, pcB);
    const channels = channelsOf(pcA);
    channelsOf(pcB);
    const calls: string[] = [];
    const out = {
      waitingForKey: true,
      stats: {} as never,
      queued: () => 0,
      keyWanted: () => calls.push("key wanted"),
    };
    const link = new FramesLink({
      channels: { control: channels.control },
      remote: {
        announce: (idx) => calls.push(`announce ${idx}`),
        openOut: (idx) => {
          calls.push(`out ${idx}`);
          return out;
        },
        close: () => calls.push("close"),
      },
      now: () => 0,
      onStream: () => {},
      onFrame: () => calls.push("frame"),
    });
    const keyChannel = pcA.channel("vkey");
    expect(keyChannel?.listenerCount("message")).toBe(0);
    expect(link.openOut("cam", { sender: "me", ...CAMERA }, { askKey: () => {} })).toBe(out);
    const control = pcB.channel("vctl");
    control?.send(JSON.stringify({ t: "stream", idx: 2, sender: "bob", ...CAMERA }));
    control?.send(JSON.stringify({ t: "key", idx: 0 }));
    link.close();
    expect(calls).toEqual(["out 0", "announce 2", "key wanted", "close"]);
  });
});

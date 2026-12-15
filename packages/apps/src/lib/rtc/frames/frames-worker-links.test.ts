import { describe, expect, it } from "vitest";
import type { FramesOutFrame } from "@/lib/rtc/frames/frames-link-out";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  FRAMES_WORKER_REPORT_MS,
  FramesWorkerLinks,
  type FramesLinksFromWorker,
  type FramesLinksToWorker,
} from "@/lib/rtc/frames/frames-worker-links";
import {
  FakeDataChannel,
  sentHeaders,
  testFramePieces,
} from "@/lib/rtc/frames/test-utils/frames-channel-fakes";

const CAMERA = { sender: "alice", kind: "camera" as const, codec: 0 as const, w: 960, h: 540 };

/** One link's two channels as the page would transfer them, already open. */
function channels() {
  const key = new FakeDataChannel("vkey", 3, { negotiated: true, id: 3 });
  const delta = new FakeDataChannel("vdelta", 2, { negotiated: true, id: 2 });
  return { key, delta };
}

function setup() {
  let now = 1000;
  const posted: FramesLinksFromWorker[] = [];
  const decoded: Array<{ slot: number; frame: FramesDecodeInput }> = [];
  const links = new FramesWorkerLinks({
    post: (message) => posted.push(message),
    decode: (slot, frame) => decoded.push({ slot, frame }),
    now: () => now,
  });
  const send = (message: FramesLinksToWorker) => expect(links.handle(message)).toBe(true);
  const open = (link: number, peer: string, faults = false) => {
    const pair = channels();
    pair.key.open();
    pair.delta.open();
    send({
      t: "wl-open",
      link,
      peer,
      key: pair.key as unknown as RTCDataChannel,
      delta: pair.delta as unknown as RTCDataChannel,
      faults,
    });
    return pair;
  };
  /** Pieces of frame `seq` on stream `idx`, arriving on `pair`. */
  const arrive = (
    pair: ReturnType<typeof channels>,
    seq: number,
    options: Parameters<typeof testFramePieces>[1] = {},
  ) => {
    const { pieces } = testFramePieces(seq, options);
    for (const piece of pieces) (options.key ? pair.key : pair.delta).deliver(piece);
  };
  const frameOf = (seq: number, options: Parameters<typeof testFramePieces>[1] = {}) => {
    const { meta, pieces } = testFramePieces(seq, options);
    return {
      key: meta.key,
      layer: meta.layer,
      seq,
      ref: meta.ref,
      pieces,
    } satisfies FramesOutFrame;
  };
  return {
    links,
    posted,
    decoded,
    send,
    open,
    arrive,
    frameOf,
    advance: (ms: number) => {
      now += ms;
    },
    reports: () => posted.flatMap((message) => (message.t === "wl-report" ? [message.report] : [])),
    controls: () => posted.flatMap((message) => (message.t === "wl-ctl" ? [message] : [])),
  };
}

/** Route stream `idx` of `link` to decode slot `slot` and announce it. */
function route(fake: ReturnType<typeof setup>, slot: number, link: number, idx: number) {
  fake.send({ t: "wl-announce", link, idx });
  fake.send({ t: "wl-in-open", slot, link, idx, rung: 0 });
  fake.send({ t: "wl-in-announce", slot, info: CAMERA, rung: 0, idx });
}

describe("FramesWorkerLinks", () => {
  it("leaves every other message to the rest of the codec worker", () => {
    const fake = setup();
    expect(fake.links.handle({ t: "decode", id: 1 })).toBe(false);
    expect(fake.links.handle({ t: "enc-start", id: 1 })).toBe(false);
    expect(fake.links.handle(null)).toBe(false);
  });

  it("says a link is ready once both of its channels are open", () => {
    const fake = setup();
    const pair = channels();
    fake.send({
      t: "wl-open",
      link: 1,
      peer: "bob",
      key: pair.key as unknown as RTCDataChannel,
      delta: pair.delta as unknown as RTCDataChannel,
      faults: false,
    });
    expect(pair.key.binaryType).toBe("arraybuffer");
    pair.key.open();
    expect(fake.posted).toEqual([]);
    pair.delta.open();
    expect(fake.posted).toEqual([{ t: "wl-ready", link: 1 }]);
  });

  it("reassembles a routed stream and decodes it into its slot", () => {
    const fake = setup();
    const pair = fake.open(1, "bob");
    route(fake, 7, 1, 4);
    fake.arrive(pair, 1, { key: true, stream: 4, bytes: 3000 });
    fake.arrive(pair, 2, { stream: 4, ref: 1 });
    expect(fake.decoded.map(({ slot, frame }) => [slot, frame.seq, frame.key])).toEqual([
      [7, 1, true],
      [7, 2, false],
    ]);
    expect(fake.decoded[0]?.frame).toMatchObject({ width: 960, height: 540, codec: 0 });
  });

  it("drops a frame of an index without a route", () => {
    const fake = setup();
    const pair = fake.open(1, "bob");
    route(fake, 7, 1, 4);
    // Announced on the link, but no slot asked for index 5.
    fake.send({ t: "wl-announce", link: 1, idx: 5 });
    fake.arrive(pair, 1, { key: true, stream: 5 });
    expect(fake.decoded).toEqual([]);
  });

  it("forwards a fed stream to its children with their own index, and decodes none of it", () => {
    const fake = setup();
    const source = fake.open(1, "alice");
    const child = fake.open(2, "carol");
    route(fake, 7, 1, 4);
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-feed", fan: 1, link: 1, idx: 4 });
    fake.send({ t: "wl-fan-add", fan: 1, id: "carol", link: 2, idx: 9 });
    fake.arrive(source, 1, { key: true, stream: 4, bytes: 20_000 });
    fake.arrive(source, 2, { stream: 4, ref: 1 });
    const keyPieces = sentHeaders(child.key);
    expect(keyPieces.length).toBeGreaterThan(1);
    expect(keyPieces.every((head) => head.stream === 9 && head.seq === 1)).toBe(true);
    expect(sentHeaders(child.delta).map((head) => [head.stream, head.seq])).toEqual([[9, 2]]);
    expect(fake.decoded).toEqual([]);
    // The child got its first keyframe: the page's rung router may settle.
    expect(fake.posted).toContainEqual({ t: "wl-keyed", fan: 1, id: "carol" });
  });

  it("starts a child added later on the retained keyframe", () => {
    const fake = setup();
    const source = fake.open(1, "alice");
    const child = fake.open(2, "carol");
    fake.send({ t: "wl-announce", link: 1, idx: 4 });
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-feed", fan: 1, link: 1, idx: 4 });
    fake.arrive(source, 1, { key: true, stream: 4 });
    fake.send({ t: "wl-fan-add", fan: 1, id: "carol", link: 2, idx: 0 });
    expect(sentHeaders(child.key).map((head) => head.seq)).toEqual([1]);
    expect(fake.posted).toContainEqual({ t: "wl-keyed", fan: 1, id: "carol" });
  });

  it("asks upstream for a keyframe when a child starts without one", () => {
    const fake = setup();
    fake.open(2, "carol");
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-add", fan: 1, id: "carol", link: 2, idx: 0 });
    expect(fake.posted).toContainEqual({ t: "wl-fan-up", fan: 1, reason: "start" });
  });

  it("sends the page's own encoded frames on its children's links", () => {
    const fake = setup();
    const child = fake.open(2, "carol");
    fake.send({ t: "wl-fan-open", fan: 3 });
    fake.send({ t: "wl-fan-add", fan: 3, id: "carol", link: 2, idx: 1 });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(1, { key: true }) });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(2, { ref: 1 }) });
    expect(sentHeaders(child.key).map((head) => [head.stream, head.seq])).toEqual([[1, 1]]);
    expect(sentHeaders(child.delta).map((head) => [head.stream, head.seq])).toEqual([[1, 2]]);
  });

  it("holds deltas to a child that asked for a keyframe", () => {
    const fake = setup();
    const child = fake.open(2, "carol");
    fake.send({ t: "wl-fan-open", fan: 3 });
    fake.send({ t: "wl-fan-add", fan: 3, id: "carol", link: 2, idx: 1 });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(1, { key: true }) });
    fake.send({ t: "wl-out-key", link: 2, idx: 1 });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(2, { ref: 1 }) });
    expect(sentHeaders(child.delta)).toEqual([]);
    fake.advance(FRAMES_WORKER_REPORT_MS);
    fake.send({ t: "wl-tick" });
    expect(fake.reports().at(-1)?.fans[3]?.outs.carol).toMatchObject({ waitingForKey: true });
  });

  it("sends the receivers' key asks to the page for vctl", () => {
    const fake = setup();
    const pair = fake.open(1, "bob");
    route(fake, 7, 1, 4);
    // The announce asks at once; a decoder error asks again.
    expect(fake.controls()).toEqual([{ t: "wl-ctl", link: 1, text: '{"t":"key","idx":4}' }]);
    fake.arrive(pair, 1, { key: true, stream: 4 });
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.links.decoderError(7);
    expect(fake.controls()).toHaveLength(2);
  });

  it("reports at most every 250 ms what the page reads", () => {
    const fake = setup();
    const source = fake.open(1, "alice");
    const child = fake.open(2, "carol");
    void child;
    route(fake, 7, 1, 5);
    fake.send({ t: "wl-announce", link: 1, idx: 4 });
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-feed", fan: 1, link: 1, idx: 4 });
    fake.send({ t: "wl-fan-add", fan: 1, id: "carol", link: 2, idx: 0 });
    fake.arrive(source, 1, { key: true, stream: 4 });
    fake.arrive(source, 1, { key: true, stream: 5 });
    fake.send({ t: "wl-tick" });
    fake.advance(100);
    fake.send({ t: "wl-tick" });
    expect(fake.reports()).toHaveLength(1);
    const report = fake.reports()[0];
    expect(report?.ins[7]).toMatchObject({ handed: 1, spanned: 1, shown: 0, rungs: [[0, 5]] });
    expect(report?.fans[1]).toMatchObject({
      stats: { frames: 1 },
      lastAgo: 0,
      runAgo: 0,
      outs: { carol: { waitingForKey: false, stats: { keys: 1 } } },
    });
    fake.advance(FRAMES_WORKER_REPORT_MS);
    fake.send({ t: "wl-tick" });
    expect(fake.reports()).toHaveLength(2);
    expect(fake.reports()[1]?.fans[1]).toMatchObject({ lastAgo: 350, runAgo: 350 });
  });

  it("closes a link: its channels, its routes' input, its forwards and its feeds", () => {
    const fake = setup();
    const source = fake.open(1, "alice");
    const child = fake.open(2, "carol");
    route(fake, 7, 1, 5);
    fake.send({ t: "wl-announce", link: 1, idx: 4 });
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-feed", fan: 1, link: 1, idx: 4 });
    fake.send({ t: "wl-fan-add", fan: 1, id: "carol", link: 2, idx: 0 });
    fake.send({ t: "wl-close", link: 2 });
    expect(child.key.readyState).toBe("closed");
    expect(child.key.listenerCount("message")).toBe(0);
    fake.send({ t: "wl-close", link: 1 });
    expect(fake.links.openLinks).toBe(0);
    expect(source.delta.listenerCount("message")).toBe(0);
    fake.advance(FRAMES_WORKER_REPORT_MS);
    fake.send({ t: "wl-tick" });
    expect(fake.reports().at(-1)?.fans[1]?.outs).toEqual({});
  });

  it("closes a slot and a fan for good", () => {
    const fake = setup();
    const pair = fake.open(1, "bob");
    route(fake, 7, 1, 4);
    fake.send({ t: "wl-in-close", slot: 7 });
    fake.arrive(pair, 1, { key: true, stream: 4 });
    expect(fake.decoded).toEqual([]);
    fake.send({ t: "wl-fan-open", fan: 1 });
    fake.send({ t: "wl-fan-close", fan: 1 });
    fake.advance(FRAMES_WORKER_REPORT_MS);
    fake.send({ t: "wl-tick" });
    expect(fake.reports().at(-1)).toEqual({ ins: {}, fans: {} });
  });

  it("shapes outgoing pieces with its own development fault hooks", () => {
    const fake = setup();
    const child = fake.open(2, "carol", true);
    fake.send({ t: "wl-faults", call: { op: "loss", share: 1, peer: "carol" } });
    fake.send({ t: "wl-fan-open", fan: 3 });
    fake.send({ t: "wl-fan-add", fan: 3, id: "carol", link: 2, idx: 1 });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(1, { key: true }) });
    fake.send({ t: "wl-fan-push", fan: 3, frame: fake.frameOf(2, { ref: 1 }) });
    // Reliable channels never lose; every delta does.
    expect(sentHeaders(child.key)).toHaveLength(1);
    expect(sentHeaders(child.delta)).toEqual([]);
  });

  it("closes the channel of a transfer probe", () => {
    const fake = setup();
    const probe = new FakeDataChannel("probe", 1000, {});
    probe.open();
    fake.send({ t: "wl-probe", channel: probe as unknown as RTCDataChannel });
    expect(probe.readyState).toBe("closed");
  });
});

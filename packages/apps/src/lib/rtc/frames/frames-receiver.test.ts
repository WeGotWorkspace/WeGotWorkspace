import { describe, expect, it } from "vitest";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import {
  FramesReceiver,
  type FramesDecodeInput,
  type FramesReceivedFrame,
} from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FRAMES_NO_REF, type FramesLayer } from "@/lib/rtc/frames/frames-wire";

/** `L1T3` from a keyframe at `start`: T0 T2 T1 T2 T0 ... */
function frame(seq: number, start = 0): FramesReceivedFrame {
  const at = seq - start;
  if (at === 0) {
    return {
      key: true,
      configChange: false,
      layer: 0,
      codec: 0,
      seq,
      ref: FRAMES_NO_REF,
      capture: seq * 33,
      data: new Uint8Array([seq & 0xff]),
    };
  }
  const phase = at % 4;
  const layer: FramesLayer = phase === 0 ? 0 : phase === 2 ? 1 : 2;
  const ref = layer === 0 ? seq - 4 : layer === 1 ? seq - 2 : seq - 1;
  return {
    key: false,
    configChange: false,
    layer,
    codec: 0,
    seq,
    ref,
    capture: seq * 33,
    data: new Uint8Array([seq & 0xff]),
  };
}

function setup(idx = 3) {
  const decoded: FramesDecodeInput[] = [];
  const sent: string[] = [];
  const receiver = new FramesReceiver({
    idx,
    sendControl: (text) => sent.push(text),
    decode: (input) => decoded.push(input),
  });
  const seqs = () => decoded.map((input) => input.seq);
  return { receiver, decoded, sent, seqs };
}

const INFO = { sender: "alice", codec: 0 as const, w: 960, h: 540 };

describe("FramesReceiver", () => {
  it("asks for a keyframe at once when the stream is announced", () => {
    const { receiver, sent } = setup(7);
    receiver.announce(INFO, 1000);
    expect(sent).toHaveLength(1);
    expect(parseFramesControl(sent[0])).toEqual({ t: "key", idx: 7 });
  });

  it("starts over when the sender's camera turns into a share: a new encoder's seqs (#2639)", () => {
    const { receiver, seqs, sent } = setup(7);
    receiver.announce(INFO, 1000);
    for (let seq = 100; seq <= 104; seq += 1) receiver.push(frame(seq, 100), 1000);
    expect(seqs()).toEqual([100, 101, 102, 103, 104]);
    // A codec or size change of the same stream keeps going.
    receiver.announce({ ...INFO, kind: "camera", w: 640, h: 360 }, 1100);
    expect(sent).toHaveLength(1);
    receiver.announce({ ...INFO, kind: "share", w: 1280, h: 720 }, 1200);
    expect(sent).toHaveLength(2);
    for (let seq = 0; seq <= 2; seq += 1) receiver.push(frame(seq, 0), 1200);
    expect(seqs()).toEqual([100, 101, 102, 103, 104, 0, 1, 2]);
  });

  it("asks again under the 500 ms throttle while no keyframe arrives", () => {
    const { receiver, sent } = setup();
    receiver.announce(INFO, 0);
    receiver.tick(100);
    receiver.tick(499);
    expect(sent).toHaveLength(1);
    receiver.tick(500);
    expect(sent).toHaveLength(2);
    receiver.tick(900);
    receiver.tick(1000);
    expect(sent).toHaveLength(3);
  });

  it("treats a delta before any keyframe as no keyframe yet, not as a loss", () => {
    const { receiver, decoded } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(5, 4), 10);
    receiver.push(frame(6, 4), 11);
    expect(decoded).toHaveLength(0);
    expect(receiver.stats.waitKey).toBe(2);
    expect(receiver.stats.lost).toBe(0);
    expect(receiver.stats.skipped).toEqual([0, 0, 0]);
  });

  it("decodes deltas that arrived before their keyframe once it is there", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(3), 1);
    receiver.push(frame(2), 2);
    receiver.push(frame(1), 3);
    receiver.push(frame(0), 4);
    expect(seqs()).toEqual([0, 1, 2, 3]);
  });

  it("drops frames older than a keyframe that starts the chain", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(9, 4), 1);
    receiver.push(frame(4, 4), 2);
    receiver.push(frame(3), 3);
    expect(seqs()).toEqual([4]);
    expect(receiver.stats.late).toBe(1);
  });

  it("puts out-of-order deltas back in seq order", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.push(frame(2), 1);
    receiver.push(frame(3), 2);
    receiver.push(frame(1), 3);
    receiver.push(frame(4), 4);
    expect(seqs()).toEqual([0, 1, 2, 3, 4]);
  });

  it("never hands on a frame twice", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.push(frame(1), 1);
    receiver.push(frame(1), 2);
    receiver.push(frame(0), 3);
    expect(seqs()).toEqual([0, 1]);
  });

  it("a lost T2 breaks nothing", () => {
    const { receiver, seqs, sent } = setup();
    receiver.announce(INFO, 0);
    for (const seq of [0, 2, 3, 4, 5]) receiver.push(frame(seq), seq * 33);
    receiver.tick(1000);
    expect(seqs()).toEqual([0, 2, 3, 4, 5]);
    expect(receiver.stats.lost).toBe(1);
    expect(receiver.needsKey).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("a lost T1 skips only the T2 that needs it", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    // 2 is T1, 3 is the T2 that refers to it.
    for (const seq of [0, 1, 3, 4, 5, 6, 7]) receiver.push(frame(seq), seq * 33);
    receiver.tick(1000);
    expect(seqs()).toEqual([0, 1, 4, 5, 6, 7]);
    expect(receiver.stats.skipped).toEqual([0, 0, 1]);
    expect(receiver.needsKey).toBe(false);
  });

  it("a lost T0 waits for a keyframe and asks for one", () => {
    const asks: string[] = [];
    const decoded: number[] = [];
    const sent: string[] = [];
    const receiver = new FramesReceiver({
      idx: 1,
      sendControl: (text) => sent.push(text),
      decode: (input) => decoded.push(input.seq),
      onKeyAsk: (why) => asks.push(why),
    });
    receiver.announce(INFO, 0);
    for (const seq of [0, 1, 2, 3]) receiver.push(frame(seq), 600 + seq);
    // 4 (T0) is lost; 5..8 need it directly or through 4.
    for (const seq of [5, 6, 7, 8, 9]) receiver.push(frame(seq), 700 + seq);
    receiver.tick(800);
    expect(decoded).toEqual([0, 1, 2, 3]);
    expect(receiver.needsKey).toBe(true);
    expect(asks).toEqual(["start", "loss"]);
    expect(parseFramesControl(sent[1])).toEqual({ t: "key", idx: 1 });

    // The keyframe restarts the chain; deltas after it decode again.
    receiver.push(frame(12, 12), 900);
    receiver.push(frame(13, 12), 901);
    expect(decoded).toEqual([0, 1, 2, 3, 12, 13]);
    expect(receiver.needsKey).toBe(false);
  });

  it("accepts a keyframe after a loss that is older than deltas already waiting", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    for (const seq of [0, 1, 2, 3]) receiver.push(frame(seq), seq);
    for (const seq of [5, 6, 7, 8]) receiver.push(frame(seq), 10 + seq);
    receiver.tick(100);
    // The asked-for keyframe (reliable, so slower) lands after its first deltas.
    receiver.push(frame(21, 20), 200);
    receiver.push(frame(22, 20), 201);
    receiver.push(frame(20, 20), 202);
    expect(seqs()).toEqual([0, 1, 2, 3, 20, 21, 22]);
  });

  it("waits 40 ms for a missing seq before it counts as lost", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.push(frame(2), 10);
    expect(seqs()).toEqual([0]);
    receiver.tick(10 + FRAMES_TUNING.gapWaitMs - 1);
    expect(seqs()).toEqual([0]);
    // The missing T2 arrives in time.
    receiver.push(frame(1), 45);
    expect(seqs()).toEqual([0, 1, 2]);
    receiver.push(frame(4), 50);
    receiver.tick(50 + FRAMES_TUNING.gapWaitMs);
    expect(seqs()).toEqual([0, 1, 2, 4]);
    expect(receiver.stats.lost).toBe(1);
  });

  it("does not wait for a gap when a later keyframe is already here", () => {
    const { receiver, seqs } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.push(frame(6, 6), 1);
    expect(seqs()).toEqual([0, 6]);
  });

  it("starts over after a decoder error and asks for a keyframe", () => {
    const { receiver, seqs, sent } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.push(frame(1), 1);
    receiver.decoderError(600);
    expect(receiver.needsKey).toBe(true);
    expect(sent).toHaveLength(2);
    receiver.push(frame(2), 601);
    expect(seqs()).toEqual([0, 1]);
    receiver.push(frame(8, 8), 602);
    expect(seqs()).toEqual([0, 1, 8]);
  });

  it("drops frames for a stream that was never announced", () => {
    const { receiver, decoded, sent } = setup();
    receiver.push(frame(0), 0);
    expect(decoded).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("keeps the chain when the same sender re-announces, and restarts for another sender", () => {
    const { receiver, seqs, sent, decoded } = setup();
    receiver.announce(INFO, 0);
    receiver.push(frame(0), 0);
    receiver.announce({ ...INFO, codec: 1, w: 640, h: 360 }, 10);
    receiver.push(frame(1), 11);
    expect(seqs()).toEqual([0, 1]);
    expect(decoded[1]).toMatchObject({ width: 640, height: 360 });
    expect(sent).toHaveLength(1);

    receiver.announce({ ...INFO, sender: "bob" }, 20);
    expect(receiver.needsKey).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("holds at most receiverMaxPending complete frames", () => {
    const { receiver } = setup();
    receiver.announce(INFO, 0);
    for (let seq = 1; seq <= FRAMES_TUNING.receiverMaxPending + 5; seq += 1) {
      receiver.push(frame(seq), seq);
    }
    expect(receiver.stats.evicted).toBe(5);
  });

  it("does not evict the starting keyframe when a full queue of later deltas was waiting", () => {
    const { receiver, seqs } = setup();
    const max = FRAMES_TUNING.receiverMaxPending;
    const key = 1;
    receiver.announce(INFO, 0);
    for (let seq = key + 1; seq <= key + max; seq += 1) receiver.push(frame(seq, key), seq);
    receiver.push(frame(key, key), 100);
    expect(seqs()).toEqual(Array.from({ length: max + 1 }, (_, i) => key + i));
    expect(receiver.stats.lost).toBe(0);
  });

  it("passes on the codec, the config-change flag and the announced size", () => {
    const { receiver, decoded } = setup();
    receiver.announce(INFO, 0);
    receiver.push({ ...frame(0), codec: 1, configChange: true }, 0);
    expect(decoded[0]).toMatchObject({
      key: true,
      configChange: true,
      codec: 1,
      seq: 0,
      capture: 0,
      width: 960,
      height: 540,
    });
  });

  it("holds at most receiverMaxPendingBytes of complete frames while it waits", () => {
    const { receiver } = setup();
    receiver.announce(INFO, 0);
    const big = 1024 * 1024;
    const count = Math.floor(FRAMES_TUNING.receiverMaxPendingBytes / big) + 2;
    for (let seq = 1; seq <= count; seq += 1) {
      receiver.push({ ...frame(seq), data: new Uint8Array(big) }, seq);
    }
    expect(receiver.stats.evicted).toBe(2);
  });
});

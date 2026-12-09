import { describe, expect, it, vi } from "vitest";
import { FramesFanOut } from "@/lib/rtc/frames/frames-fan-out";
import { FramesLinkOut, type FramesOutFrame } from "@/lib/rtc/frames/frames-link-out";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  FakeDataChannel,
  sentHeaders,
  testFramePieces,
} from "@/lib/rtc/frames/test-utils/frames-channel-fakes";
import type { FramesLayer } from "@/lib/rtc/frames/frames-wire";

function openChannel(label: string): FakeDataChannel {
  const channel = new FakeDataChannel(label, 0, {});
  channel.readyState = "open";
  return channel;
}

function frame(
  seq: number,
  options: { key?: boolean; layer?: FramesLayer; ref?: number; bytes?: number } = {},
): FramesOutFrame {
  const { meta, pieces } = testFramePieces(seq, { ...options, stream: 7 });
  return { key: meta.key, layer: meta.layer, seq: meta.seq, ref: meta.ref, pieces };
}

function setup() {
  let now = 10_000;
  const upstream = vi.fn();
  const fan = new FramesFanOut({ askUpstream: upstream, now: () => now });
  const links = new Map<
    string,
    { key: FakeDataChannel; delta: FakeDataChannel; out: FramesLinkOut }
  >();
  const add = (id: string, stream: number) => {
    const key = openChannel("vkey");
    const delta = openChannel("vdelta");
    const out = new FramesLinkOut({
      keyChannel: key,
      deltaChannel: delta,
      stream,
      askKey: (reason) => fan.askKey(reason),
      latestKey: () => fan.latestKey(),
    });
    links.set(id, { key, delta, out });
    fan.add(id, out);
    return links.get(id) as { key: FakeDataChannel; delta: FakeDataChannel; out: FramesLinkOut };
  };
  return {
    fan,
    upstream,
    add,
    links,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("FramesFanOut", () => {
  it("copies every piece byte for byte and changes only the stream index per link", () => {
    const fake = setup();
    const a = fake.add("a", 3);
    const b = fake.add("b", 11);
    const key = frame(1, { key: true, bytes: 40_000 });
    fake.fan.push(key);
    expect(key.pieces.length).toBeGreaterThan(1);
    for (const [link, idx] of [
      [a, 3],
      [b, 11],
    ] as const) {
      expect(link.key.sent).toHaveLength(key.pieces.length);
      link.key.sent.forEach((piece, index) => {
        const original = new Uint8Array(key.pieces[index] as ArrayBuffer);
        const copy = new Uint8Array(piece as ArrayBuffer);
        expect(copy[4]).toBe(idx);
        expect([...copy.subarray(0, 4)]).toEqual([...original.subarray(0, 4)]);
        expect([...copy.subarray(5)]).toEqual([...original.subarray(5)]);
      });
    }
    // The upstream pieces are untouched: another link may still need them.
    expect(new Uint8Array(key.pieces[0] as ArrayBuffer)[4]).toBe(7);
  });

  it("sends a late joiner the retained keyframe before any delta", () => {
    const fake = setup();
    fake.add("early", 0);
    fake.fan.push(frame(1, { key: true }));
    fake.fan.push(frame(2, { layer: 2, ref: 1 }));
    fake.upstream.mockClear();
    const late = fake.add("late", 0);
    expect(sentHeaders(late.key).map((head) => head.seq)).toEqual([1]);
    fake.fan.push(frame(3, { layer: 1, ref: 1 }));
    expect(sentHeaders(late.delta).map((head) => head.seq)).toEqual([3]);
    expect(fake.upstream).not.toHaveBeenCalled();
  });

  it("asks upstream once when a link joins before any keyframe, and holds its deltas", () => {
    const fake = setup();
    const early = fake.add("early", 0);
    expect(fake.upstream).toHaveBeenCalledTimes(1);
    fake.fan.push(frame(5, { layer: 0, ref: 4 }));
    expect(early.delta.sent).toHaveLength(0);
    fake.fan.push(frame(6, { key: true }));
    fake.fan.push(frame(7, { layer: 2, ref: 6 }));
    expect(sentHeaders(early.key).map((head) => head.seq)).toEqual([6]);
    expect(sentHeaders(early.delta).map((head) => head.seq)).toEqual([7]);
  });

  it("passes at most one keyframe ask per 500 ms upstream, however many links ask", () => {
    const fake = setup();
    fake.add("a", 0);
    fake.add("b", 1);
    fake.add("c", 2);
    expect(fake.upstream).toHaveBeenCalledTimes(1);
    expect(fake.fan.stats.keyAsksHeld).toBe(2);
    fake.advance(FRAMES_TUNING.keyAskIntervalMs - 1);
    fake.links.get("a")?.out.keyWanted(10_000 + FRAMES_TUNING.keyAskIntervalMs + 100);
    expect(fake.upstream).toHaveBeenCalledTimes(1);
    fake.advance(2);
    fake.fan.askKey("child");
    expect(fake.upstream).toHaveBeenCalledTimes(2);
  });

  it("asks again on tick while no keyframe came down, and stops once one did", () => {
    const fake = setup();
    fake.add("a", 0);
    expect(fake.upstream).toHaveBeenCalledTimes(1);
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.fan.tick();
    expect(fake.upstream).toHaveBeenCalledTimes(2);
    expect(fake.upstream).toHaveBeenLastCalledWith("retry");
    fake.fan.push(frame(1, { key: true }));
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.fan.tick();
    expect(fake.upstream).toHaveBeenCalledTimes(2);
    expect(fake.fan.upstreamStats.retries).toBe(1);
  });

  it("lets the next ask go up at once after a reset", () => {
    const fake = setup();
    fake.add("a", 0);
    fake.fan.reset();
    fake.fan.askKey("child");
    expect(fake.upstream).toHaveBeenCalledTimes(2);
  });

  it("thins only the slow child: T2 then T1 go first, whole frames only", () => {
    const fake = setup();
    const fast = fake.add("fast", 0);
    const slow = fake.add("slow", 1);
    fake.fan.push(frame(1, { key: true }));
    // The slow link has more queued than the budget allows T2 or T1, not T0.
    slow.delta.bufferedAmount = FRAMES_TUNING.budgetMaxBytes * 1.5;
    fake.fan.push(frame(2, { layer: 2, ref: 1, bytes: 20_000 }));
    fake.fan.push(frame(3, { layer: 1, ref: 1, bytes: 20_000 }));
    fake.fan.push(frame(4, { layer: 0, ref: 1, bytes: 20_000 }));
    const seqs = (channel: FakeDataChannel) => [...new Set(sentHeaders(channel).map((h) => h.seq))];
    expect(seqs(fast.delta)).toEqual([2, 3, 4]);
    expect(seqs(slow.delta)).toEqual([4]);
    // Every frame that went out went out whole.
    for (const channel of [fast.delta, slow.delta]) {
      const heads = sentHeaders(channel);
      for (const seq of new Set(heads.map((head) => head.seq))) {
        const pieces = heads.filter((head) => head.seq === seq);
        expect(pieces).toHaveLength(pieces[0]?.count ?? 0);
      }
    }
  });

  it("forgets the retained keyframe on reset and on clear", () => {
    const fake = setup();
    fake.fan.push(frame(1, { key: true }));
    expect(fake.fan.latestKey()?.seq).toBe(1);
    fake.fan.reset();
    expect(fake.fan.latestKey()).toBeNull();
    fake.add("a", 0);
    fake.fan.push(frame(2, { key: true }));
    fake.fan.clear();
    expect(fake.fan.ids()).toEqual([]);
    expect(fake.fan.latestKey()).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  FramesLinkOut,
  type FramesOutFrame,
  type FramesSendChannel,
} from "@/lib/rtc/frames/frames-link-out";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  checkFramePiece,
  encodeFramePieces,
  FRAMES_NO_REF,
  type FramesLayer,
} from "@/lib/rtc/frames/frames-wire";

class FakeChannel implements FramesSendChannel {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  sent: ArrayBuffer[] = [];
  send(data: ArrayBuffer): void {
    this.sent.push(data);
  }
  seqs(): number[] {
    return this.sent.map((piece) => {
      const check = checkFramePiece(piece);
      if ("drop" in check) throw new Error(check.drop);
      return check.header.seq;
    });
  }
}

function key(seq: number): FramesOutFrame {
  return out(seq, 0, FRAMES_NO_REF, true);
}

function out(seq: number, layer: FramesLayer, ref: number, isKey = false): FramesOutFrame {
  const pieces = encodeFramePieces(
    {
      key: isKey,
      configChange: false,
      layer,
      codec: 0,
      stream: 9,
      rung: 0,
      seq,
      ref,
      capture: seq,
    },
    new Uint8Array(200),
  );
  return { key: isKey, layer, seq, ref, pieces };
}

/** L1T3 after keyframe 0: T2 T1 T2 T0 T2 T1 T2 T0 ... */
function l1t3(from: number, to: number): FramesOutFrame[] {
  const frames: FramesOutFrame[] = [];
  for (let seq = from; seq <= to; seq++) {
    const pos = seq % 4;
    if (pos === 0) frames.push(out(seq, 0, seq - 4));
    else if (pos === 2) frames.push(out(seq, 1, seq - 2));
    else frames.push(out(seq, 2, seq - 1));
  }
  return frames;
}

function link(latest: FramesOutFrame | null = null, stream = 3) {
  const keyChannel = new FakeChannel();
  const deltaChannel = new FakeChannel();
  const askKey = vi.fn();
  const linkOut = new FramesLinkOut({
    keyChannel,
    deltaChannel,
    stream,
    askKey,
    latestKey: () => latest,
  });
  return { linkOut, keyChannel, deltaChannel, askKey };
}

describe("FramesLinkOut late joiners", () => {
  it("sends the retained keyframe on vkey before any delta", () => {
    const { linkOut, keyChannel, deltaChannel, askKey } = link(key(0));
    linkOut.start(0);
    expect(keyChannel.seqs()).toEqual([0]);
    expect(askKey).not.toHaveBeenCalled();
    for (const frame of l1t3(1, 3)) linkOut.send(frame, 0);
    expect(deltaChannel.seqs()).toEqual([1, 2, 3]);
  });

  it("sends the retained keyframe first when a delta comes before start", () => {
    const { linkOut, keyChannel, deltaChannel } = link(key(0));
    expect(linkOut.send(out(1, 2, 0), 0)).toBe(true);
    expect(keyChannel.seqs()).toEqual([0]);
    expect(deltaChannel.seqs()).toEqual([1]);
  });

  it("without a retained keyframe, asks upstream and holds deltas until one went out", () => {
    const { linkOut, keyChannel, deltaChannel, askKey } = link(null);
    linkOut.start(0);
    expect(askKey).toHaveBeenCalledWith("start");
    for (const frame of l1t3(1, 3)) expect(linkOut.send(frame, 10)).toBe(false);
    expect(deltaChannel.sent).toHaveLength(0);
    expect(linkOut.stats.waitKey).toBe(3);
    expect(askKey).toHaveBeenCalledTimes(1);

    linkOut.send(out(4, 0, 0), FRAMES_TUNING.keyAskIntervalMs);
    expect(askKey).toHaveBeenCalledTimes(2);

    linkOut.send(key(5), 600);
    linkOut.send(out(6, 2, 5), 600);
    expect(keyChannel.seqs()).toEqual([5]);
    expect(deltaChannel.seqs()).toEqual([6]);
  });

  it("holds deltas whose ref went out before the retained keyframe, and asks for a new one", () => {
    // The retained key is seq 0, but the stream is already at seq 9.
    const { linkOut, deltaChannel, askKey } = link(key(0));
    linkOut.start(0);
    expect(linkOut.send(out(9, 2, 8), 0)).toBe(false);
    expect(linkOut.send(out(12, 0, 8), 0)).toBe(false);
    expect(askKey).toHaveBeenCalledWith("chain");
    expect(deltaChannel.sent).toHaveLength(0);
  });

  it("never resends the retained keyframe to a link that had one", () => {
    const { linkOut, keyChannel } = link(key(0));
    linkOut.start(0);
    linkOut.keyWanted(0);
    linkOut.send(out(1, 2, 0), 0);
    linkOut.start(0);
    expect(keyChannel.seqs()).toEqual([0]);
  });
});

describe("FramesLinkOut pacing", () => {
  function primed() {
    const parts = link(key(0));
    parts.linkOut.start(0);
    return parts;
  }

  it("drops T2 above half the budget, T1 above the budget, T0 above three times", () => {
    const budget = FRAMES_TUNING.budgetMaxBytes;
    const cases: [number, boolean[]][] = [
      [budget * 0.5, [true, true, true]],
      [budget * 0.5 + 1, [true, true, false]],
      [budget + 1, [true, false, false]],
      [budget * 3 + 1, [false, false, false]],
    ];
    for (const [queued, sentByLayer] of cases) {
      const { linkOut, deltaChannel } = primed();
      deltaChannel.bufferedAmount = queued;
      // T0 refs the keyframe; T1 and T2 ref the keyframe too, so only pacing decides.
      const sent = [out(4, 0, 0), out(2, 1, 0), out(1, 2, 0)].map((frame) =>
        linkOut.send(frame, 0),
      );
      expect(sent).toEqual(sentByLayer);
    }
  });

  it("drops T2 first, then T1, then T0 as the queue grows", () => {
    const { linkOut, deltaChannel } = primed();
    const frames = l1t3(1, 16);
    const queues = [0, 0, 0, 0, 13_000, 13_000, 13_000, 13_000, 30_000, 30_000, 30_000, 30_000];
    frames.slice(0, 12).forEach((frame, i) => {
      deltaChannel.bufferedAmount = queues[i] ?? 0;
      linkOut.send(frame, 0);
    });
    // Seq 11 needs the dropped T1 (10), so it goes too; the T0 at 12 is still under 3x.
    expect(linkOut.stats.paced).toEqual([0, 1, 3]);
    expect(linkOut.stats.chain).toBe(1);
    expect(deltaChannel.seqs()).toEqual([1, 2, 3, 4, 6, 8, 12]);
  });

  it("after a dropped T1, drops the T2 that needs it but keeps the next T0", () => {
    const { linkOut, deltaChannel } = primed();
    linkOut.send(out(1, 2, 0), 0);
    deltaChannel.bufferedAmount = FRAMES_TUNING.budgetMaxBytes + 1;
    expect(linkOut.send(out(2, 1, 0), 0)).toBe(false);
    deltaChannel.bufferedAmount = 0;
    expect(linkOut.send(out(3, 2, 2), 0)).toBe(false);
    expect(linkOut.send(out(4, 0, 0), 0)).toBe(true);
    expect(linkOut.send(out(5, 2, 4), 0)).toBe(true);
    expect(deltaChannel.seqs()).toEqual([1, 4, 5]);
  });

  it("after a dropped T0, skips until the next keyframe and asks once the queue drained", () => {
    const { linkOut, keyChannel, deltaChannel, askKey } = primed();
    deltaChannel.bufferedAmount = FRAMES_TUNING.budgetMaxBytes * 3 + 1;
    expect(linkOut.send(out(4, 0, 0), 0)).toBe(false);
    // Still far behind: no ask yet.
    expect(askKey).not.toHaveBeenCalled();
    deltaChannel.bufferedAmount = 0;
    for (const frame of l1t3(5, 8)) expect(linkOut.send(frame, 10)).toBe(false);
    expect(askKey).toHaveBeenCalledTimes(1);
    expect(askKey).toHaveBeenCalledWith("wait");
    for (const frame of l1t3(9, 12)) linkOut.send(frame, 400);
    expect(askKey).toHaveBeenCalledTimes(1);
    linkOut.send(out(13, 2, 12), 10 + FRAMES_TUNING.keyAskIntervalMs);
    expect(askKey).toHaveBeenCalledTimes(2);

    expect(linkOut.send(key(14), 600)).toBe(true);
    expect(linkOut.send(out(15, 2, 14), 600)).toBe(true);
    expect(keyChannel.seqs()).toEqual([0, 14]);
    expect(deltaChannel.seqs()).toEqual([15]);
  });

  it("never drops a keyframe, however full the queue", () => {
    const { linkOut, keyChannel, deltaChannel } = primed();
    keyChannel.bufferedAmount = 10_000_000;
    deltaChannel.bufferedAmount = 10_000_000;
    expect(linkOut.send(key(8), 0)).toBe(true);
    expect(keyChannel.seqs()).toEqual([0, 8]);
  });

  it("thins only the slow link of a stream", () => {
    const fast = link(key(0));
    const slow = link(key(0));
    fast.linkOut.start(0);
    slow.linkOut.start(0);
    slow.deltaChannel.bufferedAmount = FRAMES_TUNING.budgetMaxBytes + 1;
    for (const frame of l1t3(1, 8)) {
      fast.linkOut.send(frame, 0);
      slow.linkOut.send(frame, 0);
    }
    expect(fast.deltaChannel.seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(slow.deltaChannel.seqs()).toEqual([4, 8]);
  });

  it("follows what the link drained lately, between 4 KB and 24 KB", () => {
    const { linkOut, deltaChannel } = primed();
    expect(linkOut.budget(0)).toBe(FRAMES_TUNING.budgetMaxBytes);
    deltaChannel.bufferedAmount = 8000;
    linkOut.budget(100);
    // 6000 bytes drained in 100 ms: 60 bytes per ms, so 120 ms is 7200 bytes.
    deltaChannel.bufferedAmount = 2000;
    expect(linkOut.budget(200)).toBe(7200);
    expect(linkOut.stats.rateKbps).toBe(480);
    // Nothing drained: the rate falls, the budget stops at 4 KB.
    for (let t = 300; t < 3000; t += 100) linkOut.budget(t);
    expect(linkOut.budget(3000)).toBe(FRAMES_TUNING.budgetMinBytes);
  });

  it("puts this link's stream index on every piece, byte for byte otherwise", () => {
    const { linkOut, keyChannel } = link(null, 42);
    const frame = key(0);
    linkOut.send(frame, 0);
    const sent = keyChannel.sent[0] as ArrayBuffer;
    expect(new Uint8Array(sent)[4]).toBe(42);
    const original = new Uint8Array(frame.pieces[0] as ArrayBuffer);
    expect(original[4]).toBe(9);
    expect([...new Uint8Array(sent)].filter((_, i) => i !== 4)).toEqual(
      [...original].filter((_, i) => i !== 4),
    );
  });

  it("sends nothing while a channel is not open, and counts a throwing send as not sent", () => {
    const closed = link(key(0));
    closed.deltaChannel.readyState = "connecting";
    closed.linkOut.start(0);
    expect(closed.linkOut.send(key(4), 0)).toBe(false);
    expect(closed.keyChannel.sent).toHaveLength(0);

    const broken = link(null);
    broken.keyChannel.send = () => {
      throw new Error("closed");
    };
    expect(broken.linkOut.send(key(4), 0)).toBe(false);
    expect(broken.linkOut.waitingForKey).toBe(true);
  });

  it("holds deltas after the receiver asks for a keyframe", () => {
    const { linkOut, deltaChannel, askKey } = primed();
    linkOut.keyWanted(0);
    expect(askKey).toHaveBeenCalledWith("child");
    expect(linkOut.send(out(1, 2, 0), 1)).toBe(false);
    expect(deltaChannel.sent).toHaveLength(0);
  });
});

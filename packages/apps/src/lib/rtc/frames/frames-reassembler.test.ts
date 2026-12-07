import { describe, expect, it, vi } from "vitest";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  encodeFramePieces,
  FRAMES_MAX_SENDABLE_BYTES,
  FRAMES_PIECE_PAYLOAD,
  type FramesFrameMeta,
} from "@/lib/rtc/frames/frames-wire";

const META: FramesFrameMeta = {
  key: false,
  configChange: false,
  layer: 0,
  codec: 0,
  stream: 1,
  rung: 0,
  seq: 10,
  ref: 6,
  capture: 1000.5,
};

function bytes(length: number, salt = 0): Uint8Array {
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) data[i] = (i * 13 + salt) & 0xff;
  return data;
}

function frame(meta: Partial<FramesFrameMeta>, length: number): ArrayBuffer[] {
  return encodeFramePieces({ ...META, ...meta }, bytes(length, meta.seq ?? META.seq));
}

function setup() {
  const allocate = vi.fn((length: number) => new Uint8Array(length));
  const reassembler = new FramesReassembler({ allocate });
  reassembler.announce(1);
  return { reassembler, allocate };
}

describe("FramesReassembler", () => {
  it("returns a one-piece frame at once without allocating a buffer", () => {
    const { reassembler, allocate } = setup();
    const [only] = frame({}, 500);
    const out = reassembler.push(only, 0);
    expect(out).toMatchObject({ seq: 10, ref: 6, layer: 0, length: 500, capture: 1000.5 });
    expect(out?.data).toEqual(bytes(500, 10));
    expect(out?.pieces).toEqual([only]);
    expect(allocate).not.toHaveBeenCalled();
  });

  it("puts pieces back together in any order", () => {
    const { reassembler, allocate } = setup();
    const length = FRAMES_PIECE_PAYLOAD * 3 + 17;
    const pieces = frame({ key: true }, length);
    expect(reassembler.push(pieces[2], 0)).toBeNull();
    expect(reassembler.push(pieces[0], 1)).toBeNull();
    expect(reassembler.push(pieces[3], 2)).toBeNull();
    const out = reassembler.push(pieces[1], 3);
    expect(out?.key).toBe(true);
    expect(out?.data).toEqual(bytes(length, 10));
    expect(out?.pieces).toEqual(pieces);
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(allocate).toHaveBeenCalledWith(length);
    expect(reassembler.pendingCount()).toBe(0);
  });

  it("allocates nothing for a header that declares 4 GB", () => {
    const { reassembler, allocate } = setup();
    const [first] = frame({}, FRAMES_PIECE_PAYLOAD + 1);
    const view = new DataView(first as ArrayBuffer);
    view.setUint32(28, 0xffffffff);
    expect(reassembler.push(first, 0)).toBeNull();
    expect(allocate).not.toHaveBeenCalled();
    expect(reassembler.drops.length).toBe(1);
    expect(reassembler.pendingCount()).toBe(0);
  });

  it("allocates nothing for a piece over 16 KB or with a codec outside the allow-list", () => {
    const { reassembler, allocate } = setup();
    expect(reassembler.push(new ArrayBuffer(FRAMES_TUNING.pieceMaxBytes + 1), 0)).toBeNull();
    const [first] = frame({}, FRAMES_PIECE_PAYLOAD + 1);
    new DataView(first as ArrayBuffer).setUint8(3, 2);
    expect(reassembler.push(first, 0)).toBeNull();
    expect(allocate).not.toHaveBeenCalled();
    expect(reassembler.drops).toMatchObject({ size: 1, codec: 1 });
  });

  it("drops pieces of a stream that was never announced on this link", () => {
    const { reassembler, allocate } = setup();
    const [first] = frame({ stream: 2 }, FRAMES_PIECE_PAYLOAD + 1);
    expect(reassembler.push(first, 0)).toBeNull();
    expect(allocate).not.toHaveBeenCalled();
    expect(reassembler.drops.stream).toBe(1);

    reassembler.forget(1);
    const [only] = frame({}, 10);
    expect(reassembler.push(only, 0)).toBeNull();
    expect(reassembler.drops.stream).toBe(2);
  });

  it("drops a piece that disagrees with earlier pieces of the same frame", () => {
    const { reassembler } = setup();
    const pieces = frame({}, FRAMES_PIECE_PAYLOAD + 1);
    expect(reassembler.push(pieces[0], 0)).toBeNull();
    for (const edit of [
      (v: DataView) => v.setUint8(1, 1),
      (v: DataView) => v.setUint8(2, 1),
      (v: DataView) => v.setUint32(12, 5),
      (v: DataView) => v.setFloat64(16, 9),
    ]) {
      const other = (pieces[1] as ArrayBuffer).slice(0);
      edit(new DataView(other));
      expect(reassembler.push(other, 1)).toBeNull();
    }
    // Same seq with another length and piece count.
    const longer = frame({}, FRAMES_PIECE_PAYLOAD * 2 + 1);
    expect(reassembler.push(longer[2], 1)).toBeNull();
    expect(reassembler.drops.mismatch).toBe(5);
    expect(reassembler.push(pieces[1], 2)?.data).toEqual(bytes(FRAMES_PIECE_PAYLOAD + 1, 10));
  });

  it("drops a duplicate piece", () => {
    const { reassembler } = setup();
    const pieces = frame({}, FRAMES_PIECE_PAYLOAD * 2 + 1);
    reassembler.push(pieces[0], 0);
    expect(reassembler.push(pieces[0], 1)).toBeNull();
    expect(reassembler.drops.duplicate).toBe(1);
  });

  it("keeps at most 8 incomplete frames per stream, dropping the oldest", () => {
    const { reassembler } = setup();
    reassembler.announce(2);
    const firsts = Array.from({ length: 9 }, (_, i) =>
      frame({ seq: 100 + i }, FRAMES_PIECE_PAYLOAD + 1),
    );
    firsts.forEach((pieces, i) => reassembler.push(pieces[0], i));
    reassembler.push(frame({ stream: 2, seq: 1 }, FRAMES_PIECE_PAYLOAD + 1)[0], 9);
    expect(reassembler.pendingCount(1)).toBe(FRAMES_TUNING.maxIncompletePerStream);
    expect(reassembler.pendingCount(2)).toBe(1);
    expect(reassembler.drops.evicted).toBe(1);
    // The oldest (seq 100) is gone: its last piece starts a new frame, which stays incomplete.
    expect(reassembler.push(firsts[0]?.[1], 10)).toBeNull();
    expect(reassembler.push(firsts[8]?.[1], 11)?.seq).toBe(108);
  });

  it("drops an incomplete frame after 1 s", () => {
    const { reassembler } = setup();
    const pieces = frame({}, FRAMES_PIECE_PAYLOAD + 1);
    reassembler.push(pieces[0], 0);
    expect(reassembler.pendingCount()).toBe(1);
    reassembler.push(frame({ seq: 11 }, 5)[0], FRAMES_TUNING.incompleteTtlMs);
    expect(reassembler.pendingCount()).toBe(0);
    expect(reassembler.drops.expired).toBe(1);
    expect(reassembler.push(pieces[1], FRAMES_TUNING.incompleteTtlMs + 1)).toBeNull();
  });

  it("starts a stream over when it is announced again", () => {
    const { reassembler } = setup();
    reassembler.push(frame({}, FRAMES_PIECE_PAYLOAD + 1)[0], 0);
    reassembler.announce(1);
    expect(reassembler.pendingCount(1)).toBe(0);
    expect(reassembler.pendingBytes).toBe(0);
  });

  it("frees an idle stream's buffers when the owner's timer calls expire", () => {
    const { reassembler } = setup();
    reassembler.push(frame({}, FRAMES_PIECE_PAYLOAD + 1)[0], 0);
    expect(reassembler.pendingBytes).toBe(FRAMES_PIECE_PAYLOAD + 1);
    reassembler.expire(FRAMES_TUNING.incompleteTtlMs - 1);
    expect(reassembler.pendingCount()).toBe(1);
    reassembler.expire(FRAMES_TUNING.incompleteTtlMs);
    expect(reassembler.pendingCount()).toBe(0);
    expect(reassembler.pendingBytes).toBe(0);
  });

  it("holds at most 4 MB of incomplete frames on one link, over all streams", () => {
    const { reassembler, allocate } = setup();
    const big = FRAMES_MAX_SENDABLE_BYTES;
    const streams = 6;
    for (let stream = 2; stream < 2 + streams; stream += 1) reassembler.announce(stream);
    for (let stream = 2; stream < 2 + streams; stream += 1) {
      reassembler.push(frame({ stream, seq: 1 }, big)[0], stream);
    }
    expect(allocate).toHaveBeenCalledTimes(streams);
    expect(reassembler.pendingBytes).toBeLessThanOrEqual(FRAMES_TUNING.maxIncompleteBytesPerLink);
    const fit = Math.floor(FRAMES_TUNING.maxIncompleteBytesPerLink / big);
    expect(reassembler.pendingCount()).toBe(fit);
    expect(reassembler.drops.evicted).toBe(streams - fit);
    // The oldest went first.
    expect(reassembler.pendingCount(2)).toBe(0);
    expect(reassembler.pendingCount(7)).toBe(1);
  });

  it("gives the bytes of a completed frame back", () => {
    const { reassembler } = setup();
    const pieces = frame({}, FRAMES_PIECE_PAYLOAD + 1);
    reassembler.push(pieces[0], 0);
    expect(reassembler.push(pieces[1], 1)?.seq).toBe(10);
    expect(reassembler.pendingBytes).toBe(0);
  });
});

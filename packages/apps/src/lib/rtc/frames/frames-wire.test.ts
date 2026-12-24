import { describe, expect, it } from "vitest";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  checkFramePiece,
  encodeFramePieces,
  framePieceCount,
  framePieceForStream,
  framePiecePayload,
  FRAMES_HEADER_BYTES,
  FRAMES_NO_REF,
  FRAMES_PIECE_PAYLOAD,
  type FramesFrameMeta,
} from "@/lib/rtc/frames/frames-wire";

const META: FramesFrameMeta = {
  key: false,
  configChange: false,
  layer: 2,
  codec: 1,
  stream: 7,
  rung: 0,
  seq: 4_000_000_001,
  ref: 4_000_000_000,
  capture: 1_765_000_000_123.25,
};

function bytes(length: number): Uint8Array {
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) data[i] = (i * 31 + 7) & 0xff;
  return data;
}

/** A one-piece frame whose header fields are then overwritten. */
function piece(edit: (view: DataView) => void, payload = 10): ArrayBuffer {
  const [first] = encodeFramePieces(META, bytes(payload));
  if (!first) throw new Error("expected a piece");
  edit(new DataView(first));
  return first;
}

function header(data: ArrayBuffer) {
  const check = checkFramePiece(data);
  if ("drop" in check) throw new Error(`dropped: ${check.drop}`);
  return check.header;
}

describe("frames wire header", () => {
  it("round-trips every header field of a one-piece delta", () => {
    const pieces = encodeFramePieces(META, bytes(100));
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.byteLength).toBe(FRAMES_HEADER_BYTES + 100);
    expect(header(pieces[0] as ArrayBuffer)).toEqual({ ...META, index: 0, count: 1, length: 100 });
    expect(framePiecePayload(pieces[0] as ArrayBuffer)).toEqual(bytes(100));
  });

  it("round-trips the keyframe and config-change flags, share rung and no-ref", () => {
    const meta = {
      ...META,
      key: true,
      configChange: true,
      layer: 0,
      rung: 2,
      ref: FRAMES_NO_REF,
    } as const;
    const [only] = encodeFramePieces(meta, bytes(1));
    expect(header(only as ArrayBuffer)).toMatchObject({
      key: true,
      configChange: true,
      layer: 0,
      rung: 2,
      ref: FRAMES_NO_REF,
    });
  });

  it("writes the header big-endian at the spec offsets", () => {
    const [only] = encodeFramePieces({ ...META, key: true }, bytes(3));
    const view = new DataView(only as ArrayBuffer);
    expect(view.getUint8(0)).toBe(1);
    expect(view.getUint8(1)).toBe(1);
    expect(view.getUint8(2)).toBe(2);
    expect(view.getUint8(3)).toBe(1);
    expect(view.getUint8(4)).toBe(7);
    expect(view.getUint8(5)).toBe(0);
    expect(view.getUint16(6)).toBe(0);
    expect(view.getUint32(8)).toBe(META.seq);
    expect(view.getUint32(12)).toBe(META.ref);
    expect(view.getFloat64(16)).toBe(META.capture);
    expect(view.getUint16(24)).toBe(0);
    expect(view.getUint16(26)).toBe(1);
    expect(view.getUint32(28)).toBe(3);
  });

  it("splits a frame into pieces of at most 16 KB including the header", () => {
    const length = FRAMES_PIECE_PAYLOAD * 2 + 5;
    const pieces = encodeFramePieces(META, bytes(length));
    expect(pieces).toHaveLength(3);
    for (const p of pieces) expect(p.byteLength).toBeLessThanOrEqual(FRAMES_TUNING.pieceMaxBytes);
    expect(pieces.map((p) => header(p).index)).toEqual([0, 1, 2]);
    expect(pieces.every((p) => header(p).count === 3 && header(p).length === length)).toBe(true);
    expect(pieces[2]?.byteLength).toBe(FRAMES_HEADER_BYTES + 5);
  });

  it("counts pieces from the length, one for an empty frame", () => {
    expect(framePieceCount(0)).toBe(1);
    expect(framePieceCount(FRAMES_PIECE_PAYLOAD)).toBe(1);
    expect(framePieceCount(FRAMES_PIECE_PAYLOAD + 1)).toBe(2);
  });

  it("sends at most 64 pieces: the largest frame is 64 full pieces, just under 1 MB", () => {
    const largest = FRAMES_TUNING.maxPieces * FRAMES_PIECE_PAYLOAD;
    expect(largest).toBeLessThan(FRAMES_TUNING.maxFrameBytes);
    const pieces = encodeFramePieces(META, bytes(largest));
    expect(pieces).toHaveLength(FRAMES_TUNING.maxPieces);
    expect(pieces.every((p) => "header" in checkFramePiece(p))).toBe(true);
    expect(() => encodeFramePieces(META, bytes(largest + 1))).toThrow(RangeError);
  });

  it("refuses to build what every receiver would drop", () => {
    expect(() => encodeFramePieces(META, bytes(FRAMES_TUNING.maxFrameBytes + 1))).toThrow(
      RangeError,
    );
    expect(() => encodeFramePieces({ ...META, codec: 2 as 0 }, bytes(1))).toThrow(RangeError);
    expect(() => encodeFramePieces({ ...META, stream: 256 }, bytes(1))).toThrow(RangeError);
    expect(() => encodeFramePieces({ ...META, capture: Number.NaN }, bytes(1))).toThrow(RangeError);
    expect(() => encodeFramePieces({ ...META, seq: -1 }, bytes(1))).toThrow(RangeError);
  });

  it("rewrites only the stream index for another link, on a copy", () => {
    const [original] = encodeFramePieces(META, bytes(20));
    const moved = framePieceForStream(original as ArrayBuffer, 3);
    expect(header(moved)).toEqual({ ...header(original as ArrayBuffer), stream: 3 });
    expect(header(original as ArrayBuffer).stream).toBe(7);
    expect(framePiecePayload(moved)).toEqual(bytes(20));
    expect(() => framePieceForStream(original as ArrayBuffer, 300)).toThrow(RangeError);
  });
});

describe("frames wire drop rules", () => {
  it("drops anything that is not an ArrayBuffer", () => {
    expect(checkFramePiece("text")).toEqual({ drop: "type" });
    expect(checkFramePiece(new Uint8Array(40))).toEqual({ drop: "type" });
  });

  it("drops a message over 16 KB, and one shorter than a header", () => {
    expect(checkFramePiece(new ArrayBuffer(FRAMES_TUNING.pieceMaxBytes + 1))).toEqual({
      drop: "size",
    });
    expect(checkFramePiece(new ArrayBuffer(FRAMES_HEADER_BYTES - 1))).toEqual({ drop: "size" });
  });

  it("drops another version", () => {
    expect(checkFramePiece(piece((v) => v.setUint8(0, 2)))).toEqual({ drop: "version" });
    expect(checkFramePiece(piece((v) => v.setUint8(0, 0)))).toEqual({ drop: "version" });
  });

  it("drops a codec outside the allow-list, including reserved AV1 (2)", () => {
    expect(checkFramePiece(piece((v) => v.setUint8(3, 0)))).toHaveProperty("header");
    expect(checkFramePiece(piece((v) => v.setUint8(3, 1)))).toHaveProperty("header");
    expect(checkFramePiece(piece((v) => v.setUint8(3, 2)))).toEqual({ drop: "codec" });
    expect(checkFramePiece(piece((v) => v.setUint8(3, 255)))).toEqual({ drop: "codec" });
  });

  it("drops a temporal layer or rung that does not exist", () => {
    expect(checkFramePiece(piece((v) => v.setUint8(2, 3)))).toEqual({ drop: "layer" });
    expect(checkFramePiece(piece((v) => v.setUint8(5, 3)))).toEqual({ drop: "rung" });
  });

  it("drops a piece count of 0 or above 64", () => {
    expect(checkFramePiece(piece((v) => v.setUint16(26, 0)))).toEqual({ drop: "count" });
    expect(checkFramePiece(piece((v) => v.setUint16(26, 65)))).toEqual({ drop: "count" });
  });

  it("drops a piece index out of range", () => {
    expect(checkFramePiece(piece((v) => v.setUint16(24, 1)))).toEqual({ drop: "index" });
    expect(
      checkFramePiece(
        piece((v) => {
          v.setUint16(26, 2);
          v.setUint16(24, 2);
        }),
      ),
    ).toEqual({ drop: "index" });
  });

  it("drops a declared frame length above 1 MB, including 4 GB", () => {
    expect(checkFramePiece(piece((v) => v.setUint32(28, 0xffffffff)))).toEqual({ drop: "length" });
    const overMb = piece((v) => {
      v.setUint16(26, 64);
      v.setUint32(28, FRAMES_TUNING.maxFrameBytes + 1);
    });
    expect(checkFramePiece(overMb)).toEqual({ drop: "length" });
  });

  it("drops a length above what the piece count can carry", () => {
    expect(checkFramePiece(piece((v) => v.setUint32(28, FRAMES_PIECE_PAYLOAD + 1)))).toEqual({
      drop: "length",
    });
    expect(
      checkFramePiece(
        piece((v) => {
          v.setUint16(26, 2);
          v.setUint32(28, FRAMES_PIECE_PAYLOAD * 2 + 1);
        }),
      ),
    ).toEqual({ drop: "length" });
  });

  it("drops a piece count larger than the length needs", () => {
    expect(
      checkFramePiece(
        piece((v) => {
          v.setUint16(26, 3);
          v.setUint32(28, 10);
        }),
      ),
    ).toEqual({ drop: "length" });
  });

  it("drops a payload whose size does not match the header", () => {
    expect(checkFramePiece(piece((v) => v.setUint32(28, 9)))).toEqual({ drop: "size" });
    const pieces = encodeFramePieces(META, bytes(FRAMES_PIECE_PAYLOAD + 10));
    const short = (pieces[0] as ArrayBuffer).slice(0, FRAMES_HEADER_BYTES + 100);
    expect(checkFramePiece(short)).toEqual({ drop: "size" });
  });

  it("drops a capture time that is not a finite number", () => {
    expect(checkFramePiece(piece((v) => v.setFloat64(16, Number.NaN)))).toEqual({
      drop: "capture",
    });
    expect(checkFramePiece(piece((v) => v.setFloat64(16, Number.POSITIVE_INFINITY)))).toEqual({
      drop: "capture",
    });
  });
});

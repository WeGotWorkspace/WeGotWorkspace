import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";

/**
 * Wire format for encoded video frames on data channels (#2631, spec
 * `.agents/specs/2630-meet-video-frames/spec.md`, "Wire format").
 *
 * One encoded frame travels as 1 to 64 pieces of at most 16 KB, each with a
 * 32-byte big-endian header:
 *
 * | Offset | Type | Field |
 * |---|---|---|
 * | 0 | u8 | version, 1 |
 * | 1 | u8 | flags: bit 0 keyframe, bit 1 config change |
 * | 2 | u8 | temporal layer (0 = base) |
 * | 3 | u8 | codec id, index into the allow-list |
 * | 4 | u8 | stream index on this link |
 * | 5 | u8 | rung: 0 main, 1 small, 2 share |
 * | 6 | u16 | reserved, 0 |
 * | 8 | u32 | seq |
 * | 12 | u32 | ref; `0xffffffff` for a keyframe |
 * | 16 | f64 | capture time, sender's wall clock, ms |
 * | 24 | u16 | piece index |
 * | 26 | u16 | piece count |
 * | 28 | u32 | frame byte length |
 *
 * Every byte comes from a peer. `checkFramePiece` reads only the header and
 * the message size; nothing is allocated from a declared length before every
 * check passed.
 */

export const FRAMES_WIRE_VERSION = 1;
export const FRAMES_HEADER_BYTES = 32;
/** Frame bytes one piece carries. */
export const FRAMES_PIECE_PAYLOAD = FRAMES_TUNING.pieceMaxBytes - FRAMES_HEADER_BYTES;
/**
 * The largest frame a sender may send: 64 full pieces (1,046,528 bytes) is a
 * little under the 1 MB a receiver accepts, so both limits hold.
 */
export const FRAMES_MAX_SENDABLE_BYTES = Math.min(
  FRAMES_TUNING.maxFrameBytes,
  FRAMES_TUNING.maxPieces * FRAMES_PIECE_PAYLOAD,
);
/** `ref` of a keyframe: it needs nothing decoded first. */
export const FRAMES_NO_REF = 0xffffffff;

/**
 * This build's allow-list: the only codec strings ever passed to
 * `configure()`. The index is the wire codec id. Id 2 is reserved for AV1 and
 * is not in this list, so a piece that carries it is dropped.
 */
export const FRAMES_CODECS = ["vp8", "vp09.00.10.08"] as const;
export type FramesCodecId = 0 | 1;

/** Highest temporal layer (`L1T3`) and highest rung (share). */
const MAX_LAYER = 2;
const MAX_RUNG = 2;
const MAX_STREAM = 0xff;
const MAX_U32 = 0xffffffff;

const FLAG_KEY = 1;
const FLAG_CONFIG = 2;

export type FramesLayer = 0 | 1 | 2;
/** 0 main, 1 small, 2 share. */
export type FramesRung = 0 | 1 | 2;

/** What every piece of one frame carries, besides its own index. */
export type FramesFrameMeta = {
  key: boolean;
  /** Codec or coded size differs from the previous keyframe. */
  configChange: boolean;
  layer: FramesLayer;
  codec: FramesCodecId;
  /** Stream index on this link, announced on `vctl`. */
  stream: number;
  rung: FramesRung;
  seq: number;
  ref: number;
  /** Sender's wall clock, ms. Relays never touch it. */
  capture: number;
};

export type FramesPieceHeader = FramesFrameMeta & {
  index: number;
  count: number;
  /** Byte length of the whole frame. */
  length: number;
};

export type FramesDropReason =
  | "type"
  | "size"
  | "version"
  | "codec"
  | "layer"
  | "rung"
  | "count"
  | "index"
  | "length"
  | "capture";

export type FramesPieceCheck = { header: FramesPieceHeader } | { drop: FramesDropReason };

export function isFramesCodecId(value: unknown): value is FramesCodecId {
  return (
    Number.isInteger(value) && (value as number) >= 0 && (value as number) < FRAMES_CODECS.length
  );
}

function isU32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_U32;
}

/** Frame bytes piece `index` of a frame of `length` bytes in `count` pieces carries. */
function payloadBytes(index: number, count: number, length: number): number {
  return index < count - 1 ? FRAMES_PIECE_PAYLOAD : length - (count - 1) * FRAMES_PIECE_PAYLOAD;
}

/** Pieces a frame of `length` bytes needs. An empty frame still takes one piece. */
export function framePieceCount(length: number): number {
  return Math.max(1, Math.ceil(length / FRAMES_PIECE_PAYLOAD));
}

/**
 * Check one received message and read its header. Runs before anything is
 * allocated: a dropped piece costs one `DataView` over bytes that already
 * exist. The payload must have exactly the size the header implies, so a
 * frame buffer of `length` bytes is always filled by the pieces that passed.
 */
export function checkFramePiece(data: unknown): FramesPieceCheck {
  if (!(data instanceof ArrayBuffer)) return { drop: "type" };
  const size = data.byteLength;
  if (size > FRAMES_TUNING.pieceMaxBytes || size < FRAMES_HEADER_BYTES) return { drop: "size" };
  const view = new DataView(data);
  if (view.getUint8(0) !== FRAMES_WIRE_VERSION) return { drop: "version" };
  const flags = view.getUint8(1);
  const layer = view.getUint8(2);
  const codec = view.getUint8(3);
  const rung = view.getUint8(5);
  if (!isFramesCodecId(codec)) return { drop: "codec" };
  if (layer > MAX_LAYER) return { drop: "layer" };
  if (rung > MAX_RUNG) return { drop: "rung" };
  const count = view.getUint16(26);
  if (count === 0 || count > FRAMES_TUNING.maxPieces) return { drop: "count" };
  const index = view.getUint16(24);
  if (index >= count) return { drop: "index" };
  const length = view.getUint32(28);
  if (length > FRAMES_TUNING.maxFrameBytes) return { drop: "length" };
  if (length > count * FRAMES_PIECE_PAYLOAD) return { drop: "length" };
  // More pieces than the length needs would leave an empty last piece.
  if (count !== framePieceCount(length)) return { drop: "length" };
  if (size - FRAMES_HEADER_BYTES !== payloadBytes(index, count, length)) return { drop: "size" };
  const capture = view.getFloat64(16);
  if (!Number.isFinite(capture)) return { drop: "capture" };
  return {
    header: {
      key: (flags & FLAG_KEY) !== 0,
      configChange: (flags & FLAG_CONFIG) !== 0,
      layer: layer as FramesLayer,
      codec,
      stream: view.getUint8(4),
      rung: rung as FramesRung,
      seq: view.getUint32(8),
      ref: view.getUint32(12),
      capture,
      index,
      count,
      length,
    },
  };
}

/** Bytes of a piece after its header; a view, not a copy. */
export function framePiecePayload(piece: ArrayBuffer): Uint8Array {
  return new Uint8Array(piece, FRAMES_HEADER_BYTES);
}

function assertMeta(meta: FramesFrameMeta, length: number): void {
  if (length > FRAMES_MAX_SENDABLE_BYTES) throw new RangeError("frame too large");
  if (!isFramesCodecId(meta.codec)) throw new RangeError("codec not in the allow-list");
  if (!Number.isInteger(meta.stream) || meta.stream < 0 || meta.stream > MAX_STREAM) {
    throw new RangeError("stream index out of range");
  }
  if (meta.layer > MAX_LAYER || meta.rung > MAX_RUNG) throw new RangeError("layer or rung");
  if (!isU32(meta.seq) || !isU32(meta.ref)) throw new RangeError("seq or ref");
  if (!Number.isFinite(meta.capture)) throw new RangeError("capture time");
}

/**
 * Split one encoded frame into wire pieces. A local bug (a frame over 64
 * pieces, a codec outside the allow-list) throws instead of sending what every
 * receiver would drop.
 */
export function encodeFramePieces(meta: FramesFrameMeta, data: Uint8Array): ArrayBuffer[] {
  const length = data.byteLength;
  assertMeta(meta, length);
  const count = framePieceCount(length);
  const pieces: ArrayBuffer[] = [];
  for (let index = 0; index < count; index++) {
    const start = index * FRAMES_PIECE_PAYLOAD;
    const part = data.subarray(start, start + payloadBytes(index, count, length));
    const piece = new ArrayBuffer(FRAMES_HEADER_BYTES + part.byteLength);
    const view = new DataView(piece);
    view.setUint8(0, FRAMES_WIRE_VERSION);
    view.setUint8(1, (meta.key ? FLAG_KEY : 0) | (meta.configChange ? FLAG_CONFIG : 0));
    view.setUint8(2, meta.layer);
    view.setUint8(3, meta.codec);
    view.setUint8(4, meta.stream);
    view.setUint8(5, meta.rung);
    view.setUint16(6, 0);
    view.setUint32(8, meta.seq);
    view.setUint32(12, meta.ref);
    view.setFloat64(16, meta.capture);
    view.setUint16(24, index);
    view.setUint16(26, count);
    view.setUint32(28, length);
    new Uint8Array(piece, FRAMES_HEADER_BYTES).set(part);
    pieces.push(piece);
  }
  return pieces;
}

/**
 * A copy of `piece` with another stream index (byte 4). Each link numbers its
 * own streams, so the same piece goes out once per link with that link's
 * index; every other byte stays as it arrived.
 */
export function framePieceForStream(piece: ArrayBuffer, stream: number): ArrayBuffer {
  if (!Number.isInteger(stream) || stream < 0 || stream > MAX_STREAM) {
    throw new RangeError("stream index out of range");
  }
  const copy = piece.slice(0);
  new DataView(copy).setUint8(4, stream);
  return copy;
}

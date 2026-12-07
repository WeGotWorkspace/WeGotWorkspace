// Wire format for encoded video frames on data channels (spike #2567).
//
// One encoded frame travels as 1..n messages ("pieces"). Every piece has a 28-byte header:
//   0  u8   version (1)
//   1  u8   flags: bit0 keyframe
//   2  u8   temporal layer (0 = base)
//   3  u8   codec id (index in CODECS)
//   4  u32  seq: frame number from the encoder, +1 per frame
//   8  u32  ref: seq of the frame this one needs decoded first (0xffffffff for a keyframe)
//   12 f64  capture time, sender's wall clock in ms
//   20 u16  piece index
//   22 u16  piece count
//   24 u32  frame byte length
// Keyframes go on the reliable channel, deltas on the no-retransmit channel.
// Safari accepts a message above its 256 KB limit and drops it silently, so
// pieces stay at PIECE bytes.

export const HEADER = 28;
export const PIECE = 16 * 1024 - HEADER;
export const NO_REF = 0xffffffff;
export const CODECS = ["vp8", "vp09.00.10.08", "avc1.42001f", "av01.0.04M.08"];

/** Split one frame into wire pieces. The frame bytes are never copied for a relay: it sends the same pieces. */
export function toPieces(frame) {
  const { data } = frame;
  const count = Math.max(1, Math.ceil(data.byteLength / PIECE));
  const pieces = [];
  for (let i = 0; i < count; i++) {
    const part = data.subarray(i * PIECE, Math.min(data.byteLength, (i + 1) * PIECE));
    const buf = new ArrayBuffer(HEADER + part.byteLength);
    const v = new DataView(buf);
    v.setUint8(0, 1);
    v.setUint8(1, frame.key ? 1 : 0);
    v.setUint8(2, frame.tl);
    v.setUint8(3, frame.codec);
    v.setUint32(4, frame.seq);
    v.setUint32(8, frame.ref);
    v.setFloat64(12, frame.capture);
    v.setUint16(20, i);
    v.setUint16(22, count);
    v.setUint32(24, data.byteLength);
    new Uint8Array(buf, HEADER).set(part);
    pieces.push(buf);
  }
  return pieces;
}

/** Collects pieces into frames. A frame missing a piece for `maxAgeMs` is dropped. */
export class Reassembler {
  constructor(maxAgeMs = 1000) {
    this.maxAgeMs = maxAgeMs;
    this.open = new Map();
    this.dropped = 0;
  }

  /** Returns a complete frame or null. */
  push(buf, now = performance.now()) {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < HEADER) return null;
    const v = new DataView(buf);
    if (v.getUint8(0) !== 1) return null;
    const seq = v.getUint32(4);
    const index = v.getUint16(20);
    const count = v.getUint16(22);
    const total = v.getUint32(24);
    const head = {
      key: (v.getUint8(1) & 1) === 1,
      tl: v.getUint8(2),
      codec: v.getUint8(3),
      seq,
      ref: v.getUint32(8),
      capture: v.getFloat64(12),
    };
    if (count === 1) {
      return { ...head, data: new Uint8Array(buf, HEADER), pieces: [buf] };
    }
    let f = this.open.get(seq);
    if (!f) {
      f = { head, count, total, got: 0, pieces: new Array(count), at: now };
      this.open.set(seq, f);
      this.expire(now);
    }
    if (f.pieces[index]) return null;
    f.pieces[index] = buf;
    f.got++;
    if (f.got < f.count) return null;
    this.open.delete(seq);
    const data = new Uint8Array(f.total);
    let at = 0;
    for (const p of f.pieces) {
      data.set(new Uint8Array(p, HEADER), at);
      at += p.byteLength - HEADER;
    }
    return { ...f.head, data, pieces: f.pieces };
  }

  expire(now) {
    for (const [seq, f] of this.open) {
      if (now - f.at > this.maxAgeMs) {
        this.open.delete(seq);
        this.dropped++;
      }
    }
  }
}

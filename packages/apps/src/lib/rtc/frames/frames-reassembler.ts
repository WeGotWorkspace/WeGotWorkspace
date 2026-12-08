import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  checkFramePiece,
  framePiecePayload,
  FRAMES_PIECE_PAYLOAD,
  type FramesDropReason,
  type FramesFrameMeta,
  type FramesPieceHeader,
} from "@/lib/rtc/frames/frames-wire";

/**
 * Collects the pieces of one link back into frames (#2631, spec "Receiver
 * limits"). Pieces of one frame may arrive out of order on `vdelta`.
 *
 * A piece passes every header check, names an announced stream and agrees
 * with earlier pieces of its frame before anything is allocated for it. At
 * most 8 incomplete frames per stream are kept, each for at most 1 s, and a
 * frame buffer is never larger than 1 MB. All streams of a link together hold
 * at most 4 MB of incomplete frames. The owner calls `expire` from a timer, so
 * a stream that went quiet frees its buffers too.
 */

export type FramesAssembled = FramesFrameMeta & {
  length: number;
  /** The whole frame. For a one-piece frame, a view into that piece. */
  data: Uint8Array;
  /** The pieces as they arrived, in index order, for a relay to pass on. */
  pieces: ArrayBuffer[];
};

export type FramesReassemblyDrop =
  FramesDropReason | "stream" | "mismatch" | "duplicate" | "expired" | "evicted";

type Pending = {
  head: FramesPieceHeader;
  pieces: (ArrayBuffer | undefined)[];
  got: number;
  data: Uint8Array;
  firstAt: number;
};

export type FramesReassemblerOptions = {
  /** Where frame buffers come from; a test hook to prove what is allocated. */
  allocate?: (length: number) => Uint8Array;
};

/** Header fields every piece of one frame must repeat. */
function sameFrame(a: FramesPieceHeader, b: FramesPieceHeader): boolean {
  return (
    a.key === b.key &&
    a.configChange === b.configChange &&
    a.layer === b.layer &&
    a.codec === b.codec &&
    a.rung === b.rung &&
    a.ref === b.ref &&
    a.capture === b.capture &&
    a.count === b.count &&
    a.length === b.length
  );
}

function assembled(head: FramesPieceHeader, data: Uint8Array, pieces: ArrayBuffer[]) {
  const { index: _index, count: _count, ...meta } = head;
  return { ...meta, data, pieces } satisfies FramesAssembled;
}

export class FramesReassembler {
  private readonly announced = new Set<number>();
  private readonly pending = new Map<number, Map<number, Pending>>();
  private readonly allocate: (length: number) => Uint8Array;
  /** Bytes allocated for incomplete frames, all streams together. */
  private heldBytes = 0;
  readonly drops: Partial<Record<FramesReassemblyDrop, number>> = {};

  constructor(options: FramesReassemblerOptions = {}) {
    this.allocate = options.allocate ?? ((length) => new Uint8Array(length));
  }

  /** A stream index was announced on this link (`vctl` `stream`). A re-announce starts it over. */
  announce(stream: number): void {
    this.announced.add(stream);
    this.dropStream(stream);
  }

  forget(stream: number): void {
    this.announced.delete(stream);
    this.dropStream(stream);
  }

  /** Bytes held in incomplete frames on this link. */
  get pendingBytes(): number {
    return this.heldBytes;
  }

  /** Incomplete frames held for `stream`, or for every stream. */
  pendingCount(stream?: number): number {
    if (stream !== undefined) return this.pending.get(stream)?.size ?? 0;
    let total = 0;
    for (const frames of this.pending.values()) total += frames.size;
    return total;
  }

  /** One received message. Returns a frame once its last piece arrived. */
  push(message: unknown, now: number): FramesAssembled | null {
    this.expire(now);
    const check = checkFramePiece(message);
    if ("drop" in check) return this.drop(check.drop);
    const head = check.header;
    const piece = message as ArrayBuffer;
    if (!this.announced.has(head.stream)) return this.drop("stream");
    if (head.count === 1) return assembled(head, framePiecePayload(piece), [piece]);

    let frames = this.pending.get(head.stream);
    const known = frames?.get(head.seq);
    if (known) return this.add(known, head, piece, frames as Map<number, Pending>);

    if (!frames) {
      frames = new Map();
      this.pending.set(head.stream, frames);
    }
    this.makeRoom(frames);
    this.makeLinkRoom(head.length);
    const entry: Pending = {
      head,
      pieces: new Array<ArrayBuffer | undefined>(head.count),
      got: 0,
      data: this.allocate(head.length),
      firstAt: now,
    };
    frames.set(head.seq, entry);
    this.heldBytes += head.length;
    return this.add(entry, head, piece, frames);
  }

  private add(
    entry: Pending,
    head: FramesPieceHeader,
    piece: ArrayBuffer,
    frames: Map<number, Pending>,
  ): FramesAssembled | null {
    if (!sameFrame(entry.head, head)) return this.drop("mismatch");
    if (entry.pieces[head.index]) return this.drop("duplicate");
    entry.pieces[head.index] = piece;
    entry.got += 1;
    entry.data.set(framePiecePayload(piece), head.index * FRAMES_PIECE_PAYLOAD);
    if (entry.got < head.count) return null;
    this.release(frames, head.seq);
    return assembled(entry.head, entry.data, entry.pieces as ArrayBuffer[]);
  }

  /** Keep at most `maxIncompletePerStream` - 1 before adding one; the oldest goes. */
  private makeRoom(frames: Map<number, Pending>): void {
    while (frames.size >= FRAMES_TUNING.maxIncompletePerStream) {
      let oldestSeq: number | undefined;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [seq, entry] of frames) {
        if (entry.firstAt < oldestAt) {
          oldestAt = entry.firstAt;
          oldestSeq = seq;
        }
      }
      if (oldestSeq === undefined) return;
      this.release(frames, oldestSeq);
      this.drop("evicted");
    }
  }

  /** Evict the oldest incomplete frames of any stream until `length` more bytes fit. */
  private makeLinkRoom(length: number): void {
    while (this.heldBytes + length > FRAMES_TUNING.maxIncompleteBytesPerLink) {
      let oldest: { frames: Map<number, Pending>; seq: number } | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const frames of this.pending.values()) {
        for (const [seq, entry] of frames) {
          if (entry.firstAt < oldestAt) {
            oldestAt = entry.firstAt;
            oldest = { frames, seq };
          }
        }
      }
      if (!oldest) return;
      this.release(oldest.frames, oldest.seq);
      this.drop("evicted");
    }
  }

  private release(frames: Map<number, Pending>, seq: number): void {
    const entry = frames.get(seq);
    if (!entry) return;
    frames.delete(seq);
    this.heldBytes -= entry.head.length;
  }

  private dropStream(stream: number): void {
    const frames = this.pending.get(stream);
    if (!frames) return;
    for (const entry of frames.values()) this.heldBytes -= entry.head.length;
    this.pending.delete(stream);
  }

  /** Drop incomplete frames older than 1 s. `push` calls it too. */
  expire(now: number): void {
    for (const [stream, frames] of this.pending) {
      for (const [seq, entry] of frames) {
        if (now - entry.firstAt < FRAMES_TUNING.incompleteTtlMs) continue;
        this.release(frames, seq);
        this.drop("expired");
      }
      if (frames.size === 0) this.pending.delete(stream);
    }
  }

  private drop(reason: FramesReassemblyDrop): null {
    this.drops[reason] = (this.drops[reason] ?? 0) + 1;
    return null;
  }
}

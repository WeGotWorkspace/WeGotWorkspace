import {
  framesControlText,
  parseFramesControl,
  type FramesControl,
  type FramesRungWant,
  type FramesStreamKind,
} from "@/lib/rtc/frames/frames-control";
import {
  FramesLinkOut,
  type FramesKeyAskReason,
  type FramesOutFrame,
  type FramesOutView,
  type FramesSendChannel,
} from "@/lib/rtc/frames/frames-link-out";
import { FramesReassembler, type FramesAssembled } from "@/lib/rtc/frames/frames-reassembler";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * The three open frame channels of one link, both ways (#2634). It is the
 * one place that reads `vdelta`, `vkey` and `vctl` of a link:
 *
 * - **In:** stream announces map a u8 index to a sender; pieces are
 *   reassembled into whole frames (every header check and memory bound of
 *   `FramesReassembler`); `{t: "key", idx}` asks for a keyframe of a stream
 *   this side sends. A link takes at most `maxStreamsPerLink` announced
 *   streams; more are dropped.
 * - **Out:** each stream this side sends on the link gets its own index,
 *   announced on `vctl` before any piece, and its own `FramesLinkOut`. A relay
 *   that is also a speaker sends its own camera and the forwarded stream on
 *   different indexes.
 *
 * It knows nothing about who may send what: the owner decides whether to
 * trust an announced stream (spec "Trust").
 *
 * Where the codec worker took `vkey` and `vdelta` (#2807), the link keeps
 * `vctl` and passes what concerns the pieces to `remote`: announced indexes,
 * and a stand-in sender per outgoing stream. No piece reaches this class then.
 */

/** The part of an `RTCDataChannel` a link reads and writes. */
export type FramesLinkChannel = FramesSendChannel & {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

export type FramesControlChannel = {
  readonly readyState: RTCDataChannelState;
  send(text: string): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

export type FramesLinkChannels = {
  key: FramesLinkChannel;
  delta: FramesLinkChannel;
  control: FramesControlChannel;
};

/** A stream as it is announced: who it shows, and how it is coded. */
export type FramesStreamAnnounce = {
  sender: string;
  kind: FramesStreamKind;
  rung: FramesRung;
  codec: FramesCodecId;
  w: number;
  h: number;
};

export type FramesInStream = FramesStreamAnnounce & { idx: number };

/** The codec worker reads and writes this link's `vkey` and `vdelta` (#2807). */
export type FramesLinkRemote = {
  /** Index `idx` names a stream now, or another one: its reassembly starts over. */
  announce(idx: number): void;
  /** The worker's sender for this side's stream `idx` on the link. */
  openOut(idx: number): FramesOutView;
  /** The link closed: the worker forgets its indexes. */
  close(): void;
};

type FramesLinkData =
  | { channels: FramesLinkChannels; remote?: undefined }
  | { channels: Pick<FramesLinkChannels, "control">; remote: FramesLinkRemote };

export type FramesLinkOptions = FramesLinkData & {
  now: () => number;
  /** A stream was announced, or re-announced (a codec or size change, or another sender). */
  onStream: (stream: FramesInStream) => void;
  /** One whole frame of an announced stream. */
  onFrame: (idx: number, frame: FramesAssembled) => void;
  /** The other side asks for a keyframe of a stream this side sends. */
  onKeyAsk?: (key: string) => void;
  /** The other side wants these camera rungs of `sender` on this link (#2638). */
  onRung?: (sender: string, want: FramesRungWant) => void;
  /** Lip sync clock messages (#2636): a ping to answer, or a pong to a ping of ours. */
  onClock?: (message: FramesClockMessage) => void;
};

export type FramesClockMessage = Extract<FramesControl, { t: "ping" } | { t: "pong" }>;

export type FramesOutHooks = {
  askKey: (reason: FramesKeyAskReason) => void;
  latestKey?: () => FramesOutFrame | null;
};

type OutStream = { idx: number; announce: FramesStreamAnnounce; link: FramesOutView };

const MAX_INDEX = 0xff;

function sameAnnounce(a: FramesStreamAnnounce, b: FramesStreamAnnounce): boolean {
  return (
    a.sender === b.sender &&
    a.kind === b.kind &&
    a.rung === b.rung &&
    a.codec === b.codec &&
    a.w === b.w &&
    a.h === b.h
  );
}

export class FramesLink {
  readonly reassembler = new FramesReassembler();
  private readonly options: FramesLinkOptions;
  private readonly inbound = new Map<number, FramesInStream>();
  private readonly outbound = new Map<string, OutStream>();
  private closed = false;
  /** Announces dropped because the link already had `maxStreamsPerLink` streams. */
  droppedAnnounces = 0;

  private readonly onPiece = (event: MessageEvent): void => this.piece(event.data);
  private readonly onControl = (event: MessageEvent): void => this.control(event.data);

  constructor(options: FramesLinkOptions) {
    this.options = options;
    if (!options.remote) {
      options.channels.key.addEventListener("message", this.onPiece);
      options.channels.delta.addEventListener("message", this.onPiece);
    }
    options.channels.control.addEventListener("message", this.onControl);
    this.sendControl({ t: "hello" });
  }

  inStream(idx: number): FramesInStream | null {
    return this.inbound.get(idx) ?? null;
  }

  /**
   * Streams the other side announced on this link, oldest announce first. A
   * stream the other side stopped is not taken back on the wire, so an index
   * may still name a stream that no longer runs; the latest announce of a
   * sender's rung is the one that does (#2728).
   */
  inStreams(): FramesInStream[] {
    return [...this.inbound.values()];
  }

  /** Ask the other side for a keyframe of its stream `idx`. */
  askKey(idx: number): void {
    if (this.inbound.has(idx)) this.sendControl({ t: "key", idx });
  }

  /** Tell the other side which camera rungs of `sender` this side wants (#2638). */
  sendRung(sender: string, want: FramesRungWant): void {
    this.sendControl({ t: "rung", sender, want });
  }

  sendControlText(text: string): void {
    if (this.closed || this.options.channels.control.readyState !== "open") return;
    try {
      this.options.channels.control.send(text);
    } catch {
      // A channel that closed under us; the link goes with its connection.
    }
  }

  sendControl(message: FramesControl): void {
    this.sendControlText(framesControlText(message));
  }

  /**
   * Start sending stream `key` on this link: a fresh index, the announce on
   * `vctl`, and a `FramesLinkOut` that waits for a keyframe. Null when the
   * link has no free index or is closed.
   */
  openOut(
    key: string,
    announce: FramesStreamAnnounce,
    hooks: FramesOutHooks,
  ): FramesOutView | null {
    if (this.closed) return null;
    const known = this.outbound.get(key);
    if (known) {
      this.reannounce(key, announce);
      return known.link;
    }
    const idx = this.freeIndex();
    if (idx === null) return null;
    const options = this.options;
    const link = options.remote
      ? options.remote.openOut(idx)
      : new FramesLinkOut({
          keyChannel: options.channels.key,
          deltaChannel: options.channels.delta,
          stream: idx,
          askKey: hooks.askKey,
          latestKey: hooks.latestKey,
        });
    this.outbound.set(key, { idx, announce: { ...announce }, link });
    this.sendControl({ t: "stream", idx, ...announce });
    return link;
  }

  /** The coded size, codec or rung of an outgoing stream changed: announce it again. */
  reannounce(key: string, announce: FramesStreamAnnounce): void {
    const out = this.outbound.get(key);
    if (!out || sameAnnounce(out.announce, announce)) return;
    out.announce = { ...announce };
    this.sendControl({ t: "stream", idx: out.idx, ...announce });
  }

  out(key: string): FramesOutView | null {
    return this.outbound.get(key)?.link ?? null;
  }

  outIndex(key: string): number | null {
    return this.outbound.get(key)?.idx ?? null;
  }

  /** Stop sending stream `key` here. Its index is free for a later stream. */
  closeOut(key: string): void {
    this.outbound.delete(key);
  }

  /** Drop incomplete frames that waited too long; the owner calls this from a timer. */
  tick(): void {
    this.reassembler.expire(this.options.now());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const options = this.options;
    if (options.remote) {
      options.remote.close();
    } else {
      options.channels.key.removeEventListener("message", this.onPiece);
      options.channels.delta.removeEventListener("message", this.onPiece);
    }
    options.channels.control.removeEventListener("message", this.onControl);
    for (const idx of this.inbound.keys()) this.reassembler.forget(idx);
    this.inbound.clear();
    this.outbound.clear();
  }

  private freeIndex(): number | null {
    const used = new Set([...this.outbound.values()].map((out) => out.idx));
    for (let idx = 0; idx <= MAX_INDEX; idx += 1) if (!used.has(idx)) return idx;
    return null;
  }

  private piece(data: unknown): void {
    if (this.closed) return;
    const frame = this.reassembler.push(data, this.options.now());
    if (frame) this.options.onFrame(frame.stream, frame);
  }

  private control(raw: unknown): void {
    if (this.closed) return;
    const message = parseFramesControl(raw);
    if (!message) return;
    switch (message.t) {
      case "stream":
        this.announced(message);
        return;
      case "key":
        for (const [key, out] of this.outbound) {
          if (out.idx !== message.idx) continue;
          out.link.keyWanted(this.options.now());
          this.options.onKeyAsk?.(key);
        }
        return;
      case "rung":
        this.options.onRung?.(message.sender, message.want);
        return;
      case "hello":
        // The far side reads from now on: what it missed goes out again.
        for (const out of this.outbound.values()) {
          this.sendControl({ t: "stream", idx: out.idx, ...out.announce });
        }
        return;
      case "ping":
      case "pong":
        this.options.onClock?.(message);
        return;
    }
  }

  private announced(message: Extract<FramesControl, { t: "stream" }>): void {
    const { t: _t, ...stream } = message;
    const known = this.inbound.get(stream.idx);
    if (!known && this.inbound.size >= FRAMES_TUNING.maxStreamsPerLink) {
      this.droppedAnnounces += 1;
      return;
    }
    // Another sender on a known index starts that index over; a codec or size
    // change of the same sender keeps the frames already on their way.
    if (!known || known.sender !== stream.sender || known.kind !== stream.kind) {
      if (this.options.remote) this.options.remote.announce(stream.idx);
      else this.reassembler.announce(stream.idx);
    }
    // Latest announce last: `inStreams()` keeps announce order (#2728).
    this.inbound.delete(stream.idx);
    this.inbound.set(stream.idx, stream);
    this.options.onStream(stream);
  }
}

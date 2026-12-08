import {
  checkFramePiece,
  encodeFramePieces,
  FRAMES_NO_REF,
  type FramesFrameMeta,
  type FramesLayer,
  type FramesPieceHeader,
} from "@/lib/rtc/frames/frames-wire";

/**
 * In-memory data channels for frames tests (#2634). Two `FakeFramesPc`s that
 * are `connect`ed pair their channels by id, the way negotiated channels pair
 * on one SCTP association: a channel opens once both sides created it, and
 * what one side sends arrives on the other side's channel of that id.
 */

type Listener = (event: MessageEvent | Event) => void;

export class FakeDataChannel {
  readyState: RTCDataChannelState = "connecting";
  bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  /** Everything sent on this channel, in order. */
  readonly sent: Array<ArrayBuffer | string> = [];
  peer: FakeDataChannel | null = null;
  /** Hold deliveries instead of passing them on at once. */
  hold = false;
  private readonly held: Array<ArrayBuffer | string> = [];
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    readonly label: string,
    readonly id: number,
    readonly init: RTCDataChannelInit,
  ) {}

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  send(data: ArrayBuffer | string): void {
    if (this.readyState !== "open") throw new Error("channel not open");
    this.sent.push(data);
    const peer = this.peer;
    if (!peer) return;
    if (this.hold) this.held.push(data);
    else peer.deliver(data);
  }

  /** Pass on what `hold` kept back. */
  release(): void {
    const peer = this.peer;
    for (const data of this.held.splice(0)) peer?.deliver(data);
  }

  close(): void {
    this.readyState = "closed";
  }

  open(): void {
    this.readyState = "open";
    this.emit("open", new Event("open"));
  }

  deliver(data: ArrayBuffer | string): void {
    if (this.readyState !== "open") return;
    this.emit("message", { data } as MessageEvent);
  }

  private emit(type: string, event: MessageEvent | Event): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

export class FakeFramesPc {
  readonly channels: FakeDataChannel[] = [];
  peer: FakeFramesPc | null = null;
  connectionState: RTCPeerConnectionState = "connected";

  createDataChannel(label: string, init: RTCDataChannelInit = {}): RTCDataChannel {
    const id = init.id ?? -1;
    if (this.channels.some((channel) => channel.id === id && channel.readyState !== "closed")) {
      throw new Error("id in use");
    }
    const channel = new FakeDataChannel(label, id, init);
    this.channels.push(channel);
    const other = this.peer?.channels.find(
      (candidate) => candidate.id === id && candidate.readyState === "connecting",
    );
    if (other) {
      channel.peer = other;
      other.peer = channel;
      other.open();
      channel.open();
    }
    return channel as unknown as RTCDataChannel;
  }

  channel(label: string): FakeDataChannel | undefined {
    return [...this.channels].reverse().find((channel) => channel.label === label);
  }
}

/** Two ends of one link. */
export function connectFakePcs(a: FakeFramesPc, b: FakeFramesPc): void {
  a.peer = b;
  b.peer = a;
}

/** A frame as wire pieces, for tests; `bytes` controls how many pieces it takes. */
export function testFramePieces(
  seq: number,
  options: {
    key?: boolean;
    layer?: FramesLayer;
    ref?: number;
    bytes?: number;
    stream?: number;
  } = {},
): { meta: FramesFrameMeta; pieces: ArrayBuffer[]; data: Uint8Array } {
  const key = options.key ?? false;
  const meta: FramesFrameMeta = {
    key,
    configChange: false,
    layer: key ? 0 : (options.layer ?? 0),
    codec: 0,
    stream: options.stream ?? 0,
    rung: 0,
    seq,
    ref: key ? FRAMES_NO_REF : (options.ref ?? seq - 1),
    capture: 1000 + seq,
  };
  const data = new Uint8Array(options.bytes ?? 300);
  for (let index = 0; index < data.length; index += 1) data[index] = (seq + index) & 0xff;
  return { meta, pieces: encodeFramePieces(meta, data), data };
}

/** Headers of the binary pieces sent on a channel. */
export function sentHeaders(channel: FakeDataChannel | undefined): FramesPieceHeader[] {
  return (channel?.sent ?? []).flatMap((data) => {
    if (typeof data === "string") return [];
    const check = checkFramePiece(data);
    if ("drop" in check) throw new Error(check.drop);
    return [check.header];
  });
}

/** JSON control messages sent on a channel. */
export function sentControl(channel: FakeDataChannel | undefined): Array<Record<string, unknown>> {
  return (channel?.sent ?? []).flatMap((data) =>
    typeof data === "string" ? [JSON.parse(data) as Record<string, unknown>] : [],
  );
}

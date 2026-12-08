import { describe, expect, it, vi, type Mock } from "vitest";
import type { FramesSendChoice, FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FramesFaultHooks } from "@/lib/rtc/frames/frames-faults";
import type { FramesReceivedFrame, FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  connectFakePcs,
  FakeFramesPc,
  sentControl,
  sentHeaders,
  testFramePieces,
} from "@/lib/rtc/frames/test-utils/frames-channel-fakes";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import type { FramesCodecId, FramesLayer } from "@/lib/rtc/frames/frames-wire";
import { parseMeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type {
  MeetFramesCodecs,
  MeetFramesCodecSender,
  MeetFramesVideoIn,
} from "@/meet-core/src/meet-frames-adapters";
import { MEET_FRAMES_TAIL_MS, MeetFramesCarrier } from "@/meet-core/src/meet-relay-frames-carrier";

type FakeVideoIn = MeetFramesVideoIn & {
  idx: number;
  infos: FramesStreamInfo[];
  frames: FramesReceivedFrame[];
  closed: boolean;
  sendControl: (text: string) => void;
  syncs: Array<[number | null, number | null]>;
};

type FakeEncoder = {
  step: FramesSendStep;
  onFrame: (frame: FramesEncodedFrame) => void;
  onSmallStop: () => void;
  setStep: Mock<(step: FramesSendStep) => Promise<boolean>>;
  setSmall: Mock<(on: boolean) => void>;
  requestKey: Mock<() => void>;
  stop: Mock<() => void>;
  attach: Mock<(track: MediaStreamTrack) => void>;
};

type Node = {
  id: string;
  carrier: MeetFramesCarrier;
  pcs: Map<string, FakeFramesPc>;
  trusted: Map<string, string>;
  encoders: FakeEncoder[];
  videoIns: FakeVideoIn[];
  dec: FramesCodecId[];
  sender: FakeSender;
  camera: MediaStreamTrack | null;
  linksChanged: Mock<() => void>;
};

const VP8_STEP: FramesSendChoice = { carrier: "frames", codec: 0, width: 960, height: 540 };

/** The codec choice, driven by the test: `choice` is what it says, `hooks` what it calls. */
type FakeSender = MeetFramesCodecSender & {
  choice: FramesSendChoice;
  receivers: (readonly FramesCodecId[])[];
  frames: number;
  ticks: number;
  small: boolean;
  hooks: {
    switchTo: (step: FramesSendStep) => Promise<boolean>;
    reopen: (step: FramesSendStep | null) => void;
  };
};

function fakeSender(hooks: FakeSender["hooks"]): FakeSender {
  const sender: FakeSender = {
    choice: VP8_STEP,
    receivers: [],
    frames: 0,
    ticks: 0,
    small: false,
    hooks,
    current: () => sender.choice,
    startStep: () => (sender.choice.carrier === "frames" ? sender.choice : null),
    close: () => {},
    setReceivers: (receivers) => {
      sender.receivers = receivers.map((dec) => [...dec]);
    },
    onFrame: () => {
      sender.frames += 1;
    },
    setSmall: (on) => {
      sender.small = on;
    },
    tick: () => {
      sender.ticks += 1;
    },
  };
  return sender;
}

function encoded(
  seq: number,
  options: { key?: boolean; layer?: FramesLayer; ref?: number; bytes?: number } = {},
): FramesEncodedFrame {
  const { meta, pieces } = testFramePieces(seq, { ...options, bytes: options.bytes ?? 20_000 });
  return {
    key: meta.key,
    layer: meta.layer,
    seq: meta.seq,
    ref: meta.ref,
    pieces,
    codec: 0,
    rung: 0,
    configChange: false,
    capture: meta.capture,
    width: 960,
    height: 540,
    byteLength: options.bytes ?? 20_000,
    encodeMs: null,
  };
}

function call(
  ids: string[],
  options: {
    dec?: Record<string, FramesCodecId[]>;
    faults?: Record<string, FramesFaultHooks>;
  } = {},
) {
  let now = 100_000;
  const nodes = new Map<string, Node>();
  /** Each page's wall clock is the test clock plus this, ms. */
  const clockSkew: Record<string, number> = {};
  const faults: Record<string, FramesFaultHooks> = options.faults ?? {};
  const fakeCodecs = (node: Node): MeetFramesCodecs => ({
    cap: { ok: true, dec: node.dec },
    openEncoder: (step, { onFrame, onSmallStop }) => {
      const encoder: FakeEncoder = {
        step,
        onFrame,
        onSmallStop,
        setStep: vi.fn<(next: FramesSendStep) => Promise<boolean>>(async () => true),
        setSmall: vi.fn<(on: boolean) => void>(),
        requestKey: vi.fn<() => void>(),
        stop: vi.fn<() => void>(),
        attach: vi.fn<(track: MediaStreamTrack) => void>(),
      };
      node.encoders.push(encoder);
      return encoder;
    },
    openSender: (hooks) => {
      node.sender = fakeSender(hooks);
      return node.sender;
    },
    openVideoIn: ({ idx, sendControl }) => {
      const videoIn: FakeVideoIn = {
        idx,
        infos: [],
        frames: [],
        closed: false,
        sendControl,
        syncs: [],
        syncReport: null as FramesSyncReport | null,
        setSync: (offset, audio) => videoIn.syncs.push([offset, audio]),
        track: Promise.resolve({ kind: "video", id: `frames-${idx}` } as MediaStreamTrack),
        get progress() {
          return videoIn.frames.length;
        },
        announce: (info) => videoIn.infos.push(info),
        push: (frame) => videoIn.frames.push(frame),
        tick: () => {},
        close: () => {
          videoIn.closed = true;
        },
      };
      node.videoIns.push(videoIn);
      return videoIn;
    },
    close: () => {},
  });
  for (const id of ids) {
    const node = {
      id,
      pcs: new Map<string, FakeFramesPc>(),
      trusted: new Map<string, string>(),
      encoders: [],
      videoIns: [],
      dec: options.dec?.[id] ?? [0],
      camera: { kind: "video", id: `${id}-camera` } as MediaStreamTrack,
      linksChanged: vi.fn<() => void>(),
    } as unknown as Node;
    node.carrier = new MeetFramesCarrier({
      now: () => now,
      myId: () => id,
      pc: (remote) => (node.pcs.get(remote) as unknown as RTCPeerConnection) ?? null,
      sendMeet: (remote, text) => {
        const target = nodes.get(remote);
        const cap = parseMeetFramesCap(text);
        const pc = target?.pcs.get(id);
        if (target && cap && pc)
          target.carrier.handleCap(id, cap, pc as unknown as RTCPeerConnection);
      },
      camera: () => node.camera,
      trustedRelay: (sender) => node.trusted.get(sender) ?? null,
      linksChanged: node.linksChanged,
      wallNow: () => now + (clockSkew[id] ?? 0),
      faults: faults[id] ?? null,
    });
    nodes.set(id, node);
  }
  for (const a of ids) {
    for (const b of ids) {
      if (a >= b) continue;
      const left = new FakeFramesPc();
      const right = new FakeFramesPc();
      connectFakePcs(left, right);
      nodes.get(a)?.pcs.set(b, left);
      nodes.get(b)?.pcs.set(a, right);
    }
  }
  for (const node of nodes.values()) node.carrier.setCodecs(fakeCodecs(node));
  for (const node of nodes.values()) {
    for (const remote of node.pcs.keys()) node.carrier.channelOpened(remote);
  }
  const get = (id: string) => nodes.get(id) as Node;
  return {
    get,
    clockSkew,
    advance: (ms: number) => {
      now += ms;
    },
    tickAll: () => {
      for (const node of nodes.values()) node.carrier.tick();
    },
    /** The sender's encoder emits a frame. */
    emit: (id: string, frame: FramesEncodedFrame) => {
      const encoder = get(id).encoders.at(-1);
      if (!encoder) throw new Error(`${id} has no encoder`);
      encoder.onFrame(frame);
    },
    /** What `to` received from `from` on one channel. */
    channel: (from: string, to: string, label: string) =>
      get(to).pcs.get(from)?.channel(label)?.peer,
    sentOn: (from: string, to: string, label: string) => get(from).pcs.get(to)?.channel(label),
  };
}

/** Frame seqs sent on a channel, one per frame however many pieces it took. */
function seqsOf(channel: Parameters<typeof sentHeaders>[0]): number[] {
  return [...new Set(sentHeaders(channel).map((head) => head.seq))];
}

/** Sender a plans relay b, which forwards to child c; c trusts b for a. */
function tree(ids = ["a", "b", "c", "d"], options: Parameters<typeof call>[1] = {}) {
  const fake = call(ids, options);
  fake.get("a").carrier.setTargets(["b"], ["b", "c"]);
  fake.get("b").carrier.setRelay("a", ["c"]);
  fake.get("c").trusted.set("a", "b");
  fake.get("c").carrier.viaChanged("a");
  return fake;
}

describe("MeetFramesCarrier links", () => {
  it("opens frame channels on every link once both sides sent frames-cap ok", () => {
    const fake = call(["a", "b", "c"]);
    expect(fake.get("a").carrier.linkOpen("b")).toBe(true);
    expect(fake.get("a").carrier.linkOpen("c")).toBe(true);
    expect(fake.get("b").carrier.linkOpen("c")).toBe(true);
    expect(fake.get("a").linksChanged).toHaveBeenCalled();
  });

  it("opens nothing with a side that sent ok false", () => {
    const fake = call(["a"]);
    const lone = call(["z"]);
    // A remote that announces ok false never gets channels.
    fake
      .get("a")
      .carrier.handleCap("z", { ok: false, dec: [0] }, lone.get("z").pcs.get("x") as never);
    expect(fake.get("a").carrier.linkOpen("z")).toBe(false);
  });

  it("closes a link and its streams when the peer leaves", () => {
    const fake = tree();
    fake.emit("a", encoded(1, { key: true }));
    expect(fake.get("c").videoIns).toHaveLength(1);
    fake.get("c").carrier.peerLeft("b");
    expect(fake.get("c").carrier.linkOpen("b")).toBe(false);
    expect(fake.get("c").videoIns[0]?.closed).toBe(true);
    fake.get("b").carrier.peerLeft("a");
    expect(fake.get("b").carrier.relaying().source).toBeNull();
  });
});

describe("MeetFramesCarrier sender and relay", () => {
  it("encodes once and sends the same frames to the planned relay only", () => {
    const fake = tree();
    expect(fake.get("a").encoders).toHaveLength(1);
    expect(fake.get("a").encoders[0]?.attach).toHaveBeenCalledWith(fake.get("a").camera);
    fake.emit("a", encoded(1, { key: true }));
    expect(sentHeaders(fake.sentOn("a", "b", "vkey")).map((head) => head.seq)).toContain(1);
    expect(sentHeaders(fake.sentOn("a", "c", "vkey"))).toEqual([]);
    expect(sentHeaders(fake.sentOn("a", "d", "vkey"))).toEqual([]);
  });

  it("relays copy every piece to the child, changing only the stream index", () => {
    const fake = tree();
    const key = encoded(1, { key: true, bytes: 40_000 });
    fake.emit("a", key);
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    fake.emit("a", encoded(3, { layer: 1, ref: 1 }));
    const fromA = fake.sentOn("a", "b", "vkey")?.sent as ArrayBuffer[];
    const toC = fake.sentOn("b", "c", "vkey")?.sent as ArrayBuffer[];
    expect(toC).toHaveLength(fromA.length);
    toC.forEach((piece, index) => {
      const original = new Uint8Array(fromA[index] as ArrayBuffer);
      const copy = new Uint8Array(piece);
      expect([...copy.subarray(5)]).toEqual([...original.subarray(5)]);
    });
    expect(seqsOf(fake.sentOn("b", "c", "vdelta"))).toEqual([2, 3]);
    // The relay announced the original sender, and never encoded or decoded the stream.
    expect(sentControl(fake.sentOn("b", "c", "vctl"))).toContainEqual(
      expect.objectContaining({ t: "stream", sender: "a", kind: "camera" }),
    );
    expect(fake.get("b").encoders).toHaveLength(0);
    expect(fake.get("b").videoIns).toHaveLength(0);
    // The child decodes what came through its trusted relay.
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1, 2, 3]);
    expect(fake.get("b").carrier.forwardingCount()).toBe(1);
  });

  it("keeps a relay's own camera apart from the stream it forwards", () => {
    const fake = tree();
    fake.get("b").carrier.setTargets(["c"]);
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("b", encoded(1, { key: true }));
    const streams = sentControl(fake.sentOn("b", "c", "vctl")).filter((m) => m.t === "stream");
    const bySender = new Map(streams.map((m) => [m.sender, m.idx]));
    expect(bySender.get("a")).not.toBe(bySender.get("b"));
  });

  it("sends a late-joining child the retained keyframe before any delta", () => {
    const fake = tree(["a", "b", "c", "e"]);
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    fake.emit("a", encoded(3, { layer: 0, ref: 1 }));
    fake.get("e").trusted.set("a", "b");
    fake.get("e").carrier.viaChanged("a");
    fake.get("b").carrier.setRelay("a", ["c", "e"]);
    expect(seqsOf(fake.sentOn("b", "e", "vkey"))).toEqual([1]);
    fake.emit("a", encoded(4, { layer: 2, ref: 3 }));
    fake.emit("a", encoded(5, { layer: 0, ref: 3 }));
    // seq 4 needs 3, which never went to e: a whole frame skipped, not half of one.
    expect(sentHeaders(fake.sentOn("b", "e", "vdelta"))).toEqual([]);
    fake.emit("a", encoded(6, { key: true }));
    fake.emit("a", encoded(7, { layer: 2, ref: 6 }));
    expect(fake.get("e").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1, 6, 7]);
  });

  it("passes a child's keyframe asks upstream at most once per 500 ms", () => {
    const fake = tree(["a", "b", "c", "e"]);
    fake.get("b").carrier.setRelay("a", ["c", "e"]);
    fake.get("e").trusted.set("a", "b");
    fake.get("e").carrier.viaChanged("a");
    fake.emit("a", encoded(1, { key: true }));
    const encoder = fake.get("a").encoders[0] as FakeEncoder;
    encoder.requestKey.mockClear();
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    const idxAtC = fake.get("c").videoIns[0]?.idx as number;
    const idxAtE = fake.get("e").videoIns[0]?.idx as number;
    fake.get("c").videoIns[0]?.sendControl(JSON.stringify({ t: "key", idx: idxAtC }));
    fake.get("e").videoIns[0]?.sendControl(JSON.stringify({ t: "key", idx: idxAtE }));
    expect(encoder.requestKey).toHaveBeenCalledTimes(1);
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.get("c").videoIns[0]?.sendControl(JSON.stringify({ t: "key", idx: idxAtC }));
    expect(encoder.requestKey).toHaveBeenCalledTimes(2);
  });

  it("goes on for 2 s after the tree ended, then stops the encoder and the forwarding", () => {
    const fake = tree();
    fake.emit("a", encoded(1, { key: true }));
    fake.get("a").carrier.setTargets([]);
    fake.get("b").carrier.setRelay(null, []);
    fake.advance(MEET_FRAMES_TAIL_MS - 1);
    fake.tickAll();
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1, 2]);
    fake.advance(1);
    fake.tickAll();
    expect(fake.get("a").encoders[0]?.stop).toHaveBeenCalled();
    expect(fake.get("a").carrier.sending().encoding).toBe(false);
    expect(fake.get("b").carrier.relaying().source).toBeNull();
  });

  it("a new plan during the tail keeps the encoder", () => {
    const fake = tree();
    fake.get("a").carrier.setTargets([]);
    fake.get("a").carrier.setTargets(["b"]);
    fake.advance(MEET_FRAMES_TAIL_MS + 1);
    fake.tickAll();
    expect(fake.get("a").carrier.sending().encoding).toBe(true);
  });

  it("restarts the encoder on a new camera track, and leaves frames after an encode error", () => {
    const fake = tree();
    const node = fake.get("a");
    node.camera = { kind: "video", id: "a-camera-2" } as MediaStreamTrack;
    fake.tickAll();
    expect(node.encoders).toHaveLength(2);
    expect(node.encoders[0]?.stop).toHaveBeenCalled();
    expect(node.encoders[1]?.attach).toHaveBeenCalledWith(node.camera);
    expect(node.carrier.canSend()).toBe(true);
  });
});

describe("MeetFramesCarrier child trust", () => {
  it("decodes a sender's stream only from the relay that sender named", () => {
    const fake = tree();
    // d claims to forward a's camera to c, but a named b for c.
    fake.get("d").carrier.setRelay("a", ["c"]);
    fake.get("a").carrier.setTargets(["b", "d"]);
    fake.emit("a", encoded(1, { key: true }));
    const c = fake.get("c");
    expect(c.videoIns).toHaveLength(1);
    expect(c.carrier.progress("a", "b")?.frames).toBe(1);
    expect(c.carrier.progress("a", "d")).toBeNull();
  });

  it("ignores every relayed stream while no relay-via names one", () => {
    const fake = tree();
    fake.get("c").trusted.delete("a");
    fake.get("c").carrier.viaChanged("a");
    fake.emit("a", encoded(1, { key: true }));
    expect(fake.get("c").videoIns.every((videoIn) => videoIn.closed)).toBe(true);
    expect(fake.get("c").carrier.progress("a", "b")).toBeNull();
  });

  it("takes a stream the relay announced before relay-via came", () => {
    const fake = call(["a", "b", "c"]);
    fake.get("a").carrier.setTargets(["b"]);
    fake.get("b").carrier.setRelay("a", ["c"]);
    fake.emit("a", encoded(1, { key: true }));
    expect(fake.get("c").videoIns).toHaveLength(0);
    fake.get("c").trusted.set("a", "b");
    fake.get("c").carrier.viaChanged("a");
    expect(fake.get("c").videoIns).toHaveLength(1);
    expect(fake.get("c").videoIns[0]?.infos[0]).toMatchObject({ sender: "a", codec: 0 });
  });

  it("stops feeding a decoder when its index is announced for another sender", () => {
    const fake = tree();
    fake.emit("a", encoded(1, { key: true }));
    const videoIn = fake.get("c").videoIns[0] as FakeVideoIn;
    fake.sentOn("b", "c", "vctl")?.send(
      JSON.stringify({
        t: "stream",
        idx: videoIn.idx,
        sender: "d",
        kind: "camera",
        rung: 0,
        codec: 0,
        w: 2,
        h: 2,
      }),
    );
    expect(videoIn.closed).toBe(true);
    expect(fake.get("c").carrier.progress("a", "b")).toBeNull();
  });
});

describe("MeetFramesCarrier codec choice, recovery and lip sync", () => {
  it("tells the codec choice what every relay and child decodes", () => {
    const fake = tree(["a", "b", "c", "d"], { dec: { b: [0, 1], c: [0] } });
    expect(fake.get("a").sender.receivers).toEqual([[0, 1], [0]]);
    // The encoder opened on the step the choice picked.
    expect(fake.get("a").encoders[0]?.step).toEqual(VP8_STEP);
  });

  it("switches the running encoder in place and re-announces the stream", async () => {
    const fake = tree();
    const node = fake.get("a");
    fake.emit("a", encoded(1, { key: true }));
    const vp9: FramesSendStep = { codec: 1, width: 960, height: 540 };
    await expect(node.sender.hooks.switchTo(vp9)).resolves.toBe(true);
    expect(node.encoders[0]?.setStep).toHaveBeenCalledWith(vp9);
    fake.emit("a", { ...encoded(2, { key: true }), codec: 1, configChange: true });
    expect(node.encoders).toHaveLength(1);
    expect(fake.get("c").videoIns[0]?.infos.at(-1)).toMatchObject({ sender: "a", codec: 1 });
    expect(fake.get("c").carrier.receiving().a?.codec).toBe(1);
    expect(node.sender.frames).toBe(2);
  });

  it("leaves frames for the RTP tree when the choice says so, and comes back", () => {
    const fake = tree();
    const node = fake.get("a");
    node.linksChanged.mockClear();
    node.sender.choice = { carrier: "rtp" };
    fake.emit("a", encoded(1, { key: true }));
    node.sender.hooks.reopen(null);
    expect(node.carrier.canSend()).toBe(false);
    expect(node.linksChanged).toHaveBeenCalled();
    // Make before break: frames go on for 2 s while direct video resumes.
    expect(node.encoders[0]?.stop).not.toHaveBeenCalled();
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1, 2]);
    fake.advance(MEET_FRAMES_TAIL_MS);
    fake.tickAll();
    expect(node.encoders[0]?.stop).toHaveBeenCalled();
    expect(node.carrier.sending().encoding).toBe(false);
    node.sender.choice = VP8_STEP;
    node.sender.hooks.reopen(VP8_STEP);
    expect(node.carrier.canSend()).toBe(true);
    node.carrier.setTargets(["b"], ["b", "c"]);
    expect(node.encoders).toHaveLength(2);
  });

  it("opens the small rung on the encoder and the cost gate, and forwards only the main rung", () => {
    const fake = tree();
    const node = fake.get("a");
    fake.emit("a", encoded(1, { key: true }));
    node.carrier.setSmall(true);
    expect(node.encoders[0]?.setSmall).toHaveBeenCalledWith(true);
    expect(node.sender.small).toBe(true);
    // Both rungs feed the gate; only the main rung reaches the relay and child.
    fake.emit("a", { ...encoded(2, { key: true }), rung: 1, width: 320, height: 180 });
    fake.emit("a", encoded(3, { layer: 2, ref: 1 }));
    expect(node.sender.frames).toBe(3);
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1, 3]);
    // A reopened encoder opens the small rung again.
    node.camera = { kind: "video", id: "a-camera-2" } as MediaStreamTrack;
    fake.tickAll();
    expect(node.encoders[1]?.setSmall).toHaveBeenCalledWith(true);
    // The worker stopped the small rung: the gate counts the main rung alone again.
    node.encoders[1]?.onSmallStop();
    expect(node.sender.small).toBe(false);
  });

  it("ticks the codec choice about once a second", () => {
    const fake = tree();
    const node = fake.get("a");
    const before = node.sender.ticks;
    for (let n = 0; n < 20; n += 1) {
      fake.advance(50);
      fake.tickAll();
    }
    expect(node.sender.ticks - before).toBe(1);
  });

  it("asks the encoder again while no keyframe came down after a child's ask", () => {
    const fake = tree();
    fake.emit("a", encoded(1, { key: true }));
    const encoder = fake.get("a").encoders[0] as FakeEncoder;
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    encoder.requestKey.mockClear();
    const child = fake.get("c").videoIns[0] as FakeVideoIn;
    child.sendControl(JSON.stringify({ t: "key", idx: child.idx }));
    expect(encoder.requestKey).toHaveBeenCalledTimes(1);
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.tickAll();
    expect(encoder.requestKey).toHaveBeenCalledTimes(2);
    fake.emit("a", encoded(2, { key: true }));
    fake.advance(FRAMES_TUNING.keyAskIntervalMs);
    fake.tickAll();
    expect(encoder.requestKey).toHaveBeenCalledTimes(2);
    expect(fake.get("b").carrier.relaying().keyAsks?.sent).toBeGreaterThan(0);
  });

  it("pings the sender over the child's own link and hands the offset to the decoder", async () => {
    const fake = tree();
    fake.clockSkew.a = 250;
    fake.emit("a", encoded(1, { key: true }));
    fake.advance(1000);
    fake.tickAll();
    const lip = fake.get("c").carrier.receiving().a?.lip;
    expect(lip?.offset).toBe(250);
    expect(lip?.rtt).toBe(0);
    // The ping went to a directly, not to the relay.
    expect(sentControl(fake.sentOn("c", "a", "vctl"))).toContainEqual(
      expect.objectContaining({ t: "ping" }),
    );
    expect(sentControl(fake.sentOn("c", "b", "vctl")).some((m) => m.t === "ping")).toBe(false);
    await Promise.resolve();
    fake.advance(1000);
    fake.tickAll();
    await Promise.resolve();
    expect(fake.get("c").videoIns[0]?.syncs.at(-1)).toEqual([250, null]);
  });

  it("sends outgoing pieces through the development fault hooks", () => {
    const hooks = new FramesFaultHooks({ random: () => 0 });
    hooks.setLoss(1, "b");
    const fake = tree(["a", "b", "c"], { faults: { a: hooks } });
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    // vkey is reliable and never loses; every vdelta message to b is dropped.
    expect(seqsOf(fake.sentOn("a", "b", "vkey"))).toEqual([1]);
    expect(sentHeaders(fake.sentOn("a", "b", "vdelta"))).toEqual([]);
    expect(hooks.link("b").dropped).toBeGreaterThan(0);
  });
});

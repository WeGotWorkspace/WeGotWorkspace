import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { FramesSendChoice, FramesSendStep } from "@/lib/rtc/frames/frames-codec-choice";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FramesFaultHooks } from "@/lib/rtc/frames/frames-faults";
import {
  FramesReceiver,
  type FramesReceivedFrame,
  type FramesStreamInfo,
} from "@/lib/rtc/frames/frames-receiver";
import type { FramesShareRung } from "@/lib/rtc/frames/frames-share";
import {
  FRAMES_SHARE_TUNING,
  FRAMES_TUNING,
  type FramesCodecTuning,
} from "@/lib/rtc/frames/frames-tuning";
import {
  connectFakePcs,
  FakeFramesPc,
  sentControl,
  sentHeaders,
  testFramePieces,
} from "@/lib/rtc/frames/test-utils/frames-channel-fakes";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import { FramesWorkerLinks } from "@/lib/rtc/frames/frames-worker-links";
import {
  FramesWorkerLinksClient,
  type FramesLinksPort,
} from "@/lib/rtc/frames/frames-worker-links-client";
import type { FramesCodecId, FramesLayer, FramesRung } from "@/lib/rtc/frames/frames-wire";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { parseMeetFramesCap } from "@/lib/rtc/session/meet-relay-frames";
import type {
  MeetFramesCodecs,
  MeetFramesCodecSender,
  MeetFramesVideoIn,
} from "@/meet-core/src/meet-frames-adapters";
import {
  MEET_FRAMES_CAMERA_STALL_MS,
  MEET_FRAMES_TAIL_MS,
  MeetFramesCarrier,
  type MeetFramesShareSource,
} from "@/meet-core/src/meet-relay-frames-carrier";

type FakeVideoIn = MeetFramesVideoIn & {
  idx: number;
  infos: FramesStreamInfo[];
  frames: FramesReceivedFrame[];
  closed: boolean;
  sendControl: (text: string) => void;
  syncs: Array<[number | null, number | null]>;
  /** Each pushed frame's rung, in order. */
  pushedRungs: FramesRung[];
  /** Each rung's stream index, while announced. */
  idxs: Map<FramesRung, number>;
  wanted: FramesRung;
};

type FakeEncoder = {
  step: FramesSendStep;
  /** The share's own encoder setup (#2639); undefined for the camera. */
  share: FramesShareRung | undefined;
  onFrame: (frame: FramesEncodedFrame) => void;
  onStop: (reason: "stopped" | "ended" | "error") => void;
  onSmallStop: () => void;
  setStep: Mock<(step: FramesSendStep) => Promise<boolean>>;
  setSmall: Mock<(on: boolean) => void>;
  requestKey: Mock<(rung?: FramesRung) => void>;
  stop: Mock<() => void>;
  attach: Mock<(track: MediaStreamTrack) => void>;
  input?: () => Promise<{ framesIn: number; dropped: number } | null>;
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
  /** The share's codec choice (#2639), with the tuning it was opened with. */
  shareSender: FakeSender | null;
  shareTuning: FramesCodecTuning | null;
  camera: MediaStreamTrack | null;
  share: MeetFramesShareSource | null;
  linksChanged: Mock<() => void>;
  cameraStalled: Mock<(track: MediaStreamTrack) => void>;
  /** Camera frames that reached the encoder (#2959); null: the encoder cannot tell. */
  input: { framesIn: number; dropped: number } | null;
  lowData: boolean;
};

const VP8_STEP: FramesSendChoice = { carrier: "frames", codec: 0, width: 960, height: 540 };

/** The codec choice, driven by the test: `choice` is what it says, `hooks` what it calls. */
type FakeSender = MeetFramesCodecSender & {
  choice: FramesSendChoice;
  receivers: (readonly FramesCodecId[])[];
  frames: number;
  ticks: number;
  small: boolean;
  /** The encoder runs below the step's size: the gate does not hear it (#2959). */
  scaled: boolean;
  /** The camera frame rates the gate was told, one per encoder opened (#2961). */
  sourceFps: (number | undefined)[];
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
    scaled: false,
    sourceFps: [],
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
    setScaled: (on) => {
      sender.scaled = on;
    },
    setSourceFrameRate: (fps) => {
      sender.sourceFps.push(fps);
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

/**
 * A codec worker's frame channels in this process (#2807): the port hands
 * every message straight to `FramesWorkerLinks`, a "transferred" channel is
 * the same object, and decoded frames land in the node's fake decoders.
 */
function inProcessWorker(
  now: () => number,
  decode: (slot: number, frame: FramesReceivedFrame) => void,
  refuse: (peer: string) => boolean = () => false,
) {
  const listeners = new Set<(event: MessageEvent) => void>();
  const worker = new FramesWorkerLinks({
    post: (message) => {
      for (const listener of [...listeners]) listener({ data: message } as MessageEvent);
    },
    decode: (slot, frame) => decode(slot, frame as unknown as FramesReceivedFrame),
    now,
  });
  const port: FramesLinksPort = {
    postMessage: (message) => {
      if (message.t === "wl-open" && refuse(message.peer)) {
        throw new DOMException("not transferable", "DataCloneError");
      }
      worker.handle(message);
    },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  return { worker, client: new FramesWorkerLinksClient(port) };
}

type CallOptions = {
  dec?: Record<string, FramesCodecId[]>;
  faults?: Record<string, FramesFaultHooks>;
  /** Every node's frame channels live in its codec worker (#2807). */
  worker?: boolean;
  /** Worker path: this node's transfer of its channels to `peer` throws. */
  refuseTransfer?: (node: string, peer: string) => boolean;
};

/** The path `call` takes when a test does not say; `onBothPaths` blocks run on each. */
let pathUnderTest: "page" | "worker" = "page";

function onBothPaths(name: string, body: () => void): void {
  describe.each(["page", "worker"] as const)(`${name} (%s path)`, (path) => {
    beforeEach(() => {
      pathUnderTest = path;
    });
    afterEach(() => {
      pathUnderTest = "page";
    });
    body();
  });
}

function call(ids: string[], given: CallOptions = {}) {
  const options = { ...given, worker: given.worker ?? pathUnderTest === "worker" };
  let now = 100_000;
  const nodes = new Map<string, Node>();
  /** Each page's wall clock is the test clock plus this, ms. */
  const clockSkew: Record<string, number> = {};
  const faults: Record<string, FramesFaultHooks> = options.faults ?? {};
  const workers = new Map<string, ReturnType<typeof inProcessWorker>>();
  const slots = new Map<string, Map<number, FakeVideoIn>>();
  let nextSlot = 1;
  const workerOf = (node: Node) => {
    let made = workers.get(node.id);
    if (!made) {
      const bySlot = new Map<number, FakeVideoIn>();
      slots.set(node.id, bySlot);
      made = inProcessWorker(
        () => now,
        (slot, frame) => bySlot.get(slot)?.push(frame),
        (peer) => options.refuseTransfer?.(node.id, peer) ?? false,
      );
      workers.set(node.id, made);
    }
    return made;
  };
  const fakeCodecs = (node: Node): MeetFramesCodecs => ({
    cap: { ok: true, dec: node.dec },
    links: options.worker ? workerOf(node).client : null,
    openEncoder: (step, { onFrame, onStop, onSmallStop }, share) => {
      const encoder: FakeEncoder = {
        step,
        share,
        onFrame,
        onStop,
        onSmallStop,
        setStep: vi.fn<(next: FramesSendStep) => Promise<boolean>>(async () => true),
        setSmall: vi.fn<(on: boolean) => void>(),
        requestKey: vi.fn<(rung?: FramesRung) => void>(),
        stop: vi.fn<() => void>(),
        attach: vi.fn<(track: MediaStreamTrack) => void>(),
        ...(node.input && {
          input: async () => (node.input ? { ...node.input } : null),
        }),
      };
      node.encoders.push(encoder);
      return encoder;
    },
    openSender: (hooks, tuning) => {
      const sender = fakeSender(hooks);
      if (tuning) {
        node.shareSender = sender;
        node.shareTuning = tuning;
      } else node.sender = sender;
      return sender;
    },
    openVideoIn: ({ idx, rung, sendControl, workerLink }) => {
      // Worker path: the worker's receivers decide what is decoded; this fake records it.
      const slot = nextSlot++;
      const path =
        options.worker && workerLink !== undefined
          ? workerOf(node).client.videoInPath(slot, workerLink, { idx, rung })
          : null;
      const videoIn: FakeVideoIn = {
        idx,
        pushedRungs: [],
        idxs: new Map([[rung, idx]]),
        wanted: 0,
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
        // No thinning in these tests: each frame stands for one of the sender's.
        get sent() {
          return videoIn.frames.length;
        },
        announce: (info, rung = 0, at) => {
          path?.announce(info, rung, at);
          if (at !== undefined) videoIn.idxs.set(rung, at);
          if (videoIn.idxs.has(rung)) videoIn.infos.push(info);
        },
        push: (frame, rung = 0) => {
          videoIn.frames.push(frame);
          videoIn.pushedRungs.push(rung);
        },
        want: (rung) => {
          path?.want(rung);
          videoIn.wanted = rung;
        },
        get shownRung() {
          return videoIn.pushedRungs.at(-1) ?? null;
        },
        idxOf: (rung) => videoIn.idxs.get(rung) ?? null,
        rungs: () => [...videoIn.idxs.keys()],
        dropRung: (rung) => {
          path?.dropRung(rung);
          videoIn.idxs.delete(rung);
        },
        tick: () => {},
        close: () => {
          path?.close();
          videoIn.closed = true;
        },
      };
      if (path) slots.get(node.id)?.set(slot, videoIn);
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
      share: null,
      shareSender: null,
      shareTuning: null,
      linksChanged: vi.fn<() => void>(),
      cameraStalled: vi.fn<(track: MediaStreamTrack) => void>(),
      input: null,
      lowData: false,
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
      share: () => node.share,
      trustedRelay: (sender) => node.trusted.get(sender) ?? null,
      linksChanged: node.linksChanged,
      cameraStalled: node.cameraStalled,
      wallNow: () => now + (clockSkew[id] ?? 0),
      faults: faults[id] ?? null,
      lowData: () => node.lowData,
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
    /** A node's in-process codec worker, on the worker path. */
    worker: (id: string) => workers.get(id)?.worker,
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
function tree(ids = ["a", "b", "c", "d"], options: CallOptions = {}) {
  const fake = call(ids, options);
  fake.get("a").carrier.setTargets(["b"], ["b", "c"]);
  fake.get("b").carrier.setRelay("a", ["c"]);
  fake.get("c").trusted.set("a", "b");
  fake.get("c").carrier.viaChanged("a");
  return fake;
}

onBothPaths("MeetFramesCarrier links", () => {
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

onBothPaths("MeetFramesCarrier sender and relay", () => {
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

  it("tells the cost gate the camera's own frame rate before each encoder opens (#2961)", () => {
    const fake = tree();
    const node = fake.get("a");
    expect(node.sender.sourceFps).toEqual([undefined]);
    node.camera = {
      kind: "video",
      id: "a-camera-2",
      getSettings: () => ({ frameRate: 20 }),
    } as MediaStreamTrack;
    fake.tickAll();
    expect(node.encoders).toHaveLength(2);
    expect(node.sender.sourceFps).toEqual([undefined, 20]);
  });
});

onBothPaths("MeetFramesCarrier camera watchdog (#2822)", () => {
  /** Tree a → b → c, where a's camera is a live track with the given state. */
  function liveTree(state: { muted?: boolean; enabled?: boolean } = {}) {
    const fake = call(["a", "b", "c", "d"]);
    const camera = {
      kind: "video",
      id: "a-camera",
      readyState: "live",
      muted: state.muted ?? false,
      enabled: state.enabled ?? true,
    };
    fake.get("a").camera = camera as unknown as MediaStreamTrack;
    fake.get("a").carrier.setTargets(["b"], ["b", "c"]);
    fake.get("b").carrier.setRelay("a", ["c"]);
    fake.get("c").trusted.set("a", "b");
    fake.get("c").carrier.viaChanged("a");
    return { fake, camera };
  }

  /** Advance `ms` in 100 ms carrier ticks. */
  function run(fake: ReturnType<typeof call>, ms: number): void {
    for (let spent = 0; spent < ms; spent += 100) {
      fake.advance(100);
      fake.tickAll();
    }
  }

  it("leaves frames for the call when a live camera's encoder gives no frame for 5 s", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake } = liveTree();
    const node = fake.get("a");
    fake.emit("a", encoded(1, { key: true }));
    run(fake, MEET_FRAMES_CAMERA_STALL_MS - 1000);
    expect(node.encoders[0]?.stop).not.toHaveBeenCalled();
    expect(node.carrier.canSend()).toBe(true);
    node.linksChanged.mockClear();
    run(fake, 2000);
    expect(node.encoders[0]?.stop).toHaveBeenCalled();
    expect(node.carrier.canSend()).toBe(false);
    expect(node.carrier.sending().encoding).toBe(false);
    expect(node.linksChanged).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("camera stalled"));
    // Frames stay off for the call: a new plan opens no encoder.
    node.carrier.setTargets(["b"], ["b", "c"]);
    expect(node.encoders).toHaveLength(1);
    warn.mockRestore();
  });

  it("counts from the encoder's start when no frame ever came", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake } = liveTree();
    run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000);
    expect(fake.get("a").carrier.canSend()).toBe(false);
    warn.mockRestore();
  });

  it("leaves frames for the call when a live camera crawls at one frame every 4 s", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake } = liveTree();
    for (let seq = 1; seq <= 5; seq += 1) {
      fake.emit("a", encoded(seq, { key: seq === 1, layer: seq === 1 ? 0 : 2, ref: seq - 1 }));
      run(fake, 4000);
    }
    expect(fake.get("a").carrier.canSend()).toBe(false);
    warn.mockRestore();
  });

  it("judges the whole window when the page's ticks come 4 s apart (a busy phone)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake } = liveTree();
    let seq = 0;
    // One frame per late tick: well under 5 frames per 5 s, however late the ticks come.
    for (let tick = 0; tick < 3; tick += 1) {
      seq += 1;
      fake.emit("a", encoded(seq, { key: seq === 1, layer: seq === 1 ? 0 : 2, ref: seq - 1 }));
      fake.advance(4000);
      fake.tickAll();
    }
    expect(fake.get("a").carrier.canSend()).toBe(false);
    warn.mockRestore();
  });

  it("keeps frames for a healthy camera when the page's ticks come 4 s apart", () => {
    const { fake } = liveTree();
    let seq = 0;
    for (let tick = 0; tick < 6; tick += 1) {
      // 15 fps between two late ticks.
      for (let frame = 0; frame < 60; frame += 1) {
        seq += 1;
        fake.emit("a", encoded(seq, { key: seq === 1, layer: seq === 1 ? 0 : 2, ref: seq - 1 }));
      }
      fake.advance(4000);
      fake.tickAll();
    }
    expect(fake.get("a").encoders[0]?.stop).not.toHaveBeenCalled();
    expect(fake.get("a").carrier.canSend()).toBe(true);
  });

  it("starts the window over when the page was hidden or shown", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = new EventTarget();
    vi.stubGlobal("document", page);
    try {
      const { fake } = liveTree();
      run(fake, 1000);
      // Hidden for 30 s (timers and camera may pause), then shown again: no trip on return.
      page.dispatchEvent(new Event("visibilitychange"));
      fake.advance(30_000);
      page.dispatchEvent(new Event("visibilitychange"));
      fake.tickAll();
      expect(fake.get("a").carrier.canSend()).toBe(true);
      // Still no frames a full window after the page came back: now it trips.
      run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000);
      expect(fake.get("a").carrier.canSend()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  it("keeps frames while the camera sends steadily", () => {
    const { fake } = liveTree();
    for (let seq = 1; seq <= 100; seq += 1) {
      fake.emit("a", encoded(seq, { key: seq === 1, layer: seq === 1 ? 0 : 2, ref: seq - 1 }));
      run(fake, 100);
    }
    expect(fake.get("a").encoders[0]?.stop).not.toHaveBeenCalled();
    expect(fake.get("a").carrier.canSend()).toBe(true);
  });

  it("waits while the camera is muted or turned off, and counts again from when it is back", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake, camera } = liveTree({ muted: true });
    run(fake, 3 * MEET_FRAMES_CAMERA_STALL_MS);
    camera.muted = false;
    camera.enabled = false;
    run(fake, 3 * MEET_FRAMES_CAMERA_STALL_MS);
    expect(fake.get("a").carrier.canSend()).toBe(true);
    camera.enabled = true;
    run(fake, MEET_FRAMES_CAMERA_STALL_MS - 1000);
    expect(fake.get("a").carrier.canSend()).toBe(true);
    run(fake, 2000);
    expect(fake.get("a").carrier.canSend()).toBe(false);
    warn.mockRestore();
  });
});

onBothPaths("MeetFramesCarrier stalled encoder or camera (#2959)", () => {
  function liveCamera(id: string): MediaStreamTrack {
    return {
      kind: "video",
      id,
      readyState: "live",
      muted: false,
      enabled: true,
    } as MediaStreamTrack;
  }

  /** Tree a → b → c; a's encoder tells how many camera frames reached it. */
  async function counted() {
    const fake = call(["a", "b", "c", "d"]);
    const node = fake.get("a");
    node.camera = liveCamera("a-camera");
    node.input = { framesIn: 0, dropped: 0 };
    node.carrier.setTargets(["b"], ["b", "c"]);
    fake.get("b").carrier.setRelay("a", ["c"]);
    fake.get("c").trusted.set("a", "b");
    fake.get("c").carrier.viaChanged("a");
    await flush();
    return { fake, node };
  }

  async function flush(): Promise<void> {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  }

  /** `ms` in 100 ms ticks; the camera gives `perTick` frames to the encoder each tick. */
  async function run(fake: ReturnType<typeof call>, ms: number, perTick: number): Promise<void> {
    const node = fake.get("a");
    for (let spent = 0; spent < ms; spent += 100) {
      if (node.input) node.input.framesIn += perTick;
      fake.advance(100);
      fake.tickAll();
      await flush();
    }
  }

  it("starts a new encoder when camera frames reach a stuck one, then opens the camera again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake, node } = await counted();
    // A camera at 30 fps, an encoder that gives nothing: the encoder is stuck, not the camera.
    await run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000, 3);
    expect(node.encoders).toHaveLength(2);
    expect(node.encoders[0]?.stop).toHaveBeenCalled();
    expect(node.encoders[1]?.attach).toHaveBeenCalledWith(node.camera);
    expect(node.carrier.canSend()).toBe(true);
    expect(node.cameraStalled).not.toHaveBeenCalled();
    expect(node.carrier.sending().stall).toMatchObject({ kind: "encoder", action: "restart" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("encoder stalled"));
    // A new encoder that frames again keeps going.
    for (let seq = 1; seq <= 60; seq += 1) {
      fake.emit("a", encoded(seq, { key: seq === 1, layer: seq === 1 ? 0 : 2, ref: seq - 1 }));
      await run(fake, 100, 3);
    }
    expect(node.encoders).toHaveLength(2);
    // Stuck again, twice: after the second new encoder the camera is opened again. The window
    // that still holds the last good frames ends first.
    await run(fake, 2 * MEET_FRAMES_CAMERA_STALL_MS, 3);
    expect(node.encoders).toHaveLength(3);
    await run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000, 3);
    expect(node.encoders).toHaveLength(3);
    expect(node.carrier.canSend()).toBe(false);
    expect(node.cameraStalled).toHaveBeenCalledWith(node.camera);
    expect(node.carrier.sending().stall).toMatchObject({ kind: "encoder", action: "camera" });
    warn.mockRestore();
  });

  it("opens the camera again when too few camera frames reach the encoder, and frames come back on the new track", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake, node } = await counted();
    const stalled = node.camera;
    await run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000, 0);
    expect(node.encoders).toHaveLength(1);
    expect(node.encoders[0]?.stop).toHaveBeenCalled();
    expect(node.carrier.canSend()).toBe(false);
    expect(node.cameraStalled).toHaveBeenCalledWith(stalled);
    expect(node.carrier.sending().stall).toMatchObject({
      kind: "camera",
      framesIn: 0,
      framesOut: 0,
      action: "camera",
    });
    // A new plan before the new track: still no frames.
    node.carrier.setTargets(["b"], ["b", "c"]);
    expect(node.encoders).toHaveLength(1);
    // The camera was opened again: frames come back on the new track, and the tree plans again.
    node.linksChanged.mockClear();
    node.camera = liveCamera("a-camera-2");
    fake.tickAll();
    expect(node.carrier.canSend()).toBe(true);
    expect(node.linksChanged).toHaveBeenCalled();
    expect(node.encoders).toHaveLength(2);
    expect(node.encoders[1]?.attach).toHaveBeenCalledWith(node.camera);
    warn.mockRestore();
  });

  it("brings frames back on a new camera at most twice per call, then stays on direct video", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake, node } = await counted();
    for (let round = 1; round <= 3; round += 1) {
      await run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000, 0);
      expect(node.carrier.canSend()).toBe(false);
      node.camera = liveCamera(`a-camera-${round + 1}`);
      fake.tickAll();
      await flush();
      expect(node.carrier.canSend()).toBe(round < 3);
    }
    expect(node.cameraStalled).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it("brings frames back only for a new track, not the stalled one again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fake, node } = await counted();
    await run(fake, MEET_FRAMES_CAMERA_STALL_MS + 1000, 0);
    fake.tickAll();
    expect(node.carrier.canSend()).toBe(false);
    node.camera = null;
    fake.tickAll();
    expect(node.carrier.canSend()).toBe(false);
    warn.mockRestore();
  });
});

onBothPaths("MeetFramesCarrier child trust", () => {
  it("decodes a sender's stream only from the relay that sender named", () => {
    const fake = tree();
    // d claims to forward a's camera to c, but a named b for c.
    fake.get("d").carrier.setRelay("a", ["c"]);
    fake.get("a").carrier.setTargets(["b", "d"]);
    fake.emit("a", encoded(1, { key: true }));
    const c = fake.get("c");
    expect(c.videoIns).toHaveLength(1);
    expect(c.carrier.progress("a", "b")?.frames).toBe(1);
    expect(c.carrier.progress("a", "b")?.sent).toBe(1);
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

  it("takes the latest announce of a rung when an older index still names a stopped stream (#2728)", () => {
    const fake = call(["a", "b", "c"]);
    fake.get("a").carrier.setTargets(["b"]);
    fake.get("b").carrier.setRelay("a", ["c"]);
    fake.emit("a", encoded(1, { key: true }));
    const vctl = fake.sentOn("b", "c", "vctl");
    const announce = (idx: number) =>
      vctl?.send(
        JSON.stringify({
          t: "stream",
          idx,
          sender: "a",
          kind: "camera",
          rung: 0,
          codec: 0,
          w: 960,
          h: 540,
        }),
      );
    // Index 1 names a's main rung from before; the relay stopped it without a word.
    announce(1);
    // The live stream on index 0 is announced again (the child's hello, a codec change).
    announce(0);
    fake.get("c").trusted.set("a", "b");
    fake.get("c").carrier.viaChanged("a");
    const videoIns = fake.get("c").videoIns.filter((videoIn) => !videoIn.closed);
    expect(videoIns).toHaveLength(1);
    expect(videoIns[0]?.idxOf(0)).toBe(0);
    fake.emit("a", encoded(2, { key: true }));
    expect(fake.get("c").carrier.progress("a", "b")?.frames).toBe(1);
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
    // The main rung's bitrate rides along: no relay rung was priced (#2936).
    expect(fake.get("a").encoders[0]?.step).toEqual({
      codec: VP8_STEP.codec,
      width: 960,
      height: 540,
      bitrate: FRAMES_TUNING.mainBitrate,
    });
  });

  it("switches the running encoder in place and re-announces the stream", async () => {
    const fake = tree();
    const node = fake.get("a");
    fake.emit("a", encoded(1, { key: true }));
    const vp9: FramesSendStep = { codec: 1, width: 960, height: 540 };
    await expect(node.sender.hooks.switchTo(vp9)).resolves.toBe(true);
    expect(node.encoders[0]?.setStep).toHaveBeenCalledWith({
      ...vp9,
      bitrate: FRAMES_TUNING.mainBitrate,
    });
    fake.emit("a", { ...encoded(2, { key: true }), codec: 1, configChange: true });
    expect(node.encoders).toHaveLength(1);
    expect(fake.get("c").videoIns[0]?.infos.at(-1)).toMatchObject({ sender: "a", codec: 1 });
    expect(fake.get("c").carrier.receiving().a?.codec).toBe(1);
    expect(node.sender.frames).toBe(2);
  });

  it("runs the relay rung the tree priced, in place, and goes back to the main rung (#2936)", () => {
    const fake = tree();
    const node = fake.get("a");
    const encoder = node.encoders[0];
    const reduced = FRAMES_TUNING.relayRungs[1]!;
    node.carrier.setRelayRung(reduced);
    expect(encoder?.setStep).toHaveBeenLastCalledWith({
      codec: 0,
      width: 640,
      height: 360,
      bitrate: 500_000,
    });
    expect(node.carrier.sendBitrate()).toBe(500_000);
    expect(node.carrier.relayRung()).toBe(reduced);
    // Encode times below the step's size stay out of the cost gate (#2959).
    expect(node.sender.scaled).toBe(true);
    // The same rung again changes nothing.
    node.carrier.setRelayRung({ ...reduced });
    expect(encoder?.setStep).toHaveBeenCalledTimes(1);
    node.carrier.setRelayRung(null);
    expect(encoder?.setStep).toHaveBeenLastCalledWith({
      codec: 0,
      width: 960,
      height: 540,
      bitrate: FRAMES_TUNING.mainBitrate,
    });
    expect(node.carrier.sendBitrate()).toBe(FRAMES_TUNING.mainBitrate);
    expect(node.sender.scaled).toBe(false);
  });

  it("keeps the cost gate hearing a step that is as small as the relay rung (#2959)", async () => {
    const fake = tree();
    const node = fake.get("a");
    const rung = FRAMES_TUNING.relayRungs[1]!;
    node.carrier.setRelayRung(rung);
    expect(node.sender.scaled).toBe(true);
    // The gate stepped down to the rung's own size: its times are the step's cost.
    const small: FramesSendStep = { codec: 0, width: 640, height: 360 };
    node.sender.choice = { carrier: "frames", ...small };
    await node.sender.hooks.switchTo(small);
    expect(node.sender.scaled).toBe(false);
    // A step above the rung is scaled again.
    await node.sender.hooks.switchTo({ codec: 0, width: 960, height: 540 });
    expect(node.sender.scaled).toBe(true);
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

/** A frame of the small rung (#2638): its own seq space, 320x180. */
function smallFrame(seq: number, options: Parameters<typeof encoded>[1] = {}): FramesEncodedFrame {
  return { ...encoded(seq, { bytes: 3_000, ...options }), rung: 1, width: 320, height: 180 };
}

const SMALL_TILE: MeetDcView = { on: true, w: 320, h: 180, dpr: 1, feat: false };
const BIG_TILE: MeetDcView = { on: true, w: 960, h: 540, dpr: 1, feat: false };

/** The `{t: "rung"}` wants `from` sent `to` on `vctl`. */
function rungWants(fake: ReturnType<typeof call>, from: string, to: string): unknown[] {
  return sentControl(fake.sentOn(from, to, "vctl"))
    .filter((message) => message.t === "rung")
    .map((message) => message.want);
}

/** The tree with the small rung switched to for child c, as the first test leaves it. */
function smallTree() {
  const fake = tree();
  fake.emit("a", encoded(1, { key: true }));
  fake.get("c").carrier.setView("a", SMALL_TILE);
  fake.emit("a", smallFrame(1, { key: true }));
  return fake;
}

describe("MeetFramesCarrier rungs (#2638)", () => {
  it("a small tile gets the small rung: the child asks, the relay asks up, the sender opens it", () => {
    const fake = tree();
    const a = fake.get("a");
    const c = fake.get("c");
    fake.emit("a", encoded(1, { key: true }));
    c.carrier.setView("a", SMALL_TILE);
    expect(rungWants(fake, "c", "b")).toEqual(["small"]);
    expect(c.videoIns[0]?.wanted).toBe(1);
    // The relay asks for both while main still goes to c; the sender opens the small rung.
    expect(fake.get("b").carrier.relaying().askedUp).toBe("both");
    expect(a.encoders[0]?.setSmall).toHaveBeenLastCalledWith(true);
    expect(a.carrier.sending().rungs.b).toEqual([0, 1]);
    // Make before break: main goes on to c until the small keyframe went out to it.
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    expect(c.videoIns[0]?.pushedRungs).toEqual([0, 0]);
    fake.emit("a", smallFrame(1, { key: true }));
    expect(c.videoIns[0]?.idxOf(1)).not.toBeNull();
    expect(c.videoIns[0]?.infos.at(-1)).toMatchObject({ w: 320, h: 180 });
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    expect(fake.get("b").carrier.relaying().askedUp).toBe("small");
    expect(a.carrier.sending().rungs.b).toEqual([1]);
    fake.emit("a", encoded(3, { layer: 1, ref: 1 }));
    fake.emit("a", smallFrame(2, { layer: 2, ref: 1 }));
    expect(c.videoIns[0]?.pushedRungs).toEqual([0, 0, 1, 1]);
    expect(c.carrier.receiving().a).toMatchObject({ want: "small", rung: 1 });
  });

  it("sends no small rung beside a relay rung below main, and gives it back after (#2936)", () => {
    const fake = smallTree();
    const a = fake.get("a");
    expect(a.carrier.sending().rungs.b).toEqual([1]);
    // The plan priced the relay at one lower rung: the relay gets that stream alone.
    a.carrier.setRelayRung(FRAMES_TUNING.relayRungs[2]!);
    expect(a.carrier.sending().rungs.b).toEqual([0]);
    for (let ms = 0; ms <= FRAMES_TUNING.smallLingerMs; ms += 1000) {
      fake.advance(1000);
      fake.tickAll();
    }
    expect(a.encoders[0]?.setSmall).toHaveBeenLastCalledWith(false);
    // A want for the small rung while blocked keeps the relay on main.
    a.carrier.setRelayRung(FRAMES_TUNING.relayRungs[1]!);
    expect(a.carrier.sending().rungs.b).toEqual([0]);
    // Back on the main rung: the relay's ask for the small rung holds again.
    a.carrier.setRelayRung(null);
    expect(a.encoders[0]?.setSmall).toHaveBeenLastCalledWith(true);
    expect(a.carrier.sending().rungs.b).toEqual([0, 1]);
  });

  it("gives the relay's children the small rung back after a block that outlasts the relay's gone check (#2936)", () => {
    const fake = smallTree();
    const a = fake.get("a");
    const b = fake.get("b");
    const c = fake.get("c");
    a.carrier.setRelayRung(FRAMES_TUNING.relayRungs[2]!);
    // Main keeps arriving at the relay, small does not, for longer than the relay's gone check.
    for (let seq = 2; seq <= 40; seq += 1) {
      fake.advance(100);
      fake.emit("a", encoded(seq, { layer: 2, ref: 1 }));
      fake.tickAll();
    }
    expect(b.carrier.relaying().rungs.c).toEqual([1]);
    expect(b.carrier.relaying().askedUp).not.toBe("main");
    a.carrier.setRelayRung(null);
    expect(a.carrier.sending().rungs.b).toContain(1);
    fake.emit("a", smallFrame(2, { key: true }));
    fake.emit("a", encoded(41, { key: true }));
    expect(b.carrier.relaying().rungs.c).toEqual([1]);
    expect(c.carrier.receiving().a).toMatchObject({ want: "small" });
  });

  it("a big tile goes back to main the same way; the small encoder closes after the linger", () => {
    const fake = smallTree();
    const a = fake.get("a");
    const c = fake.get("c");
    c.carrier.setView("a", BIG_TILE);
    expect(rungWants(fake, "c", "b")).toEqual(["small", "main"]);
    // The relay holds main's latest keyframe and sends it at once (as to a late
    // joiner), so the switch is done right away; so is the sender's.
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([0]);
    expect(fake.get("b").carrier.relaying().askedUp).toBe("main");
    expect(a.carrier.sending().rungs.b).toEqual([0]);
    expect(c.videoIns[0]?.pushedRungs.slice(0, 3)).toEqual([0, 1, 0]);
    fake.emit("a", smallFrame(2, { layer: 2, ref: 1 }));
    fake.emit("a", encoded(5, { key: true }));
    expect(c.videoIns[0]?.pushedRungs.slice(-2)).toEqual([0, 0]);
    expect(c.videoIns[0]?.frames.at(-1)?.seq).toBe(5);
    // Nobody wants the small rung: it closes after the linger, not at once.
    expect(a.encoders[0]?.setSmall).toHaveBeenLastCalledWith(true);
    for (let ms = 0; ms <= FRAMES_TUNING.smallLingerMs; ms += 1000) {
      fake.advance(1000);
      fake.tickAll();
    }
    expect(a.encoders[0]?.setSmall).toHaveBeenLastCalledWith(false);
    expect(a.carrier.sending().small).toBe(false);
  });

  describe("a small rung reopened on its old index (#2761)", () => {
    /**
     * Plays the chain: small runs to seq 3 on the source's index, the child goes back to main,
     * small closes, the child asks for it again over a slow link, and the source reopens
     * small (usually on the same index, so the relay still holds the old keyframe).
     * `first` is the reopened stream's first seq. Returns what the child's receiver did.
     */
    function reopened(first: number) {
      const fake = smallTree();
      const a = fake.get("a");
      const c = fake.get("c");
      fake.emit("a", smallFrame(2, { layer: 2, ref: 1 }));
      fake.emit("a", smallFrame(3, { layer: 2, ref: 1 }));
      c.carrier.setView("a", BIG_TILE);
      fake.emit("a", encoded(2, { key: true }));
      expect(fake.get("b").carrier.relaying().rungs.c).toEqual([0]);
      // Nobody wants small: the source closes it; the relay keeps its last keyframe.
      for (let ms = 0; ms <= FRAMES_TUNING.smallLingerMs; ms += 1000) {
        fake.advance(1000);
        fake.tickAll();
      }
      expect(a.carrier.sending().small).toBe(false);
      a.encoders[0]?.onSmallStop();
      // The child asks for small again while its link to the relay is slow.
      const queued = FRAMES_TUNING.budgetMaxBytes * 10;
      const slow = ["vkey", "vdelta"].map((label) => fake.sentOn("b", "c", label));
      for (const channel of slow) if (channel) channel.bufferedAmount = queued;
      c.carrier.setView("a", SMALL_TILE);
      const before = c.videoIns[0]?.pushedRungs.length ?? 0;
      fake.emit("a", smallFrame(first, { key: true }));
      // The slow link drains, then main and the reopened small rung go on.
      for (const channel of slow) if (channel) channel.bufferedAmount = 0;
      fake.emit("a", encoded(3, { layer: 2, ref: 2 }));
      fake.emit("a", smallFrame(first + 1, { layer: 2, ref: first }));
      fake.emit("a", smallFrame(first + 2, { layer: 2, ref: first }));
      // The child's receiver for the small stream (one for the whole call): old frames first.
      const handed: number[] = [];
      const receiver = new FramesReceiver({
        idx: 1,
        sendControl: () => {},
        decode: (frame) => handed.push(frame.seq),
      });
      receiver.announce({ sender: "a", w: 320, h: 180, codec: 0 }, 0);
      const frames = c.videoIns[0]?.frames ?? [];
      const rungs = c.videoIns[0]?.pushedRungs ?? [];
      frames.forEach((frame, at) => {
        if (rungs[at] === 1) receiver.push(frame, 0);
      });
      return { receiver, handed, rungs: rungs.slice(before) };
    }

    it("hands the reopened keyframe and the deltas after it to the child, with only the old keyframe late", () => {
      const { receiver, handed, rungs } = reopened(4);
      expect(handed.slice(-3)).toEqual([4, 5, 6]);
      // Only the relay's retained keyframe of the old run (seq 1) comes first, and is late.
      expect(receiver.stats.late).toBe(1);
      // Once small's keyframe went out, no main frame queued before the switch follows it.
      expect(rungs.slice(rungs.indexOf(1))).not.toContain(0);
    });

    it("drops the reopened rung as late when its seqs start again at 1", () => {
      const { receiver, handed } = reopened(1);
      // The old run reached seq 3: the new keyframe and both deltas count as late.
      expect(handed).toEqual([1, 2, 3]);
      expect(receiver.stats.late).toBe(4);
    });
  });

  it("switches a child on a 250 kbps link to the small rung with no gap of stallCameraMs (#2761)", () => {
    // The relay's link to c is shaped to 250 kbps on the test clock, as the
    // measurement does it: one FIFO for vkey and vdelta, counted in bufferedAmount.
    let clock = 0;
    const timers: Array<{ at: number; run: () => void }> = [];
    const hooks = new FramesFaultHooks({
      random: () => 1,
      timers: {
        setTimeout: (run, ms) => {
          const timer = { at: clock + ms, run };
          timers.push(timer);
          return timer;
        },
        clearTimeout: (timer) => {
          const at = timers.indexOf(timer as (typeof timers)[number]);
          if (at >= 0) timers.splice(at, 1);
        },
        now: () => clock,
      },
    });
    hooks.setRate(250, "c");
    const fake = tree(["a", "b", "c"], { faults: { b: hooks } });
    const c = fake.get("c");
    const arrivals: number[] = [];
    let seen = 0;
    const step = (ms: number) => {
      for (let left = ms; left > 0; left -= 1) {
        clock += 1;
        fake.advance(1);
        for (const timer of timers.filter((t) => t.at <= clock)) {
          timers.splice(timers.indexOf(timer), 1);
          timer.run();
        }
      }
      fake.tickAll();
      const got = c.videoIns[0]?.frames.length ?? 0;
      for (; seen < got; seen += 1) arrivals.push(clock);
    };
    // About 1.1 Mbps of main (L1T3 at 30 fps) into a 250 kbps link for 4 s:
    // the relay paces it to the budget it measures, and asks for keyframes.
    const pattern: FramesLayer[] = [0, 2, 1, 2];
    const size = [6_000, 4_000, 3_000];
    let seq = 1;
    let lastT0 = 1;
    fake.emit("a", encoded(seq, { key: true, bytes: 12_000 }));
    // The sender answers keyframe asks (per rung) with its next frame, as the encoder does.
    const encoder = fake.get("a").encoders[0] as FakeEncoder;
    const asked = [0, 0];
    const keyAsked = (rung: 0 | 1) => {
      const calls = encoder.requestKey.mock.calls;
      const hit = calls.slice(asked[rung]).some(([r]) => (r ?? 0) === rung);
      if (hit) asked[rung] = calls.length;
      return hit;
    };
    const main = () => {
      seq += 1;
      if (keyAsked(0)) {
        fake.emit("a", encoded(seq, { key: true, bytes: 12_000 }));
        lastT0 = seq;
        return;
      }
      const layer = pattern[seq % 4] as FramesLayer;
      fake.emit("a", encoded(seq, { layer, ref: lastT0, bytes: size[layer] }));
      if (layer === 0) lastT0 = seq;
    };
    for (let n = 0; n < 120; n += 1) {
      step(33);
      main();
    }
    // What waits in the shaper's FIFO at the switch: above the T0 drop line of
    // the budget this link adapted to (its 4 KiB floor at 250 kbps).
    const waiting = () =>
      [
        ...(
          hooks.link("c") as unknown as { queuedBytes: Map<unknown, number> }
        ).queuedBytes.values(),
      ].reduce((sum, bytes) => sum + bytes, 0);
    const queued = waiting();
    expect(queued).toBeGreaterThan(FRAMES_TUNING.budgetMinBytes * FRAMES_TUNING.dropAbove[0]);
    // c asks for small. The encoder opens it about a second later (seqs start at 1);
    // until then main goes on and its bytes stay queued.
    c.carrier.setView("a", SMALL_TILE);
    const before = c.videoIns[0]!.frames.length;
    const switchAt = clock;
    for (let n = 0; n < 30; n += 1) {
      step(33);
      main();
    }
    const backlog = waiting();
    expect(backlog).toBeGreaterThan(FRAMES_TUNING.budgetMinBytes * FRAMES_TUNING.dropAbove[0]);
    // The small keyframe and its deltas go out while that backlog still waits.
    let small = 0;
    const openAt = clock;
    let smallT0 = 1;
    fake.emit("a", smallFrame(++small, { key: true }));
    for (let n = 0; n < 45; n += 1) {
      step(33);
      main();
      small += 1;
      if (keyAsked(1)) {
        fake.emit("a", smallFrame(small, { key: true }));
        smallT0 = small;
        continue;
      }
      const layer = pattern[small % 4] as FramesLayer;
      fake.emit("a", smallFrame(small, { layer, ref: smallT0 }));
      if (layer === 0) smallT0 = small;
    }
    const videoIn = c.videoIns[0]!;
    const smallAt = videoIn.pushedRungs.findIndex((rung, at) => at >= before && rung === 1);
    expect(smallAt).toBeGreaterThan(-1);
    // Main frames queued before the key still arrive first and keep the picture
    // moving (a browser cannot take queued bytes back); the keyframe follows soon.
    expect(arrivals[smallAt]! - openAt).toBeLessThan(FRAMES_TUNING.stallCameraMs);
    // No main frame follows small, and small goes on.
    expect(videoIn.pushedRungs.slice(smallAt).filter((rung) => rung === 1).length).toBeGreaterThan(
      3,
    );
    expect(videoIn.pushedRungs.slice(smallAt)).not.toContain(0);
    // A new receiver (seqs from 1) hands the keyframe and a delta, with a gap under the shortest stall watch.
    const handed: Array<{ seq: number; at: number }> = [];
    let now = 0;
    const receiver = new FramesReceiver({
      idx: 1,
      sendControl: () => {},
      decode: (frame) => handed.push({ seq: frame.seq, at: now }),
    });
    receiver.announce({ sender: "a", w: 320, h: 180, codec: 0 }, 0);
    videoIn.frames.forEach((frame, at) => {
      if (at < smallAt || videoIn.pushedRungs[at] !== 1) return;
      now = arrivals[at] as number;
      receiver.push(frame, now);
    });
    expect(handed.length).toBeGreaterThan(2);
    expect(handed[0]!.seq).toBe(1);
    expect(handed[1]!.at - handed[0]!.at).toBeLessThan(
      FRAMES_TUNING.stallCameraMs * FRAMES_TUNING.stallJitter[0],
    );
    // No gap in what c got, around the switch, as long as the stall watch's limit.
    const around = arrivals.filter((at) => at >= switchAt - 1_000);
    const gaps = around.slice(1).map((at, index) => at - (around[index] as number));
    expect(Math.max(...gaps)).toBeLessThan(FRAMES_TUNING.stallCameraMs);
  });

  it("sends a relay both rungs while its children want different ones", () => {
    const fake = tree(["a", "b", "c", "d"]);
    const b = fake.get("b");
    b.carrier.setRelay("a", ["c", "d"]);
    fake.get("d").trusted.set("a", "b");
    fake.get("d").carrier.viaChanged("a");
    fake.emit("a", encoded(1, { key: true }));
    fake.get("c").carrier.setView("a", SMALL_TILE);
    fake.emit("a", smallFrame(1, { key: true }));
    expect(b.carrier.relaying().rungs).toEqual({ c: [1], d: [0] });
    expect(b.carrier.relaying().askedUp).toBe("both");
    expect(fake.get("a").carrier.sending().rungs.b).toEqual([0, 1]);
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    fake.emit("a", smallFrame(2, { layer: 2, ref: 1 }));
    expect(fake.get("c").videoIns[0]?.pushedRungs).toEqual([0, 1, 1]);
    expect(fake.get("d").videoIns[0]?.pushedRungs).toEqual([0, 0]);
  });

  it("moves links back to main when the encoder stops the small rung on its own", () => {
    const fake = smallTree();
    const a = fake.get("a");
    const c = fake.get("c");
    a.encoders[0]?.onSmallStop();
    expect(a.carrier.sending()).toMatchObject({ small: false, rungs: { b: [0] } });
    // Main's keyframe reaches the child once small was quiet 500 ms, before the relay's gone check.
    fake.advance(600);
    fake.emit("a", encoded(3, { key: true }));
    expect(c.videoIns[0]?.pushedRungs.at(-1)).toBe(0);
    expect(c.videoIns[0]?.frames.at(-1)?.seq).toBe(3);
    // The relay hears no small rung any more while main goes on: its children get main too,
    // and keep their small want.
    for (let seq = 4; seq <= 7; seq += 1) {
      fake.advance(350);
      fake.emit("a", encoded(seq, { layer: 2, ref: 3 }));
    }
    fake.emit("a", encoded(8, { key: true }));
    fake.tickAll();
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    fake.emit("a", encoded(9, { layer: 2, ref: 8 }));
    expect(c.videoIns[0]?.frames.slice(-2).map((frame) => frame.seq)).toEqual([8, 9]);
    expect(c.videoIns[0]?.pushedRungs.at(-1)).toBe(0);
  });

  it("keeps a child on small when the source sends nothing on either rung for a while", () => {
    const fake = smallTree();
    const c = fake.get("c");
    fake.advance(2000);
    fake.tickAll();
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    fake.emit("a", smallFrame(2, { layer: 2, ref: 1 }));
    fake.advance(1000);
    fake.tickAll();
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    expect(c.videoIns[0]?.pushedRungs.at(-1)).toBe(1);
  });

  it("keeps a child on small after the source's link closed and came back", () => {
    const fake = smallTree();
    // The link to the source closes (the relay stays) and a new one opens.
    (fake.get("b").carrier as unknown as { dropSetup(id: string): void }).dropSetup("a");
    expect(fake.get("b").carrier.linkOpen("a")).toBe(false);
    fake.get("b").carrier.channelOpened("a");
    fake.get("a").carrier.channelOpened("b");
    fake.advance(2000);
    fake.tickAll();
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
  });

  it("gives small to a child that asks again soon after the relay stopped asking for it", () => {
    const fake = smallTree();
    const c = fake.get("c");
    c.carrier.setView("a", BIG_TILE);
    expect(fake.get("b").carrier.relaying().askedUp).toBe("main");
    fake.advance(1000);
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    c.carrier.setView("a", SMALL_TILE);
    fake.advance(1000);
    fake.emit("a", encoded(3, { layer: 2, ref: 1 }));
    fake.tickAll();
    fake.emit("a", smallFrame(3, { key: true }));
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    expect(c.videoIns[0]?.pushedRungs.at(-1)).toBe(1);
  });

  it("asks for the small rung on a slow link, then says to go direct when already on it", () => {
    const fake = tree();
    const c = fake.get("c");
    fake.emit("a", encoded(1, { key: true }));
    expect(c.carrier.slow("a")).toBe("small");
    expect(rungWants(fake, "c", "b")).toEqual(["small"]);
    expect(c.carrier.slow("a")).toBe("direct");
    // Back to main once the hold is over.
    fake.advance(FRAMES_TUNING.rungSlowHoldMs);
    fake.tickAll();
    expect(rungWants(fake, "c", "b")).toEqual(["small", "main"]);
    expect(c.carrier.slow("nobody")).toBe("direct");
  });

  it("asks for the small rung in low-data mode", () => {
    const fake = tree();
    const c = fake.get("c");
    fake.emit("a", encoded(1, { key: true }));
    c.lowData = true;
    fake.advance(1000);
    fake.tickAll();
    expect(rungWants(fake, "c", "b")).toEqual(["small"]);
  });

  it("starts a new stream on the small rung when the view is known before it arrives", () => {
    const fake = tree();
    fake.get("c").carrier.setView("a", SMALL_TILE);
    fake.emit("a", encoded(1, { key: true }));
    expect(rungWants(fake, "c", "b")).toEqual(["small"]);
    expect(fake.get("b").carrier.relaying().askedUp).toBe("both");
  });
});

/** A 1080p screen as `getDisplayMedia` gives it. */
function screen(id: string, width = 1920, height = 1080): MediaStreamTrack {
  return { kind: "video", id, getSettings: () => ({ width, height }) } as MediaStreamTrack;
}

/** One encoded frame of a share: rung 2 at the share's size. */
function shareFrame(seq: number, options: Parameters<typeof encoded>[1] = {}): FramesEncodedFrame {
  return { ...encoded(seq, options), rung: 2, width: 1280, height: 720 };
}

describe("MeetFramesCarrier screen share (#2639)", () => {
  it("encodes a live share instead of the camera, with the share's own rung and codec choice", () => {
    const fake = tree();
    const a = fake.get("a");
    expect(a.carrier.sendingKind()).toBe("camera");
    a.share = { track: screen("a-screen"), ceilingHeight: 720, lowData: false };
    fake.tickAll();
    expect(a.carrier.sendingKind()).toBe("share");
    expect(a.encoders[0]?.stop).toHaveBeenCalled();
    const encoder = a.encoders[1] as FakeEncoder;
    expect(encoder.attach).toHaveBeenCalledWith(a.share.track);
    expect(encoder.share).toEqual({
      rung: 2,
      maxWidth: FRAMES_SHARE_TUNING.maxLongEdge,
      maxHeight: 720,
      framerate: FRAMES_SHARE_TUNING.framerate,
      bitrate: FRAMES_SHARE_TUNING.bitrate,
      contentHint: "detail",
      repeatIdleMs: FRAMES_SHARE_TUNING.repeatIdleMs,
    });
    // Its own codec choice: one size, the share's frame interval; it hears the receivers.
    expect(a.shareTuning?.mainSize).toEqual({
      width: FRAMES_SHARE_TUNING.maxLongEdge,
      height: 720,
    });
    expect(a.shareTuning?.framerate).toBe(FRAMES_SHARE_TUNING.framerate);
    // The camera's frame-time gate (#2961) stays off the share: its gate keeps 40%.
    expect(a.shareTuning?.gateShareOfInterval).toBe(0.4);
    expect(a.shareSender?.sourceFps).toEqual([]);
    expect(a.shareSender?.receivers).toEqual([[0], [0]]);
    expect(a.carrier.sendBitrate()).toBe(FRAMES_SHARE_TUNING.bitrate);
    expect(a.carrier.sending().kind).toBe("share");
    fake.emit("a", shareFrame(1, { key: true }));
    expect(a.shareSender?.frames).toBe(1);
    expect(a.sender.frames).toBe(0);
    expect(sentControl(fake.sentOn("a", "b", "vctl"))).toContainEqual(
      expect.objectContaining({ t: "stream", sender: "a", kind: "share", rung: 2 }),
    );
    expect(sentHeaders(fake.sentOn("a", "b", "vkey")).map((head) => head.seq)).toContain(1);
  });

  it("starts the stream over at the relay and the child when the camera turns into a share", () => {
    const fake = tree();
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("a", encoded(2, { layer: 2, ref: 1 }));
    const child = fake.get("c");
    expect(child.videoIns).toHaveLength(1);
    fake.get("a").share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    // The new encoder's seqs start over.
    fake.emit("a", shareFrame(1, { key: true }));
    fake.emit("a", shareFrame(2, { layer: 2, ref: 1 }));
    // The relay closed the child's stream and opened it again, announced as a share.
    expect(sentControl(fake.sentOn("b", "c", "vctl"))).toContainEqual(
      expect.objectContaining({ t: "stream", sender: "a", kind: "share", rung: 2 }),
    );
    const videoIn = child.videoIns.at(-1) as FakeVideoIn;
    expect(videoIn.infos.at(-1)).toEqual(
      expect.objectContaining({ sender: "a", kind: "share", w: 1280, h: 720 }),
    );
    // The share's keyframe reached the child first on the restarted link.
    const shareFrames = videoIn.frames.slice(-2).map((frame) => [frame.seq, frame.key]);
    expect(shareFrames).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(child.carrier.progress("a", "b")?.kind).toBe("share");
  });

  it("goes back to the camera and its codec choice when the share ends", () => {
    const fake = tree();
    const a = fake.get("a");
    a.share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    const shareSender = a.shareSender as FakeSender;
    const close = vi.spyOn(shareSender, "close");
    a.share = null;
    fake.tickAll();
    expect(close).toHaveBeenCalled();
    expect(a.carrier.sendingKind()).toBe("camera");
    expect(a.encoders.at(-1)?.share).toBeUndefined();
    expect(a.encoders.at(-1)?.attach).toHaveBeenCalledWith(a.camera);
    expect(a.carrier.sendBitrate()).toBe(FRAMES_TUNING.mainBitrate);
  });

  it("restarts the share's encoder when its rung changes (low-data mode)", () => {
    const fake = tree();
    const a = fake.get("a");
    const track = screen("a-screen");
    a.share = { track, ceilingHeight: null, lowData: false };
    fake.tickAll();
    fake.tickAll();
    expect(a.encoders).toHaveLength(2);
    a.share = { track, ceilingHeight: 180, lowData: true };
    fake.tickAll();
    expect(a.encoders).toHaveLength(3);
    expect(a.encoders[2]?.share).toEqual(
      expect.objectContaining({
        maxHeight: 180,
        framerate: FRAMES_SHARE_TUNING.lowDataFramerate,
        bitrate: FRAMES_SHARE_TUNING.lowDataBitrate,
      }),
    );
  });

  it("keeps the small rung off while sharing, and back on for the camera", () => {
    const fake = tree();
    const a = fake.get("a");
    a.carrier.setSmall(true);
    a.share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    expect(a.encoders[1]?.setSmall).not.toHaveBeenCalled();
    a.carrier.setSmall(true);
    expect(a.encoders[1]?.setSmall).not.toHaveBeenCalled();
    a.share = null;
    fake.tickAll();
    expect(a.encoders[2]?.setSmall).toHaveBeenCalledWith(true);
  });

  it("a share whose encoder fails stays on direct video; the next share tries again", () => {
    const fake = tree();
    const a = fake.get("a");
    a.share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    expect(a.carrier.canSend()).toBe(true);
    a.encoders[1]?.onStop("error");
    expect(a.carrier.canSend()).toBe(false);
    expect(a.carrier.sending().encoding).toBe(false);
    fake.tickAll();
    expect(a.encoders).toHaveLength(2);
    // The camera is not touched by a failed share.
    a.share = null;
    fake.tickAll();
    expect(a.carrier.canSend()).toBe(true);
    a.share = { track: screen("a-screen-2"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    expect(a.carrier.canSend()).toBe(true);
    expect(a.encoders.at(-1)?.share).toBeDefined();
  });

  it("a share the codec choice leaves for RTP is not planned as frames", () => {
    const fake = tree();
    const a = fake.get("a");
    a.share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    (a.shareSender as FakeSender).choice = { carrier: "rtp" };
    expect(a.carrier.canSend()).toBe(false);
    // The camera's choice is untouched: after the share, the camera goes as frames again.
    a.share = null;
    fake.tickAll();
    expect(a.carrier.canSend()).toBe(true);
  });

  it("a camera codec switch never touches the share's encoder", async () => {
    const fake = tree();
    const a = fake.get("a");
    a.share = { track: screen("a-screen"), ceilingHeight: null, lowData: false };
    fake.tickAll();
    const switched = await a.sender.hooks.switchTo({ codec: 1, width: 960, height: 540 });
    expect(switched).toBe(false);
    expect(a.encoders[1]?.setStep).not.toHaveBeenCalled();
    a.sender.hooks.reopen(null);
    expect(a.encoders[1]?.stop).not.toHaveBeenCalled();
  });
});

describe("MeetFramesCarrier on the codec worker's frame channels (#2807)", () => {
  const flush = () => Promise.resolve();

  it("hands every link's vkey and vdelta to the worker and keeps vctl on the page", () => {
    const fake = tree(["a", "b", "c"], { worker: true });
    expect(fake.worker("b")?.openLinks).toBe(2);
    // Announces and hellos still go on the page's vctl.
    expect(sentControl(fake.sentOn("b", "c", "vctl"))).toContainEqual({ t: "hello" });
    fake.emit("a", encoded(1, { key: true }));
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([1]);
  });

  it("forwards in the worker for a relay that became one after its channels went there", () => {
    const fake = call(["a", "b", "c"], { worker: true });
    fake.get("a").carrier.setTargets(["b"], ["b"]);
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("a", encoded(2, { layer: 0, ref: 1 }));
    expect(sentHeaders(fake.sentOn("b", "c", "vkey"))).toEqual([]);
    // b becomes a relay parent later; c trusts it.
    fake.get("b").carrier.setRelay("a", ["c"]);
    fake.get("c").trusted.set("a", "b");
    fake.get("c").carrier.viaChanged("a");
    // The worker's fan has no keyframe yet: its ask reaches the sender over vctl.
    expect(fake.get("a").encoders[0]?.requestKey).toHaveBeenCalled();
    fake.emit("a", encoded(3, { layer: 0, ref: 2 }));
    expect(sentHeaders(fake.sentOn("b", "c", "vdelta"))).toEqual([]);
    fake.emit("a", encoded(4, { key: true }));
    fake.emit("a", encoded(5, { layer: 0, ref: 4 }));
    expect(seqsOf(fake.sentOn("b", "c", "vkey"))).toEqual([4]);
    expect(fake.get("c").videoIns[0]?.frames.map((frame) => frame.seq)).toEqual([4, 5]);
    // The relay's page never saw a frame: it decodes nothing.
    expect(fake.get("b").videoIns).toHaveLength(0);
  });

  it("drops frames of an index nobody routed", () => {
    const fake = tree(["a", "b", "c"], { worker: true });
    fake.get("c").trusted.delete("a");
    fake.get("c").carrier.viaChanged("a");
    fake.emit("a", encoded(1, { key: true }));
    // The relay still forwards; the child's worker has no route for it.
    expect(seqsOf(fake.sentOn("b", "c", "vkey"))).toEqual([1]);
    expect(fake.get("c").videoIns.every((videoIn) => videoIn.frames.length === 0)).toBe(true);
  });

  it("reports the relay's per-child counters and key asks from the worker", () => {
    const fake = tree(["a", "b", "c"], { worker: true });
    fake.emit("a", encoded(1, { key: true }));
    fake.emit("a", encoded(2, { layer: 0, ref: 1 }));
    fake.advance(300);
    fake.tickAll();
    const relaying = fake.get("b").carrier.relaying();
    expect(relaying.linkOut?.c?.["0"]).toMatchObject({ frames: 2, keys: 1 });
    expect(relaying.links).toEqual(["c"]);
    expect(fake.get("c").carrier.receiving().a).toMatchObject({ relay: "b" });
  });

  it("ends a child's rung switch at the relay once the worker sent it the new keyframe", async () => {
    const fake = tree(["a", "b", "c"], { worker: true });
    fake.emit("a", encoded(1, { key: true }));
    fake.get("c").carrier.setView("a", SMALL_TILE);
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([0, 1]);
    fake.emit("a", smallFrame(1, { key: true }));
    await flush();
    expect(fake.get("b").carrier.relaying().rungs.c).toEqual([1]);
    expect(fake.get("b").carrier.relaying().askedUp).toBe("small");
  });

  it("passes the child's key asks from the worker's receivers over vctl", () => {
    const hooks = new FramesFaultHooks({ random: () => 0 });
    const fake = tree(["a", "b", "c"], { worker: true, faults: { b: hooks } });
    fake.emit("a", encoded(1, { key: true }));
    const asks = () =>
      sentControl(fake.sentOn("c", "b", "vctl")).filter((message) => message.t === "key").length;
    const before = asks();
    // A T0 lost between relay and child: the receiver in c's worker waits for a keyframe and asks.
    hooks.setLoss(1, "c");
    fake.emit("a", encoded(2, { layer: 0, ref: 1 }));
    hooks.setLoss(0, "c");
    fake.emit("a", encoded(3, { layer: 0, ref: 2 }));
    // One ask per 500 ms: the start ask came with the announce.
    fake.advance(600);
    fake.tickAll();
    expect(asks()).toBeGreaterThan(before);
  });

  it("closes a link's channels in the worker and stops its forwards when the peer leaves", () => {
    const fake = tree(["a", "b", "c"], { worker: true });
    fake.emit("a", encoded(1, { key: true }));
    fake.get("b").carrier.peerLeft("c");
    expect(fake.worker("b")?.openLinks).toBe(1);
    expect(fake.sentOn("b", "c", "vkey")?.readyState).toBe("closed");
    const sent = fake.sentOn("b", "c", "vkey")?.sent.length;
    fake.emit("a", encoded(2, { key: true }));
    expect(fake.sentOn("b", "c", "vkey")?.sent.length).toBe(sent);
  });

  it("shapes outgoing pieces with the development fault hooks inside the worker", () => {
    const hooks = new FramesFaultHooks({ random: () => 0 });
    const fake = tree(["a", "b", "c"], { worker: true, faults: { b: hooks } });
    fake.emit("a", encoded(1, { key: true }));
    hooks.setLoss(1, "c");
    fake.emit("a", encoded(2, { layer: 0, ref: 1 }));
    // Every delta to c is lost; the keyframe channel never loses.
    expect(seqsOf(fake.sentOn("b", "c", "vdelta"))).toEqual([]);
    fake.emit("a", encoded(3, { key: true }));
    expect(seqsOf(fake.sentOn("b", "c", "vkey"))).toEqual([1, 3]);
  });

  it("leaves a link without frames when its transfer throws, and the other links on the worker", () => {
    const fake = tree(["a", "b", "c"], {
      worker: true,
      refuseTransfer: (node, peer) => node === "b" && peer === "c",
    });
    expect(fake.get("b").carrier.linkOpen("a")).toBe(true);
    expect(fake.get("b").carrier.linkOpen("c")).toBe(false);
    expect(fake.worker("b")?.openLinks).toBe(1);
  });
});

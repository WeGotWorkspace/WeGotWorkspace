import { describe, expect, it, vi } from "vitest";
import {
  browserSupportsHybrid,
  MeetRelayHybrid,
  type MeetRelayHybridDeps,
} from "@/meet-core/src/meet-relay-hybrid";

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";

function setup(over: Partial<MeetRelayHybridDeps> = {}) {
  const posted: Array<Record<string, unknown>> = [];
  const transforms: Array<Record<string, unknown>> = [];
  const keyCounts = new Map<RTCRtpSender, number>();
  const worker = {
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    terminate: vi.fn(),
    onmessage: null as ((event: MessageEvent) => void) | null,
  };
  const onChange = vi.fn();
  class Transform {
    constructor(_worker: never, options: Record<string, unknown>) {
      transforms.push(options);
    }
  }
  class Generator {
    readonly kind = "video";
    readyState: MediaStreamTrackState = "live";
    readonly writable = {} as WritableStream;
    stop() {
      this.readyState = "ended";
    }
  }
  const createWorker = vi.fn(() => worker);
  const deps: MeetRelayHybridDeps = {
    createWorker,
    Transform: Transform as unknown as MeetRelayHybridDeps["Transform"],
    Generator: Generator as unknown as MeetRelayHybridDeps["Generator"],
    keyRequests: async (sender) => keyCounts.get(sender) ?? 0,
    onChange,
    ...over,
  };
  const hybrid = new MeetRelayHybrid(deps);
  const fromWorker = (data: unknown) => worker.onmessage?.({ data } as MessageEvent);
  return { hybrid, posted, transforms, keyCounts, worker, onChange, fromWorker, createWorker };
}

const receiver = () => ({}) as RTCRtpReceiver;
const sender = () => ({}) as RTCRtpSender;

describe("browserSupportsHybrid", () => {
  it("forwards in Chromium only, and only with transforms and track generators", () => {
    expect(
      browserSupportsHybrid({ userAgent: CHROME, hasTransform: true, hasGenerator: true }),
    ).toBe(true);
    expect(
      browserSupportsHybrid({ userAgent: CHROME, hasTransform: false, hasGenerator: true }),
    ).toBe(false);
    expect(
      browserSupportsHybrid({ userAgent: CHROME, hasTransform: true, hasGenerator: false }),
    ).toBe(false);
    // Firefox and Safari keep re-encoding until their own measured run.
    expect(
      browserSupportsHybrid({ userAgent: SAFARI, hasTransform: true, hasGenerator: true }),
    ).toBe(false);
    expect(
      browserSupportsHybrid({ userAgent: FIREFOX, hasTransform: true, hasGenerator: true }),
    ).toBe(false);
  });
});

describe("MeetRelayHybrid transforms", () => {
  it("gives each receiver and sender one transform with its own token, and no worker before that", () => {
    const { hybrid, transforms, createWorker } = setup();
    expect(createWorker).not.toHaveBeenCalled();
    const rx = receiver();
    const tx = sender();
    hybrid.attachReceiver(rx);
    hybrid.attachReceiver(rx);
    hybrid.attachSender(tx);
    expect(transforms).toEqual([
      { role: "in", tok: "1" },
      { role: "out", tok: "2" },
    ]);
    expect((rx as unknown as { transform: unknown }).transform).toBeDefined();
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  it("cannot forward through a receiver or sender created without a transform", () => {
    const { hybrid } = setup();
    const rx = receiver();
    const tx = sender();
    expect(hybrid.canForward("kid", rx, tx)).toBe(false);
    hybrid.attachReceiver(rx);
    expect(hybrid.canForward("kid", rx, tx)).toBe(false);
    hybrid.attachSender(tx);
    expect(hybrid.canForward("kid", rx, tx)).toBe(true);
    expect(hybrid.canForward("kid", null, tx)).toBe(false);
  });
});

describe("MeetRelayHybrid children", () => {
  function attached() {
    const ctx = setup();
    const rx = receiver();
    const tx = sender();
    ctx.hybrid.attachReceiver(rx);
    ctx.hybrid.attachSender(tx);
    return { ...ctx, rx, tx };
  }

  it("binds tokens to people once and tells the worker what each child gets", () => {
    const { hybrid, posted, rx, tx } = attached();
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("arming");
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("arming");
    expect(posted).toEqual([
      { type: "bindIn", tok: "1", src: "speaker" },
      { type: "bindOut", tok: "2", kid: "kid" },
      { type: "kid", kid: "kid", src: "speaker", fw: true, seq: 1 },
    ]);
  });

  it("forwards only after the worker says it started, and starts over on every change", () => {
    const { hybrid, rx, tx, fromWorker, onChange } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "started", kid: "kid", seq: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("forwarding");
    expect(hybrid.setKid("kid", "speaker", rx, tx, false)).toBe("re-encode");
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("arming");
  });

  it("ignores a start for an older request after forwarding was turned off and on", () => {
    const { hybrid, rx, tx, fromWorker } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    hybrid.setKid("kid", "speaker", rx, tx, false);
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "started", kid: "kid", seq: 1 });
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("arming");
    fromWorker({ type: "started", kid: "kid", seq: 3 });
    expect(hybrid.setKid("kid", "speaker", rx, tx, true)).toBe("forwarding");
  });

  it("forgets a child's PLI count when it stops being forwarded", async () => {
    const { hybrid, rx, tx, fromWorker, keyCounts, posted } = attached();
    const forwarding = new Map([["kid", tx]]);
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "started", kid: "kid", seq: 1 });
    keyCounts.set(tx, 1);
    await hybrid.checkKeyRequests(forwarding);
    hybrid.setKid("kid", "speaker", rx, tx, false);
    keyCounts.set(tx, 5);
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "started", kid: "kid", seq: 3 });
    await hybrid.checkKeyRequests(forwarding);
    expect(posted.filter((m) => m.type === "pli")).toEqual([]);
  });

  it("ignores a start for a child that no longer wants forwarding", () => {
    const { hybrid, rx, tx, fromWorker } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    hybrid.setKid("kid", "speaker", rx, tx, false);
    fromWorker({ type: "started", kid: "kid", seq: 1 });
    expect(hybrid.setKid("kid", "speaker", rx, tx, false)).toBe("re-encode");
  });

  it("hands on a watchdog report once, for a child still forwarded", () => {
    const { hybrid, rx, tx, fromWorker, onChange } = attached();
    fromWorker({ type: "stalled", kid: "kid" });
    expect(hybrid.takeStalled("kid")).toBe(false);
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "stalled", kid: "kid" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(hybrid.takeStalled("kid")).toBe(true);
    expect(hybrid.takeStalled("kid")).toBe(false);
  });

  it("tells the worker once that a leaving child's slot encodes the camera again", () => {
    const { hybrid, rx, tx, posted } = attached();
    hybrid.cameraOn("kid");
    hybrid.setKid("kid", "speaker", rx, tx, true);
    hybrid.setKid("kid", "speaker", rx, tx, false);
    hybrid.cameraOn("kid");
    hybrid.cameraOn("kid");
    expect(posted.filter((m) => m.type === "camera")).toEqual([{ type: "camera", kid: "kid" }]);
  });

  it("keeps a child with another codec on re-encoding", () => {
    const { hybrid, rx, tx, fromWorker } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "codec", kid: "kid" });
    expect(hybrid.canForward("kid", rx, tx)).toBe(false);
  });

  it("makes one carrier per sender, hands its writable to the worker, and ends it", () => {
    const { hybrid, posted } = attached();
    const carrier = hybrid.carrier("speaker");
    expect(hybrid.carrier("speaker")).toBe(carrier);
    expect(posted.at(-1)).toMatchObject({ type: "carrier", src: "speaker" });
    hybrid.releaseSource("speaker");
    expect(carrier?.readyState).toBe("ended");
    expect(posted.at(-1)).toEqual({ type: "carrier", src: "speaker" });
  });

  it("turns a forwarded child's new PLI or FIR into a keyframe request", async () => {
    const { hybrid, rx, tx, fromWorker, keyCounts, posted } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    fromWorker({ type: "started", kid: "kid", seq: 1 });
    const forwarding = new Map([["kid", tx]]);
    keyCounts.set(tx, 3);
    await hybrid.checkKeyRequests(forwarding);
    expect(posted.filter((m) => m.type === "pli")).toEqual([]);
    keyCounts.set(tx, 4);
    await hybrid.checkKeyRequests(forwarding);
    expect(posted.filter((m) => m.type === "pli")).toEqual([{ type: "pli", kid: "kid" }]);
    await hybrid.checkKeyRequests(forwarding);
    expect(posted.filter((m) => m.type === "pli")).toHaveLength(1);
  });

  it("drops a child and stops the worker", () => {
    const { hybrid, rx, tx, posted, worker } = attached();
    hybrid.setKid("kid", "speaker", rx, tx, true);
    hybrid.dropKid("kid");
    hybrid.dropKid("kid");
    expect(posted.filter((m) => m.type === "dropKid")).toEqual([{ type: "dropKid", kid: "kid" }]);
    hybrid.stop();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("keeps the worker's last stats for the e2e", () => {
    const { hybrid, fromWorker } = attached();
    fromWorker({ type: "stats", kids: {}, inFrames: { speaker: 3 } });
    expect(hybrid.stats()).toEqual({ kids: {}, inFrames: { speaker: 3 } });
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FramesEncodeClient,
  type FramesEncodePort,
  type FramesStopReason,
} from "@/lib/rtc/frames/frames-encode-client";
import {
  createFramesEncodeHost,
  type FramesEncodeReply,
  type FramesEncodeRequest,
} from "@/lib/rtc/frames/frames-encode-host";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import {
  FakeFrame,
  fakeEncoderDeps,
  installFakeProcessor,
} from "@/lib/rtc/frames/frames-encoder.fixture";

const flush = async () => {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** The host on the far end of a fake port, as the codec worker would run it. */
function connect(accept?: (config: VideoEncoderConfig) => boolean) {
  const deps = fakeEncoderDeps(accept);
  const listeners = new Set<(event: MessageEvent) => void>();
  const sent: Array<{ message: FramesEncodeRequest; transfer: Transferable[] }> = [];
  const replies: Array<{ message: FramesEncodeReply; transfer?: Transferable[] }> = [];
  const host = createFramesEncodeHost((message, transfer) => {
    replies.push({ message, transfer });
    queueMicrotask(() => {
      for (const listener of listeners) listener({ data: message } as MessageEvent);
    });
  }, deps);
  const port: FramesEncodePort = {
    postMessage(message, transfer) {
      sent.push({ message, transfer });
      queueMicrotask(() => host.handle(message));
    },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  return { deps, host, port, sent, replies, client: new FramesEncodeClient(port) };
}

function fakeTrack() {
  const listeners = new Map<string, () => void>();
  const clone = { stop: vi.fn(), kind: "video", clone: undefined as unknown };
  const track = {
    kind: "video",
    stop: vi.fn(),
    clone: vi.fn(() => clone),
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  return { track: track as unknown as MediaStreamTrack, raw: track, clone, listeners };
}

function open(client: FramesEncodeClient) {
  const frames: FramesEncodedFrame[] = [];
  const stops: Array<[FramesStopReason, string | undefined]> = [];
  const stream = client.open({
    onFrame: (frame) => frames.push(frame),
    onStop: (reason, message) => stops.push([reason, message]),
  });
  return { stream, frames, stops };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FramesEncodeClient and host", () => {
  it("configures the encoder in the worker before any frame (warm)", async () => {
    const { client, deps } = connect();
    const { stream } = open(client);
    expect(await stream.ready).toEqual({ scalabilityMode: "L1T3", width: 960, height: 540 });
    expect(deps.encoders).toHaveLength(1);
    expect(deps.encoders[0].encoded).toHaveLength(0);
  });

  it("feeds camera frames from the page processor and hands encoded pieces back", async () => {
    const { controllers } = installFakeProcessor();
    const { client, deps, sent, replies } = connect();
    const { stream, frames } = open(client);
    const { track } = fakeTrack();
    stream.attach(track, "processor-main");
    await flush();
    const camera = new FakeFrame(1);
    controllers[0].enqueue(camera);
    await flush();
    const frameMessage = sent.find((s) => s.message.t === "enc-frame");
    expect(frameMessage?.transfer).toEqual([camera]);
    deps.encoders[0].output();
    await flush();
    expect(camera.closes).toBe(1);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ key: true, seq: 1 });
    const out = replies.find((r) => r.message.t === "enc-out");
    expect(out?.transfer).toEqual(frames[0].pieces);
  });

  it("gives the worker a clone and never the original track", async () => {
    const { controllers, tracks } = installFakeProcessor();
    const { client, deps, sent } = connect();
    const { stream } = open(client);
    const { track, raw, clone } = fakeTrack();
    stream.attach(track, "processor-worker");
    await flush();
    const message = sent.find((s) => s.message.t === "enc-track");
    expect(message?.transfer).toEqual([clone]);
    expect(tracks).toEqual([clone]);
    const camera = new FakeFrame(1);
    controllers[0].enqueue(camera);
    await flush();
    expect(deps.encoders[0].encoded).toHaveLength(1);
    expect(camera.closes).toBe(1);

    stream.stop();
    await flush();
    expect(clone.stop).toHaveBeenCalledTimes(1);
    expect(raw.stop).not.toHaveBeenCalled();
    expect(deps.encoders[0].state).toBe("closed");
  });

  it("stops when the camera track ends and frees the worker's encoder", async () => {
    installFakeProcessor();
    const { client, deps } = connect();
    const { stream, stops } = open(client);
    const { track, listeners } = fakeTrack();
    stream.attach(track, "processor-main");
    await flush();
    listeners.get("ended")?.();
    await flush();
    expect(stops).toEqual([["ended", undefined]]);
    expect(deps.encoders[0].state).toBe("closed");
    expect(listeners.has("ended")).toBe(false);
  });

  it("stops when the worker's clone ends", async () => {
    const { controllers } = installFakeProcessor();
    const { client } = connect();
    const { stream, stops } = open(client);
    stream.attach(fakeTrack().track, "processor-worker");
    await flush();
    controllers[0].close();
    await flush();
    expect(stops).toEqual([["ended", undefined]]);
  });

  it("reports a codec the browser cannot encode and starts no capture", async () => {
    const { controllers } = installFakeProcessor();
    const { client } = connect(() => false);
    const { stream, stops } = open(client);
    stream.attach(fakeTrack().track, "processor-main");
    expect(await stream.ready).toBeNull();
    await flush();
    expect(stops).toEqual([["error", "codec not supported"]]);
    expect(controllers).toHaveLength(0);
  });

  it("passes keyframe requests and reports stats", async () => {
    const { client, deps } = connect();
    const { stream } = open(client);
    await stream.ready;
    stream.requestKey();
    const stats = await stream.stats();
    expect(stats).toMatchObject({ state: "ready", keyRequests: 1, width: 960 });
    expect(deps.encoders).toHaveLength(1);
    stream.stop();
    expect(await stream.stats()).toBeNull();
  });

  it("switches the worker's encoder to another codec and answers each step (#2637)", async () => {
    const { client, deps } = connect(
      (config) => config.codec !== "vp09.00.10.08" || config.width !== 640,
    );
    const { stream } = open(client);
    await stream.ready;
    const [vp9, tooBig] = await Promise.all([
      stream.setStep({ codec: 1, width: 960, height: 540 }),
      stream.setStep({ codec: 1, width: 640, height: 360 }),
    ]);
    // The second step overtook the first, and this encoder refuses it.
    expect([vp9, tooBig]).toEqual([false, false]);
    expect(await stream.setStep({ codec: 1, width: 960, height: 540 })).toBe(true);
    stream.stop();
    expect(await stream.setStep({ codec: 0, width: 960, height: 540 })).toBe(false);
    expect(deps.encoders).toHaveLength(1);
  });

  it("answers a malformed step with false", () => {
    const replies: FramesEncodeReply[] = [];
    const host = createFramesEncodeHost((message) => replies.push(message), fakeEncoderDeps());
    host.handle({ t: "enc-step", id: 1, n: 3, codec: 9, width: 960, height: 540 });
    expect(replies).toEqual([{ t: "enc-step", id: 1, n: 3, ok: false }]);
  });

  it("calls onStop once and closes every stream on close", async () => {
    const { client, deps } = connect();
    const first = open(client);
    const second = open(client);
    await Promise.all([first.stream.ready, second.stream.ready]);
    client.close();
    first.stream.stop();
    await flush();
    expect(first.stops).toEqual([["stopped", undefined]]);
    expect(second.stops).toEqual([["stopped", undefined]]);
    expect(deps.encoders.every((encoder) => encoder.state === "closed")).toBe(true);
  });

  it("answers the worker capture probe", async () => {
    const { client } = connect();
    expect(await client.probeWorkerCapture()).toBe(false);
    installFakeProcessor();
    expect(await client.probeWorkerCapture()).toBe(true);
  });
});

describe("createFramesEncodeHost", () => {
  it("leaves other messages to the decode half", () => {
    const host = createFramesEncodeHost(() => undefined, fakeEncoderDeps());
    expect(host.handle({ t: "dec-start", id: 1 })).toBe(false);
    expect(host.handle(null)).toBe(false);
    expect(host.handle("enc-start")).toBe(false);
  });

  it("closes a frame it cannot use", () => {
    const host = createFramesEncodeHost(() => undefined, fakeEncoderDeps());
    const noStream = new FakeFrame(1);
    expect(host.handle({ t: "enc-frame", id: 5, frame: noStream, capture: 1 })).toBe(true);
    const badId = new FakeFrame(2);
    host.handle({ t: "enc-frame", id: -1, frame: badId, capture: 1 });
    const unknown = new FakeFrame(3);
    host.handle({ t: "enc-nope", id: 1, frame: unknown });
    expect([noStream, badId, unknown].map((frame) => frame.closes)).toEqual([1, 1, 1]);
  });

  it("stops a clone it cannot use", () => {
    const host = createFramesEncodeHost(() => undefined, fakeEncoderDeps());
    const clone = { stop: vi.fn() };
    host.handle({ t: "enc-track", id: 3, track: clone });
    expect(clone.stop).toHaveBeenCalledTimes(1);
  });

  it("passes a share's rung, frame rate and hint on, and drops values it does not know (#2639)", async () => {
    const deps = fakeEncoderDeps();
    const host = createFramesEncodeHost(() => undefined, deps);
    host.handle({
      t: "enc-start",
      id: 1,
      rung: 2,
      framerate: 8,
      contentHint: "detail",
      maxWidth: 3840,
      maxHeight: 720,
    });
    host.handle({ t: "enc-start", id: 2, rung: 1, framerate: 1000, contentHint: "<script>" });
    await flush();
    expect(deps.encoders[0].configs[0]).toMatchObject({ framerate: 8, contentHint: "detail" });
    expect(deps.encoders[1].configs[0]).toMatchObject({ framerate: 30 });
    expect(deps.encoders[1].configs[0].contentHint).toBeUndefined();
    host.close();
  });

  it("refuses a second stream with the same id and stops all on close", async () => {
    const replies: FramesEncodeReply[] = [];
    const deps = fakeEncoderDeps();
    const host = createFramesEncodeHost((message) => replies.push(message), deps);
    host.handle({ t: "enc-start", id: 1 });
    host.handle({ t: "enc-start", id: 1 });
    await flush();
    expect(replies.map((r) => r.t)).toEqual(["enc-error", "enc-ready"]);
    host.close();
    expect(deps.encoders[0].state).toBe("closed");
  });
  it("starts a later stream's seqs after the last one sent on each rung (#2761)", async () => {
    const replies: FramesEncodeReply[] = [];
    const deps = fakeEncoderDeps();
    const host = createFramesEncodeHost((message) => replies.push(message), deps);
    host.handle({ t: "enc-start", id: 1 });
    host.handle({ t: "enc-small", id: 1, on: true });
    await flush();
    for (const capture of [1, 2]) {
      host.handle({ t: "enc-frame", id: 1, frame: new FakeFrame(capture), capture });
      deps.encoders[0].output();
      deps.encoders[1].output();
    }
    host.handle({ t: "enc-stop", id: 1 });
    host.handle({ t: "enc-start", id: 2 });
    host.handle({ t: "enc-small", id: 2, on: true });
    await flush();
    host.handle({ t: "enc-frame", id: 2, frame: new FakeFrame(3), capture: 3 });
    deps.encoders[2].output();
    deps.encoders[3].output();
    const seqs = replies.flatMap((reply) =>
      reply.t === "enc-out" ? [[reply.id, reply.frame.rung, reply.frame.seq]] : [],
    );
    expect(seqs).toEqual([
      [1, 0, 1],
      [1, 1, 1],
      [1, 0, 2],
      [1, 1, 2],
      [2, 0, 3],
      [2, 1, 3],
    ]);
    host.close();
  });
});

describe("FramesEncodeClient and host: the small rung (#2638)", () => {
  it("opens the small rung, encodes each camera frame on both and tags the rung", async () => {
    const { controllers } = installFakeProcessor();
    const { client, deps } = connect();
    const { stream, frames } = open(client);
    await stream.ready;
    stream.setSmall(true);
    await flush();
    expect(deps.encoders).toHaveLength(2);
    expect(deps.encoders[1].configs[0]).toMatchObject({ width: 320, height: 180 });
    stream.attach(fakeTrack().track, "processor-main");
    await flush();
    const camera = new FakeFrame(1);
    controllers[0].enqueue(camera);
    await flush();
    deps.encoders[0].output();
    deps.encoders[1].output();
    await flush();
    expect(frames.map((frame) => [frame.rung, frame.width])).toEqual([
      [0, 960],
      [1, 320],
    ]);
    expect(camera.closes).toBe(1);
    expect(camera.clones[0]?.closes).toBe(1);

    stream.requestKey(1);
    await flush();
    controllers[0].enqueue(new FakeFrame(2));
    await flush();
    expect(deps.encoders[0].encoded.at(-1)?.keyFrame).toBe(false);
    expect(deps.encoders[1].encoded.at(-1)?.keyFrame).toBe(true);

    const stats = await stream.stats();
    expect(stats?.small).toMatchObject({ width: 320, height: 180, framesIn: 2 });
    stream.setSmall(false);
    await flush();
    expect(deps.encoders[1].state).toBe("closed");
    expect((await stream.stats())?.small).toBeNull();
  });

  it("tells the page when the small rung stopped on its own", async () => {
    const { client } = connect((config) => config.width > 320);
    const smallStops: string[] = [];
    const stream = client.open({ onFrame: () => {}, onSmallStop: (m) => smallStops.push(m) });
    await stream.ready;
    stream.setSmall(true);
    await flush();
    expect(smallStops).toEqual(["codec not supported"]);
  });
});

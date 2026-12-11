import { describe, expect, it, vi } from "vitest";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import { FramesDecodeClient, type FramesWorkerPort } from "@/lib/rtc/frames/frames-decode-client";
import {
  FramesDecodeWorkerCore,
  type FramesDecodeFromWorker,
  type FramesDecodeToWorker,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";
import {
  createMainGeneratorRenderer,
  FramesGeneratorWriter,
  type FramesRenderer,
} from "@/lib/rtc/frames/frames-render";
import { FRAMES_VIDEO_IN_CLOSE_WAIT_MS, FramesVideoIn } from "@/lib/rtc/frames/frames-video-in";
import {
  encodeFramePieces,
  FRAMES_NO_REF,
  type FramesFrameMeta,
  type FramesLayer,
} from "@/lib/rtc/frames/frames-wire";
import {
  FakeFrameLedger,
  fakeDecoderDeps,
  fakeGenerator,
} from "@/lib/rtc/frames/test-utils/frames-fakes";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A worker port that runs the core in this thread, as structured clone would. */
function inMemoryWorker(ledger: FakeFrameLedger, options: { workerGenerator?: boolean } = {}) {
  const generators: ReturnType<typeof fakeGenerator>[] = [];
  const transfers: Transferable[][] = [];
  const toPage: FramesDecodeFromWorker[] = [];
  const { deps, decoders } = fakeDecoderDeps(ledger);
  const port: FramesWorkerPort = {
    onmessage: null,
    postMessage: (message: FramesDecodeToWorker, transfer: Transferable[]) => {
      transfers.push(transfer);
      core.handle(message);
    },
    terminate: () => {},
  };
  const core = new FramesDecodeWorkerCore({
    decoder: deps,
    createGenerator: options.workerGenerator
      ? () => {
          const generator = fakeGenerator();
          generators.push(generator);
          return generator;
        }
      : null,
    post: (message) => {
      toPage.push(message);
      port.onmessage?.({ data: message } as MessageEvent<FramesDecodeFromWorker>);
    },
  });
  return { port, core, decoders, generators, transfers, toPage };
}

function pageRenderer(ledger: FakeFrameLedger) {
  const generator = fakeGenerator();
  const writer = new FramesGeneratorWriter(generator.writable);
  const renderer: FramesRenderer = {
    path: "generator-main",
    track: generator.track,
    stats: writer.stats,
    write: (frame) => writer.write(frame),
    close: () => writer.close(),
  };
  return { renderer, generator, ledger };
}

/** `L1T3` meta from the last keyframe at `keyAt`. */
function meta(seq: number, keyAt: number): FramesFrameMeta {
  const at = seq - keyAt;
  const phase = at % 4;
  const layer: FramesLayer = phase === 0 ? 0 : phase === 2 ? 1 : 2;
  const key = at === 0;
  return {
    key,
    configChange: false,
    layer: key ? 0 : layer,
    codec: 0,
    stream: 4,
    rung: 0,
    seq,
    ref: key ? FRAMES_NO_REF : layer === 0 ? seq - 4 : layer === 1 ? seq - 2 : seq - 1,
    capture: 1_700_000_000_000 + seq * 33,
  };
}

const INFO = { sender: "alice", codec: 0 as const, w: 960, h: 540 };

describe("FramesDecodeClient and FramesDecodeWorkerCore", () => {
  it("answers the probe with whether the worker has VideoTrackGenerator", async () => {
    const ledger = new FakeFrameLedger();
    expect(await new FramesDecodeClient(inMemoryWorker(ledger).port).probe()).toBe(false);
    const withVtg = inMemoryWorker(ledger, { workerGenerator: true });
    expect(await new FramesDecodeClient(withVtg.port).probe()).toBe(true);
  });

  it("copies frame bytes into a buffer of their own before transferring them", () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const client = new FramesDecodeClient(worker.port);
    const id = client.open("page", { onFrame: (frame) => frame.close(), onError: () => {} });
    const piece = new ArrayBuffer(40);
    const data = new Uint8Array(piece, 32);
    client.decode(id, {
      key: true,
      configChange: false,
      codec: 0,
      seq: 0,
      capture: 1,
      data,
      width: 960,
      height: 540,
    });
    const sent = worker.transfers.at(-1)?.[0];
    expect(sent).toBeInstanceOf(ArrayBuffer);
    expect(sent).not.toBe(piece);
    expect((sent as ArrayBuffer).byteLength).toBe(8);
  });

  it("closes frames and stops tracks that arrive for a closed slot", () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const client = new FramesDecodeClient(worker.port);
    let stopped = false;
    const frame = ledger.frame();
    worker.port.onmessage?.({ data: { t: "frame", id: 9, frame } } as MessageEvent);
    worker.port.onmessage?.({
      data: {
        t: "track",
        id: 9,
        track: {
          stop: () => {
            stopped = true;
          },
        },
      },
    } as MessageEvent);
    expect(ledger.open).toBe(0);
    expect(stopped).toBe(true);
    client.terminate();
  });

  it("reports a render error when the worker has no VideoTrackGenerator", () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: false });
    const errors: string[] = [];
    new FramesDecodeClient(worker.port).open("generator", { onError: (why) => errors.push(why) });
    expect(errors).toEqual(["render"]);
  });

  it("reports a render error when VideoTrackGenerator throws", () => {
    const ledger = new FakeFrameLedger();
    const errors: string[] = [];
    const port: FramesWorkerPort = {
      onmessage: null,
      postMessage: (message) => core.handle(message),
      terminate: () => {},
    };
    const core = new FramesDecodeWorkerCore({
      decoder: fakeDecoderDeps(ledger).deps,
      createGenerator: () => {
        throw new Error("not here");
      },
      post: (message) => port.onmessage?.({ data: message } as MessageEvent),
    });
    new FramesDecodeClient(port).open("generator", { onError: (why) => errors.push(why) });
    expect(errors).toEqual(["render"]);
    expect(core.openStreams).toBe(0);
  });
});

describe("FramesVideoIn", () => {
  it("lets the worker write into the page generator's writable when it transfers (#2640)", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const generator = fakeGenerator();
    let pageWrites = 0;
    const renderer: FramesRenderer = {
      path: "generator-main",
      track: generator.track,
      stats: { written: 0, dropped: 0 },
      write: (frame) => {
        pageWrites += 1;
        frame.close();
      },
      takeWritable: () => generator.writable,
      close: () => {},
    };
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-main",
      idx: 4,
      sendControl: () => {},
      now: () => 0,
      createRenderer: () => renderer,
    });
    expect(worker.transfers[0]).toEqual([generator.writable]);
    videoIn.announce(INFO);
    for (let seq = 0; seq < 5; seq += 1) {
      const frame = meta(seq, 0);
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) });
      await settle();
    }
    expect(generator.taken).toHaveLength(5);
    expect(pageWrites).toBe(0);
    expect(worker.toPage.some((message) => message.t === "frame")).toBe(false);
    // The page's own stats stay at 0, so progress counts the frames handed over.
    expect(videoIn.progress).toBe(5);
    videoIn.close();
    expect(worker.core.openStreams).toBe(0);
    expect(ledger.open).toBe(0);
  });

  describe("closing a stream the worker writes into (#2822)", () => {
    /** A video-in whose worker writes into a generator that holds each write until released. */
    function heldWrites() {
      const ledger = new FakeFrameLedger();
      const worker = inMemoryWorker(ledger);
      const generator = fakeGenerator({ hold: true });
      const events: string[] = [];
      const renderer: FramesRenderer = {
        path: "generator-main",
        track: generator.track,
        stats: { written: 0, dropped: 0 },
        write: (frame) => frame.close(),
        takeWritable: () => generator.writable,
        close: () => {
          events.push(`stop after ${generator.taken.length} taken`);
        },
      };
      const videoIn = new FramesVideoIn({
        client: new FramesDecodeClient(worker.port),
        path: "generator-main",
        idx: 4,
        sendControl: () => {},
        now: () => 0,
        createRenderer: () => renderer,
      });
      videoIn.announce(INFO);
      const push = (seq: number) => {
        const frame = meta(seq, 0);
        const pieces = encodeFramePieces(frame, new Uint8Array(10));
        videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) });
      };
      const release = () => generator.releaseAll();
      return { ledger, worker, generator, events, videoIn, push, release };
    }

    it("stops the generator only after the frames on their way reached it", async () => {
      const { ledger, worker, generator, events, videoIn, push, release } = heldWrites();
      push(0);
      await settle();
      push(1);
      await settle();
      // Held by the generator: not taken yet.
      expect(generator.taken).toHaveLength(0);
      videoIn.close();
      await settle();
      // Frames are still on their way: the generator keeps running.
      expect(events).toEqual([]);
      for (let round = 0; round < 4; round += 1) {
        release();
        await settle();
      }
      expect(events).toEqual([`stop after ${generator.taken.length} taken`]);
      expect(generator.taken.length).toBeGreaterThan(0);
      expect(worker.core.openStreams).toBe(0);
      expect(ledger.open).toBe(0);
    });

    it("stops the generator after a second when the worker never answers", async () => {
      vi.useFakeTimers();
      try {
        const { events, videoIn, push } = heldWrites();
        push(0);
        await vi.advanceTimersByTimeAsync(0);
        videoIn.close();
        await vi.advanceTimersByTimeAsync(FRAMES_VIDEO_IN_CLOSE_WAIT_MS - 1);
        expect(events).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(events).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops the generator at once when the worker is gone", async () => {
      const { worker, events, videoIn, push } = heldWrites();
      push(0);
      await settle();
      worker.port.onerror?.({} as ErrorEvent);
      videoIn.close();
      expect(events).toHaveLength(1);
    });
  });

  it("hands its frame path to the codec worker when that reads the link (#2807)", () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: true });
    const calls: string[] = [];
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-worker",
      idx: 4,
      sendControl: () => {},
      now: () => 0,
      workerPath: (slot, first) => {
        calls.push(`open ${slot} ${first.idx} ${first.rung}`);
        return {
          handed: 12,
          spanned: 20,
          shownRung: 0,
          rungStats: {},
          idxOf: () => 4,
          rungs: () => [0],
          announce: (_info, rung, idx) => calls.push(`announce ${rung} ${idx}`),
          push: () => calls.push("push"),
          want: (rung) => calls.push(`want ${rung}`),
          dropRung: (rung) => calls.push(`drop ${rung}`),
          decoderError: () => calls.push("error"),
          tick: () => calls.push("tick"),
          close: () => calls.push("close"),
        };
      },
    });
    videoIn.announce(INFO, 0, 4);
    videoIn.want(1);
    videoIn.tick();
    expect(videoIn.progress).toBe(12);
    expect(videoIn.sent).toBe(20);
    videoIn.close();
    expect(calls).toEqual(["open 1 4 0", "announce 0 4", "want 1", "tick", "close"]);
    // The page never handed a frame over itself.
    expect(worker.transfers.flat()).toEqual([]);
    expect(worker.core.openStreams).toBe(0);
  });

  it("falls back to page writes when the writable cannot be transferred", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const post = worker.port.postMessage;
    worker.port.postMessage = (message, transfer) => {
      if (message.t === "open" && message.output === "writable") {
        throw new DOMException("no transfer", "DataCloneError");
      }
      post(message, transfer);
    };
    const generator = fakeGenerator();
    class FakeMstg {
      readonly kind = "video";
      readonly writable = generator.writable;
      stop() {}
    }
    const renderer = createMainGeneratorRenderer(
      FakeMstg as unknown as Parameters<typeof createMainGeneratorRenderer>[0],
    );
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-main",
      idx: 4,
      sendControl: () => {},
      now: () => 0,
      createRenderer: () => renderer,
    });
    videoIn.announce(INFO);
    for (let seq = 0; seq < 3; seq += 1) {
      const frame = meta(seq, 0);
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) });
      await settle();
    }
    expect(generator.taken).toHaveLength(3);
    expect(renderer.stats.written).toBe(3);
    expect(videoIn.progress).toBe(3);
    videoIn.close();
    expect(ledger.open).toBe(0);
  });

  it("decodes on the worker generator path and hands its track to the page", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: true });
    const sent: string[] = [];
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-worker",
      idx: 4,
      sendControl: (text) => sent.push(text),
      now: () => 0,
    });
    expect(videoIn.renderer).toBeNull();
    expect(await videoIn.track).toBe(worker.generators[0].track);
    videoIn.announce(INFO);
    expect(parseFramesControl(sent[0])).toEqual({ t: "key", idx: 4 });
    for (let seq = 0; seq < 8; seq += 1) {
      const frame = meta(seq, 0);
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) });
      await settle();
    }
    expect(worker.generators[0].taken).toHaveLength(8);
    videoIn.close();
    expect(worker.core.openStreams).toBe(0);
    expect(ledger.open).toBe(0);
  });

  it("shows the old rung until the wanted rung's keyframe, through one decoder (#2638)", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: true });
    const sent: string[] = [];
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-worker",
      idx: 4,
      sendControl: (text) => sent.push(text),
      now: () => 0,
    });
    const push = async (seq: number, keyAt: number, rung: 0 | 1) => {
      const frame = { ...meta(seq, keyAt), rung };
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) }, rung);
      await settle();
    };
    videoIn.announce(INFO);
    for (let seq = 0; seq < 4; seq += 1) await push(seq, 0, 0);
    await settle();
    expect(videoIn.shownRung).toBe(0);
    // The small rung arrives at its own index, with its own seq space.
    videoIn.want(1);
    videoIn.announce({ ...INFO, w: 320, h: 180 }, 1, 5);
    expect(videoIn.idxOf(1)).toBe(5);
    expect(parseFramesControl(sent.at(-1) as string)).toEqual({ t: "key", idx: 5 });
    await push(4, 0, 0);
    await push(1, 0, 1); // a delta before the small keyframe: kept back
    await push(5, 0, 0);
    await settle();
    expect(videoIn.shownRung).toBe(0);
    expect(worker.generators[0].taken).toHaveLength(6);
    await push(0, 0, 1); // the small keyframe: the decoder configures for 320x180
    await push(6, 0, 0); // main goes on for a moment: dropped
    await push(2, 0, 1);
    await settle();
    expect(videoIn.shownRung).toBe(1);
    const decoder = worker.decoders[0];
    expect(decoder.configs.at(-1)).toMatchObject({ codedWidth: 320, codedHeight: 180 });
    // Small key, the delta that waited for it, and the next delta.
    expect(worker.generators[0].taken).toHaveLength(9);
    // The main rung's receiver is closed: it asks for nothing any more.
    expect(videoIn.rungs()).toEqual([1]);
    expect(videoIn.progress).toBe(9);
    videoIn.close();
    expect(ledger.open).toBe(0);
  });

  it("counts the sender's frames the handed ones span, from their seq steps (#2727)", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: true });
    let now = 0;
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-worker",
      idx: 4,
      sendControl: () => {},
      now: () => now,
    });
    // Frames 66 ms apart: each missing seq is given up on after the 40 ms wait.
    const push = async (seq: number, rung: 0 | 1, keyAt = 0) => {
      const frame = { ...meta(seq, keyAt), rung };
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) }, rung);
      now += 66;
      videoIn.tick();
      await settle();
    };
    videoIn.announce(INFO);
    // The relay thins L1T3 to T0 and T1 for this link: every other seq comes.
    for (let seq = 0; seq <= 14; seq += 2) await push(seq, 0);
    expect(videoIn.progress).toBe(8);
    expect(videoIn.sent).toBe(1 + 7 * 2);
    // A switch to the small rung, with its own seq space, counts as one frame.
    videoIn.want(1);
    videoIn.announce({ ...INFO, w: 320, h: 180 }, 1, 5);
    await push(0, 1);
    await push(1, 1);
    expect(videoIn.shownRung).toBe(1);
    expect(videoIn.progress).toBe(10);
    expect(videoIn.sent).toBe(15 + 1 + 1);
    videoIn.close();
  });

  it("decodes a keyframe of another rung that came before the shown rung was idle, on tick (#2638)", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger, { workerGenerator: true });
    let now = 0;
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-worker",
      idx: 5,
      rung: 1,
      sendControl: () => {},
      now: () => now,
    });
    const push = async (seq: number, rung: 0 | 1) => {
      const frame = { ...meta(seq, 0), rung };
      const pieces = encodeFramePieces(frame, new Uint8Array(10));
      videoIn.push({ ...frame, data: new Uint8Array(pieces[0], 32) }, rung);
      await settle();
    };
    videoIn.want(1);
    videoIn.announce(INFO, 1);
    await push(0, 1);
    expect(videoIn.shownRung).toBe(1);
    // The small encoder stopped; the relay's retained main keyframe comes at once.
    videoIn.announce(INFO, 0, 4);
    now = 100;
    await push(0, 0);
    expect(videoIn.shownRung).toBe(1);
    expect(worker.generators[0].taken).toHaveLength(1);
    now = 400;
    videoIn.tick();
    await settle();
    expect(worker.generators[0].taken).toHaveLength(1);
    now = 500;
    videoIn.tick();
    await settle();
    expect(videoIn.shownRung).toBe(0);
    expect(worker.generators[0].taken).toHaveLength(2);
    videoIn.close();
  });

  it("resets the receiver and asks for a keyframe when the worker reports a decoder error", () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const sent: string[] = [];
    let now = 0;
    const { renderer } = pageRenderer(ledger);
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-main",
      idx: 2,
      sendControl: (text) => sent.push(text),
      now: () => now,
      createRenderer: () => renderer,
    });
    videoIn.announce(INFO);
    videoIn.push({ ...meta(0, 0), data: new Uint8Array(4) });
    now = 1000;
    worker.decoders[0].fail();
    expect(videoIn.receiver.needsKey).toBe(true);
    expect(sent.map((text) => parseFramesControl(text))).toEqual([
      { t: "key", idx: 2 },
      { t: "key", idx: 2 },
    ]);
  });

  it("closes every VideoFrame exactly once over 1,000 frames with losses", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    const { renderer, generator } = pageRenderer(ledger);
    let now = 0;
    // The fake sender answers a key ask with the next frame, as the encoder does.
    let keyWanted = false;
    let keyAt = 0;
    const videoIn = new FramesVideoIn({
      client: new FramesDecodeClient(worker.port),
      path: "generator-main",
      idx: 4,
      sendControl: () => {
        keyWanted = true;
      },
      now: () => now,
      createRenderer: () => renderer,
    });
    const reassembler = new FramesReassembler();
    reassembler.announce(4);
    videoIn.announce(INFO);
    for (let seq = 0; seq < 1000; seq += 1) {
      now = seq * 33;
      if (keyWanted && seq > 0) {
        keyAt = seq;
        keyWanted = false;
      }
      const frame = meta(seq, keyAt);
      // Lose some deltas of every layer, and one whole T0 run.
      const lost = !frame.key && (seq % 13 === 5 || seq % 29 === 11 || seq === 404);
      const size = frame.key ? 40_000 : 3_000;
      for (const piece of encodeFramePieces(frame, new Uint8Array(size))) {
        if (lost) continue;
        const done = reassembler.push(piece, now);
        if (done) videoIn.push(done);
      }
      videoIn.tick();
      await settle();
    }
    videoIn.close();
    await settle();

    const stats = videoIn.receiver.stats;
    expect(stats.decoded).toBeGreaterThan(600);
    expect(stats.keys).toBeGreaterThan(1);
    expect(stats.skipped.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0);
    expect(ledger.created).toBe(stats.decoded);
    expect(ledger.open).toBe(0);
    expect(ledger.doubleClosed).toBe(0);
    expect(generator.taken.length + renderer.stats.dropped).toBe(ledger.created);
  });

  it("settles the probe and fails every slot when the worker does not load", async () => {
    const ledger = new FakeFrameLedger();
    const worker = inMemoryWorker(ledger);
    // A worker whose script never loaded answers nothing.
    worker.port.postMessage = () => {};
    const client = new FramesDecodeClient(worker.port);
    const failures: string[] = [];
    const { renderer } = pageRenderer(ledger);
    new FramesVideoIn({
      client,
      path: "generator-main",
      idx: 1,
      sendControl: () => {},
      now: () => 0,
      createRenderer: () => renderer,
      onFailed: (why) => failures.push(why),
    });
    const probing = client.probe();
    worker.port.onerror?.(new Event("error"));
    expect(await probing).toBe(false);
    expect(failures).toEqual(["worker"]);
    const late: string[] = [];
    client.open("page", { onError: (why) => late.push(why) });
    expect(late).toEqual(["worker"]);
  });
});

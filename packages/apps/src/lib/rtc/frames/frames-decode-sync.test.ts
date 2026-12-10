import { describe, expect, it } from "vitest";
import { FramesDecodeClient, type FramesWorkerPort } from "@/lib/rtc/frames/frames-decode-client";
import {
  FramesDecodeWorkerCore,
  type FramesDecodeFromWorker,
  type FramesWorkerClock,
} from "@/lib/rtc/frames/frames-decode-worker-core";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";
import {
  FakeFrameLedger,
  fakeDecoderDeps,
  fakeGenerator,
} from "@/lib/rtc/frames/test-utils/frames-fakes";

/** A clock with timers that fire only when the test advances it. */
function manualClock(start = 1_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: FramesWorkerClock = {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = (to: number) => {
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= to)
        .sort((x, y) => x[1].at - y[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = to;
  };
  return {
    clock,
    advance,
    get now() {
      return now;
    },
    pending: () => timers.size,
  };
}

const SKEW = 30_000;

function input(seq: number, captureLocal: number): FramesDecodeInput {
  return {
    key: seq === 0,
    configChange: false,
    codec: 0,
    seq,
    capture: captureLocal + SKEW,
    data: new Uint8Array(4),
    width: 960,
    height: 540,
  };
}

function setup(output: "page" | "generator") {
  const ledger = new FakeFrameLedger();
  const time = manualClock();
  const generators: ReturnType<typeof fakeGenerator>[] = [];
  const toPage: FramesDecodeFromWorker[] = [];
  const port: FramesWorkerPort = {
    onmessage: null,
    postMessage: (message) => core.handle(message),
    terminate: () => {},
  };
  const core = new FramesDecodeWorkerCore({
    decoder: fakeDecoderDeps(ledger).deps,
    clock: time.clock,
    createGenerator: () => {
      const generator = fakeGenerator();
      generators.push(generator);
      return generator;
    },
    post: (message) => {
      toPage.push(message);
      port.onmessage?.({ data: message } as MessageEvent<FramesDecodeFromWorker>);
    },
  });
  const client = new FramesDecodeClient(port);
  const shown: { at: number; timestamp: number }[] = [];
  const reports: FramesSyncReport[] = [];
  const id = client.open(output, {
    onFrame: (frame) => {
      shown.push({ at: time.now, timestamp: frame.timestamp });
      frame.close();
    },
    onError: () => {},
    onSyncReport: (report) => reports.push(report),
  });
  return { ledger, time, client, id, shown, reports, generators, core };
}

describe("lip sync in the codec worker", () => {
  it("shows frames at once until the page sends a clock offset", () => {
    const { client, id, shown, time } = setup("page");
    client.decode(id, input(0, time.now - 20));
    expect(shown).toHaveLength(1);
  });

  it("holds each decoded frame until capture + target, then hands it to the page", () => {
    const { client, id, shown, time, reports, ledger } = setup("page");
    client.sync(id, SKEW, 100);
    const start = time.now;
    // Frames captured every 33 ms arrive 30 ms later; audio plays 100 ms after capture.
    for (let seq = 0; seq < 60; seq += 1) {
      const capture = start + seq * 33;
      time.advance(capture + 30);
      client.decode(id, input(seq, capture));
    }
    time.advance(start + 60 * 33 + 200);
    expect(shown).toHaveLength(60);
    for (const [seq, entry] of shown.entries()) {
      expect(entry.at - (start + seq * 33)).toBe(100);
    }
    const last = reports.at(-1)!;
    expect(last.target).toBe(100);
    expect(last.video).toBe(30);
    expect(last.lipSync).toBe(0);
    expect(ledger.open).toBe(0);
  });

  it("does the same on the worker generator path (Safari)", async () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const { client, id, time, generators } = setup("generator");
    client.sync(id, SKEW, 80);
    const start = time.now;
    client.decode(id, input(0, start - 10));
    await settle();
    expect(generators[0]!.taken).toHaveLength(0);
    time.advance(start + 69);
    await settle();
    expect(generators[0]!.taken).toHaveLength(0);
    time.advance(start + 70);
    await settle();
    expect(generators[0]!.taken).toHaveLength(1);
  });

  it("reports at most every 500 ms", () => {
    const { client, id, time, reports } = setup("page");
    client.sync(id, SKEW, 50);
    const start = time.now;
    for (let seq = 0; seq < 31; seq += 1) {
      time.advance(start + seq * 33 + 20);
      client.decode(id, input(seq, start + seq * 33));
    }
    time.advance(start + 1100);
    // ~1 s of frames: the first report and one or two more.
    expect(reports.length).toBeGreaterThanOrEqual(2);
    expect(reports.length).toBeLessThanOrEqual(3);
  });

  it("closes held frames and stops its timer when the slot closes", () => {
    const { client, id, time, ledger, shown } = setup("page");
    client.sync(id, SKEW, 250);
    client.decode(id, input(0, time.now));
    expect(time.pending()).toBe(1);
    client.close(id);
    expect(time.pending()).toBe(0);
    expect(ledger.open).toBe(0);
    time.advance(time.now + 1000);
    expect(shown).toHaveLength(0);
  });

  it("ignores sync for a slot it does not know", () => {
    const { core, time } = setup("page");
    core.handle({ t: "sync", id: 99, offset: 0, audio: 0 });
    expect(time.pending()).toBe(0);
  });
});

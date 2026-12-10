import { describe, expect, it } from "vitest";
import { parseFramesControl } from "@/lib/rtc/frames/frames-control";
import {
  FramesLinkOut,
  type FramesOutFrame,
  type FramesSendChannel,
} from "@/lib/rtc/frames/frames-link-out";
import { FramesReceiver, type FramesReceivedFrame } from "@/lib/rtc/frames/frames-receiver";
import {
  framesStallTimeoutMs,
  FramesKeyUpstream,
  FramesSlowWatch,
  FramesStallWatch,
} from "@/lib/rtc/frames/frames-recovery";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { encodeFramePieces, FRAMES_NO_REF, type FramesLayer } from "@/lib/rtc/frames/frames-wire";

const INTERVAL = FRAMES_TUNING.keyAskIntervalMs;

function upstream() {
  const sent: string[] = [];
  const hop = new FramesKeyUpstream({ send: (reason) => sent.push(reason) });
  return { hop, sent };
}

describe("FramesKeyUpstream", () => {
  it("passes the first ask up at once", () => {
    const { hop, sent } = upstream();
    hop.ask("child", 1000);
    expect(sent).toEqual(["child"]);
    expect(hop.wanted).toBe(true);
  });

  it("turns six children falling back within 300 ms into one ask upstream", () => {
    const { hop, sent } = upstream();
    for (const at of [1000, 1040, 1110, 1180, 1250, 1300]) hop.ask("child", at);
    expect(sent).toHaveLength(1);
    expect(hop.stats).toMatchObject({ asks: 6, sent: 1, absorbed: 5 });
  });

  it("sends at most one ask per 500 ms however many come", () => {
    const { hop, sent } = upstream();
    for (let at = 0; at < 2000; at += 10) hop.ask("child", at);
    // 0, 500, 1000, 1500
    expect(sent).toHaveLength(4);
  });

  it("does not ask again once a keyframe came down", () => {
    const { hop, sent } = upstream();
    hop.ask("child", 0);
    hop.ask("child", 100);
    hop.keyPassed();
    hop.tick(600);
    hop.tick(1200);
    expect(sent).toHaveLength(1);
    expect(hop.wanted).toBe(false);
  });

  it("asks again after the throttle when no keyframe came down", () => {
    const { hop, sent } = upstream();
    hop.ask("loss", 0);
    hop.tick(INTERVAL - 1);
    expect(sent).toEqual(["loss"]);
    hop.tick(INTERVAL);
    expect(sent).toEqual(["loss", "retry"]);
    expect(hop.stats.retries).toBe(1);
  });

  it("drops a wish nobody repeated, so an empty hop stops asking", () => {
    const { hop, sent } = upstream();
    hop.ask("child", 0);
    for (let at = 0; at <= 10_000; at += 100) hop.tick(at);
    const retries = Math.floor(FRAMES_TUNING.keyWantTtlMs / INTERVAL);
    expect(sent).toHaveLength(1 + retries);
    expect(hop.wanted).toBe(false);
  });

  it("asks at once on a new upstream link", () => {
    const { hop, sent } = upstream();
    hop.ask("child", 0);
    hop.reset();
    hop.ask("start", 10);
    expect(sent).toEqual(["child", "start"]);
  });
});

describe("framesStallTimeoutMs", () => {
  it("spreads a camera's timeout over 0.9–1.2 s", () => {
    expect(framesStallTimeoutMs("camera", () => 0)).toBe(900);
    expect(framesStallTimeoutMs("camera", () => 0.5)).toBe(1050);
    expect(framesStallTimeoutMs("camera", () => 0.999_999)).toBe(1200);
  });

  it("keeps a share's longer timeout, spread the same way", () => {
    expect(framesStallTimeoutMs("share", () => 0)).toBe(2700);
    expect(framesStallTimeoutMs("share", () => 1)).toBe(3600);
  });

  it("stays inside the range for any random source", () => {
    for (const value of [-1, 2, Number.NaN]) {
      const ms = framesStallTimeoutMs("camera", () => value);
      expect(ms).toBeGreaterThanOrEqual(900);
      expect(ms).toBeLessThanOrEqual(1200);
    }
  });
});

describe("FramesStallWatch", () => {
  function watch(random = 0.5) {
    const stalls: number[] = [];
    const stallWatch = new FramesStallWatch({
      kind: "camera",
      random: () => random,
      onStall: (since) => stalls.push(since),
    });
    return { stallWatch, stalls };
  }

  it("does nothing until armed", () => {
    const { stallWatch, stalls } = watch();
    expect(stallWatch.tick(5000)).toBe(false);
    expect(stalls).toEqual([]);
  });

  it("stalls once when no frame was decoded for its timeout", () => {
    const { stallWatch, stalls } = watch(0.5);
    stallWatch.arm(0);
    expect(stallWatch.tick(1049)).toBe(false);
    expect(stallWatch.tick(1050)).toBe(true);
    expect(stallWatch.tick(3000)).toBe(false);
    expect(stalls).toEqual([1050]);
    expect(stallWatch.armed).toBe(false);
  });

  it("restarts the clock on every decoded frame", () => {
    const { stallWatch, stalls } = watch(0);
    stallWatch.arm(0);
    for (let at = 0; at <= 5000; at += 33) {
      stallWatch.shown(at);
      stallWatch.tick(at);
    }
    expect(stalls).toEqual([]);
  });

  it("falls back the children of a relay that stops at different moments", () => {
    const stalledAt: number[] = [];
    const draws = [0.05, 0.3, 0.55, 0.8, 0.95, 0.15];
    const watches = draws.map(
      (draw) =>
        new FramesStallWatch({
          kind: "camera",
          random: () => draw,
          onStall: () => undefined,
        }),
    );
    for (const child of watches) child.arm(0);
    // The relay stops at 0: no child decodes anything after that.
    for (let at = 0; at <= 1500; at += 10) {
      watches.forEach((child) => {
        if (child.tick(at)) stalledAt.push(at);
      });
    }
    expect(stalledAt).toHaveLength(6);
    expect(new Set(stalledAt).size).toBe(6);
    expect(Math.min(...stalledAt)).toBeGreaterThanOrEqual(900);
    // Frozen at most 1.2 s, plus one tick.
    expect(Math.max(...stalledAt)).toBeLessThanOrEqual(1210);
  });

  it("draws a new timeout after each stall", () => {
    const draws = [0, 1];
    const stallWatch = new FramesStallWatch({
      kind: "camera",
      random: () => draws.shift() ?? 0.5,
      onStall: () => undefined,
    });
    expect(stallWatch.timeoutMs).toBe(900);
    stallWatch.arm(0);
    stallWatch.tick(900);
    expect(stallWatch.timeoutMs).toBe(1200);
  });
});

describe("FramesSlowWatch", () => {
  /** `fps` shown from `from` to `to`; each shown frame stands for `sent` of the sender's. */
  function run(
    watch: FramesSlowWatch,
    fps: number,
    from: number,
    to: number,
    sent?: number,
  ): number[] {
    const slowAt: number[] = [];
    const step = 1000 / fps;
    let next = from;
    for (let at = from; at < to; at += 10) {
      while (next <= at) {
        watch.shown(next, sent);
        next += step;
      }
      if (watch.tick(at)) slowAt.push(at);
    }
    return slowAt;
  }

  it("leaves a link at 30 fps and at T0 only (7.5 fps) alone", () => {
    const slow: number[] = [];
    const watch = new FramesSlowWatch({ onSlow: () => slow.push(1) });
    watch.reset(0);
    expect(run(watch, 30, 0, 5000)).toEqual([]);
    expect(run(watch, 7.5, 5000, 15_000)).toEqual([]);
    expect(slow).toEqual([]);
  });

  it("reports a link slower than T0 once, after 3 s", () => {
    const watch = new FramesSlowWatch({ onSlow: () => undefined });
    watch.reset(0);
    const slowAt = run(watch, 3, 0, 10_000);
    expect(slowAt).toHaveLength(1);
    // The first full window ends at 1 s; three more seconds under the line.
    expect(slowAt[0]).toBe(FRAMES_TUNING.slowWindowMs + FRAMES_TUNING.slowAfterMs);
    expect(watch.slow).toBe(true);
  });

  it("does not report a short dip", () => {
    const watch = new FramesSlowWatch({ onSlow: () => undefined });
    watch.reset(0);
    expect(run(watch, 30, 0, 2000)).toEqual([]);
    expect(run(watch, 3, 2000, 4000)).toEqual([]);
    expect(run(watch, 30, 4000, 8000)).toEqual([]);
  });

  it("may report again after the link came back", () => {
    const watch = new FramesSlowWatch({ onSlow: () => undefined });
    watch.reset(0);
    expect(run(watch, 3, 0, 6000)).toHaveLength(1);
    run(watch, 30, 6000, 8000);
    expect(watch.slow).toBe(false);
    expect(run(watch, 3, 8000, 14_000)).toHaveLength(1);
    expect(watch.reports).toBe(2);
  });

  describe("slow but not frozen (#2727)", () => {
    const due = FRAMES_TUNING.sluggishWindowMs + FRAMES_TUNING.sluggishAfterMs;

    it.each([
      [16, 30 / 16],
      [15, 2],
      [12, 2.5],
      [10, 3],
    ])(
      "reports a link at %i fps of the sender's 30 once, after the window and 2 s more",
      (fps, sent) => {
        const watch = new FramesSlowWatch({ onSlow: () => undefined });
        watch.reset(0);
        const slowAt = run(watch, fps, 0, 20_000, sent);
        expect(slowAt).toHaveLength(1);
        // Within a tick of the window and 2 s more under both lines; well inside 10 s.
        expect(slowAt[0]).toBeGreaterThanOrEqual(due);
        expect(slowAt[0]).toBeLessThan(due + 50);
        expect(watch.slow).toBe(true);
      },
    );

    it("leaves a camera that runs at 15 fps by itself alone", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 15, 0, 20_000, 1)).toEqual([]);
    });

    it("leaves a link alone when it does not know the sender's count", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 12, 0, 20_000)).toEqual([]);
    });

    it("leaves a link at 22 of 30 fps alone: above the line of about 20 fps", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 22, 0, 20_000, 30 / 22)).toEqual([]);
    });

    it("leaves a link at 16 of 20 fps alone: it shows 4 in 5 of the sender's frames", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 16, 0, 20_000, 1.25)).toEqual([]);
    });

    it("does not report a sluggish dip of 3 s", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 30, 0, 5000, 1)).toEqual([]);
      expect(run(watch, 15, 5000, 8000, 2)).toEqual([]);
      expect(run(watch, 30, 8000, 15_000, 1)).toEqual([]);
    });

    it("reports a link that hovers around 17–19 fps of the sender's 30", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      // 2 s spells at 19.5 and 15.5 fps: each 2 s window crosses 18 now and then.
      const slowAt: number[] = [];
      for (let at = 0; at < 20_000; at += 2000) {
        const fps = (at / 2000) % 2 === 0 ? 19.5 : 15.5;
        slowAt.push(...run(watch, fps, at, at + 2000, 30 / fps));
      }
      expect(slowAt).toHaveLength(1);
      expect(slowAt[0]).toBeLessThanOrEqual(10_000);
    });

    it("may report again after the link came back", () => {
      const watch = new FramesSlowWatch({ onSlow: () => undefined });
      watch.reset(0);
      expect(run(watch, 15, 0, 8000, 2)).toHaveLength(1);
      run(watch, 30, 8000, 11_000, 1);
      expect(watch.slow).toBe(false);
      expect(run(watch, 15, 11_000, 20_000, 2)).toHaveLength(1);
      expect(watch.reports).toBe(2);
    });
  });
});

/* A relay with three children: loss, a broken chain and a lost keyframe. */

class FakeChannel implements FramesSendChannel {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  send(): void {}
}

function wire(seq: number, layer: FramesLayer, ref: number, key: boolean): FramesOutFrame {
  const pieces = encodeFramePieces(
    { key, configChange: false, layer, codec: 0, stream: 0, rung: 0, seq, ref, capture: seq },
    new Uint8Array(100),
  );
  return { key, layer, seq, ref, pieces };
}

/** `L1T3` from a keyframe at `start`. */
function frameAt(seq: number, start: number): FramesReceivedFrame & { out: FramesOutFrame } {
  const at = seq - start;
  const phase = at % 4;
  const key = at === 0;
  const layer: FramesLayer = key || phase === 0 ? 0 : phase === 2 ? 1 : 2;
  const ref = key ? FRAMES_NO_REF : layer === 0 ? seq - 4 : layer === 1 ? seq - 2 : seq - 1;
  return {
    key,
    configChange: false,
    layer,
    codec: 0,
    seq,
    ref,
    capture: seq * 33,
    data: new Uint8Array(1),
    out: wire(seq, layer, ref, key),
  };
}

function relayWithChildren(count: number) {
  const atSender: string[] = [];
  const senderHop = new FramesKeyUpstream({ send: (reason) => atSender.push(reason) });
  const clock = { now: 0 };
  // The relay's one ask upstream arrives at the sender as `{t: "key"}`.
  const relayHop = new FramesKeyUpstream({ send: () => senderHop.ask("child", clock.now) });
  const children = Array.from({ length: count }, (_, idx) => {
    const decoded: number[] = [];
    const link: FramesLinkOut = new FramesLinkOut({
      keyChannel: new FakeChannel(),
      deltaChannel: new FakeChannel(),
      stream: idx,
      askKey: (reason) => relayHop.ask(reason, clock.now),
    });
    const receiver = new FramesReceiver({
      idx,
      sendControl: (text) => {
        if (parseFramesControl(text)?.t === "key") link.keyWanted(clock.now);
      },
      decode: (input) => decoded.push(input.seq),
    });
    return { link, receiver, decoded };
  });
  /** The relay passes one frame of the stream on; `lose` names children that miss it. */
  const pass = (frame: ReturnType<typeof frameAt>, lose: number[] = []) => {
    if (frame.key) {
      relayHop.keyPassed();
      senderHop.keyPassed();
    }
    children.forEach((child, idx) => {
      if (!child.link.send(frame.out, clock.now)) return;
      if (!lose.includes(idx)) child.receiver.push(frame, clock.now);
    });
  };
  const tick = () => {
    for (const child of children) child.receiver.tick(clock.now);
    relayHop.tick(clock.now);
    senderHop.tick(clock.now);
  };
  return { children, clock, pass, tick, atSender, relayHop, senderHop };
}

describe("keyframe recovery through a relay", () => {
  it("gets every child a picture again with one ask at the sender after a lost T0", () => {
    const { children, clock, pass, tick, atSender } = relayWithChildren(3);
    for (const child of children) {
      child.receiver.announce({ sender: "alice", codec: 0, w: 960, h: 540 }, 0);
      child.link.start(0);
    }
    // The fresh links and receivers asked; that is the late-joiner path.
    expect(atSender).toHaveLength(1);
    clock.now = 600;
    for (let seq = 0; seq <= 3; seq++) pass(frameAt(seq, 0));
    // T0 seq 4 is lost to every child (a 10% loss burst on the relay's links).
    clock.now = 700;
    pass(frameAt(4, 0), [0, 1, 2]);
    for (let seq = 5; seq <= 8; seq++) {
      clock.now += 33;
      pass(frameAt(seq, 0));
      tick();
    }
    clock.now += 60;
    tick();
    for (const child of children) expect(child.receiver.needsKey).toBe(true);
    // Three children asked, one ask reached the sender.
    expect(atSender).toHaveLength(2);
    clock.now += 20;
    for (let seq = 9; seq <= 12; seq++) pass(frameAt(seq, 9));
    for (const child of children) {
      expect(child.receiver.needsKey).toBe(false);
      expect(child.decoded.slice(-4)).toEqual([9, 10, 11, 12]);
    }
  });

  it("asks again when the keyframe it asked for never comes", () => {
    const { children, clock, tick, atSender } = relayWithChildren(2);
    for (const child of children) {
      child.receiver.announce({ sender: "alice", codec: 0, w: 960, h: 540 }, 0);
      child.link.start(0);
    }
    expect(atSender).toEqual(["child"]);
    // The encoder's rate control dropped the keyframe: nothing comes down.
    for (let at = 10; at <= 1600; at += 10) {
      clock.now = at;
      tick();
    }
    // One ask per 500 ms at the sender's hop, never one per child.
    expect(atSender.length).toBeGreaterThanOrEqual(3);
    expect(atSender.length).toBeLessThanOrEqual(4);
  });
});

import { describe, expect, it } from "vitest";
import {
  HYBRID_TUNING,
  HybridCore,
  type HybridEvent,
  type HybridFrame,
} from "@/meet-core/src/meet-relay-hybrid-core";

function frame(byte: number, type: "key" | "delta" = "delta", mime = "video/vp8"): HybridFrame {
  return { type, data: new Uint8Array([byte]).buffer, getMetadata: () => ({ mimeType: mime }) };
}

function own(type: "key" | "delta" = "delta", mime = "video/vp8"): HybridFrame {
  return frame(0, type, mime);
}

function byteOf(out: HybridFrame | null): number | null {
  return out ? (new Uint8Array(out.data)[0] ?? null) : null;
}

function setup() {
  let now = 1000;
  const keys: string[] = [];
  const ticks: string[] = [];
  const ownKeys: string[] = [];
  const events: HybridEvent[] = [];
  const core = new HybridCore({
    now: () => now,
    requestKey: (src) => keys.push(src),
    tick: (src) => ticks.push(src),
    ownKey: (kid) => ownKeys.push(kid),
    post: (event) => events.push(event),
  });
  core.bindIn("in1", "speaker");
  core.bindOut("out1", "kid");
  return {
    core,
    keys,
    ticks,
    ownKeys,
    events,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("HybridCore re-encoding", () => {
  it("passes own frames for a child that is only re-encoded", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", false);
    core.onIn("in1", frame(7, "key"));
    expect(byteOf(core.onOut("out1", own()))).toBe(0);
    expect(core.mode("kid")).toBe("pass");
  });

  it("passes own frames on a slot it does not know", () => {
    const { core } = setup();
    expect(byteOf(core.onOut("other", own()))).toBe(0);
  });
});

describe("HybridCore forwarding", () => {
  it("keeps re-encoding until the sender's keyframe, then forwards it", () => {
    const { core, keys, events, ticks } = setup();
    core.setKid("kid", "speaker", true);
    expect(core.mode("kid")).toBe("arming");
    // Asking to forward asks the sender for a keyframe at once.
    expect(keys).toEqual(["speaker"]);
    core.onIn("in1", frame(1));
    expect(byteOf(core.onOut("out1", own()))).toBe(0);
    core.onIn("in1", frame(2, "key"));
    expect(events).toEqual([{ type: "started", kid: "kid", seq: 0 }]);
    expect(core.mode("kid")).toBe("fwd");
    // The arrival makes the carrier tick, so the own frame follows at once.
    expect(ticks).toEqual(["speaker"]);
    expect(byteOf(core.onOut("out1", own()))).toBe(2);
    core.onIn("in1", frame(3));
    expect(byteOf(core.onOut("out1", own()))).toBe(3);
    expect(core.stats().kids.kid?.forwarded).toBe(2);
  });

  it("drops an own frame when nothing is queued, so the carrier never reaches the child", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    expect(byteOf(core.onOut("out1", own()))).toBe(1);
    expect(core.onOut("out1", own())).toBeNull();
    expect(core.stats().kids.kid?.dropped).toBe(1);
  });

  it("catches up at a keyframe instead of carrying a backlog", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onIn("in1", frame(2));
    core.onIn("in1", frame(3));
    core.onIn("in1", frame(4, "key"));
    expect(byteOf(core.onOut("out1", own()))).toBe(4);
    expect(core.stats().kids.kid?.catchUps).toBe(1);
  });

  it("asks for a catch-up keyframe when a backlog stays, at most every 2 s per sender", () => {
    const { core, keys, advance } = setup();
    core.setKid("kid", "speaker", true);
    keys.length = 0;
    core.onIn("in1", frame(1, "key"));
    core.onIn("in1", frame(2));
    advance(HYBRID_TUNING.lagMs + 1);
    core.onIn("in1", frame(3));
    expect(keys).toEqual(["speaker"]);
    advance(HYBRID_TUNING.lagMs + 1);
    core.onIn("in1", frame(4));
    expect(keys).toEqual(["speaker"]);
    advance(HYBRID_TUNING.lagKeyGapMs);
    core.onIn("in1", frame(5));
    expect(keys).toEqual(["speaker", "speaker"]);
  });

  it("asks the carrier for an extra frame while a backlog remains", () => {
    const { core, ticks, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onIn("in1", frame(2));
    ticks.length = 0;
    advance(HYBRID_TUNING.extraTickMs);
    expect(byteOf(core.onOut("out1", own()))).toBe(1);
    expect(ticks).toEqual(["speaker"]);
  });

  it("drops an overflowing backlog and waits for a keyframe", () => {
    const { core, keys } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    keys.length = 0;
    for (let i = 0; i < HYBRID_TUNING.maxQueue; i += 1) core.onIn("in1", frame(2));
    expect(core.mode("kid")).toBe("resync");
    expect(keys).toEqual(["speaker"]);
    expect(core.onOut("out1", own())).toBeNull();
    expect(core.stats().kids.kid?.overflows).toBe(1);
  });

  it("only copies frames from the sender the child is planned for", () => {
    const { core } = setup();
    core.bindIn("in2", "someone-else");
    core.setKid("kid", "speaker", true);
    core.onIn("in2", frame(9, "key"));
    expect(core.mode("kid")).toBe("arming");
  });

  it("keeps re-encoding a child whose slot uses another codec", () => {
    const { core, events } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key", "video/vp8"));
    expect(byteOf(core.onOut("out1", own("delta", "video/h264")))).toBe(0);
    expect(core.mode("kid")).toBe("pass");
    expect(events.at(-1)).toEqual({ type: "codec", kid: "kid" });
  });
});

describe("HybridCore keyframe requests from the child", () => {
  it("drops own frames after a PLI until the sender's next keyframe, then forwards again", () => {
    const { core, keys } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    keys.length = 0;
    core.pli("kid");
    expect(keys).toEqual(["speaker"]);
    expect(core.mode("kid")).toBe("resync");
    core.onIn("in1", frame(2));
    expect(core.onOut("out1", own())).toBeNull();
    core.onIn("in1", frame(3, "key"));
    expect(byteOf(core.onOut("out1", own()))).toBe(3);
    expect(core.stats().kids.kid?.plis).toBe(1);
  });

  it("leaves a PLI to the slot's own encoder while the child is re-encoded", () => {
    const { core, keys } = setup();
    core.setKid("kid", "speaker", false);
    core.pli("kid");
    expect(keys).toEqual([]);
    expect(core.mode("kid")).toBe("pass");
  });
});

describe("HybridCore switching back to re-encoding", () => {
  it("asks the slot for its own keyframe and forwards until it comes, then passes own frames", () => {
    const { core, events, ownKeys } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    core.setKid("kid", "speaker", false);
    expect(core.mode("kid")).toBe("leaving");
    expect(ownKeys).toEqual(["kid"]);
    core.onIn("in1", frame(2));
    expect(byteOf(core.onOut("out1", own("delta")))).toBe(2);
    core.cameraOn("kid");
    expect(ownKeys).toEqual(["kid", "kid"]);
    const key = own("key");
    expect(core.onOut("out1", key)).toBe(key);
    expect(core.mode("kid")).toBe("pass");
    expect(events.at(-1)).toEqual({ type: "left", kid: "kid" });
  });

  it("does not switch at a keyframe of the carrier, before the camera is back on the slot", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    core.setKid("kid", "speaker", false);
    core.onIn("in1", frame(2));
    // The carrier's own keyframe takes the forwarded frame, as any carrier frame does.
    expect(byteOf(core.onOut("out1", own("key")))).toBe(2);
    expect(core.mode("kid")).toBe("leaving");
  });

  it("passes own frames after the leave timeout even without an own keyframe", () => {
    const { core, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.setKid("kid", "speaker", false);
    advance(HYBRID_TUNING.leaveTimeoutMs + 1);
    expect(byteOf(core.onOut("out1", own()))).toBe(0);
    expect(core.mode("kid")).toBe("pass");
  });

  it("re-arms a child that grows again while leaving", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.setKid("kid", "speaker", false);
    core.setKid("kid", "speaker", true);
    expect(core.mode("kid")).toBe("arming");
  });

  it("stops an arming child at once", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.setKid("kid", "speaker", false);
    expect(core.mode("kid")).toBe("pass");
  });

  it("starts over for a new sender", () => {
    const { core } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.setKid("kid", "other", true);
    expect(core.mode("kid")).toBe("arming");
    expect(core.stats().kids.kid?.forwarded).toBe(0);
  });
});

describe("HybridCore receiver reading", () => {
  it("needs a receiver's frames only while a child of its sender is forwarded or waits", () => {
    const { core, advance } = setup();
    core.bindIn("in2", "other");
    expect(core.needsIn("in1")).toBe(false);
    core.setKid("kid", "speaker", false);
    expect(core.needsIn("in1")).toBe(false);
    core.setKid("kid", "speaker", true);
    expect(core.needsIn("in1")).toBe(true);
    expect(core.needsIn("in2")).toBe(false);
    expect(core.needsIn("unbound")).toBe(false);
    core.onIn("in1", frame(1, "key"));
    core.setKid("kid", "speaker", false);
    // Leaving still forwards until the slot's own keyframe.
    expect(core.needsIn("in1")).toBe(true);
    advance(HYBRID_TUNING.leaveTimeoutMs + 1);
    core.onOut("out1", own());
    expect(core.needsIn("in1")).toBe(false);
  });
});

describe("HybridCore watchdog", () => {
  it("reports a forwarded child that got no frame for a while, once", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    advance(HYBRID_TUNING.watchdogMs - 1);
    core.check();
    expect(events.filter((e) => e.type === "stalled")).toEqual([]);
    advance(1);
    core.check();
    core.check();
    expect(events.filter((e) => e.type === "stalled")).toEqual([{ type: "stalled", kid: "kid" }]);
  });

  it("counts from the last forwarded frame", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    for (let i = 0; i < 5; i += 1) {
      advance(HYBRID_TUNING.watchdogMs / 2);
      core.onIn("in1", frame(2));
      core.onOut("out1", own());
      core.check();
    }
    expect(events.some((e) => e.type === "stalled")).toBe(false);
  });

  it("waits for the first forwarded frame before it watches", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    advance(HYBRID_TUNING.watchdogMs * 3);
    core.check();
    expect(events.some((e) => e.type === "stalled")).toBe(false);
  });

  it("leaves a child that waits for a keyframe after a PLI to the retry", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    core.pli("kid");
    expect(core.mode("kid")).toBe("resync");
    advance(HYBRID_TUNING.watchdogMs * 2);
    core.onIn("in1", frame(2));
    core.check();
    expect(events.some((e) => e.type === "stalled")).toBe(false);
  });

  it("counts a keyframe that ends a resync from the keyframe, not the last swap", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    core.onOut("out1", own());
    core.pli("kid");
    advance(HYBRID_TUNING.watchdogMs);
    core.onIn("in1", frame(2));
    core.onIn("in1", frame(3, "key"));
    expect(core.mode("kid")).toBe("fwd");
    core.check();
    expect(events.some((e) => e.type === "stalled")).toBe(false);
    expect(core.onOut("out1", own())).not.toBeNull();
    advance(HYBRID_TUNING.watchdogMs);
    core.check();
    expect(events.filter((e) => e.type === "stalled")).toEqual([{ type: "stalled", kid: "kid" }]);
  });

  it("leaves re-encoded and arming children alone", () => {
    const { core, events, advance } = setup();
    core.setKid("kid", "speaker", true);
    advance(HYBRID_TUNING.watchdogMs * 3);
    core.check();
    expect(core.mode("kid")).toBe("arming");
    expect(events.some((e) => e.type === "stalled")).toBe(false);
  });
});

describe("HybridCore keyframe retries", () => {
  it("asks the sender again every second while it waits for a keyframe", () => {
    const { core, keys, advance } = setup();
    core.setKid("kid", "speaker", true);
    expect(keys).toEqual(["speaker"]);
    core.onIn("in1", frame(1));
    expect(keys).toHaveLength(1);
    advance(HYBRID_TUNING.armRetryMs);
    core.onIn("in1", frame(2));
    expect(keys).toEqual(["speaker", "speaker"]);
    core.onIn("in1", frame(3));
    expect(keys).toHaveLength(2);
  });

  it("echoes the request number of the arming that started", () => {
    const { core, events } = setup();
    core.setKid("kid", "speaker", true, 7);
    core.setKid("kid", "speaker", true, 8);
    core.onIn("in1", frame(1, "key"));
    expect(events).toEqual([{ type: "started", kid: "kid", seq: 8 }]);
  });
});

describe("HybridCore stats", () => {
  it("keeps the last mode changes per child", () => {
    const { core, advance } = setup();
    core.setKid("kid", "speaker", true);
    advance(10);
    core.onIn("in1", frame(1, "key"));
    expect(core.stats().log.map((entry) => entry.mode)).toEqual(["arming", "fwd"]);
  });

  it("reports the time from asking to forward to the first forwarded frame", () => {
    const { core, advance } = setup();
    core.setKid("kid", "speaker", true);
    advance(120);
    core.onIn("in1", frame(1, "key"));
    advance(5);
    core.onOut("out1", own());
    expect(core.stats().kids.kid?.firstMs).toBe(125);
    expect(core.stats().inFrames).toEqual({ speaker: 1 });
  });

  it("moves a child's slot binding to its newest slot", () => {
    const { core } = setup();
    core.bindOut("out2", "kid");
    core.setKid("kid", "speaker", true);
    core.onIn("in1", frame(1, "key"));
    expect(byteOf(core.onOut("out1", own()))).toBe(0);
    expect(byteOf(core.onOut("out2", own()))).toBe(1);
  });
});

import { describe, expect, it, vi } from "vitest";
import { addRelaySlot, relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import type { MeetRelayFrame } from "@/lib/rtc/session/meet-relay-frames";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { RELAY_PRIORITY_TUNING } from "@/lib/rtc/session/relay-priority";
import { MEET_RELAY_FRAMES_TAIL_MS } from "@/meet-core/src/meet-relay-child";
import { MEET_RELAY_HANDOVER_MS } from "@/meet-core/src/meet-relay-forward";
import type { MeetFramesCarrier } from "@/meet-core/src/meet-relay-frames-carrier";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";
import type { MeetRelayStats } from "@/meet-core/src/meet-relay-stats";
import { type HintEncoding, hintEncodingForView } from "@/meet-core/src/meet-video-hints";
import { MeetRelayTree, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-tree";
import type { StoredViewHint } from "@/meet-core/src/meet-send-encoding";

const SHOWN: MeetDcView = { on: true, w: 320, h: 180, dpr: 1, feat: false };

type FakeTrack = MediaStreamTrack & { label: string };

function fakeTrack(label: string): FakeTrack {
  return { kind: "video", label, readyState: "live", id: label } as unknown as FakeTrack;
}

function fakeSender() {
  let params: RTCRtpSendParameters = { encodings: [{}] } as RTCRtpSendParameters;
  const sender = {
    track: null as MediaStreamTrack | null,
    replaceTrack: vi.fn(async (track: MediaStreamTrack | null) => {
      sender.track = track;
    }),
    getParameters: () => structuredClone(params),
    setParameters: vi.fn(async (next: RTCRtpSendParameters) => {
      params = next;
    }),
    params: () => params,
  };
  return sender;
}

function fakeStream(tracks: MediaStreamTrack[]) {
  const list = [...tracks];
  return {
    getVideoTracks: () => list.filter((track) => track.kind === "video"),
    getTracks: () => [...list],
    addTrack: (track: MediaStreamTrack) => list.push(track),
    removeTrack: (track: MediaStreamTrack) => {
      const index = list.indexOf(track);
      if (index >= 0) list.splice(index, 1);
    },
  } as unknown as MediaStream;
}

/** One call link: a camera transceiver (receiving the remote's camera) and a relay slot. */
function fakeLink(remote: string) {
  const camera = {
    mid: "1",
    receiver: { track: fakeTrack(`${remote}-camera`) },
    sender: fakeSender(),
  };
  const slot = {
    mid: "2",
    receiver: { track: fakeTrack(`${remote}-slot`) },
    sender: fakeSender(),
  };
  const pc = {
    connectionState: "connected" as RTCPeerConnectionState,
    getTransceivers: () => [camera, slot],
    addTransceiver: () => slot,
  } as unknown as RTCPeerConnection & { connectionState: RTCPeerConnectionState };
  addRelaySlot(pc);
  return { pc, camera, slot, stream: fakeStream([camera.receiver.track]) };
}

type Link = ReturnType<typeof fakeLink>;

function setup(
  ids: string[],
  over: Partial<MeetRelayTreeHost> = {},
  carrier: MeetFramesCarrier | null = null,
) {
  let now = 1_000_000;
  const intervals: Array<{ fn: () => void; ms: number }> = [];
  const links = new Map<string, Link>(ids.map((id) => [id, fakeLink(id)]));
  const hints = new Map<string, StoredViewHint>();
  const frames = new Map<RTCRtpReceiver, number>();
  const relayedPairs = new Set<RTCPeerConnection>();
  const limitations = new Map<RTCRtpSender, string>();
  const sent: Array<{ to: string; frame: MeetRelayFrame & { v: 1 } }> = [];
  const refreshEncodings = vi.fn();
  const rebind = vi.fn();
  const state = { camera: true, sharing: false };
  const stats: MeetRelayStats = {
    outgoingBitrate: async () => null,
    bytesSent: async () => null,
    pairRelayed: async (pc) => relayedPairs.has(pc),
    framesDecoded: async (receiver) => frames.get(receiver) ?? 0,
    frameHeight: async () => 720,
    limitation: async (sender) => limitations.get(sender) ?? "none",
  };
  const host: MeetRelayTreeHost = {
    clock: {
      now: () => now,
      setInterval: (fn, ms) => {
        intervals.push({ fn, ms });
        return intervals.length;
      },
      clearInterval: () => {},
    },
    stats,
    myId: () => "me",
    peerIds: () => [...links.keys()],
    pc: (id) => links.get(id)?.pc ?? null,
    remoteStream: (id) => links.get(id)?.stream ?? null,
    send: (to, frame) => sent.push({ to, frame: frame as MeetRelayFrame & { v: 1 } }),
    hints: () => hints,
    cameraOn: () => state.camera,
    sharing: () => state.sharing,
    lowData: () => false,
    limits: () => ({ maxVideoProfile: "p720", maxVideoProfileRelay: "p360", relayTree: true }),
    refreshEncodings,
    addRelaySlot: async () => null,
    offers: () => true,
    rebind,
    mayRelay: () => true,
    fixedBudgetBps: () => 10_000_000,
    ...over,
  };
  const tree = new MeetRelayTree(host, carrier);
  tree.start();
  const flush = async () => {
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
  };
  return {
    tree,
    host,
    links,
    hints,
    frames,
    relayedPairs,
    limitations,
    sent,
    refreshEncodings,
    rebind,
    state,
    advance: (ms: number) => {
      now += ms;
    },
    /** The 1 s sender/relay tick. */
    tick: async () => {
      intervals.find((entry) => entry.ms === MEET_RELAY_TUNING.replanIntervalMs)?.fn();
      await flush();
      await flush();
    },
    /** The child stall check. */
    childTick: async () => {
      intervals.find((entry) => entry.ms === 200)?.fn();
      await flush();
    },
    frame: (from: string, frame: MeetRelayFrame) => {
      tree.handleFrame(from, frame, links.get(from)?.pc as RTCPeerConnection);
      return flush();
    },
    framesTo: (to: string, type: MeetRelayFrame["t"]) =>
      sent.filter((entry) => entry.to === to && entry.frame.t === type).map((entry) => entry.frame),
  };
}

/** Five viewers that show this tab and may relay; both relays took the plan (first health). */
async function senderWithFive(opts: { accept?: boolean } = {}) {
  const ids = ["v1", "v2", "v3", "v4", "v5"];
  const fake = setup(ids);
  for (const id of ids) {
    fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
    await fake.frame(id, { t: "relay-cap", ok: true });
  }
  await fake.tick();
  if (opts.accept !== false) {
    for (const relay of ["v1", "v2"]) {
      await fake.frame(relay, { t: "relay-health", lim: "none", enc: 0 });
    }
  }
  return fake;
}

describe("MeetRelayTree relay-cap", () => {
  it("announces relay-cap to every remote once, and again after a channel reopens", async () => {
    const fake = setup(["a", "b"]);
    expect(fake.framesTo("a", "relay-cap")).toEqual([{ t: "relay-cap", ok: true, v: 1 }]);
    await fake.tick();
    expect(fake.framesTo("a", "relay-cap")).toHaveLength(1);
    fake.tree.channelOpened("a");
    expect(fake.framesTo("a", "relay-cap")).toHaveLength(2);
  });

  it("announces ok false when this browser may not relay", () => {
    const fake = setup(["a"], { mayRelay: () => false });
    expect(fake.framesTo("a", "relay-cap")).toEqual([{ t: "relay-cap", ok: false, v: 1 }]);
  });
});

describe("MeetRelayTree sender", () => {
  it("plans two relays, sends plans and via, and uplifts only the relay links", async () => {
    const fake = await senderWithFive();
    expect(fake.tree.state().relays).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
    expect(fake.framesTo("v1", "relay-plan")).toEqual([
      { t: "relay-plan", kids: { v3: SHOWN, v5: SHOWN }, up: MEET_RELAY_TUNING.upliftBps, v: 1 },
    ]);
    expect(fake.framesTo("v3", "relay-via")).toEqual([{ t: "relay-via", relay: "v1", v: 1 }]);
    const send = fake.tree.sendTree();
    expect([...send.uplift.keys()]).toEqual(["v1", "v2"]);
    expect(send.paused.size).toBe(0);
    // An unchanged plan sends nothing new.
    await fake.tick();
    expect(fake.framesTo("v1", "relay-plan")).toHaveLength(1);
  });

  it("names a relay to its children only after that relay reports health for this plan", async () => {
    const fake = await senderWithFive({ accept: false });
    expect(fake.tree.state().relays).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
    expect(fake.framesTo("v3", "relay-via")).toEqual([]);
    expect(fake.framesTo("v4", "relay-via")).toEqual([]);
    // Only a relay that took this sender's plan reports health to it.
    await fake.frame("v1", { t: "relay-health", lim: "none", enc: 0 });
    expect(fake.framesTo("v3", "relay-via")).toEqual([{ t: "relay-via", relay: "v1", v: 1 }]);
    expect(fake.framesTo("v5", "relay-via")).toEqual([{ t: "relay-via", relay: "v1", v: 1 }]);
    expect(fake.framesTo("v4", "relay-via")).toEqual([]);
  });

  it("pauses a child's direct link only after relay-ok and restores it at once on relay-direct", async () => {
    const fake = await senderWithFive();
    expect(fake.tree.sendTree().paused.has("v3")).toBe(false);
    await fake.frame("v3", { t: "relay-ok", relay: "v1" });
    expect(fake.tree.sendTree().paused.has("v3")).toBe(true);
    fake.refreshEncodings.mockClear();
    await fake.frame("v3", { t: "relay-direct", why: "stall", sender: "me" });
    expect(fake.tree.sendTree().paused.has("v3")).toBe(false);
    expect(fake.refreshEncodings).toHaveBeenCalled();
    // Held direct for 30 s: it leaves the plan.
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via").at(-1)).toEqual({ t: "relay-via", relay: null, v: 1 });
    fake.advance(MEET_RELAY_TUNING.holdMs + 1);
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via").at(-1)).toMatchObject({ relay: expect.any(String) });
  });

  it("sends relay-via again every 2 s until the child confirms it (#2729)", async () => {
    const fake = await senderWithFive();
    expect(fake.framesTo("v3", "relay-via")).toHaveLength(1);
    fake.advance(1000);
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via")).toHaveLength(1);
    fake.advance(1000);
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via")).toEqual([
      { t: "relay-via", relay: "v1", v: 1 },
      { t: "relay-via", relay: "v1", v: 1 },
    ]);
    await fake.frame("v3", { t: "relay-ok", relay: "v1" });
    fake.advance(5000);
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via")).toHaveLength(2);
  });

  it("sends the plan and relay-via again when a channel opens (#2729)", async () => {
    const fake = await senderWithFive();
    await fake.frame("v4", { t: "relay-ok", relay: "v2" });
    fake.tree.channelOpened("v1");
    fake.tree.channelOpened("v3");
    fake.tree.channelOpened("v4");
    await fake.tick();
    expect(fake.framesTo("v1", "relay-plan")).toHaveLength(2);
    expect(fake.framesTo("v2", "relay-plan")).toHaveLength(1);
    expect(fake.framesTo("v3", "relay-via")).toHaveLength(2);
    // A child that confirmed its relay keeps it: nothing to send again.
    expect(fake.framesTo("v4", "relay-via")).toHaveLength(1);
  });

  it("ignores relay-ok from a viewer that is not a planned child", async () => {
    const fake = await senderWithFive();
    await fake.frame("v1", { t: "relay-ok", relay: "v2" });
    expect(fake.tree.sendTree().paused.size).toBe(0);
  });

  it("ignores relay-ok that names another relay than the child's current one", async () => {
    const fake = await senderWithFive();
    await fake.frame("v3", { t: "relay-ok", relay: "v2" });
    expect(fake.tree.sendTree().paused.has("v3")).toBe(false);
  });

  it("ignores relay-direct about another sender's tree", async () => {
    const fake = await senderWithFive();
    await fake.frame("v3", { t: "relay-ok", relay: "v1" });
    await fake.frame("v3", { t: "relay-direct", why: "stall", sender: "someone-else" });
    expect(fake.tree.sendTree().paused.has("v3")).toBe(true);
  });

  it("plans an acked child again at once after a clean relay-via null", async () => {
    const fake = await senderWithFive();
    await fake.frame("v3", { t: "relay-ok", relay: "v1" });
    fake.state.camera = false;
    await fake.tick();
    expect(fake.framesTo("v3", "relay-via").at(-1)).toEqual({ t: "relay-via", relay: null, v: 1 });
    expect(fake.tree.sendTree().paused.has("v3")).toBe(false);
    fake.state.camera = true;
    await fake.tick();
    for (const relay of ["v1", "v2"]) {
      await fake.frame(relay, { t: "relay-health", lim: "none", enc: 0 });
    }
    expect(fake.framesTo("v3", "relay-via").at(-1)).toMatchObject({ relay: expect.any(String) });
  });

  it("ends the tree when the camera turns off or a share starts", async () => {
    for (const change of ["camera", "sharing"] as const) {
      const fake = await senderWithFive();
      if (change === "camera") fake.state.camera = false;
      else fake.state.sharing = true;
      await fake.tick();
      expect(fake.tree.state().relays).toEqual({});
      expect(fake.framesTo("v1", "relay-plan").at(-1)).toMatchObject({ kids: {} });
      expect(fake.framesTo("v3", "relay-via").at(-1)).toMatchObject({ relay: null });
      expect(fake.tree.sendTree().uplift.size).toBe(0);
    }
  });

  it("drops a relay whose health stays CPU-limited for more than 5 s", async () => {
    const fake = await senderWithFive();
    await fake.frame("v1", { t: "relay-health", lim: "cpu", enc: 2 });
    fake.advance(MEET_RELAY_TUNING.healthDropMs);
    await fake.frame("v1", { t: "relay-health", lim: "cpu", enc: 2 });
    await fake.tick();
    expect(fake.tree.state().relays.v1).toBeDefined();
    fake.advance(1);
    await fake.tick();
    expect(fake.tree.state().relays.v1).toBeUndefined();
    expect(fake.framesTo("v1", "relay-plan").at(-1)).toMatchObject({ kids: {} });
  });

  it("ignores health from a peer that is not a planned relay", async () => {
    const fake = await senderWithFive();
    fake.state.camera = false;
    await fake.tick();
    expect(fake.tree.state().relays).toEqual({});
    // A report still on its way after the empty plan.
    await fake.frame("v1", { t: "relay-health", lim: "none", enc: 2 });
    fake.advance(MEET_RELAY_TUNING.healthDropMs + 1);
    fake.state.camera = true;
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toContain("v1");
  });

  it("drops a relay that forwards to more children than planned", async () => {
    const fake = await senderWithFive();
    await fake.frame("v2", { t: "relay-health", lim: "none", enc: 3 });
    fake.advance(MEET_RELAY_TUNING.healthDropMs + 1);
    await fake.tick();
    expect(fake.tree.state().relays.v2).toBeUndefined();
  });

  it("re-plans at once when a relay leaves", async () => {
    const fake = await senderWithFive();
    fake.links.delete("v1");
    fake.hints.delete("v1");
    fake.tree.peerLeft("v1");
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).not.toContain("v1");
  });

  it("keeps the budget through one tick without a sample", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    let bps: number | null = 10_000_000;
    const fake = setup(ids, { fixedBudgetBps: () => null });
    fake.host.stats.outgoingBitrate = async () => bps;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
    bps = null;
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
  });

  it("falls back to the rate this tab sends when the browser has no estimate", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids, { fixedBudgetBps: () => null });
    let bytes = 0;
    // Like Firefox: no availableOutgoingBitrate; 2 Mbps out on each of five links.
    fake.host.stats.bytesSent = async () => bytes;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
      bytes += 250_000;
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
  });

  it("does not hold a weak device to the rate it sends when the browser has no estimate", async () => {
    const ids = ["v1", "v2", "v3"];
    const fake = setup(ids, { fixedBudgetBps: () => null, weakDevice: () => true });
    let bytes = 0;
    // Like Firefox on Android: no estimate; what goes out sits below what the encoders may send.
    fake.host.stats.bytesSent = async () => bytes;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs * 4; at += 1_000) {
      await fake.tick();
      expect(fake.tree.sendTree().capped?.size ?? 0).toBe(0);
      fake.advance(1_000);
      bytes += 5_000;
    }
  });

  it("keeps the tree when the send rate falls because the tree paused direct video", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids, { fixedBudgetBps: () => null });
    let bytes = 0;
    let step = 250_000;
    fake.host.stats.bytesSent = async () => bytes;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
      bytes += step;
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
    // The tree now carries the load: every link sends far less than before.
    step = 50_000;
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs * 2; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
      bytes += step;
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
  });

  it("keeps the tree through ticks with no new bytes or failing stats", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids, { fixedBudgetBps: () => null });
    let bytes = 0;
    let failing = false;
    fake.host.stats.bytesSent = async () => {
      if (failing) throw new Error("stats gone");
      return bytes;
    };
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
      bytes += 250_000;
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
    // Past the window with the counters standing still, then with stats failing.
    fake.advance(MEET_RELAY_TUNING.budgetWindowMs + 1_000);
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
    failing = true;
    fake.advance(1_000);
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toEqual(["v1", "v2"]);
  });

  it("holds a weak device to the sum of its links' estimates, not one link's (#2961)", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"];
    const fake = setup(ids, { fixedBudgetBps: () => null, weakDevice: () => true });
    // Like the Galaxy A06: each link estimates about 0.9 Mbps; together they carry 8 Mbps.
    fake.host.stats.outgoingBitrate = async () => 900_000;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
    }
    await fake.tick();
    const input = fake.tree.state().planInput;
    expect(input?.budgetBps).toBe(9 * 900_000);
    expect(Object.values(input?.capped ?? {})).not.toContain("off");
  });

  it("drops a weak device's budget with its links' estimates (#2961)", async () => {
    const ids = ["v1", "v2", "v3", "v4"];
    let bps = 2_000_000;
    const fake = setup(ids, { fixedBudgetBps: () => null, weakDevice: () => true });
    fake.host.stats.outgoingBitrate = async () => bps;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
    }
    await fake.tick();
    expect(fake.tree.state().planInput?.budgetBps).toBe(4 * 2_000_000);
    // Congestion: every link's estimate falls; once the window turns over, so does the budget.
    bps = 300_000;
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
    }
    await fake.tick();
    expect(fake.tree.state().planInput?.budgetBps).toBe(4 * 300_000);
  });

  it("switches no viewer off while a weak device's estimates warm up (#2961)", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"];
    const fake = setup(ids, { fixedBudgetBps: () => null, weakDevice: () => true });
    // Links that just started: each estimates 100 kbps, 0.9 Mbps in all.
    fake.host.stats.outgoingBitrate = async () => 100_000;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    const offs = () =>
      Object.values(fake.tree.state().planInput?.capped ?? {}).filter((tier) => tier === "off");
    for (let at = 0; at < MEET_RELAY_TUNING.budgetWarmUpMs; at += 1_000) {
      await fake.tick();
      expect(offs()).toEqual([]);
      fake.advance(1_000);
    }
    // The estimates never grew: past the warm-up the budget is the limit again.
    fake.advance(1_000);
    await fake.tick();
    expect(offs().length).toBeGreaterThan(0);
  });

  it("keeps a desktop's plan on the per-link median", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids, { fixedBudgetBps: () => null, weakDevice: () => false });
    fake.host.stats.outgoingBitrate = async () => 3_000_000;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    for (let at = 0; at <= MEET_RELAY_TUNING.budgetWindowMs + 1_000; at += 1_000) {
      await fake.tick();
      fake.advance(1_000);
    }
    await fake.tick();
    expect(fake.tree.state().planInput?.budgetBps).toBe(3_000_000);
  });

  it("plans nothing without a budget median", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids, { fixedBudgetBps: () => null });
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    await fake.tick();
    expect(fake.tree.state().relays).toEqual({});
  });
});

describe("MeetRelayTree relay", () => {
  it("serves a planned child once its link here is up (#2729)", async () => {
    const fake = setup(["s"]);
    await fake.frame("s", {
      t: "relay-plan",
      kids: { c1: SHOWN },
      up: MEET_RELAY_TUNING.upliftBps,
    });
    expect(fake.tree.forward.servedKids()).toEqual([]);
    fake.links.set("c1", fakeLink("c1"));
    await fake.tick();
    expect(fake.tree.forward.servedKids()).toEqual(["c1"]);
    const source = fake.links.get("s")?.camera.receiver.track;
    await vi.waitFor(() => expect(fake.links.get("c1")?.slot.sender.track).toBe(source));
    // The source never sent the plan again.
    expect(fake.sent.filter((entry) => entry.frame.t === "relay-plan")).toEqual([]);
  });

  it("forwards the sender's camera per child with that child's encoding", async () => {
    const fake = setup(["s", "c1", "c2"]);
    const big: MeetDcView = { on: true, w: 1280, h: 720, dpr: 1, feat: false };
    await fake.frame("s", {
      t: "relay-plan",
      kids: { c1: SHOWN, c2: big },
      up: MEET_RELAY_TUNING.upliftBps,
    });
    const source = fake.links.get("s")?.camera.receiver.track;
    const c1 = fake.links.get("c1")?.slot.sender;
    const c2 = fake.links.get("c2")?.slot.sender;
    await vi.waitFor(() => expect(c2?.setParameters).toHaveBeenCalled());
    expect(c1?.track).toBe(source);
    expect(c2?.track).toBe(source);
    const small = hintEncodingForView(SHOWN, "p360") as HintEncoding;
    const large = hintEncodingForView(big, "p360") as HintEncoding;
    expect(c1?.params().encodings[0]).toMatchObject({ active: true, maxBitrate: small.maxBitrate });
    expect(c1?.params().encodings[0]?.scaleResolutionDownBy).toBeCloseTo(720 / small.height);
    // A larger view gets a larger rung, within today's ceiling for three remote people.
    expect(large.maxBitrate).toBeGreaterThan(small.maxBitrate);
    expect(c2?.params().encodings[0]).toMatchObject({
      maxBitrate: large.maxBitrate,
      scaleResolutionDownBy: 720 / large.height,
    });
    expect(fake.tree.state().relayingFor).toBe("s");
  });

  it("relays for one sender at a time and tells everyone else it cannot relay", async () => {
    const fake = setup(["s", "t", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.framesTo("t", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: false, v: 1 });
    expect(fake.framesTo("c1", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: false, v: 1 });
    expect(fake.framesTo("s", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: true, v: 1 });
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("s");
    // An empty plan from S ends the role and restores the caps.
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBeNull();
    expect(fake.framesTo("t", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: true, v: 1 });
    expect(fake.links.get("c1")?.slot.sender.track).toBeNull();
  });

  it("empties a child's slot at once on relay-direct", async () => {
    const fake = setup(["s", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const slot = fake.links.get("c1")?.slot.sender;
    await vi.waitFor(() => expect(slot?.track).not.toBeNull());
    await fake.frame("c1", { t: "relay-direct", why: "stall", sender: "s" });
    expect(slot?.replaceTrack).toHaveBeenLastCalledWith(null);
    // A re-apply before the sender's new plan does not refill it.
    await fake.tick();
    expect(slot?.track).toBeNull();
  });

  it("keeps a child's slot on relay-direct about another sender's tree", async () => {
    const fake = setup(["s", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const slot = fake.links.get("c1")?.slot.sender;
    await vi.waitFor(() => expect(slot?.track).not.toBeNull());
    await fake.frame("c1", { t: "relay-direct", why: "stall", sender: "other" });
    expect(slot?.track).not.toBeNull();
  });

  it("does not refill a slot when the plan ends while a child is being applied", async () => {
    const fake = setup(["s", "c1"]);
    let release: (value: boolean) => void = () => {};
    fake.host.stats.pairRelayed = () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      });
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    release(false);
    await fake.tick();
    expect(fake.links.get("c1")?.slot.sender.track).toBeNull();
    expect(fake.tree.state().relayingFor).toBeNull();
  });

  it("counts a stray slot that still forwards a track in health, so a leak shows", async () => {
    const fake = setup(["s", "c1", "stray"]);
    const stray = fake.links.get("stray")?.slot.sender;
    stray?.replaceTrack(fakeTrack("old"));
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    await fake.tick();
    expect(fake.framesTo("s", "relay-health").at(-1)).toMatchObject({ enc: 2 });
  });

  it("does not forward to a child on a TURN pair or a link that is down", async () => {
    const fake = setup(["s", "c1", "c2"]);
    fake.relayedPairs.add(fake.links.get("c1")?.pc as RTCPeerConnection);
    (fake.links.get("c2") as Link).pc.connectionState = "disconnected";
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN, c2: SHOWN }, up: 1_500_000 });
    await fake.tick();
    expect(fake.links.get("c1")?.slot.sender.track).toBeNull();
    expect(fake.links.get("c2")?.slot.sender.track).toBeNull();
  });

  it("reports health every 2 s: forwarding slots and the majority limitation", async () => {
    const fake = setup(["s", "c1", "c2", "c3"]);
    await fake.frame("s", {
      t: "relay-plan",
      kids: { c1: SHOWN, c2: SHOWN, c3: SHOWN },
      up: 1_500_000,
    });
    for (const id of ["c1", "c2"]) {
      fake.limitations.set(fake.links.get(id)?.slot.sender as unknown as RTCRtpSender, "cpu");
    }
    await fake.tick();
    expect(fake.framesTo("s", "relay-health").at(-1)).toEqual({
      t: "relay-health",
      lim: "cpu",
      enc: 3,
      v: 1,
    });
    await fake.tick();
    expect(fake.framesTo("s", "relay-health")).toHaveLength(1);
    fake.advance(MEET_RELAY_TUNING.healthIntervalMs);
    await fake.tick();
    expect(fake.framesTo("s", "relay-health")).toHaveLength(2);
  });
});

describe("MeetRelayTree relay priority (#2816)", () => {
  const FEATURED: MeetDcView = { ...SHOWN, feat: true };
  const prioTo = (fake: ReturnType<typeof setup>, to: string) =>
    fake.framesTo(to, "relay-prio").at(-1);

  it("announces its priority to every remote: a weak device asks first", async () => {
    const fake = setup(["a", "b"], { weakDevice: () => true });
    expect(prioTo(fake, "a")).toEqual({ t: "relay-prio", p: 1, v: 1 });
    expect(prioTo(fake, "b")).toEqual({ t: "relay-prio", p: 1, v: 1 });
    await fake.tick();
    // Unchanged: nothing goes out again, until a channel reopens.
    expect(fake.framesTo("a", "relay-prio")).toHaveLength(1);
    fake.tree.channelOpened("a");
    expect(fake.framesTo("a", "relay-prio")).toHaveLength(2);
  });

  it("never offers itself as a relay on a weak device, whatever the override says", () => {
    const fake = setup(["a"], { weakDevice: () => true, mayRelay: () => true });
    expect(fake.framesTo("a", "relay-cap")).toEqual([{ t: "relay-cap", ok: false, v: 1 }]);
  });

  it("raises its priority at once when featured, and lowers it only after the hold", async () => {
    const fake = setup(["a", "b"]);
    expect(prioTo(fake, "a")).toMatchObject({ p: 0 });
    fake.hints.set("a", { pc: fake.links.get("a")?.pc as RTCPeerConnection, view: FEATURED });
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 2 });
    expect(prioTo(fake, "b")).toMatchObject({ p: 2 });
    fake.hints.set("a", { pc: fake.links.get("a")?.pc as RTCPeerConnection, view: SHOWN });
    await fake.tick();
    fake.advance(RELAY_PRIORITY_TUNING.holdMs - 1);
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 2 });
    fake.advance(1);
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 0 });
    expect(fake.tree.state().priority.mine).toBe(0);
  });

  it("counts as speaking from the microphone's level, only while the mic is on", async () => {
    let mic = true;
    let energy = 0;
    let duration = 0;
    const fake = setup(["a"], { micOn: () => mic });
    fake.host.stats.micEnergy = async () => ({ energy, duration });
    await fake.tick();
    // Level 0.1 over the next second: above the speaking line.
    energy += 0.01;
    duration += 1;
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 2 });
    // Silence, past the hold.
    duration += 1;
    await fake.tick();
    fake.advance(RELAY_PRIORITY_TUNING.holdMs);
    duration += 1;
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 0 });
    // Loud, but muted: not speaking.
    mic = false;
    energy += 1;
    duration += 1;
    await fake.tick();
    energy += 1;
    duration += 1;
    await fake.tick();
    expect(prioTo(fake, "a")).toMatchObject({ p: 0 });
  });

  it("gives way to a higher priority after the yield hold, break before make", async () => {
    const fake = setup(["s", "t", "c1", "c2"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const c1 = fake.links.get("c1")?.slot.sender;
    await vi.waitFor(() => expect(c1?.track).not.toBeNull());
    // T speaks: within the yield hold this tab still keeps S.
    await fake.frame("t", { t: "relay-prio", p: 2 });
    expect(fake.framesTo("t", "relay-cap").at(-1)).toMatchObject({ ok: false });
    await fake.frame("t", { t: "relay-plan", kids: { c2: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("s");
    // After the hold the cap to T turns true on the next tick.
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs);
    await fake.tick();
    expect(fake.framesTo("t", "relay-cap").at(-1)).toMatchObject({ ok: true });
    const before = fake.sent.length;
    await fake.frame("t", { t: "relay-plan", kids: { c2: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
    // The old plan ended first: S's child lost its slot, and S hears it may not use this relay.
    expect(c1?.track).toBeNull();
    const after = fake.sent.slice(before);
    expect(after).toContainEqual({ to: "s", frame: { t: "relay-cap", ok: false, v: 1 } });
    expect(after.some((entry) => entry.to === "t" && entry.frame.t === "relay-cap")).toBe(false);
    const c2 = fake.links.get("c2")?.slot.sender;
    await vi.waitFor(() => expect(c2?.track).toBe(fake.links.get("t")?.camera.receiver.track));
    // S's plan now is the lower one: it is dropped, and so is an empty one.
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
  });

  it("a child in both plans gets the new sender only once the old one let go (RTP)", async () => {
    const fake = setup(["s", "t", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const slot = fake.links.get("c1")?.slot.sender;
    const sCamera = fake.links.get("s")?.camera.receiver.track;
    const tCamera = fake.links.get("t")?.camera.receiver.track;
    await vi.waitFor(() => expect(slot?.track).toBe(sCamera));
    // The slot's null swap stays in flight until released.
    let release = () => {};
    const original = slot!.replaceTrack.getMockImplementation()!;
    slot!.replaceTrack.mockImplementation(async (track) => {
      if (track === null) await new Promise<void>((resolve) => (release = resolve));
      await original(track);
    });
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs);
    await fake.frame("t", { t: "relay-prio", p: 2 });
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
    // S has not moved C1 off this relay yet: C1 may still show the slot as S.
    await fake.tick();
    expect(slot?.replaceTrack).not.toHaveBeenCalledWith(tCamera);
    // S lets go; the empty plan ends the handover, but the null swap is still in flight.
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
    expect(slot?.replaceTrack).not.toHaveBeenCalledWith(tCamera);
    release();
    await vi.waitFor(() => expect(slot?.track).toBe(tCamera));
    const calls = slot!.replaceTrack.mock.calls.map(([track]) => track);
    expect(calls.lastIndexOf(null)).toBeLessThan(calls.indexOf(tCamera as MediaStreamTrack));
  });

  it("ends the handover after its timeout when the old sender never lets go", async () => {
    const fake = setup(["s", "t", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const slot = fake.links.get("c1")?.slot.sender;
    await vi.waitFor(() => expect(slot?.track).not.toBeNull());
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs);
    await fake.frame("t", { t: "relay-prio", p: 2 });
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    await fake.tick();
    expect(slot?.track).toBeNull();
    fake.advance(MEET_RELAY_HANDOVER_MS);
    await fake.tick();
    await vi.waitFor(() => expect(slot?.track).toBe(fake.links.get("t")?.camera.receiver.track));
  });

  it("keeps the new sender for the yield hold, so a third cannot pull it away at once", async () => {
    const fake = setup(["s", "t", "u", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs);
    await fake.frame("t", { t: "relay-prio", p: 1 });
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
    await fake.frame("u", { t: "relay-prio", p: 3 });
    expect(fake.framesTo("u", "relay-cap").at(-1)).toMatchObject({ ok: false });
    await fake.frame("u", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("t");
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs);
    await fake.frame("u", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("u");
  });

  it("never gives way between equal priorities: two speakers keep their relays", async () => {
    const fake = setup(["s", "t", "c1"]);
    await fake.frame("s", { t: "relay-prio", p: 2 });
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    await fake.frame("t", { t: "relay-prio", p: 2 });
    fake.advance(RELAY_PRIORITY_TUNING.yieldHoldMs * 4);
    await fake.tick();
    expect(fake.framesTo("t", "relay-cap").at(-1)).toMatchObject({ ok: false });
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("s");
  });

  it("as the sender that lost a relay, moves its children off it at once", async () => {
    const fake = await senderWithFive();
    const before = fake.tree.state().relays;
    const lost = before.v1 ?? [];
    expect(lost.length).toBeGreaterThan(0);
    await fake.frame("v1", { t: "relay-cap", ok: false });
    const after = fake.tree.state().relays;
    expect(Object.keys(after)).not.toContain("v1");
    expect(fake.framesTo("v1", "relay-plan").at(-1)).toMatchObject({ kids: {} });
    for (const kid of lost) {
      // Direct, or with the other relay once it is placed there: never still on V1.
      expect(fake.tree.state().acked[kid]).not.toBe("v1");
      const via = fake.framesTo(kid, "relay-via").at(-1) as { relay: string | null } | undefined;
      expect(via?.relay).not.toBe("v1");
    }
  });
});

describe("MeetRelayTree child", () => {
  async function childOf(relay = "r") {
    const fake = setup(["s", relay]);
    await fake.frame("s", { t: "relay-via", relay });
    const slot = fake.links.get(relay)?.slot as Link["slot"];
    const receiver = slot.receiver as unknown as RTCRtpReceiver;
    await fake.childTick();
    return { fake, slot, receiver };
  }

  it("swaps the relayed track into the sender's stream after frames decode, then sends relay-ok", async () => {
    const { fake, slot, receiver } = await childOf();
    const stream = fake.links.get("s")?.stream as MediaStream;
    const direct = fake.links.get("s")?.camera.receiver.track;
    expect(fake.framesTo("s", "relay-ok")).toHaveLength(0);
    fake.frames.set(receiver, 3);
    await fake.childTick();
    expect(stream.getVideoTracks()).toEqual([slot.receiver.track]);
    expect(stream.getTracks()).not.toContain(direct);
    expect(fake.rebind).toHaveBeenCalledWith(stream);
    expect(fake.framesTo("s", "relay-ok")).toEqual([{ t: "relay-ok", relay: "r", v: 1 }]);
  });

  it("keeps the relayed track in the stream when the direct one comes back (#2729)", async () => {
    const { fake, slot, receiver } = await childOf();
    const stream = fake.links.get("s")?.stream as MediaStream;
    const direct = fake.links.get("s")?.camera.receiver.track as MediaStreamTrack;
    fake.frames.set(receiver, 3);
    await fake.childTick();
    expect(stream.getVideoTracks()).toEqual([slot.receiver.track]);
    // A later ontrack puts the paused direct track back.
    stream.addTrack(direct);
    fake.rebind.mockClear();
    fake.frames.set(receiver, 6);
    await fake.childTick();
    expect(stream.getVideoTracks()).toEqual([slot.receiver.track]);
    expect(fake.rebind).toHaveBeenCalledWith(stream);
    // Nothing changed: no rebind.
    fake.rebind.mockClear();
    fake.frames.set(receiver, 9);
    await fake.childTick();
    expect(fake.rebind).not.toHaveBeenCalled();
    // A swap back still restores the direct track.
    await fake.frame("s", { t: "relay-via", relay: null });
    expect(stream.getVideoTracks()).toEqual([direct]);
  });

  it("says relay-ok again when the same relay-via comes again (#2729)", async () => {
    const { fake, receiver } = await childOf();
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.framesTo("s", "relay-ok")).toHaveLength(0);
    fake.frames.set(receiver, 3);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-ok")).toHaveLength(1);
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.framesTo("s", "relay-ok")).toEqual([
      { t: "relay-ok", relay: "r", v: 1 },
      { t: "relay-ok", relay: "r", v: 1 },
    ]);
  });

  it("takes a relay-via that came before the relay's link, once it comes again (#2729)", async () => {
    const fake = setup(["s"]);
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.tree.state().served).toEqual({});
    fake.links.set("r", fakeLink("r"));
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.tree.state().served).toEqual({ s: { relay: "r", swapped: false } });
  });

  it("falls back after 1 s without a relayed frame and stays direct for 30 s", async () => {
    const { fake, receiver } = await childOf();
    fake.frames.set(receiver, 3);
    await fake.childTick();
    fake.advance(MEET_RELAY_TUNING.stallMs + 1);
    await fake.childTick();
    const stream = fake.links.get("s")?.stream as MediaStream;
    expect(stream.getVideoTracks()).toEqual([fake.links.get("s")?.camera.receiver.track]);
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "stall", sender: "s", v: 1 },
    ]);
    expect(fake.framesTo("r", "relay-direct")).toEqual([
      { t: "relay-direct", why: "stall", sender: "s", v: 1 },
    ]);
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.tree.state().served).toEqual({});
    fake.advance(MEET_RELAY_TUNING.holdMs);
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.tree.state().served).toEqual({ s: { relay: "r", swapped: false } });
  });

  it("falls back when the relay link drops", async () => {
    const { fake, receiver } = await childOf();
    fake.frames.set(receiver, 3);
    await fake.childTick();
    (fake.links.get("r") as Link).pc.connectionState = "failed";
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "link", sender: "s", v: 1 },
    ]);
  });

  it("falls back when nothing arrives within 5 s of relay-via", async () => {
    const { fake } = await childOf();
    fake.advance(MEET_RELAY_TUNING.startTimeoutMs + 1);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "start", sender: "s", v: 1 },
    ]);
  });

  it("counts the start from when the relay link comes up, not from relay-via (#2728)", async () => {
    const fake = setup(["s", "r"]);
    const relayPc = (fake.links.get("r") as Link).pc;
    relayPc.connectionState = "connecting";
    await fake.frame("s", { t: "relay-via", relay: "r" });
    fake.advance(4000);
    await fake.childTick();
    relayPc.connectionState = "connected";
    await fake.childTick();
    fake.advance(MEET_RELAY_TUNING.startTimeoutMs);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    fake.advance(1);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "start", sender: "s", v: 1 },
    ]);
  });

  it("falls back 15 s after relay-via however late the relay link came up (#2728)", async () => {
    const fake = setup(["s", "r"]);
    const relayPc = (fake.links.get("r") as Link).pc;
    relayPc.connectionState = "connecting";
    await fake.frame("s", { t: "relay-via", relay: "r" });
    fake.advance(MEET_RELAY_TUNING.startMaxMs - 2000);
    await fake.childTick();
    relayPc.connectionState = "connected";
    await fake.childTick();
    fake.advance(2000);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    fake.advance(1);
    await fake.childTick();
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "start", sender: "s", v: 1 },
    ]);
  });

  it("tells a held sender the reason of the fallback that holds it, not a new start (#2728)", async () => {
    const { fake, receiver } = await childOf();
    fake.frames.set(receiver, 3);
    await fake.childTick();
    fake.advance(MEET_RELAY_TUNING.stallMs + 1);
    await fake.childTick();
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      { t: "relay-direct", why: "stall", sender: "s", v: 1 },
    ]);
  });

  it("falls back at once when the relay leaves the call", async () => {
    const { fake, receiver } = await childOf();
    fake.frames.set(receiver, 3);
    await fake.childTick();
    fake.tree.peerLeft("r");
    expect(fake.framesTo("s", "relay-direct")).toEqual([
      { t: "relay-direct", why: "link", sender: "s", v: 1 },
    ]);
  });

  it("swaps back without a hold on relay-via null", async () => {
    const { fake, receiver } = await childOf();
    fake.frames.set(receiver, 3);
    await fake.childTick();
    await fake.frame("s", { t: "relay-via", relay: null });
    expect(fake.framesTo("s", "relay-direct")).toHaveLength(0);
    await fake.frame("s", { t: "relay-via", relay: "r" });
    expect(fake.tree.state().served).toEqual({ s: { relay: "r", swapped: false } });
  });

  it("refuses a relay that is the sender itself, this tab, or not in the call", async () => {
    const fake = setup(["s"]);
    for (const relay of ["s", "me", "ghost"]) await fake.frame("s", { t: "relay-via", relay });
    expect(fake.tree.state().served).toEqual({});
  });

  it("never touches audio", async () => {
    const { fake, receiver } = await childOf();
    const audio = { kind: "audio", id: "mic" } as MediaStreamTrack;
    const stream = fake.links.get("s")?.stream as MediaStream;
    stream.addTrack(audio);
    fake.frames.set(receiver, 3);
    await fake.childTick();
    fake.advance(MEET_RELAY_TUNING.stallMs + 1);
    await fake.childTick();
    expect(stream.getTracks()).toContain(audio);
    expect(relaySlotOf(fake.links.get("r")?.pc as RTCPeerConnection)?.receiver.track?.kind).toBe(
      "video",
    );
  });
});

/** A frames carrier stand-in: the tree's side of #2634, without channels or codecs. */
function fakeCarrier(
  opts: { canSend?: boolean; links?: string[]; slow?: Array<"small" | "direct"> } = {},
) {
  const shown = new Map<
    string,
    {
      relay: string;
      frames: number;
      sent?: number;
      track: MediaStreamTrack | null;
      kind: "camera" | "share";
    }
  >();
  const own: { kind: "camera" | "share"; bps: number } = {
    kind: "camera",
    bps: FRAMES_TUNING.mainBitrate,
  };
  const carrier = {
    canSend: vi.fn(() => opts.canSend ?? true),
    sendingKind: vi.fn(() => own.kind),
    sendBitrate: vi.fn(() => own.bps),
    setRelayRung: vi.fn(),
    relayRung: vi.fn(() => null),
    linkOpen: vi.fn((id: string) => (opts.links ?? []).includes(id)),
    channelOpened: vi.fn(),
    handleCap: vi.fn(),
    peerLeft: vi.fn(),
    stop: vi.fn(),
    tick: vi.fn(),
    setTargets: vi.fn(),
    setRelay: vi.fn(),
    viaChanged: vi.fn(),
    forwardingCount: vi.fn(() => 2),
    sending: vi.fn(() => ({ targets: [], encoding: false, links: [] })),
    relaying: vi.fn(() => ({ source: null, kids: [], links: [] })),
    receiving: vi.fn(() => ({})),
    progress: vi.fn((sender: string, relay: string) => {
      const entry = shown.get(sender);
      return entry && entry.relay === relay
        ? { frames: entry.frames, sent: entry.sent, track: entry.track, kind: entry.kind }
        : null;
    }),
    release: vi.fn((sender: string) => {
      shown.delete(sender);
    }),
    // The small rung first (#2638), as the test says; absent: direct video.
    ...(opts.slow ? { slow: vi.fn(() => opts.slow?.shift() ?? "direct") } : {}),
  };
  return {
    carrier: carrier as unknown as MeetFramesCarrier,
    mock: carrier,
    /** This tab's own stream: a live share and its bitrate (#2639). */
    own,
    /** The relay announced a trusted stream for `sender`; `frames` shown so far. */
    show: (
      sender: string,
      relay: string,
      frames: number,
      kind: "camera" | "share" = "camera",
      track?: MediaStreamTrack,
      /** The sender's frames those stand for (#2727); unknown when absent. */
      sent?: number,
    ) => {
      const known = shown.get(sender);
      shown.set(sender, {
        relay,
        frames,
        sent,
        kind,
        track: track ?? known?.track ?? fakeTrack(`${sender}-frames`),
      });
    },
  };
}

describe("MeetRelayTree frames carrier (#2634)", () => {
  async function framesSender(opts: { links?: string[]; canSend?: boolean } = {}) {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const frames = fakeCarrier({ links: opts.links ?? ids, canSend: opts.canSend });
    const fake = setup(ids, {}, frames.carrier);
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    await fake.tick();
    return { ...fake, fc: frames };
  }

  it("plans in frames mode: frames plans, no uplift, frames to the relays", async () => {
    const fake = await framesSender();
    expect(fake.tree.state().relays).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
    expect(fake.framesTo("v1", "relay-plan")).toEqual([
      {
        t: "relay-plan",
        kids: { v3: SHOWN, v5: SHOWN },
        up: FRAMES_TUNING.mainBitrate,
        c: "frames",
        v: 1,
      },
    ]);
    expect([...fake.tree.sendTree().uplift.keys()]).toEqual([]);
    // The codec choice hears the relays and their children.
    expect(fake.fc.mock.setTargets).toHaveBeenLastCalledWith(
      ["v1", "v2"],
      ["v1", "v2", "v3", "v5", "v4"],
    );
  });

  /** Seven viewers pin this phone (the 540 rung, 0.8 Mbps each) on a weak uplink (#2936). */
  async function pinnedPhone(budgetBps: number, weak = true, micOn = false) {
    const ids = ["v1", "v2", "v3", "v4", "v5", "v6", "v7"];
    const pinned: MeetDcView = { on: true, w: 960, h: 540, dpr: 1, feat: true };
    const frames = fakeCarrier({ links: ids });
    const fake = setup(
      ids,
      { fixedBudgetBps: () => budgetBps, weakDevice: () => weak, micOn: () => micOn },
      frames.carrier,
    );
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: pinned });
      await fake.frame(id, { t: "relay-cap", ok: true });
    }
    await fake.tick();
    return { ...fake, fc: frames };
  }

  it("gives a pinned phone on 1.7 Mbps one relay and keeps its send within budget", async () => {
    const fake = await pinnedPhone(1_700_000);
    const state = fake.tree.state();
    // One relay; which children it keeps depends on the plans while the caps came in.
    expect(Object.keys(state.relays)).toEqual(["v1"]);
    expect(state.relays.v1?.length).toBeGreaterThanOrEqual(5);
    expect(state.planInput?.relayRungBps).toBe(FRAMES_TUNING.mainBitrate);
    // Within budget, plus the small rung of each child until its relayed frames show.
    const kids = state.relays.v1?.length ?? 0;
    expect(state.planInput?.plannedSendBps).toBeLessThanOrEqual(1_700_000 + kids * 120_000);
    // The main rung: no relay rung for the encoder.
    expect(fake.fc.mock.setRelayRung).toHaveBeenLastCalledWith(null);
    // The relay's own direct video steps down to the small rung.
    expect(fake.tree.sendTree().capped?.get("v1")).toBe("small");
  });

  it("prices a relay at the small rung on a 0.43 Mbps 4G uplink and stays within it", async () => {
    const fake = await pinnedPhone(430_000);
    const state = fake.tree.state();
    expect(Object.keys(state.relays)).toHaveLength(1);
    expect(state.planInput?.relayRungBps).toBe(150_000);
    const kids = Object.values(state.relays).flat().length;
    expect(state.planInput?.plannedSendBps).toBeLessThanOrEqual(430_000 + kids * 120_000);
    expect(fake.fc.mock.setRelayRung).toHaveBeenLastCalledWith(FRAMES_TUNING.relayRungs[2]);
    expect(fake.framesTo("v1", "relay-plan").at(-1)).toMatchObject({ up: 150_000, c: "frames" });
    expect(fake.refreshEncodings).toHaveBeenCalled();
  });

  it("keeps the relay rung when the tree ends, so the tail runs small (#2959)", async () => {
    const fake = await pinnedPhone(430_000);
    expect(fake.fc.mock.setRelayRung).toHaveBeenLastCalledWith(FRAMES_TUNING.relayRungs[2]);
    // Every viewer unpins and hides the phone: no tree, frames go on for the tail.
    for (const [id, hint] of fake.hints) {
      fake.hints.set(id, { ...hint, view: { ...hint.view, on: false } });
    }
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays)).toHaveLength(0);
    // Not back to the main rung, which a weak phone pays two to three times for.
    expect(fake.fc.mock.setRelayRung).not.toHaveBeenLastCalledWith(null);
    expect(fake.fc.mock.setRelayRung).toHaveBeenLastCalledWith(FRAMES_TUNING.relayRungs[2]);
  });

  it("prices a live share at its profile bitrate, not the small tile's camera rung", async () => {
    const ids = Array.from({ length: 9 }, (_, i) => `v${i + 1}`);
    const fake = setup(ids, { fixedBudgetBps: () => 1_700_000, weakDevice: () => true });
    fake.state.sharing = true;
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: SHOWN });
    }
    await fake.tick();
    const capped = fake.tree.sendTree().capped;
    // A non-featured share with several remotes sends 500 kbps; the small rung sends 120 kbps.
    const sent = ids.reduce((sum, id) => {
      const tier = capped?.get(id);
      return sum + (tier === "off" ? 0 : tier === "small" ? 120_000 : 500_000);
    }, 0);
    expect(sent).toBeLessThanOrEqual(1_700_000);
    expect(ids.some((id) => capped?.has(id))).toBe(true);
  });

  it("holds only a weak device to the budget: a desktop keeps today's plan, uncapped", async () => {
    const fake = await pinnedPhone(1_700_000, false);
    expect(fake.tree.state().relays).toEqual({});
    expect(fake.tree.sendTree().capped?.size ?? 0).toBe(0);
  });

  it("frees a child's direct link from the budget once it took relayed frames", async () => {
    const fake = await pinnedPhone(1_700_000);
    // The relay accepted; the children heard their via and confirmed relayed frames.
    await fake.frame("v1", { t: "relay-health", lim: "none", enc: 0 });
    const kids = fake.tree.state().relays.v1 ?? [];
    for (const kid of kids) await fake.frame(kid, { t: "relay-ok", relay: "v1" });
    await fake.tick();
    const tree = fake.tree.sendTree();
    expect([...tree.paused].sort()).toEqual([...kids].sort());
    // 1.7 − 1.2 Mbps leaves 0.5 Mbps for the relay's own stream and any direct viewer:
    // each at the small rung, none of the confirmed children capped any more.
    expect(tree.capped?.get("v1")).toBe("small");
    for (const kid of kids) expect(tree.capped?.has(kid)).toBe(false);
    expect(fake.tree.state().planInput?.plannedSendBps).toBeLessThanOrEqual(1_700_000);
  });

  it("takes a weak device's audio off its budget before planning video", async () => {
    // Microphone on, no audio reading yet: one Opus stream per connected link.
    const fake = await pinnedPhone(1_700_000, true, true);
    await fake.frame("v1", { t: "relay-health", lim: "none", enc: 0 });
    const kids = fake.tree.state().relays.v1 ?? [];
    for (const kid of kids) await fake.frame(kid, { t: "relay-ok", relay: "v1" });
    await fake.tick();
    const input = fake.tree.state().planInput;
    expect(input?.audioReserveBps).toBe(7 * 24_000);
    expect(input?.budgetBps).toBe(1_700_000 - 7 * 24_000);
    expect((input?.plannedSendBps ?? 0) + (input?.audioReserveBps ?? 0)).toBeLessThanOrEqual(
      1_700_000,
    );
  });

  it("reserves no audio on a desktop", async () => {
    const fake = await pinnedPhone(1_700_000, false, true);
    expect(fake.tree.state().planInput?.audioReserveBps).toBe(0);
    expect(fake.tree.state().planInput?.budgetBps).toBe(1_700_000);
  });

  it("keeps remotes without open frame channels out of a frames tree", async () => {
    const fake = await framesSender({ links: ["v1", "v3", "v4", "v5"] });
    const planned = Object.entries(fake.tree.state().relays).flat(2);
    expect(planned).not.toContain("v2");
  });

  it("plans the RTP tree when this tab cannot encode frames", async () => {
    const fake = await framesSender({ canSend: false });
    expect(fake.framesTo("v1", "relay-plan")).toEqual([
      { t: "relay-plan", kids: { v3: SHOWN, v5: SHOWN }, up: MEET_RELAY_TUNING.upliftBps, v: 1 },
    ]);
    expect([...fake.tree.sendTree().uplift.keys()]).toEqual(["v1", "v2"]);
    expect(fake.fc.mock.setTargets).toHaveBeenLastCalledWith([], []);
  });

  it("ends frames to the relays when the camera goes off", async () => {
    const fake = await framesSender();
    fake.state.camera = false;
    await fake.tick();
    expect(fake.fc.mock.setTargets).toHaveBeenLastCalledWith([], []);
  });

  it("plans a live share as its own frames tree, at the share's bitrate (#2639)", async () => {
    const fake = await framesSender();
    fake.fc.own.kind = "share";
    fake.fc.own.bps = 900_000;
    fake.state.sharing = true;
    fake.state.camera = false;
    await fake.tick();
    expect(fake.tree.state().relays).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
    expect(fake.framesTo("v1", "relay-plan").at(-1)).toEqual({
      t: "relay-plan",
      kids: { v3: SHOWN, v5: SHOWN },
      up: 900_000,
      c: "frames",
      v: 1,
    });
    expect(fake.fc.mock.setTargets).toHaveBeenLastCalledWith(
      ["v1", "v2"],
      ["v1", "v2", "v3", "v5", "v4"],
    );
    // The share ends: the camera is off, so the tree ends with it.
    fake.fc.own.kind = "camera";
    fake.state.sharing = false;
    await fake.tick();
    expect(fake.fc.mock.setTargets).toHaveBeenLastCalledWith([], []);
  });

  it("plans no tree for a share that cannot go as frames: it stays direct", async () => {
    const fake = await framesSender({ canSend: false });
    fake.state.sharing = true;
    await fake.tick();
    expect(fake.tree.state().relays).toEqual({});
    expect([...fake.tree.sendTree().uplift.keys()]).toEqual([]);
  });

  it("relays a frames plan with the carrier and leaves the relay slots empty", async () => {
    const frames = fakeCarrier({ links: ["s", "c1", "c2"] });
    const fake = setup(["s", "c1", "c2"], {}, frames.carrier);
    await fake.frame("s", {
      t: "relay-plan",
      kids: { c1: SHOWN, c2: SHOWN },
      up: FRAMES_TUNING.mainBitrate,
      c: "frames",
    });
    expect(frames.mock.setRelay).toHaveBeenLastCalledWith("s", ["c1", "c2"]);
    await fake.tick();
    expect(fake.links.get("c1")?.slot.sender.replaceTrack).not.toHaveBeenCalled();
    expect(fake.framesTo("s", "relay-health").at(-1)).toEqual({
      t: "relay-health",
      lim: "none",
      enc: 2,
      v: 1,
    });
    await fake.frame("c1", { t: "relay-direct", why: "stall", sender: "s" });
    expect(frames.mock.setRelay).toHaveBeenLastCalledWith("s", ["c2"]);
    await fake.frame("s", {
      t: "relay-plan",
      kids: {},
      up: FRAMES_TUNING.mainBitrate,
      c: "frames",
    });
    expect(frames.mock.setRelay).toHaveBeenLastCalledWith(null, []);
  });

  it("routes frames-cap, channel opens and leaves to the carrier", () => {
    const frames = fakeCarrier();
    const fake = setup(["a"], {}, frames.carrier);
    const pc = fake.links.get("a")?.pc as RTCPeerConnection;
    fake.tree.handleFramesCap("a", { ok: true, dec: [0] }, pc);
    fake.tree.channelOpened("a");
    fake.tree.peerLeft("a");
    expect(frames.mock.handleCap).toHaveBeenCalledWith("a", { ok: true, dec: [0] }, pc);
    expect(frames.mock.channelOpened).toHaveBeenCalledWith("a");
    expect(frames.mock.peerLeft).toHaveBeenCalledWith("a");
    fake.tree.stop();
    expect(frames.mock.stop).toHaveBeenCalled();
  });

  describe("child", () => {
    function framesChild(slow?: Array<"small" | "direct">) {
      const frames = fakeCarrier({ links: ["s", "r"], slow });
      const fake = setup(["s", "r"], {}, frames.carrier);
      return { ...fake, fc: frames };
    }

    it("swaps in the frames track once frames decode, then sends relay-ok", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      expect(fake.fc.mock.viaChanged).toHaveBeenCalledWith("s");
      expect(fake.tree.child.relayOf("s")).toBe("r");
      fake.fc.show("s", "r", 0);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-ok")).toEqual([]);
      fake.fc.show("s", "r", 2);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-ok")).toEqual([{ t: "relay-ok", relay: "r", v: 1 }]);
      const stream = fake.links.get("s")?.stream as MediaStream;
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-frames"]);
      expect(fake.tree.state().served).toEqual({ s: { relay: "r", swapped: true } });
    });

    it("falls back to direct video after the drawn 0.9–1.2 s without a new frame", async () => {
      // The lowest draw: 0.9 × 1 s.
      const random = vi.spyOn(Math, "random").mockReturnValue(0);
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      fake.fc.show("s", "r", 3);
      await fake.childTick();
      random.mockRestore();
      fake.advance(FRAMES_TUNING.stallCameraMs * FRAMES_TUNING.stallJitter[0]);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      fake.advance(1);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      ]);
      expect(fake.framesTo("r", "relay-direct")).toHaveLength(1);
      expect(fake.fc.mock.release).toHaveBeenCalledWith("s");
      const stream = fake.links.get("s")?.stream as MediaStream;
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-camera"]);
      // Held direct for 30 s: a new via is ignored, and the sender hears so.
      await fake.frame("s", { t: "relay-via", relay: "r" });
      expect(fake.tree.child.relayOf("s")).toBeNull();
      // The reason is the fallback's own (#2728).
      expect(fake.framesTo("s", "relay-direct").at(-1)).toEqual({
        t: "relay-direct",
        why: "stall",
        sender: "s",
        v: 1,
      });
      expect(fake.framesTo("r", "relay-direct")).toHaveLength(2);
    });

    it("falls back to direct video when frames stay under a quarter of the rate for 3 s", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      let shown = 1;
      fake.fc.show("s", "r", shown);
      await fake.childTick();
      expect(fake.tree.state().served.s?.swapped).toBe(true);
      // One frame per 200 ms tick is 5 fps, under the 7.5 fps line; never a 1 s stall.
      for (let n = 0; n < 25 && fake.framesTo("s", "relay-direct").length === 0; n += 1) {
        fake.advance(200);
        shown += 1;
        fake.fc.show("s", "r", shown);
        await fake.childTick();
      }
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      ]);
      // The first window, then 3 s under the line.
      expect(shown).toBeGreaterThanOrEqual(
        1 + (FRAMES_TUNING.slowWindowMs + FRAMES_TUNING.slowAfterMs) / 200,
      );
    });

    it("moves a slow link to the small rung first, then to direct video (#2638)", async () => {
      const fake = framesChild(["small", "direct"]);
      await fake.frame("s", { t: "relay-via", relay: "r" });
      let shown = 1;
      fake.fc.show("s", "r", shown);
      await fake.childTick();
      const spell = 1 + (FRAMES_TUNING.slowWindowMs + FRAMES_TUNING.slowAfterMs) / 200;
      // 5 fps for one slow spell: the carrier moves to the small rung, frames stay.
      for (let n = 0; n < spell; n += 1) {
        fake.advance(200);
        shown += 1;
        fake.fc.show("s", "r", shown);
        await fake.childTick();
      }
      expect(fake.fc.mock.slow).toHaveBeenCalledTimes(1);
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      expect(fake.tree.state().served.s?.swapped).toBe(true);
      // Still slow on the small rung: the slow watch starts over, then direct video.
      for (let n = 0; n < spell + 2 && fake.framesTo("s", "relay-direct").length === 0; n += 1) {
        fake.advance(200);
        shown += 1;
        fake.fc.show("s", "r", shown);
        await fake.childTick();
      }
      expect(fake.fc.mock.slow).toHaveBeenCalledTimes(2);
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      ]);
    });

    it("moves a child at 15 of the sender's 30 fps to the small rung, then to direct video (#2727)", async () => {
      const fake = framesChild(["small", "direct"]);
      await fake.frame("s", { t: "relay-via", relay: "r" });
      let shown = 1;
      let sent = 1;
      fake.fc.show("s", "r", shown, "camera", undefined, sent);
      await fake.childTick();
      expect(fake.tree.state().served.s?.swapped).toBe(true);
      // 3 frames per 200 ms tick is 15 fps, while the sender made 6: the relay
      // thins it for this link. Above T0, so only the sluggish rule sees it.
      const step = async () => {
        fake.advance(200);
        shown += 3;
        sent += 6;
        fake.fc.show("s", "r", shown, "camera", undefined, sent);
        await fake.childTick();
      };
      let ticks = 0;
      while (fake.fc.mock.slow?.mock.calls.length === 0 && ticks < 60) {
        await step();
        ticks += 1;
      }
      expect(fake.fc.mock.slow).toHaveBeenCalledTimes(1);
      // Within 10 s, as the issue asks; the frames stay.
      expect(ticks * 200).toBeLessThanOrEqual(10_000);
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      expect(fake.tree.state().served.s?.swapped).toBe(true);
      // Still that slow on the small rung: the watch starts over, then direct video.
      for (let n = 0; n < 60 && fake.framesTo("s", "relay-direct").length === 0; n += 1) {
        await step();
      }
      expect(fake.fc.mock.slow).toHaveBeenCalledTimes(2);
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      ]);
    });

    it("keeps a child on frames when the sender's camera itself runs at 15 fps (#2727)", async () => {
      const fake = framesChild(["small", "direct"]);
      await fake.frame("s", { t: "relay-via", relay: "r" });
      let shown = 1;
      fake.fc.show("s", "r", shown, "camera", undefined, shown);
      await fake.childTick();
      for (let n = 0; n < 100; n += 1) {
        fake.advance(200);
        shown += 3;
        fake.fc.show("s", "r", shown, "camera", undefined, shown);
        await fake.childTick();
      }
      expect(fake.fc.mock.slow).not.toHaveBeenCalled();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      expect(fake.tree.state().served.s?.swapped).toBe(true);
    });

    it("waits the drawn 2.7–3.6 s for a still share, and never counts it slow (#2639)", async () => {
      // The lowest draw: 0.9 × 3 s.
      const random = vi.spyOn(Math, "random").mockReturnValue(0);
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      let shown = 1;
      fake.fc.show("s", "r", shown, "share");
      await fake.childTick();
      random.mockRestore();
      expect(fake.tree.state().served.s?.swapped).toBe(true);
      // 2 fps for 6 s: a slow link thins a share's frame rate by design.
      for (let n = 0; n < 12; n += 1) {
        fake.advance(500);
        shown += 1;
        fake.fc.show("s", "r", shown, "share");
        await fake.childTick();
      }
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      // A still screen: no frame for 2.7 s is not yet a stall.
      fake.advance(FRAMES_TUNING.stallShareMs * FRAMES_TUNING.stallJitter[0]);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      fake.advance(1);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "stall", sender: "s", v: 1 },
      ]);
    });

    it("keeps the relay when the camera turns into a share on a new decoder (#2639)", async () => {
      const random = vi.spyOn(Math, "random").mockReturnValue(0);
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      fake.fc.show("s", "r", 40);
      await fake.childTick();
      random.mockRestore();
      // The presenter shares: the relay's stream starts over, counted from 0 on a new track.
      fake.advance(800);
      const shareTrack = fakeTrack("s-share-frames");
      fake.fc.show("s", "r", 0, "share", shareTrack);
      await fake.childTick();
      // 1.5 s after the last camera frame: past a camera's stall, within a share's.
      fake.advance(700);
      fake.fc.show("s", "r", 1, "share", shareTrack);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      const stream = fake.links.get("s")?.stream as MediaStream;
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-share-frames"]);
      fake.advance(2000);
      fake.fc.show("s", "r", 2, "share", shareTrack);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    });

    it("falls back when frames never start within the start timeout", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      fake.fc.show("s", "r", 0);
      await fake.childTick();
      fake.advance(MEET_RELAY_TUNING.startTimeoutMs + 1);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([
        { t: "relay-direct", why: "start", sender: "s", v: 1 },
      ]);
    });

    it("gives the first keyframe the whole start timeout once the relay's stream shows up (#2728)", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      // The relay announces its stream 4 s after relay-via (call start, a busy machine).
      fake.advance(4000);
      await fake.childTick();
      fake.fc.show("s", "r", 0);
      await fake.childTick();
      fake.advance(MEET_RELAY_TUNING.startTimeoutMs);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
      fake.fc.show("s", "r", 1);
      await fake.childTick();
      expect(fake.framesTo("s", "relay-ok")).toEqual([{ t: "relay-ok", relay: "r", v: 1 }]);
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    });

    it("keeps frames after the tree ends until direct video decodes again", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      fake.fc.show("s", "r", 1);
      await fake.childTick();
      const stream = fake.links.get("s")?.stream as MediaStream;
      const direct = fake.links.get("s")?.camera.receiver as unknown as RTCRtpReceiver;
      fake.fc.mock.release.mockClear();
      fake.frames.set(direct, 10);
      await fake.frame("s", { t: "relay-via", relay: null });
      // Still trusted and shown while direct video resumes.
      expect(fake.tree.child.relayOf("s")).toBe("r");
      await fake.childTick();
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-frames"]);
      fake.frames.set(direct, 11);
      await fake.childTick();
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-camera"]);
      expect(fake.fc.mock.release).toHaveBeenCalledWith("s");
      expect(fake.tree.child.relayOf("s")).toBeNull();
      expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    });

    it("swaps back after 2 s when direct video does not resume", async () => {
      const fake = framesChild();
      await fake.frame("s", { t: "relay-via", relay: "r" });
      fake.fc.show("s", "r", 1);
      await fake.childTick();
      await fake.frame("s", { t: "relay-via", relay: null });
      await fake.childTick();
      fake.advance(MEET_RELAY_FRAMES_TAIL_MS + 1);
      await fake.childTick();
      const stream = fake.links.get("s")?.stream as MediaStream;
      expect(stream.getVideoTracks().map((track) => track.id)).toEqual(["s-camera"]);
    });
  });
});

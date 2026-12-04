import { describe, expect, it, vi } from "vitest";
import { addRelaySlot, relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import type { MeetRelayFrame } from "@/lib/rtc/session/meet-relay-frames";
import { HYBRID_CARRIER_ENCODING, MeetRelayHybrid } from "@/meet-core/src/meet-relay-hybrid";
import { HYBRID_GATE_TUNING } from "@/meet-core/src/meet-relay-hybrid-gate";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";
import type { MeetRelayStats } from "@/meet-core/src/meet-relay-stats";
import { type HintEncoding, hintEncodingForView } from "@/meet-core/src/meet-video-hints";
import { MeetRelayTree, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-tree";
import type { StoredViewHint } from "@/meet-core/src/meet-send-encoding";

/** A tab that may relay: no hybrid here, and the injected 10 Mbps budget as its upload. */
const CAP_OK = { t: "relay-cap", ok: true, fw: false, up: 10_000_000, v: 1 };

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

function setup(ids: string[], over: Partial<MeetRelayTreeHost> = {}) {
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
    hybrid: () => null,
    ...over,
  };
  const tree = new MeetRelayTree(host);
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
      intervals.find((entry) => entry.ms !== MEET_RELAY_TUNING.replanIntervalMs)?.fn();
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
    expect(fake.framesTo("a", "relay-cap")).toEqual([CAP_OK]);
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

  it("picks the relays with the most upload and moves a child when it falls below the cost", async () => {
    const ids = ["v1", "v2", "v3", "v4", "v5", "v6"];
    const fake = setup(ids);
    const ups: Record<string, number> = {
      v1: 1_000_000,
      v2: 2_000_000,
      v5: 9_000_000,
      v6: 8_000_000,
    };
    const pcOf = (id: string) => fake.links.get(id)?.pc as RTCPeerConnection;
    const cap = (id: string, up: number) => fake.frame(id, { t: "relay-cap", ok: true, up });
    // Hidden until every cap is in, so no early plan makes a relay sticky.
    for (const id of ids) fake.hints.set(id, { pc: pcOf(id), view: { ...SHOWN, on: false } });
    for (const id of ids) await cap(id, ups[id] ?? 1_000_000);
    for (const id of ids) fake.hints.set(id, { pc: pcOf(id), view: SHOWN });
    await fake.tick();
    expect(Object.keys(fake.tree.state().relays).sort()).toEqual(["v5", "v6"]);
    for (const relay of ["v5", "v6"]) {
      await fake.frame(relay, { t: "relay-health", lim: "none", enc: 0 });
    }
    const before = fake.tree.state().relays;
    expect(before.v5).toHaveLength(2);
    // v5's upload no longer covers re-encoding its two children.
    await cap("v5", 100_000);
    await fake.tick();
    const after = fake.tree.state().relays;
    expect(after.v5?.length ?? 0).toBeLessThan(2);
    expect(after.v6?.length).toBeGreaterThan(2);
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

  it("sends no new cap to a peer it cannot relay for when only the upload changes", async () => {
    let budget = 10_000_000;
    const fake = setup(["s", "t", "c1"], { fixedBudgetBps: () => budget });
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    const before = fake.framesTo("t", "relay-cap").length;
    budget = 5_000_000;
    await fake.tick();
    expect(fake.framesTo("t", "relay-cap")).toHaveLength(before);
    expect(fake.framesTo("s", "relay-cap").at(-1)).toMatchObject({ ok: true, up: 5_000_000 });
  });

  it("relays for one sender at a time and tells everyone else it cannot relay", async () => {
    const fake = setup(["s", "t", "c1"]);
    await fake.frame("s", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.framesTo("t", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: false, v: 1 });
    expect(fake.framesTo("c1", "relay-cap").at(-1)).toEqual({ t: "relay-cap", ok: false, v: 1 });
    expect(fake.framesTo("s", "relay-cap").at(-1)).toEqual(CAP_OK);
    await fake.frame("t", { t: "relay-plan", kids: { c1: SHOWN }, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBe("s");
    // An empty plan from S ends the role and restores the caps.
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    expect(fake.tree.state().relayingFor).toBeNull();
    expect(fake.framesTo("t", "relay-cap").at(-1)).toEqual(CAP_OK);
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

/** The real hybrid layer over a fake worker, transform and track generator. */
function fakeHybrid() {
  const posted: Array<Record<string, unknown>> = [];
  const worker = {
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    terminate: () => {},
    onmessage: null as ((event: MessageEvent) => void) | null,
  };
  const keyCounts = new Map<RTCRtpSender, number>();
  let onChange = () => {};
  const hybrid = new MeetRelayHybrid({
    createWorker: () => worker,
    Transform: class {} as never,
    Generator: class {
      readonly kind = "video";
      readonly readyState = "live";
      readonly id = "carrier";
      readonly writable = {};
      stop() {}
    } as never,
    keyRequests: async (sender) => keyCounts.get(sender) ?? 0,
    onChange: () => onChange(),
  });
  return {
    hybrid,
    posted,
    keyCounts,
    setOnChange: (fn: () => void) => {
      onChange = fn;
    },
    fromWorker: (data: unknown) => worker.onmessage?.({ data } as MessageEvent),
    /** The worker started forwarding to `kid`, for the latest request it got. */
    started: (kid: string) => {
      const seq = posted.filter((m) => m.type === "kid" && m.kid === kid).at(-1)?.seq;
      worker.onmessage?.({ data: { type: "started", kid, seq } } as MessageEvent);
    },
  };
}

describe("MeetRelayTree hybrid relay (#2566)", () => {
  const BIG: MeetDcView = { on: true, w: 1280, h: 720, dpr: 1, feat: true };

  async function relayWithHybrid() {
    const h = fakeHybrid();
    const fake = setup(["s", "c1", "c2"], { hybrid: () => h.hybrid });
    h.setOnChange(() => fake.tree.forward.applySoon());
    const source = fake.links.get("s")?.camera.receiver as unknown as RTCRtpReceiver;
    const c2 = fake.links.get("c2")?.slot.sender;
    // As the call does when the camera receiver and the slot are created.
    h.hybrid.attachReceiver(source);
    h.hybrid.attachSender(c2 as unknown as RTCRtpSender);
    // The link to each child: room for the forwarded stream unless a test says otherwise.
    const link = { bps: 3_000_000 as number | null };
    fake.host.stats.outgoingBitrate = async () => link.bps;
    /** The link kept its room long enough: the gate lets the child be forwarded. */
    const linkConfirmed = async () => {
      fake.advance(HYBRID_GATE_TUNING.confirmMs);
      await fake.tick();
    };
    return { h, fake, source, link, linkConfirmed, c1: fake.links.get("c1")?.slot.sender, c2 };
  }

  it("announces that it can forward, with its measured upload", async () => {
    const h = fakeHybrid();
    const fake = setup(["a"], { hybrid: () => h.hybrid });
    expect(fake.framesTo("a", "relay-cap")).toEqual([{ ...CAP_OK, fw: true }]);
  });

  it("re-encodes a forwarded child until the sender's keyframe, then sends the carrier", async () => {
    const { h, fake, source, c1, c2, linkConfirmed } = await relayWithHybrid();
    await fake.frame("s", {
      t: "relay-plan",
      kids: { c1: SHOWN, c2: BIG },
      up: MEET_RELAY_TUNING.upliftBps,
      fw: ["c2"],
    });
    await vi.waitFor(() => expect(c2?.setParameters).toHaveBeenCalled());
    // First the link probes up: re-encoded, with a raised ceiling, and the worker not told yet.
    expect(fake.tree.state().hybrid.c2).toBe("re-encode");
    expect(c2?.params().encodings[0]?.maxBitrate).toBe(HYBRID_GATE_TUNING.probeBps);
    expect(h.posted.some((m) => m.type === "kid" && m.fw === true)).toBe(false);
    await linkConfirmed();
    // Waiting for the keyframe: still the re-encoded camera, sized for the child.
    expect(c2?.track).toBe(source.track);
    expect(h.posted).toContainEqual(
      expect.objectContaining({ type: "kid", kid: "c2", src: "s", fw: true }),
    );
    expect(fake.tree.state().hybrid).toEqual({ c1: "re-encode", c2: "arming" });
    // c1 has no transform on its slot: it is only ever re-encoded, and the worker never hears of it.
    expect(c1?.track).toBe(source.track);
    expect(h.posted.some((m) => m.kid === "c1")).toBe(false);

    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
    await vi.waitFor(() =>
      expect(c2?.params().encodings[0]).toMatchObject({
        active: true,
        maxBitrate: HYBRID_CARRIER_ENCODING.maxBitrate,
        maxFramerate: HYBRID_CARRIER_ENCODING.maxFramerate,
        scaleResolutionDownBy: 1,
      }),
    );
    expect(fake.tree.state().hybrid.c2).toBe("forwarding");
  });

  it("goes back to the re-encoded camera when the tile shrinks", async () => {
    const { h, fake, source, c2, linkConfirmed } = await relayWithHybrid();
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
    await fake.frame("s", { t: "relay-plan", kids: { c2: SHOWN }, up: 1_500_000 });
    await vi.waitFor(() => expect(c2?.track).toBe(source.track));
    expect(h.posted.at(-2)).toMatchObject({ type: "kid", kid: "c2", src: "s", fw: false });
    expect(h.posted.at(-1)).toEqual({ type: "camera", kid: "c2" });
    const small = hintEncodingForView(SHOWN, "p360") as HintEncoding;
    await vi.waitFor(() =>
      expect(c2?.params().encodings[0]).toMatchObject({ maxBitrate: small.maxBitrate }),
    );
  });

  it("passes a forwarded child's keyframe request on to the sender", async () => {
    const { h, fake, c2, linkConfirmed } = await relayWithHybrid();
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
    await fake.tree.forward.checkKeyRequests();
    h.keyCounts.set(c2 as unknown as RTCRtpSender, 1);
    await fake.tree.forward.checkKeyRequests();
    expect(h.posted.filter((m) => m.type === "pli")).toEqual([{ type: "pli", kid: "c2" }]);
  });

  it("does not forward while the link cannot carry the stream", async () => {
    const { h, fake, link, linkConfirmed, c2, source } = await relayWithHybrid();
    link.bps = MEET_RELAY_TUNING.upliftBps;
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    await linkConfirmed();
    expect(fake.tree.state().hybrid.c2).toBe("re-encode");
    expect(c2?.track).toBe(source.track);
    expect(h.posted.some((m) => m.type === "kid" && m.fw === true)).toBe(false);
  });

  it("uses the injected budget when the link reports no rate", async () => {
    const { h, fake, link, linkConfirmed, c2 } = await relayWithHybrid();
    link.bps = null;
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
  });

  it("hands a forwarded child back to re-encoding when its link drops", async () => {
    const { h, fake, link, linkConfirmed, c2, source } = await relayWithHybrid();
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
    link.bps = 800_000;
    await fake.tick();
    fake.advance(HYBRID_GATE_TUNING.dropMs);
    await fake.tick();
    await vi.waitFor(() => expect(c2?.track).toBe(source.track));
    expect(h.posted).toContainEqual(expect.objectContaining({ type: "kid", kid: "c2", fw: false }));
    // The slot encodes the camera again: the worker may switch at its own keyframe.
    expect(h.posted.at(-1)).toEqual({ type: "camera", kid: "c2" });
  });

  it("re-encodes for a child the watchdog reports, not direct", async () => {
    const { h, fake, linkConfirmed, c2, source } = await relayWithHybrid();
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() => expect(c2?.track?.id).toBe("carrier"));
    h.fromWorker({ type: "stalled", kid: "c2" });
    await vi.waitFor(() => expect(c2?.track).toBe(source.track));
    expect(fake.tree.state().hybrid.c2).toBe("re-encode");
    expect(fake.framesTo("s", "relay-direct")).toEqual([]);
    // And it stays re-encoded for a while, though the link has room.
    await linkConfirmed();
    expect(fake.tree.state().hybrid.c2).toBe("re-encode");
  });

  it("does not ask the sender for keyframes on every apply when no carrier can be made", async () => {
    const { h, fake, linkConfirmed, c2, source } = await relayWithHybrid();
    vi.spyOn(h.hybrid, "carrier").mockReturnValue(null);
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await linkConfirmed();
    h.started("c2");
    await vi.waitFor(() =>
      expect(h.posted).toContainEqual(expect.objectContaining({ type: "kid", fw: false })),
    );
    const arms = () => h.posted.filter((m) => m.type === "kid" && m.fw === true).length;
    const before = arms();
    await linkConfirmed();
    await linkConfirmed();
    expect(arms()).toBe(before);
    expect(c2?.track).toBe(source.track);
  });

  it("drops the child and the carrier when the plan ends", async () => {
    const { h, fake, c2 } = await relayWithHybrid();
    await fake.frame("s", { t: "relay-plan", kids: { c2: BIG }, up: 1_500_000, fw: ["c2"] });
    await vi.waitFor(() => expect(c2?.setParameters).toHaveBeenCalled());
    h.hybrid.carrier("s");
    await fake.frame("s", { t: "relay-plan", kids: {}, up: 1_500_000 });
    expect(h.posted).toContainEqual({ type: "dropKid", kid: "c2" });
    expect(h.posted.at(-1)).toEqual({ type: "carrier", src: "s" });
  });
});

describe("MeetRelayTree hybrid sender (#2566)", () => {
  const BIG: MeetDcView = { on: true, w: 1280, h: 720, dpr: 1, feat: true };

  async function fiveLarge(cap: Extract<MeetRelayFrame, { t: "relay-cap" }>) {
    const ids = ["v1", "v2", "v3", "v4", "v5"];
    const fake = setup(ids);
    for (const id of ids) {
      fake.hints.set(id, { pc: fake.links.get(id)?.pc as RTCPeerConnection, view: BIG });
      await fake.frame(id, cap);
    }
    await fake.tick();
    return fake;
  }

  it("names the large tiles a relay forwards in its plan", async () => {
    const fake = await fiveLarge({ t: "relay-cap", ok: true, fw: true, up: 10_000_000 });
    const plans = ["v1", "v2"].map((relay) => fake.framesTo(relay, "relay-plan").at(-1));
    for (const plan of plans) {
      const kids = Object.keys((plan as { kids: object }).kids);
      expect((plan as { fw?: string[] }).fw).toEqual(kids);
    }
    expect(fake.tree.state().forwarded).toEqual(["v3", "v4", "v5"]);
  });

  it("sends the #2562 plan to a relay that cannot forward", async () => {
    const fake = await fiveLarge({ t: "relay-cap", ok: true, up: 10_000_000 });
    expect(fake.framesTo("v1", "relay-plan").at(-1)).not.toHaveProperty("fw");
    expect(fake.tree.state().forwarded).toEqual([]);
  });
});

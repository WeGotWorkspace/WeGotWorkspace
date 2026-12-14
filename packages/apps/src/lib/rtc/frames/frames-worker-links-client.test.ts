import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FramesLinksFromWorker,
  FramesLinksToWorker,
  FramesWorkerReport,
} from "@/lib/rtc/frames/frames-worker-links";
import {
  framesCanTransferChannels,
  FRAMES_WORKER_LINKS_SWITCH,
  FramesWorkerLinksClient,
  FramesWorkerOut,
  type FramesLinksPort,
} from "@/lib/rtc/frames/frames-worker-links-client";
import { FramesLinkOut } from "@/lib/rtc/frames/frames-link-out";

const channel = (label: string) => ({ label }) as unknown as RTCDataChannel;

function fakePort(options: { refuse?: boolean } = {}) {
  const sent: Array<{ message: FramesLinksToWorker; transfer: Transferable[] }> = [];
  const listeners = new Set<(event: MessageEvent) => void>();
  const port: FramesLinksPort = {
    postMessage: (message, transfer) => {
      if (options.refuse && transfer.length > 0) {
        throw new DOMException("not transferable", "DataCloneError");
      }
      sent.push({ message, transfer });
    },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  const reply = (message: FramesLinksFromWorker) => {
    for (const listener of listeners) listener({ data: message } as MessageEvent);
  };
  return { port, sent, reply, listeners, messages: () => sent.map(({ message }) => message) };
}

const handlers = () => ({
  onReady: vi.fn<() => void>(),
  onControl: vi.fn<(text: string) => void>(),
});

function emptyReport(): FramesWorkerReport {
  return { ins: {}, fans: {} };
}

describe("FramesWorkerLinksClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("transfers vkey and vdelta with the open message and numbers each link", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const key = channel("vkey");
    const delta = channel("vdelta");
    expect(client.transfer("bob", { key, delta }, handlers(), { faults: true })).toBe(1);
    expect(client.transfer("eve", { key, delta }, handlers(), { faults: false })).toBe(2);
    expect(fake.sent[0]).toEqual({
      message: { t: "wl-open", link: 1, peer: "bob", key, delta, faults: true },
      transfer: [key, delta],
    });
  });

  it("returns null and keeps nothing when the browser cannot transfer a channel", () => {
    const fake = fakePort({ refuse: true });
    const client = new FramesWorkerLinksClient(fake.port);
    const link = handlers();
    expect(
      client.transfer("bob", { key: channel("k"), delta: channel("d") }, link, { faults: false }),
    ).toBeNull();
    expect(fake.sent).toEqual([]);
    fake.reply({ t: "wl-ready", link: 1 });
    expect(link.onReady).not.toHaveBeenCalled();
  });

  it("passes ready and the receivers' vctl text to the link's handlers", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const link = handlers();
    const id = client.transfer("bob", { key: channel("k"), delta: channel("d") }, link, {
      faults: false,
    }) as number;
    fake.reply({ t: "wl-ready", link: id });
    fake.reply({ t: "wl-ctl", link: id, text: '{"t":"key","idx":0}' });
    expect(link.onReady).toHaveBeenCalledOnce();
    expect(link.onControl).toHaveBeenCalledWith('{"t":"key","idx":0}');
    // Closed links hear nothing more, and close once.
    client.closeLink(id);
    client.closeLink(id);
    fake.reply({ t: "wl-ctl", link: id, text: "x" });
    expect(link.onControl).toHaveBeenCalledOnce();
    expect(fake.messages().filter((message) => message.t === "wl-close")).toEqual([
      { t: "wl-close", link: id },
    ]);
  });

  it("gives FramesLink a remote that announces, opens senders and closes the link", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const id = client.transfer("bob", { key: channel("k"), delta: channel("d") }, handlers(), {
      faults: false,
    }) as number;
    const remote = client.remote(id);
    remote.announce(3);
    const out = remote.openOut(2);
    out.keyWanted(0);
    remote.close();
    expect(fake.messages().slice(1)).toEqual([
      { t: "wl-announce", link: id, idx: 3 },
      { t: "wl-out-key", link: id, idx: 2 },
      { t: "wl-close", link: id },
    ]);
    expect(out.waitingForKey).toBe(true);
  });

  it("runs a fan in the worker: children, frames, asks, and the reported counters", async () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const askUpstream = vi.fn();
    const fan = client.newFan(askUpstream);
    const out = new FramesWorkerOut(client, 4, 1);
    fan.add("carol", out);
    // A page sender never reaches a worker fan.
    fan.add("dave", {} as FramesLinkOut);
    expect(fan.ids()).toEqual(["carol"]);
    fan.feed(2, 5);
    fan.push({
      key: true,
      layer: 0,
      seq: 1,
      ref: 0,
      pieces: [new ArrayBuffer(4)],
      ...{ extra: "dropped" },
    } as never);
    fan.askKey("child");
    expect(fake.messages()).toEqual([
      { t: "wl-fan-open", fan: fan.id },
      { t: "wl-fan-add", fan: fan.id, id: "carol", link: 4, idx: 1 },
      { t: "wl-fan-feed", fan: fan.id, link: 2, idx: 5 },
      {
        t: "wl-fan-push",
        fan: fan.id,
        frame: { key: true, layer: 0, seq: 1, ref: 0, pieces: [new ArrayBuffer(4)] },
      },
      { t: "wl-fan-ask", fan: fan.id, reason: "child" },
    ]);
    fake.reply({ t: "wl-fan-up", fan: fan.id, reason: "start" });
    expect(askUpstream).toHaveBeenCalledWith("start");

    const listener = vi.fn();
    client.onReport(listener);
    fake.reply({ t: "wl-keyed", fan: fan.id, id: "carol" });
    expect(out.waitingForKey).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledWith(null);

    const stats = { ...out.stats, frames: 9, keys: 2 };
    const report = emptyReport();
    report.fans[fan.id] = {
      stats: { frames: 9, keyAsks: 1, keyAsksHeld: 0 },
      up: { asks: 2, sent: 1, absorbed: 1, retries: 0 },
      lastAgo: 10,
      runAgo: 900,
      outs: { carol: { waitingForKey: true, stats, queued: 1200 } },
    };
    fake.reply({ t: "wl-report", report });
    expect(fan.stats.frames).toBe(9);
    expect(fan.upstreamStats.sent).toBe(1);
    expect(fan.last).toEqual({ lastAgo: 10, runAgo: 900 });
    expect(fan.get("carol")?.stats.frames).toBe(9);
    expect(fan.get("carol")?.queued()).toBe(1200);
    expect(listener).toHaveBeenLastCalledWith(report);

    fan.remove("carol");
    fan.close();
    expect(fake.messages().slice(-2)).toEqual([
      { t: "wl-fan-remove", fan: fan.id, id: "carol" },
      { t: "wl-fan-close", fan: fan.id },
    ]);
  });

  it("gives FramesVideoIn a frame path in the worker that mirrors the page's announces", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const path = client.videoInPath(7, 3, { idx: 4, rung: 0 });
    const info = { sender: "alice", codec: 0 as const, w: 960, h: 540 };
    path.announce(info, 0);
    path.announce(info, 1, 6);
    // A re-announce of a rung without a stream is nothing.
    path.announce(info, 2);
    path.want(1);
    path.dropRung(0);
    path.dropRung(0);
    expect(path.rungs()).toEqual([1]);
    expect(path.idxOf(1)).toBe(6);
    path.close();
    expect(fake.messages()).toEqual([
      { t: "wl-in-open", slot: 7, link: 3, idx: 4, rung: 0 },
      { t: "wl-in-announce", slot: 7, info, rung: 0, idx: undefined },
      { t: "wl-in-announce", slot: 7, info, rung: 1, idx: 6 },
      { t: "wl-in-want", slot: 7, rung: 1 },
      { t: "wl-in-drop", slot: 7, rung: 0 },
      { t: "wl-in-close", slot: 7 },
    ]);
  });

  it("shows the worker's counters of a decode slot", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    const path = client.videoInPath(7, 3, { idx: 4, rung: 0 });
    const report = emptyReport();
    report.ins[7] = { handed: 30, spanned: 60, shown: 1, rungs: [[1, 6]], rx: {} };
    fake.reply({ t: "wl-report", report });
    expect([path.handed, path.spanned, path.shownRung]).toEqual([30, 60, 1]);
  });

  it("closes its links and stops listening", () => {
    const fake = fakePort();
    const client = new FramesWorkerLinksClient(fake.port);
    client.transfer("bob", { key: channel("k"), delta: channel("d") }, handlers(), {
      faults: false,
    });
    client.close();
    expect(fake.messages().at(-1)).toEqual({ t: "wl-close", link: 1 });
    expect(fake.listeners.size).toBe(0);
  });
});

describe("framesCanTransferChannels", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubPeerConnection() {
    const closed = vi.fn();
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        createDataChannel() {
          return channel("probe");
        }
        close() {
          closed();
        }
      },
    );
    return closed;
  }

  it("is true when the probe channel transfers, and closes the probe's connection", () => {
    const closed = stubPeerConnection();
    const fake = fakePort();
    expect(framesCanTransferChannels(fake.port)).toBe(true);
    expect(fake.messages()[0]?.t).toBe("wl-probe");
    expect(closed).toHaveBeenCalled();
  });

  it("is false where the transfer throws", () => {
    stubPeerConnection();
    expect(framesCanTransferChannels(fakePort({ refuse: true }).port)).toBe(false);
  });

  it("is false without RTCPeerConnection", () => {
    vi.stubGlobal("RTCPeerConnection", undefined);
    expect(framesCanTransferChannels(fakePort().port)).toBe(false);
  });

  it("is false while the switch for before/after runs is off", () => {
    stubPeerConnection();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === FRAMES_WORKER_LINKS_SWITCH ? "off" : null),
    });
    const fake = fakePort();
    expect(framesCanTransferChannels(fake.port)).toBe(false);
    expect(fake.sent).toEqual([]);
  });
});

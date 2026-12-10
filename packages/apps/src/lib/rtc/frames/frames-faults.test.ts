import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FramesFaultHooks, framesDevFaultHooks } from "@/lib/rtc/frames/frames-faults";
import type { FramesSendChannel } from "@/lib/rtc/frames/frames-link-out";

class FakeChannel implements FramesSendChannel {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  sent: ArrayBuffer[] = [];
  send(data: ArrayBuffer): void {
    this.sent.push(data);
  }
}

const piece = (bytes = 1000) => new ArrayBuffer(bytes);

describe("FramesFaultHooks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes everything through while no fault is set", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: false });
    channel.send(piece());
    expect(inner.sent).toHaveLength(1);
    expect(channel.readyState).toBe("open");
  });

  it("drops a share of unreliable messages and never a reliable one", () => {
    let draw = 0;
    const hooks = new FramesFaultHooks({ random: () => (draw++ % 10) / 10 });
    const delta = new FakeChannel();
    const key = new FakeChannel();
    const link = hooks.link("bob");
    const deltaOut = link.wrap(delta, { reliable: false });
    const keyOut = link.wrap(key, { reliable: true });
    hooks.setLoss(0.1);
    for (let i = 0; i < 100; i++) deltaOut.send(piece());
    for (let i = 0; i < 100; i++) keyOut.send(piece());
    expect(delta.sent).toHaveLength(90);
    expect(key.sent).toHaveLength(100);
  });

  it("applies loss to one peer only when named", () => {
    const hooks = new FramesFaultHooks({ random: () => 0 });
    const bob = new FakeChannel();
    const carol = new FakeChannel();
    const bobOut = hooks.link("bob").wrap(bob, { reliable: false });
    const carolOut = hooks.link("carol").wrap(carol, { reliable: false });
    hooks.setLoss(0.5, "bob");
    bobOut.send(piece());
    carolOut.send(piece());
    expect(bob.sent).toHaveLength(0);
    expect(carol.sent).toHaveLength(1);
  });

  it("gives links made later the settings for every link", () => {
    const hooks = new FramesFaultHooks({ random: () => 0 });
    hooks.setLoss(0.2);
    const inner = new FakeChannel();
    hooks.link("dave").wrap(inner, { reliable: false }).send(piece());
    expect(inner.sent).toHaveLength(0);
  });

  it("limits a link to its rate and shows what waits in bufferedAmount", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: false });
    hooks.setRate(250, "bob");
    // An idle link may burst 32 KB; 250 kbps is about 31 KB per second after that.
    for (let i = 0; i < 100; i++) channel.send(piece(1000));
    expect(inner.sent).toHaveLength(32);
    expect(channel.bufferedAmount).toBe(68_000);
    vi.advanceTimersByTime(1000);
    expect(inner.sent.length).toBeGreaterThanOrEqual(32 + 30);
    expect(inner.sent.length).toBeLessThanOrEqual(32 + 32);
    expect(channel.bufferedAmount).toBe(100_000 - inner.sent.length * 1000);
  });

  it("discards what waits for one stream index and keeps the rest", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: false });
    hooks.setRate(250, "bob");
    const forStream = (stream: number) => {
      const data = piece(1000);
      new DataView(data).setUint8(4, stream);
      return data;
    };
    for (let i = 0; i < 40; i++) channel.send(forStream(i % 2));
    const sent = inner.sent.length;
    expect(channel.bufferedAmount).toBe((40 - sent) * 1000);
    channel.discard?.(0);
    // Eight messages waited, half of them for stream 0.
    expect(channel.bufferedAmount).toBe(4000);
    vi.advanceTimersByTime(2000);
    expect(inner.sent.slice(sent).every((data) => new DataView(data).getUint8(4) === 1)).toBe(true);
    expect(channel.bufferedAmount).toBe(0);
  });

  it("runs no timer while nothing waits", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: false });
    hooks.setRate(250);
    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < 40; i++) channel.send(piece(1000));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(inner.sent).toHaveLength(40);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends what waited when the rate limit is lifted", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: true });
    hooks.setRate(100);
    for (let i = 0; i < 40; i++) channel.send(piece());
    expect(inner.sent).toHaveLength(32);
    hooks.setRate(0);
    expect(inner.sent).toHaveLength(40);
    expect(channel.bufferedAmount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops everything on every link while cut, then passes again", () => {
    const hooks = new FramesFaultHooks();
    const bob = new FakeChannel();
    const carol = new FakeChannel();
    const bobOut = hooks.link("bob").wrap(bob, { reliable: true });
    const carolOut = hooks.link("carol").wrap(carol, { reliable: false });
    hooks.cut(2000);
    bobOut.send(piece());
    carolOut.send(piece());
    expect(hooks.cutActive).toBe(true);
    vi.advanceTimersByTime(1999);
    bobOut.send(piece());
    expect(bob.sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    bobOut.send(piece());
    carolOut.send(piece());
    expect(bob.sent).toHaveLength(1);
    expect(carol.sent).toHaveLength(1);
    expect(hooks.link("bob").dropped).toBe(2);
  });

  it("drops what waits in a rate limit while cut", () => {
    const hooks = new FramesFaultHooks();
    const inner = new FakeChannel();
    const channel = hooks.link("bob").wrap(inner, { reliable: true });
    hooks.setRate(100);
    for (let i = 0; i < 40; i++) channel.send(piece());
    hooks.cut(1000);
    vi.advanceTimersByTime(1000);
    expect(inner.sent).toHaveLength(32);
    expect(channel.bufferedAmount).toBe(0);
    expect(hooks.link("bob").dropped).toBe(8);
  });

  it("lets a later cut replace an earlier one", () => {
    const hooks = new FramesFaultHooks();
    hooks.cut(1000);
    vi.advanceTimersByTime(500);
    hooks.cut(1000);
    vi.advanceTimersByTime(600);
    expect(hooks.cutActive).toBe(true);
    vi.advanceTimersByTime(400);
    expect(hooks.cutActive).toBe(false);
  });

  it("stops a dropped link's timer", () => {
    const hooks = new FramesFaultHooks();
    const link = hooks.link("bob");
    link.setRate(100);
    const channel = link.wrap(new FakeChannel(), { reliable: true });
    for (let i = 0; i < 40; i++) channel.send(piece());
    expect(vi.getTimerCount()).toBe(1);
    hooks.drop("bob");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("framesDevFaultHooks", () => {
  afterEach(() => {
    delete (globalThis as { __wgwFramesFaults?: unknown }).__wgwFramesFaults;
  });

  it("is null outside development builds", () => {
    expect(framesDevFaultHooks(false)).toBeNull();
  });

  it("is one instance on the page in development, also for the e2e", () => {
    const hooks = framesDevFaultHooks(true);
    expect(hooks).toBeInstanceOf(FramesFaultHooks);
    expect(framesDevFaultHooks(true)).toBe(hooks);
    expect((globalThis as { __wgwFramesFaults?: unknown }).__wgwFramesFaults).toBe(hooks);
  });
});

import { describe, expect, it } from "vitest";
import { SIGNALING_LANE, RequestGovernor } from "./request-governor";

function harness(options: { status?: number; burst?: number } = {}) {
  const burst = options.burst ?? 3;
  let clock = 1_000_000;
  const sent: string[] = [];
  const governor = new RequestGovernor({
    backgroundPerMinute: 30,
    burst,
    bulkPerMinute: 20,
    coalesceTtlMs: 15_000,
    maxWaitMs: 30_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetch: async (request) => {
      sent.push(new URL(request.url).pathname);
      return new Response("{}", { status: options.status ?? 200 });
    },
  });
  return { governor, sent, burst, advance: (ms: number) => (clock += ms), now: () => clock };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://suite.test/api/v1${path}`, { headers });
const member = (path: string) => get(path, { Authorization: "Bearer a" });

/** Drains the burst so the next governed request has to wait for a token. */
async function emptyBucket(h: ReturnType<typeof harness>) {
  for (let i = 0; i < h.burst; i += 1)
    await h.governor.handle(get("/files/x/changes"), "background");
}

/** How long (fake clock) a governed request waited before it was sent. */
async function waited(h: ReturnType<typeof harness>, request: Request) {
  const before = h.now();
  await h.governor.handle(request, "background");
  return h.now() - before;
}

const MEET_POLL = "/rooms/call-1/events?peerId=a";

describe("signaling lane (#2419)", () => {
  it("queues a Meet room poll behind the background budget while the lane is closed", async () => {
    const h = harness();
    await emptyBucket(h);
    expect(await waited(h, member(MEET_POLL))).toBeGreaterThan(1_000);
  });

  it("lets Meet room polls and the doorbell read skip the queue after a join", async () => {
    const h = harness();
    await emptyBucket(h);
    h.governor.signalLane("join");
    expect(await waited(h, member(MEET_POLL))).toBe(0);
    expect(await waited(h, member("/jmap/events/*/state/0"))).toBe(0);
    expect(h.governor.laneOpen()).toBe(true);
  });

  it("closes the window after SIGNALING_LANE.windowMs without a signal", async () => {
    const h = harness();
    h.governor.signalLane("join");
    h.advance(SIGNALING_LANE.windowMs - 1);
    expect(h.governor.laneOpen()).toBe(true);
    h.advance(2);
    expect(h.governor.laneOpen()).toBe(false);
    await emptyBucket(h);
    expect(await waited(h, member(MEET_POLL))).toBeGreaterThan(1_000);
  });

  it("extends on negotiating signals but never beyond maxOpenMs", () => {
    const h = harness();
    h.governor.signalLane("join");
    const step = SIGNALING_LANE.windowMs - 1_000;
    let open = 0;
    while (open + step < SIGNALING_LANE.maxOpenMs) {
      h.advance(step);
      open += step;
      expect(h.governor.laneOpen()).toBe(true);
      h.governor.signalLane("negotiating");
    }
    h.advance(SIGNALING_LANE.maxOpenMs - open + 1);
    expect(h.governor.laneOpen()).toBe(false);
  });

  it("closes at once on left", async () => {
    const h = harness();
    h.governor.signalLane("join");
    h.governor.signalLane("left");
    expect(h.governor.laneOpen()).toBe(false);
    await emptyBucket(h);
    expect(await waited(h, member("/jmap/events/*/state/0"))).toBeGreaterThan(0);
  });

  it("carries the polls of collab and presence rooms while they dial a peer", async () => {
    const h = harness();
    await emptyBucket(h);
    h.governor.signalLane("negotiating");
    expect(await waited(h, member("/rooms/f_abc/events?peerId=a"))).toBe(0); // collab file room
    expect(await waited(h, member("/rooms/p_workspace/events?peerId=a"))).toBe(0); // presence
    expect(await waited(h, member("/jmap/events/*/state/0"))).toBe(0); // the doorbell read
  });

  it("never applies to other background traffic, however open the lane is", async () => {
    const h = harness();
    await emptyBucket(h);
    h.governor.signalLane("join");
    const others = ["/files/threads/changes", "/notifications", "/files/x/changes"];
    for (const path of others) {
      expect(await waited(h, member(path))).toBeGreaterThan(0);
      await emptyBucket(h);
    }
  });

  it("keeps the doorbell on the queue unless a call or negotiation is on", async () => {
    const h = harness();
    await emptyBucket(h);
    expect(await waited(h, member("/jmap/events/*/state/0"))).toBeGreaterThan(0);
    await emptyBucket(h);
    h.governor.signalLane("call");
    expect(await waited(h, member("/jmap/events/*/state/0"))).toBe(0);
    // A call alone does not open the room-poll lane.
    await emptyBucket(h);
    expect(await waited(h, member(MEET_POLL))).toBeGreaterThan(0);
  });

  it("bounds the lane: past its bucket a poll waits in the queue again", async () => {
    const h = harness({ burst: 40 });
    await emptyBucket(h);
    h.governor.signalLane("join");
    let free = 0;
    for (let i = 0; i < 40; i += 1) {
      if ((await waited(h, member(MEET_POLL))) === 0) free += 1;
      else break;
    }
    expect(free).toBe(SIGNALING_LANE.burst);
  });

  it("takes a background token when one is there, so the average stays near the budget", async () => {
    const h = harness({ burst: 10 });
    h.governor.signalLane("join");
    for (let i = 0; i < 10; i += 1) await h.governor.handle(member(MEET_POLL), "background");
    h.governor.signalLane("left");
    // The lane used the bucket's tokens: the next background poll waits for a refill.
    expect(await waited(h, member("/files/x/changes"))).toBeGreaterThan(0);
  });

  it("never puts the background bucket in debt: after the lane, a poll waits one token at most", async () => {
    const h = harness({ burst: 10 });
    await emptyBucket(h);
    h.governor.signalLane("join");
    for (let i = 0; i < SIGNALING_LANE.burst; i += 1)
      expect(await waited(h, member(MEET_POLL))).toBe(0);
    h.governor.signalLane("left");
    // 30 a minute: one token is 2 s away, however many lane polls went.
    expect(await waited(h, member("/files/x/changes"))).toBeLessThanOrEqual(2_000);
  });

  it("gives an unauthenticated guest one uncharged bonus per join, then charges like a member", async () => {
    const h = harness({ burst: 10 });
    await emptyBucket(h);
    await emptyBucket(h);
    h.governor.signalLane("join");
    let free = 0;
    for (let i = 0; i < 60; i += 1) {
      if ((await waited(h, get(MEET_POLL))) === 0) free += 1;
      else break;
    }
    // The bonus first, then the lane bucket (10).
    expect(free).toBe(SIGNALING_LANE.guestBonus + SIGNALING_LANE.burst);
  });

  describe("a guest polling every 400 ms while a peer is dialled", () => {
    async function run(idleMs: number) {
      const h = harness({ burst: 10 });
      h.advance(idleMs);
      h.governor.signalLane("join");
      const start = h.now();
      const perMinute: number[] = [0, 0, 0];
      let nextSignal = start;
      while (h.now() < start + 180_000) {
        if (h.now() >= nextSignal) {
          h.governor.signalLane("negotiating");
          nextSignal += 2_000;
        }
        await h.governor.handle(get(MEET_POLL), "background");
        const minute = Math.floor((h.now() - start) / 60_000);
        if (minute < 3) perMinute[minute] += 1;
        h.advance(400);
      }
      return perMinute;
    }
    const budget = 30;

    // The lane adds at most its own rate to the budget: 30 + 20 stays under 60 per IP.
    const cap = budget + SIGNALING_LANE.perMinute;

    it("stays within the budget plus the lane, a burst and the bonus in the first minute", async () => {
      const [first, second, third] = await run(0);
      expect(first).toBeLessThanOrEqual(
        cap + 10 + SIGNALING_LANE.burst + SIGNALING_LANE.guestBonus,
      );
      expect(second).toBeLessThanOrEqual(cap);
      expect(third).toBeLessThanOrEqual(cap);
    });

    it("holds the same bounds after two idle minutes", async () => {
      const [first, second, third] = await run(120_000);
      expect(first).toBeLessThanOrEqual(
        cap + 10 + SIGNALING_LANE.burst + SIGNALING_LANE.guestBonus,
      );
      expect(second).toBeLessThanOrEqual(cap);
      expect(third).toBeLessThanOrEqual(cap);
    });
  });

  it("respects the shared brake: a 503 sends lane polls back to the queue", async () => {
    const h = harness({ status: 503 });
    h.governor.signalLane("join");
    await h.governor.handle(member(MEET_POLL), "background");
    expect(await waited(h, member(MEET_POLL))).toBeGreaterThan(0);
  });

  it("does not touch writes: signaling posts always go straight through", async () => {
    const h = harness();
    await emptyBucket(h);
    const before = h.now();
    await h.governor.handle(
      new Request("https://suite.test/api/v1/rooms/call-1/events", { method: "POST", body: "{}" }),
      "write",
    );
    expect(h.now() - before).toBe(0);
  });
});

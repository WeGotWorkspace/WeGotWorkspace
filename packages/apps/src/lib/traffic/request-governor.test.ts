import { describe, expect, it } from "vitest";
import {
  classifyRequest,
  isGovernedClass,
  parseTrafficBudget,
  RequestGovernor,
  TRAFFIC_BUDGET_HEADER,
} from "./request-governor";

type Overrides = {
  status?: number;
  fail?: boolean;
  headers?: Record<string, string>;
  burst?: number;
};

function harness(overrides: Overrides = {}) {
  let clock = 0;
  let fail = overrides.fail ?? false;
  const sent: string[] = [];
  const governor = new RequestGovernor({
    backgroundPerMinute: 30,
    burst: overrides.burst ?? 3,
    bulkPerMinute: 20,
    coalesceTtlMs: 15_000,
    maxWaitMs: 30_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetch: async (request) => {
      if (request.signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
      sent.push(new URL(request.url).pathname);
      if (fail) throw new TypeError("Failed to fetch");
      return new Response("{}", { status: overrides.status ?? 200, headers: overrides.headers });
    },
  });
  return {
    governor,
    sent,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
    setFail: (value: boolean) => (fail = value),
  };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://suite.test/api/v1${path}`, { headers });
const signedIn = (path: string, token = "token-a") =>
  get(path, { Authorization: `Bearer ${token}` });
const priority = (path: string) =>
  get(path, { Authorization: "Bearer token-a", "X-WGW-Traffic": "priority" });

describe("classifyRequest", () => {
  const url = (path: string) => new URL(`https://suite.test${path}`);

  it("sorts the suite's own reads by path", () => {
    expect(classifyRequest("GET", url("/api/v1/settings/state"))).toBe("coalesce");
    expect(classifyRequest("GET", url("/api/v1/me"))).toBe("coalesce");
    expect(classifyRequest("GET", url("/api/v1/jmap/session"))).toBe("coalesce");
    expect(classifyRequest("GET", url("/api/v1/rooms/abc/events"))).toBe("background");
    expect(classifyRequest("GET", url("/api/v1/jmap/events/*/state/0"))).toBe("background");
    expect(classifyRequest("GET", url("/api/v1/files/threads/changes"))).toBe("background");
    expect(classifyRequest("GET", url("/api/v1/notifications"))).toBe("background");
    expect(classifyRequest("GET", url("/api/v1/tasks/items"))).toBe("foreground");
  });

  it("paces only the inbox, not the scheduling invitation list", () => {
    expect(classifyRequest("GET", url("/api/v1/calendars/scheduling/notifications"))).toBe(
      "foreground",
    );
    expect(classifyRequest("GET", url("/api/v1/notifications"))).toBe("background");
  });

  it("lets a read somebody waits for opt out of the poll rules", () => {
    expect(classifyRequest("GET", url("/api/v1/notifications"), "/api/v1", "foreground")).toBe(
      "foreground",
    );
    // Only a GET: a marked write stays a write, and a poll never gets faster by being a POST.
    expect(classifyRequest("POST", url("/api/v1/notifications"), "/api/v1", "foreground")).toBe(
      "write",
    );
  });

  it("leaves other origins' paths and the app shell alone", () => {
    expect(classifyRequest("GET", url("/assets/app.js"))).toBeNull();
    expect(classifyRequest("GET", url("/api/v10/me"))).toBeNull();
    expect(classifyRequest("GET", url("/dav/api/v1/me"))).toBeNull();
  });

  it("lets writes through unless the caller marks them", () => {
    expect(classifyRequest("POST", url("/api/v1/rooms/abc/events"))).toBe("write");
    expect(classifyRequest("PUT", url("/api/v1/tasks/items/1"))).toBe("write");
    expect(classifyRequest("POST", url("/api/v1/jmap"), "/api/v1", "bulk")).toBe("bulk");
    expect(classifyRequest("POST", url("/api/v1/jmap"), "/api/v1", " Background ")).toBe(
      "background",
    );
    expect(classifyRequest("POST", url("/api/v1/jmap"), "/api/v1", "urgent")).toBe("write");
  });

  it("answers only the classes it can delay", () => {
    expect(["coalesce", "background", "bulk"].every((k) => isGovernedClass(k as never))).toBe(true);
    expect(isGovernedClass("foreground")).toBe(false);
    expect(isGovernedClass("write")).toBe(false);
  });
});

describe("RequestGovernor coalescing", () => {
  it("sends one settings read for many callers within the reuse window", async () => {
    const { governor, sent, advance } = harness();
    const answers = await Promise.all(
      [1, 2, 3, 4].map(() => governor.handle(signedIn("/settings/state"), "coalesce")),
    );
    expect(sent).toEqual(["/api/v1/settings/state"]);
    // Every caller can read its own copy of the body.
    expect(await Promise.all(answers.map((answer) => answer.text()))).toEqual([
      "{}",
      "{}",
      "{}",
      "{}",
    ]);
    advance(16_000);
    await governor.handle(signedIn("/settings/state"), "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("never shares an answer between two sessions in one browser", async () => {
    const { governor, sent } = harness();
    await governor.handle(signedIn("/me", "token-a"), "coalesce");
    await governor.handle(signedIn("/me", "token-b"), "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("does not share a read that carries no Authorization header", async () => {
    const { governor, sent } = harness();
    await governor.handle(get("/me"), "coalesce");
    await governor.handle(get("/me"), "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("does not answer a forced refresh from the shared answer", async () => {
    const { governor, sent } = harness();
    await governor.handle(signedIn("/me"), "coalesce");
    const forced = new Request("https://suite.test/api/v1/me", {
      headers: { Authorization: "Bearer token-a" },
      cache: "reload",
    });
    await governor.handle(forced, "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("retries after an answer that is not ok instead of sharing it", async () => {
    const { governor, sent } = harness({ status: 500 });
    await governor.handle(signedIn("/me"), "coalesce");
    await governor.handle(signedIn("/me"), "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("drops shared answers when a write goes by, so a read after it sees the change", async () => {
    const { governor, sent } = harness();
    await governor.handle(signedIn("/settings/state"), "coalesce");
    governor.observe("write");
    await governor.handle(signedIn("/settings/state"), "coalesce");
    expect(sent).toHaveLength(2);
  });

  it("is not failed by a first caller that gave up", async () => {
    const { governor } = harness();
    const controller = new AbortController();
    const first = new Request("https://suite.test/api/v1/me", {
      headers: { Authorization: "Bearer token-a" },
      signal: controller.signal,
    });
    const pending = governor.handle(first, "coalesce");
    const second = governor.handle(signedIn("/me"), "coalesce");
    controller.abort();
    await pending.catch(() => undefined);
    expect((await second).status).toBe(200);
  });
});

describe("RequestGovernor background budget", () => {
  it("holds background polls to the budget once the burst is spent", async () => {
    const { governor, sent, now } = harness();
    for (let index = 0; index < 13; index += 1) {
      await governor.handle(get("/rooms/a/events"), "background");
    }
    // Burst of 3, then one every 2 s at 30 per minute: 10 more take 20 s.
    expect(sent).toHaveLength(13);
    expect(now()).toBeGreaterThanOrEqual(19_000);
    expect(now()).toBeLessThanOrEqual(21_000);
  });

  it("lets a quiet spell refill the burst", async () => {
    const { governor, now, advance } = harness();
    for (let index = 0; index < 3; index += 1) await governor.handle(get("/changes"), "background");
    advance(60_000);
    const before = now();
    for (let index = 0; index < 3; index += 1) await governor.handle(get("/changes"), "background");
    expect(now()).toBe(before);
  });

  it("never delays foreground reads and writes, and they do not use up the poll budget", async () => {
    const { governor, now } = harness();
    for (let index = 0; index < 100; index += 1) {
      governor.observe(index === 0 ? "write" : "foreground");
      await governor.handle(get("/tasks/items"), "foreground");
    }
    expect(now()).toBe(0);
    // A busy download leaves the push doorbell its whole burst.
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/jmap/events/*/state/3"), "background");
    }
    expect(now()).toBe(0);
  });

  it("never makes one poll wait longer than the maximum", async () => {
    const { governor, now } = harness({ burst: 1 });
    await governor.handle(get("/changes"), "background");
    const before = now();
    await governor.handle(get("/rooms/a/events"), "background");
    expect(now() - before).toBeLessThanOrEqual(30_000);
  });

  it("serves polls in the order they came", async () => {
    const { governor, sent } = harness({ burst: 1 });
    await Promise.all(
      ["/a/changes", "/b/changes", "/c/changes"].map((path) =>
        governor.handle(get(path), "background"),
      ),
    );
    expect(sent).toEqual(["/api/v1/a/changes", "/api/v1/b/changes", "/api/v1/c/changes"]);
  });
});

describe("RequestGovernor priority room polls (#2804)", () => {
  it("accepts the marker only on a room poll read", () => {
    const url = (path: string) => new URL(`https://suite.test${path}`);
    expect(classifyRequest("GET", url("/api/v1/rooms/abc/events"), "/api/v1", "priority")).toBe(
      "priority",
    );
    expect(classifyRequest("GET", url("/api/v1/notifications"), "/api/v1", "priority")).toBe(
      "background",
    );
    expect(classifyRequest("POST", url("/api/v1/rooms/abc/events"), "/api/v1", "priority")).toBe(
      "write",
    );
    expect(isGovernedClass("priority")).toBe(true);
  });

  it("skips the queue but is counted: the next background poll waits for it", async () => {
    const { governor, sent, now } = harness({ burst: 3 });
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/rooms/r/events"), "background");
    }
    expect(now()).toBe(0);
    // The bucket is empty: a priority poll still goes at once, into debt.
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBe(0);
    // It was charged: the next background poll waits for two refills (2 s each at 30 a minute).
    await governor.handle(get("/rooms/r/events"), "background");
    expect(now()).toBe(4_000);
    expect(sent).toHaveLength(5);
  });

  it("queues like any poll once the debt is a whole burst deep, so none goes uncounted", async () => {
    const { governor, now } = harness({ burst: 2 });
    for (let index = 0; index < 4; index += 1) {
      await governor.handle(priority("/rooms/r/events"), "priority");
    }
    expect(now()).toBe(0);
    // Two tokens spent, two more in debt (-2 = one burst): the fifth waits its turn.
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBeGreaterThan(0);
  });

  it("waits during a brake", async () => {
    const { governor, now } = harness({ status: 503 });
    await governor.handle(get("/rooms/r/events"), "background");
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBeGreaterThan(0);
  });

  it("uses the open lane before the debt path, and waits once the lane is closed", async () => {
    const { governor, now } = harness({ burst: 2 });
    for (let index = 0; index < 4; index += 1) {
      await governor.handle(priority("/rooms/r/events"), "priority");
    }
    expect(now()).toBe(0);
    // Debt is a whole burst deep, yet an open lane still lets the poll through.
    governor.signalLane("negotiating");
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBe(0);
    governor.signalLane("left");
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBeGreaterThan(0);
  });

  it("does not push the bucket into debt when the lane serves the poll", async () => {
    const { governor, now } = harness({ burst: 3 });
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/rooms/r/events"), "background");
    }
    governor.signalLane("negotiating");
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBe(0);
    governor.signalLane("left");
    // Drained, not in debt: the next non-room poll waits one refill (2 s), not two.
    await governor.handle(get("/notifications"), "background");
    expect(now()).toBe(2_000);
  });

  it("waits during a brake even when the lane is open", async () => {
    const { governor, now } = harness({ status: 503 });
    await governor.handle(get("/rooms/r/events"), "background");
    governor.signalLane("negotiating");
    await governor.handle(priority("/rooms/r/events"), "priority");
    expect(now()).toBeGreaterThan(0);
  });
});

describe("RequestGovernor aborts and waits", () => {
  it("does not brake the browser when a caller aborts", async () => {
    const { governor, sent, now } = harness();
    const controller = new AbortController();
    controller.abort();
    const aborted = new Request("https://suite.test/api/v1/rooms/a/events", {
      signal: controller.signal,
    });
    await expect(governor.handle(aborted, "background")).rejects.toMatchObject({
      name: "AbortError",
    });
    const before = now();
    await governor.handle(get("/rooms/b/events"), "background");
    expect(now() - before).toBe(0);
    expect(sent).toEqual(["/api/v1/rooms/b/events"]);
  });

  it("does not brake when the page aborts a request that was already queued", async () => {
    const { governor, now } = harness({ burst: 1 });
    await governor.handle(get("/changes"), "background");
    const controller = new AbortController();
    const queued = new Request("https://suite.test/api/v1/rooms/a/events", {
      signal: controller.signal,
    });
    const result = governor.handle(queued, "background");
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    const before = now();
    await governor.handle(get("/rooms/b/events"), "background");
    // The aborted request spent no token and caused no brake.
    expect(now() - before).toBeLessThanOrEqual(30_000);
  });

  it("charges no token for a request aborted while queued", async () => {
    const { governor, sent } = harness({ burst: 2 });
    const controller = new AbortController();
    controller.abort();
    await governor
      .handle(
        new Request("https://suite.test/api/v1/rooms/a/events", { signal: controller.signal }),
        "background",
      )
      .catch(() => undefined);
    await Promise.all(
      ["/a/changes", "/b/changes"].map((path) => governor.handle(get(path), "background")),
    );
    expect(sent).toHaveLength(2);
  });

  it("counts the maximum wait from arrival, not from reaching the front", async () => {
    const { governor, now } = harness({ status: 429, headers: { "Retry-After": "120" } });
    await governor.handle(get("/x/changes"), "background");
    const start = now();
    const settled: number[] = [];
    await Promise.all(
      ["/a/changes", "/b/changes", "/c/changes"].map((path) =>
        governor.handle(get(path), "background").then(() => settled.push(now() - start)),
      ),
    );
    expect(settled.every((elapsed) => elapsed <= 30_000)).toBe(true);
  });

  it("coalesces a read that carries Cookie and Referer", async () => {
    const { governor, sent } = harness();
    const request = new Request("https://suite.test/api/v1/me", {
      headers: { Authorization: "Bearer token-a", Accept: "application/json" },
    });
    // Browsers expose these on a worker's request; Node's Request refuses to set them.
    const withForbidden = new Proxy(request.headers, {
      get(target, prop) {
        if (prop === "get") {
          return (name: string) =>
            ({ cookie: "sid=1", referer: "https://suite.test/" })[name.toLowerCase()] ??
            target.get(name);
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    Object.defineProperty(request, "headers", { value: withForbidden });
    await governor.handle(request, "coalesce");
    await governor.handle(signedIn("/me"), "coalesce");
    expect(sent).toEqual(["/api/v1/me"]);
  });
});

describe("RequestGovernor brake", () => {
  it("reports the brake while it holds, so the worker's background fill waits too", async () => {
    const { governor, advance } = harness({ status: 503 });
    expect(governor.isBraked()).toBe(false);
    await governor.handle(get("/rooms/a/events"), "background");
    expect(governor.isBraked()).toBe(true);
    advance(60_000);
    expect(governor.isBraked()).toBe(false);
  });

  it("brakes background requests after a 503 and lets writes and reads through", async () => {
    const { governor, now } = harness({ status: 503 });
    await governor.handle(get("/rooms/a/events"), "background");
    const before = now();
    await governor.handle(get("/rooms/a/events"), "background");
    expect(now() - before).toBeGreaterThanOrEqual(2_000);
    const foregroundAt = now();
    await governor.handle(get("/tasks/items"), "foreground");
    await governor.handle(
      new Request("https://suite.test/api/v1/tasks/items", { method: "POST" }),
      "write",
    );
    expect(now()).toBe(foregroundAt);
  });

  it("doubles the wait while the server keeps refusing, up to a minute", async () => {
    const { governor, now } = harness({ status: 429, burst: 50 });
    const waits: number[] = [];
    for (let index = 0; index < 8; index += 1) {
      const before = now();
      await governor.handle(get("/rooms/a/events"), "background");
      waits.push(now() - before);
    }
    expect(waits.slice(1, 4)).toEqual([2_000, 4_000, 8_000]);
    expect(Math.max(...waits)).toBeLessThanOrEqual(30_000);
  });

  it("brakes after a network error too, and the error still reaches the caller", async () => {
    const { governor, now } = harness({ fail: true });
    await expect(governor.handle(get("/rooms/a/events"), "background")).rejects.toThrow();
    const before = now();
    await expect(governor.handle(get("/rooms/a/events"), "background")).rejects.toThrow();
    expect(now() - before).toBeGreaterThanOrEqual(2_000);
  });

  it("lets the signaling lane and priority polls through a network brake (#2937)", async () => {
    const { governor, now, setFail } = harness({ fail: true, burst: 50 });
    // A minute without network: the brake has grown to a minute.
    for (let index = 0; index < 8; index += 1) {
      await expect(governor.handle(get("/notifications"), "background")).rejects.toThrow();
    }
    setFail(false);
    const back = now();
    await governor.handle(priority("/rooms/r/events"), "priority");
    governor.signalLane("negotiating");
    await governor.handle(get("/rooms/r/events"), "background");
    expect(now()).toBe(back);
  });

  it("ends a network brake with the first good answer", async () => {
    const { governor, now, setFail } = harness({ fail: true, burst: 50 });
    for (let index = 0; index < 8; index += 1) {
      await expect(governor.handle(get("/notifications"), "background")).rejects.toThrow();
    }
    setFail(false);
    await governor.handle(priority("/rooms/r/events"), "priority");
    const after = now();
    await governor.handle(get("/notifications"), "background");
    expect(now()).toBe(after);
  });

  it("keeps a server brake on the lane, also when the network fails during it", async () => {
    const { governor, now, setFail } = harness({ status: 503 });
    await governor.handle(get("/rooms/r/events"), "background");
    setFail(true);
    governor.signalLane("negotiating");
    await expect(governor.handle(priority("/rooms/r/events"), "priority")).rejects.toThrow();
    expect(now()).toBeGreaterThan(0);
  });

  it("follows Retry-After but waits no longer than the poll maximum", async () => {
    const { governor, now } = harness({ status: 429, headers: { "Retry-After": "20" } });
    await governor.handle(get("/changes"), "background");
    const before = now();
    await governor.handle(get("/changes"), "background");
    expect(now() - before).toBeGreaterThanOrEqual(20_000);
  });

  it("caps a huge Retry-After at five minutes", async () => {
    const { governor, now } = harness({ status: 429, headers: { "Retry-After": "86400" } });
    await governor.handle(get("/changes"), "bulk");
    const before = now();
    await governor.handle(get("/changes"), "bulk");
    expect(now() - before).toBeLessThanOrEqual(5 * 60_000);
  });

  it("clears the brake after a good answer", async () => {
    const { governor, now } = harness();
    await governor.handle(get("/changes"), "background");
    const before = now();
    await governor.handle(get("/changes"), "background");
    expect(now()).toBe(before);
  });
});

describe("RequestGovernor bulk", () => {
  it("paces bulk downloads one every 3 s without a burst", async () => {
    const { governor, sent, now } = harness();
    for (let index = 0; index < 5; index += 1) {
      await governor.handle(get("/files/x"), "bulk");
    }
    expect(sent).toHaveLength(5);
    expect(now()).toBeGreaterThanOrEqual(12_000);
  });

  it("goes one at a time when several tabs ask at once", async () => {
    const { governor, now } = harness();
    await Promise.all([1, 2, 3].map(() => governor.handle(get("/files/x"), "bulk")));
    expect(now()).toBeGreaterThanOrEqual(6_000);
  });
});

describe("traffic budget header", () => {
  it("parses the numbers and clamps them", () => {
    expect(parseTrafficBudget("background=30; bulk=20; burst=10")).toEqual({
      background: 30,
      bulk: 20,
      burst: 10,
    });
    expect(parseTrafficBudget("background=99999; bulk=0; burst=1")).toEqual({
      background: 10_000,
      bulk: 0,
      burst: 1,
    });
  });

  it("ignores a missing, partial or malformed header", () => {
    expect(parseTrafficBudget(null)).toBeNull();
    expect(parseTrafficBudget("")).toBeNull();
    expect(parseTrafficBudget("background=x")).toBeNull();
    expect(parseTrafficBudget("background=30; bulk=20")).toBeNull();
    expect(parseTrafficBudget("background=-1; bulk=20; burst=10")).toBeNull();
    expect(parseTrafficBudget("background=1e3; bulk=20; burst=10")).toBeNull();
  });

  it("takes the server's budget from an answer, and 0 turns pacing off", async () => {
    const { governor, now } = harness({
      headers: { [TRAFFIC_BUDGET_HEADER]: "background=0; bulk=0; burst=0" },
    });
    // The first answer carries the header; from then on nothing waits.
    await governor.handle(get("/changes"), "background");
    for (let index = 0; index < 20; index += 1) {
      await governor.handle(get("/changes"), "background");
      await governor.handle(get("/files/x"), "bulk");
    }
    expect(now()).toBe(0);
  });

  it("lets bulk requests already queued through when an answer turns pacing off", async () => {
    const { governor, sent } = harness({
      headers: { [TRAFFIC_BUDGET_HEADER]: "background=0; bulk=0; burst=0" },
    });
    await Promise.all([1, 2, 3].map(() => governor.handle(get("/files/x"), "bulk")));
    expect(sent).toHaveLength(3);
  });

  it("keeps the strict numbers when the server says nothing", async () => {
    const { governor, now } = harness();
    for (let index = 0; index < 8; index += 1) await governor.handle(get("/changes"), "background");
    expect(now()).toBeGreaterThan(0);
  });

  it("applies a roomier budget the server announces", async () => {
    const { governor, now, advance } = harness({
      headers: { [TRAFFIC_BUDGET_HEADER]: "background=120; bulk=120; burst=30" },
    });
    await governor.handle(get("/changes"), "background");
    advance(60_000);
    const before = now();
    for (let index = 0; index < 30; index += 1)
      await governor.handle(get("/changes"), "background");
    expect(now()).toBe(before);
  });

  it("keeps a bucket of at least one token, so a burst of 0 cannot stall polls", async () => {
    const { governor, now } = harness({
      headers: { [TRAFFIC_BUDGET_HEADER]: "background=30; bulk=20; burst=0" },
    });
    await governor.handle(get("/changes"), "background");
    await governor.handle(get("/changes"), "background");
    expect(now()).toBeLessThanOrEqual(3_000);
  });

  it("does not take a budget from an answer that is not from this origin", async () => {
    let clock = 0;
    const governor = new RequestGovernor({
      backgroundPerMinute: 30,
      burst: 1,
      bulkPerMinute: 20,
      coalesceTtlMs: 15_000,
      maxWaitMs: 30_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      fetch: async () => {
        const response = new Response("{}", {
          headers: { [TRAFFIC_BUDGET_HEADER]: "background=0; bulk=0; burst=0" },
        });
        Object.defineProperty(response, "type", { value: "cors" });
        return response;
      },
    });
    await governor.handle(get("/changes"), "background");
    await governor.handle(get("/changes"), "background");
    await governor.handle(get("/changes"), "background");
    expect(clock).toBeGreaterThan(0);
  });
});

describe("RequestGovernor Meet first during a call", () => {
  /** Opens the lane and spends the notification burst (3); each test spends the lane tokens itself. */
  async function drained(governor: RequestGovernor, call: boolean) {
    if (call) governor.signalLane("call");
    governor.signalLane("negotiating");
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/notifications"), "background");
    }
  }

  it("leaves the lane's last tokens to the Meet room while a call is on", async () => {
    const { governor, sent, now } = harness({ burst: 3 });
    await drained(governor, true);
    // Presence polls ride the lane only while more than the Meet reserve (3) is left.
    for (let index = 0; index < 7; index += 1) {
      await governor.handle(get("/rooms/p_team/events"), "background");
    }
    expect(now()).toBe(0);
    // The next presence poll no longer gets the lane: it waits in the queue.
    const presence = governor.handle(get("/rooms/p_team/events"), "background");
    // The Meet room still gets its three reserved lane tokens at once.
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/rooms/meet-1/events"), "background");
    }
    expect(sent.filter((path) => path.endsWith("/rooms/meet-1/events"))).toHaveLength(3);
    await presence;
    expect(now()).toBeGreaterThan(0);
  });

  it("gives the whole lane to any room outside a call", async () => {
    const { governor, now } = harness({ burst: 3 });
    await drained(governor, false);
    for (let index = 0; index < 10; index += 1) {
      await governor.handle(get("/rooms/p_team/events"), "background");
    }
    expect(now()).toBe(0);
  });

  it("lets a Meet room poll the lane cannot serve take the next token ahead of the queue", async () => {
    const { governor, sent, now } = harness({ burst: 3 });
    await drained(governor, true);
    for (let index = 0; index < 10; index += 1) {
      await governor.handle(get("/rooms/meet-1/events"), "background");
    }
    sent.length = 0;
    // Lane and bucket are empty. A notification read queues first, then the Meet poll.
    const queued = governor.handle(get("/notifications"), "background");
    const meet = governor.handle(get("/rooms/meet-1/events"), "background");
    await Promise.all([queued, meet]);
    expect(sent).toEqual(["/api/v1/rooms/meet-1/events", "/api/v1/notifications"]);
    // No debt: each waited for its own refill (2 s at 30 a minute).
    // (The queue head may spend one 1 ms step while the Meet poll takes its token.)
    expect(now()).toBeGreaterThanOrEqual(4_000);
    expect(now()).toBeLessThan(4_010);
  });

  it("lets a queued read go out within seconds while a Meet room polls fast with the lane closed", async () => {
    // A clock where sleepers wake in time order, so the Meet loop and the queued reads interleave
    // as they do in a browser.
    let clock = 0;
    const timers: { at: number; resolve: () => void }[] = [];
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => timers.push({ at: clock + ms, resolve }));
    const governor = new RequestGovernor({
      backgroundPerMinute: 30,
      burst: 3,
      bulkPerMinute: 20,
      coalesceTtlMs: 15_000,
      maxWaitMs: 30_000,
      now: () => clock,
      sleep,
      fetch: async () => new Response("{}", { status: 200 }),
    });
    governor.signalLane("call");
    const end = 120_000;
    let longestRead = 0;
    const meetLoop = (async () => {
      while (clock < end) {
        await governor.handle(get("/rooms/meet-1/events"), "background");
        await sleep(1_200);
      }
    })();
    const readLoop = (async () => {
      while (clock < end) {
        const started = clock;
        await governor.handle(get("/notifications"), "background");
        longestRead = Math.max(longestRead, clock - started);
        await sleep(5_000);
      }
    })();
    const loops = Promise.all([meetLoop, readLoop]);
    let done = false;
    void loops.then(() => (done = true));
    while (!done) {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (done) break;
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      if (!next) continue;
      clock = Math.max(clock, next.at);
      next.resolve();
    }
    expect(longestRead).toBeLessThan(5_000);
  });

  it("queues a presence or collab poll the lane cannot serve, as before", async () => {
    const { governor, now } = harness({ burst: 3 });
    await drained(governor, true);
    for (let index = 0; index < 10; index += 1) {
      await governor.handle(get("/rooms/meet-1/events"), "background");
    }
    await governor.handle(get("/rooms/f_doc/events"), "background");
    expect(now()).toBeGreaterThan(0);
  });

  it("queues a Meet room poll outside a call", async () => {
    const { governor, now } = harness({ burst: 3 });
    for (let index = 0; index < 3; index += 1) {
      await governor.handle(get("/notifications"), "background");
    }
    await governor.handle(get("/rooms/meet-1/events"), "background");
    expect(now()).toBeGreaterThan(0);
  });
});

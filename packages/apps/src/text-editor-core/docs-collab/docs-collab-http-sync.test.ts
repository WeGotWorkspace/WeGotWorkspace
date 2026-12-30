import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnCredentials } from "@/lib/rtc/types";
import * as Y from "yjs";
import type { DocsCollabAccess } from "./docs-collab-access";
import { httpFallbackPollDelayMs, YJS_HTTP_SLOW_POLL_MS } from "./docs-collab-http-poll-cadence";
import {
  DocsCollabHttpSync,
  type DocsCollabHttpSyncPorts,
  type DocsHttpMailboxMessage,
} from "./docs-collab-http-sync";
import { encodeYjsHttpPayload, type YjsHttpPollMode } from "./docs-collab-http-wire";

function harness(access: DocsCollabAccess, doc: Y.Doc) {
  const sent: Array<{ to: string; type: "yjs" | "yjs_sv" }> = [];
  const ports: DocsCollabHttpSyncPorts = {
    now: () => 0,
    peers: () => [],
    webrtcUnavailable: () => false,
    send: (to, type) => {
      sent.push({ to, type });
    },
    sendStateVectorOnChannel: () => {},
    requestRelay: async () => ({ outcome: "relay_unavailable" }),
    onRelay: () => {},
    setPollMode: () => {},
    getYDoc: () => doc,
    trust: () => ({ access: "write", user: "editor" }),
    myAccess: () => access,
  };
  return { sync: new DocsCollabHttpSync(ports), sent };
}

describe("DocsCollabHttpSync state-vector answers", () => {
  it("answers a state-vector request under the old and the new name (#3144)", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment("default").insert(0, [new Y.XmlText("body")]);
    const asking = Y.encodeStateVector(new Y.Doc());
    for (const type of ["yjs-sv", "yjs_sv"]) {
      const writer = harness("write", doc);
      writer.sync.ingest([{ from: "peer-b", type, payload: encodeYjsHttpPayload(asking, 1) }]);
      expect(writer.sent.length, type).toBeGreaterThan(0);
      expect(writer.sent.every((row) => row.to === "peer-b" && row.type === "yjs")).toBe(true);
    }
  });

  it("publishes a diff only when this client may write", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment("default").insert(0, [new Y.XmlText("body")]);
    const asking = new Y.Doc();
    const message = {
      from: "peer-b",
      type: "yjs-sv",
      payload: encodeYjsHttpPayload(Y.encodeStateVector(asking), 1),
    };

    const writer = harness("write", doc);
    writer.sync.ingest([message]);
    expect(writer.sent.length).toBeGreaterThan(0);
    expect(writer.sent.every((row) => row.to === "peer-b" && row.type === "yjs")).toBe(true);

    const reader = harness("read", doc);
    reader.sync.ingest([message]);
    expect(reader.sent).toEqual([]);

    const commenter = harness("comment", doc);
    commenter.sync.ingest([message]);
    expect(commenter.sent).toEqual([]);
  });
});

describe("DocsCollabHttpSync relay refresh", () => {
  it("asks again with refresh after the credential window while the channel stays closed", async () => {
    let now = 1_000;
    const reasons: string[] = [];
    const turn: TurnCredentials = {
      urls: ["turn:turn.example:3478"],
      username: "user",
      credential: "cred",
      ttl: 180,
    };
    const sync = new DocsCollabHttpSync({
      now: () => now,
      peers: () => [
        { id: "peer-b", name: "Bea", caps: ["relay-jit", "yjs-http"], connected: false },
      ],
      webrtcUnavailable: () => true,
      send: () => {},
      sendStateVectorOnChannel: () => {},
      requestRelay: async (_peerId, reason) => {
        reasons.push(reason);
        return { outcome: "issued", turn };
      },
      onRelay: () => {},
      setPollMode: () => {},
      getYDoc: () => null,
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.evaluate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reasons).toEqual(["timeout"]);

    sync.evaluate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reasons).toEqual(["timeout"]);

    now += 120_000;
    sync.evaluate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reasons).toEqual(["timeout", "refresh"]);
  });
});

describe("DocsCollabHttpSync evaluate scheduling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts the mailbox fallback 5 s after a peer is first seen without another trigger", async () => {
    const sent: Array<{ to: string; type: string }> = [];
    const pollModes: string[] = [];
    const doc = new Y.Doc();
    const sync = new DocsCollabHttpSync({
      now: () => Date.now(),
      peers: () => [{ id: "peer-b", name: "Bea", caps: ["yjs-http"], connected: false }],
      webrtcUnavailable: () => false,
      send: (to, type) => {
        sent.push({ to, type });
      },
      sendStateVectorOnChannel: () => {},
      requestRelay: async () => ({ outcome: "relay_unavailable" }),
      onRelay: () => {},
      setPollMode: (mode) => {
        pollModes.push(mode);
      },
      getYDoc: () => doc,
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toContainEqual({ to: "peer-b", type: "yjs_sv" });
    expect(pollModes).toContain("fast");

    sync.stop();
  });

  it("polls fast while edits flow and idles once the document is quiet (#2156)", async () => {
    const pollModes: string[] = [];
    const doc = new Y.Doc();
    const sync = new DocsCollabHttpSync({
      now: () => Date.now(),
      peers: () => [{ id: "peer-b", name: "Bea", caps: ["yjs-http"], connected: false }],
      webrtcUnavailable: () => true,
      send: () => {},
      sendStateVectorOnChannel: () => {},
      requestRelay: async () => ({ outcome: "relay_unavailable" }),
      onRelay: () => {},
      setPollMode: (mode) => {
        pollModes.push(mode);
      },
      getYDoc: () => doc,
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.start();
    expect(pollModes).toEqual(["fast"]);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(pollModes).toEqual(["fast"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(pollModes).toEqual(["fast", "idle"]);

    // A remote edit wakes the fast poll; so does a local one.
    const remote = new Y.Doc();
    remote.getText("t").insert(0, "hi");
    sync.ingest([
      {
        from: "peer-b",
        type: "yjs",
        payload: encodeYjsHttpPayload(Y.encodeStateAsUpdate(remote), 1),
      },
    ]);
    expect(pollModes).toEqual(["fast", "idle", "fast"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pollModes.at(-1)).toBe("idle");
    sync.noteLocalUpdate(Y.encodeStateAsUpdate(remote));
    expect(pollModes.at(-1)).toBe("fast");

    sync.stop();
    expect(pollModes.at(-1)).toBe("off");
  });

  it("asks for a relay 8 s after a peer is first seen without another trigger", async () => {
    const requestRelay = vi.fn(async () => ({ outcome: "relay_unavailable" as const }));
    const sync = new DocsCollabHttpSync({
      now: () => Date.now(),
      peers: () => [
        {
          id: "peer-b",
          name: "Bea",
          caps: ["yjs-http", "relay-jit"],
          connected: false,
        },
      ],
      webrtcUnavailable: () => false,
      send: () => {},
      sendStateVectorOnChannel: () => {},
      requestRelay,
      onRelay: () => {},
      setPollMode: () => {},
      getYDoc: () => null,
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.start();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRelay).toHaveBeenCalledTimes(1);
    expect(requestRelay).toHaveBeenCalledWith("peer-b", "timeout");

    sync.stop();
  });

  it("does not schedule for connected peers", async () => {
    const sent: Array<{ to: string; type: string }> = [];
    const requestRelay = vi.fn(async () => ({ outcome: "relay_unavailable" as const }));
    const sync = new DocsCollabHttpSync({
      now: () => Date.now(),
      peers: () => [
        { id: "peer-b", name: "Bea", caps: ["yjs-http", "relay-jit"], connected: true },
      ],
      webrtcUnavailable: () => false,
      send: (to, type) => {
        sent.push({ to, type });
      },
      sendStateVectorOnChannel: () => {},
      requestRelay,
      onRelay: () => {},
      setPollMode: () => {},
      getYDoc: () => new Y.Doc(),
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent.filter((row) => row.type === "yjs_sv")).toEqual([]);
    expect(requestRelay).not.toHaveBeenCalled();

    sync.stop();
  });

  it("stop clears the pending evaluate", async () => {
    const sent: Array<{ to: string; type: string }> = [];
    const sync = new DocsCollabHttpSync({
      now: () => Date.now(),
      peers: () => [{ id: "peer-b", name: "Bea", caps: ["yjs-http"], connected: false }],
      webrtcUnavailable: () => false,
      send: (to, type) => {
        sent.push({ to, type });
      },
      sendStateVectorOnChannel: () => {},
      requestRelay: async () => ({ outcome: "relay_unavailable" }),
      onRelay: () => {},
      setPollMode: () => {},
      getYDoc: () => new Y.Doc(),
      trust: () => ({ access: "write", user: "editor" }),
      myAccess: () => "write",
    });

    sync.start();
    sync.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual([]);
  });
});

/**
 * A pair that never links (#3259): the peer stays on the roster, advertises the
 * HTTP path and its data channel never opens. The poller stands in for the mesh
 * poll loop: it polls at the delay the fallback asks for, and at once when the
 * fallback turns fast (the session kicks a poll then).
 */
function neverLinkingPair(delayFor: (mode: Exclude<YjsHttpPollMode, "off">) => number) {
  const doc = new Y.Doc();
  const sent: Array<{ at: number; type: string }> = [];
  const pollsAt: number[] = [];
  const deliveredAt: number[] = [];
  const mailbox: DocsHttpMailboxMessage[] = [];
  let mode: YjsHttpPollMode = "off";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (mode === "off") return;
    timer = setTimeout(poll, delayFor(mode));
  };
  const poll = (): void => {
    pollsAt.push(Date.now());
    const messages = mailbox.splice(0);
    if (messages.length > 0) deliveredAt.push(Date.now());
    sync.ingest(messages);
    sync.evaluate();
    arm();
  };
  const sync = new DocsCollabHttpSync({
    now: () => Date.now(),
    peers: () => [{ id: "peer-b", name: "Bea", caps: ["yjs-http"], connected: false }],
    webrtcUnavailable: () => false,
    send: (_to, type) => {
      sent.push({ at: Date.now(), type });
    },
    sendStateVectorOnChannel: () => {},
    requestRelay: async () => ({ outcome: "relay_unavailable" }),
    onRelay: () => {},
    setPollMode: (next) => {
      mode = next;
      if (next === "fast") poll();
      else arm();
    },
    getYDoc: () => doc,
    trust: () => ({ access: "write", user: "editor" }),
    myAccess: () => "write",
  });
  const pollsInMinute = (minute: number): number =>
    pollsAt.filter((at) => at >= (minute - 1) * 60_000 && at < minute * 60_000).length;
  const remoteEdit = (text: string): void => {
    const remote = new Y.Doc();
    remote.getText("t").insert(0, text);
    mailbox.push({
      from: "peer-b",
      type: "yjs",
      payload: encodeYjsHttpPayload(Y.encodeStateAsUpdate(remote), 1),
    });
  };
  return { sync, sent, deliveredAt, pollsInMinute, remoteEdit, mode: () => mode };
}

describe("DocsCollabHttpSync with a pair that never links (#3259)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("backs the idle poll off to 6 a minute, from 30 a minute without the backoff", async () => {
    const pair = neverLinkingPair(httpFallbackPollDelayMs);
    // The cadence before #3259: 2 s for as long as the pair stays unlinked and quiet.
    const before = neverLinkingPair((mode) =>
      httpFallbackPollDelayMs(mode === "fast" ? "fast" : "idle"),
    );
    pair.sync.start();
    before.sync.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    // The pair joins the HTTP path after 5 s: fast for 30 s, idle until quiet for 2 minutes.
    expect(pair.pollsInMinute(1)).toBe(42);
    expect(pair.pollsInMinute(2)).toBe(30);
    expect(pair.pollsInMinute(3)).toBe(7);
    expect(pair.mode()).toBe("slow");
    for (const minute of [4, 5, 6, 7, 8, 9, 10]) {
      expect(pair.pollsInMinute(minute), `minute ${minute}`).toBe(6);
      expect(before.pollsInMinute(minute), `minute ${minute} before`).toBe(30);
    }
    expect(before.pollsInMinute(1)).toBe(42);
    expect(before.pollsInMinute(3)).toBe(29);

    pair.sync.stop();
    before.sync.stop();
  });

  it("delivers a remote edit within the slow delay and polls fast again", async () => {
    const pair = neverLinkingPair(httpFallbackPollDelayMs);
    pair.sync.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(pair.mode()).toBe("slow");

    // Worst case: the edit lands in the mailbox right after a poll.
    await vi.advanceTimersByTimeAsync(1);
    const postedAt = Date.now();
    pair.remoteEdit("hi");
    await vi.advanceTimersByTimeAsync(YJS_HTTP_SLOW_POLL_MS);
    expect(pair.deliveredAt).toHaveLength(1);
    expect(pair.deliveredAt[0]! - postedAt).toBeLessThanOrEqual(YJS_HTTP_SLOW_POLL_MS);
    expect(pair.mode()).toBe("fast");

    // The next edit arrives at the fast cadence.
    await vi.advanceTimersByTimeAsync(1);
    const nextAt = Date.now();
    pair.remoteEdit("there");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pair.deliveredAt[1]! - nextAt).toBeLessThanOrEqual(1_000);

    pair.sync.stop();
  });

  it("counts the quiet time afresh after a stop and a start", async () => {
    const pair = neverLinkingPair(httpFallbackPollDelayMs);
    pair.sync.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(pair.mode()).toBe("slow");

    pair.sync.stop();
    expect(pair.mode()).toBe("off");
    pair.sync.start();
    // The peer was seen long ago, so it is on the HTTP path again at once.
    expect(pair.mode()).toBe("fast");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pair.mode()).toBe("idle");
    await vi.advanceTimersByTimeAsync(90_000 - 1);
    expect(pair.mode()).toBe("idle");
    await vi.advanceTimersByTimeAsync(1);
    expect(pair.mode()).toBe("slow");

    pair.sync.stop();
  });

  it("sends a local edit at once while the poll is backed off", async () => {
    const pair = neverLinkingPair(httpFallbackPollDelayMs);
    pair.sync.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(pair.mode()).toBe("slow");

    const local = new Y.Doc();
    local.getText("t").insert(0, "mine");
    const typedAt = Date.now();
    pair.sync.noteLocalUpdate(Y.encodeStateAsUpdate(local));
    expect(pair.mode()).toBe("fast");
    await vi.advanceTimersByTimeAsync(300);
    const update = pair.sent.find((row) => row.type === "yjs" && row.at >= typedAt);
    expect(update?.at).toBe(typedAt + 300);

    pair.sync.stop();
  });
});

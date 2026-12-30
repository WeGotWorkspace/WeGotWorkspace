import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnCredentials } from "@/lib/rtc/types";
import * as Y from "yjs";
import type { DocsCollabAccess } from "./docs-collab-access";
import { DocsCollabHttpSync, type DocsCollabHttpSyncPorts } from "./docs-collab-http-sync";
import { encodeYjsHttpPayload } from "./docs-collab-http-wire";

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

describe("DocsCollabHttpSync edits typed before the peer is listed", () => {
  it("pushes an update flushed with no HTTP peer to the peer that appears next", () => {
    vi.useFakeTimers();
    try {
      const doc = new Y.Doc();
      let roster: Array<{ id: string; name: string; caps: string[]; connected: boolean }> = [];
      const sent: Array<{ to: string; type: "yjs" | "yjs_sv" }> = [];
      const sync = new DocsCollabHttpSync({
        now: () => Date.now(),
        peers: () => roster,
        webrtcUnavailable: () => true,
        send: (to, type) => {
          sent.push({ to, type });
        },
        sendStateVectorOnChannel: () => {},
        requestRelay: async () => ({ outcome: "relay_unavailable" }),
        onRelay: () => {},
        setPollMode: () => {},
        getYDoc: () => doc,
        trust: () => ({ access: "write", user: "editor" }),
        myAccess: () => "write",
      });
      sync.start();

      doc.getXmlFragment("default").insert(0, [new Y.XmlText("typed early")]);
      sync.noteLocalUpdate(Y.encodeStateAsUpdate(doc));
      vi.advanceTimersByTime(1_000);
      expect(sent).toEqual([]);

      roster = [{ id: "peer-b", name: "Bea", caps: ["yjs-http"], connected: false }];
      sync.evaluate();

      expect(sent.map((row) => row.type)).toEqual(["yjs_sv", "yjs"]);
      expect(sent.every((row) => row.to === "peer-b")).toBe(true);
      sync.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

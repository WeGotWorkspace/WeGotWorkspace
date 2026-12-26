import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventSourceTransport } from "./event-source-transport";
import { RoomWakeReceiver } from "@/lib/live/wake/wake-receiver";
import {
  meshLinked,
  meshSlowClassReady,
  registerMeshCheckNowPort,
  sendMeshCheckNow,
  sendMeshRoomWake,
  subscribeMeshCheckNow,
  subscribeMeshLinked,
  type InboundWake,
  type MeshCheckNowPort,
} from "./mesh-check-now";

function fakePort(roomPrefix = "groups.") {
  const listeners = new Set<(wake: InboundWake) => void>();
  const linkListeners = new Set<() => void>();
  const sent: string[][] = [];
  const roomWakes: string[] = [];
  let linked = false;
  const port: MeshCheckNowPort = {
    sendCheckNow: (usernames) => sent.push([...usernames]),
    holdsRoom: (room) => room.startsWith(roomPrefix),
    sendRoomWake: (room) => roomWakes.push(room),
    subscribeCheckNow: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    meshLinked: () => linked,
    subscribeMeshLinked: (listener) => {
      linkListeners.add(listener);
      return () => linkListeners.delete(listener);
    },
  };
  const setLinked = (next: boolean) => {
    linked = next;
    linkListeners.forEach((listener) => listener());
  };
  return {
    port,
    sent,
    roomWakes,
    receive: (wake: InboundWake = { room: "groups.studio", sender: "bob" }) =>
      listeners.forEach((listener) => listener(wake)),
    listeners,
    linkListeners,
    setLinked,
  };
}

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.reverse()) fn();
  cleanup = [];
});

describe("mesh check-now port", () => {
  it("sends nothing without a mesh, and through the registered port with one", () => {
    sendMeshCheckNow(["bob"]);
    const mesh = fakePort();
    cleanup.push(registerMeshCheckNowPort(mesh.port));
    sendMeshCheckNow([]);
    sendMeshCheckNow(["bob"]);
    expect(mesh.sent).toEqual([["bob"]]);
  });

  it("a listener gets the inbound room and sender, also from a mesh that registers after it", () => {
    const wake = vi.fn();
    const stop = subscribeMeshCheckNow(wake);
    cleanup.push(stop);
    const mesh = fakePort();
    cleanup.push(registerMeshCheckNowPort(mesh.port));

    mesh.receive({ room: "projects.p1", sender: "carol" });
    expect(wake).toHaveBeenCalledWith({ room: "projects.p1", sender: "carol" });

    stop();
    mesh.receive();
    expect(wake).toHaveBeenCalledTimes(1);
    expect(mesh.listeners.size).toBe(0);
  });

  it("hears every registered mesh and drops one that unregisters", () => {
    const wake = vi.fn();
    cleanup.push(subscribeMeshCheckNow(wake));
    const presence = fakePort("groups.");
    const collab = fakePort("f_");
    cleanup.push(registerMeshCheckNowPort(presence.port));
    const unregisterCollab = registerMeshCheckNowPort(collab.port);
    presence.receive({ room: "groups.studio", sender: "bob" });
    collab.receive({ room: "f_doc", sender: "gst-ann" });
    expect(wake.mock.calls.map(([w]) => (w as InboundWake).room)).toEqual([
      "groups.studio",
      "f_doc",
    ]);
    unregisterCollab();
    expect(collab.listeners.size).toBe(0);
  });

  it("sends each room wake only to the mesh that carries the room", () => {
    const presence = fakePort("groups.");
    const collab = fakePort("f_");
    cleanup.push(registerMeshCheckNowPort(presence.port), registerMeshCheckNowPort(collab.port));
    sendMeshRoomWake(["groups.studio", "f_doc", "meet.unknown"]);
    expect(presence.roomWakes).toEqual(["groups.studio"]);
    expect(collab.roomWakes).toEqual(["f_doc"]);
  });

  it("mesh linked follows the registered port, also across store swaps", () => {
    const changes = vi.fn();
    cleanup.push(subscribeMeshLinked(changes));
    expect(meshLinked()).toBe(false);

    const first = fakePort();
    const unregisterFirst = registerMeshCheckNowPort(first.port);
    expect(changes).toHaveBeenCalledTimes(1);
    first.setLinked(true);
    expect(meshLinked()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(2);

    unregisterFirst();
    expect(meshLinked()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(3);
    expect(first.linkListeners.size).toBe(0);

    const second = fakePort();
    cleanup.push(registerMeshCheckNowPort(second.port));
    second.setLinked(true);
    expect(meshLinked()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(5);
  });

  it("the slow class needs a link and every mesh complete (#2984)", () => {
    const presence = fakePort();
    let complete = true;
    presence.port.meshComplete = () => complete;
    const collab = fakePort("f_");
    cleanup.push(registerMeshCheckNowPort(presence.port));
    cleanup.push(registerMeshCheckNowPort(collab.port));
    expect(meshSlowClassReady()).toBe(false);

    presence.setLinked(true);
    expect(meshSlowClassReady()).toBe(true);

    // A colleague online but not linked: their writes would miss the wake path.
    complete = false;
    expect(meshLinked()).toBe(true);
    expect(meshSlowClassReady()).toBe(false);

    complete = true;
    presence.setLinked(false);
    expect(meshSlowClassReady()).toBe(false);
  });

  it("an old port's unregister does not drop a newer port", () => {
    const first = fakePort();
    const second = fakePort();
    const unregisterFirst = registerMeshCheckNowPort(first.port);
    cleanup.push(registerMeshCheckNowPort(second.port));
    unregisterFirst();
    sendMeshCheckNow(["bob"]);
    expect(second.sent).toEqual([["bob"]]);
  });
});

describe("mesh check-now reconnects the event source", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function stream() {
    const fetch = vi.fn(
      async () =>
        new Response("retry: 3000\n\n", { headers: { "Content-Type": "text/event-stream" } }),
    );
    const transport = new EventSourceTransport({
      url: "/jmap/events/*/state/0",
      fetch,
      lastEventId: () => null,
      connectivity: { online: () => true, subscribe: () => () => undefined },
      // As wired in `lib/api/wgw/jmap-push.ts`.
      mesh: { linked: meshLinked, subscribe: subscribeMeshLinked },
    });
    const sink = { deliver: vi.fn(), wake: (reason: string) => transport.reconnectNow(reason) };
    const mesh = fakePort();
    cleanup.push(registerMeshCheckNowPort(mesh.port));
    cleanup.push(transport.start(sink));
    // As the bell leader wires it in `jmap-push-hub.ts`: every wake goes through the receiver.
    const receiver = new RoomWakeReceiver({ fire: () => sink.wake("check-now") });
    cleanup.push(() => receiver.dispose());
    cleanup.push(subscribeMeshCheckNow(() => receiver.admit()));
    return { fetch, mesh };
  }

  it("asks the server at once instead of waiting for retry", async () => {
    const { fetch, mesh } = stream();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetch).toHaveBeenCalledTimes(1);

    mesh.receive();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("waits 5 s while the presence mesh has held a link, 3 s once it is lost", async () => {
    const { fetch, mesh } = stream();
    mesh.setLinked(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetch).toHaveBeenCalledTimes(11);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(13);

    mesh.setLinked(false);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetch).toHaveBeenCalledTimes(16);
  });

  it("allows at most one early reconnect per 2 s, however many peers nudge", async () => {
    const { fetch, mesh } = stream();
    await vi.advanceTimersByTimeAsync(2_000);
    for (let i = 0; i < 10; i++) mesh.receive();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);

    // Past the copy window: a new write, held until the gap ends.
    await vi.advanceTimersByTimeAsync(600);
    for (let i = 0; i < 10; i++) mesh.receive();
    await vi.advanceTimersByTimeAsync(1_399);
    expect(fetch).toHaveBeenCalledTimes(2);
    // The merged wake fires when the gap ends, well before the regular read 3 s after the last one.
    await vi.advanceTimersByTimeAsync(50);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerMeshCheckNowPort,
  sendMeshRoomWake,
  subscribeMeshCheckNow,
  type InboundWake,
} from "@/lib/jmap-client/push/mesh-check-now";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { DocsCollabRoomWake, docsCollabWakeMessage } from "./docs-collab-room-wake";
import type { DocsCollabMeshMessage } from "./docs-collab-types";

function fakeTimers() {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    setTimeoutFn: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (handle: unknown) => {
      const index = timers.indexOf(handle as (typeof timers)[number]);
      if (index >= 0) timers.splice(index, 1);
    },
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > now) continue;
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

function wakeFrom(user: string, extra: Record<string, unknown> = {}): DocsCollabMeshMessage {
  return {
    ...docsCollabWakeMessage(),
    ...extra,
    from: "peer-1",
    trust: { user, access: "read" },
  } as DocsCollabMeshMessage;
}

describe("room wakes over a document's collab mesh (#2983)", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  function setup(holdsMesh = true) {
    const timers = fakeTimers();
    const sent: DocsCollabMeshMessage[] = [];
    const forward = vi.fn();
    const port = new DocsCollabRoomWake({
      room: "groups/studio/brief.md",
      selfUsername: () => "ada",
      broadcast: (msg) => {
        if (!holdsMesh) return false;
        sent.push(msg);
        return true;
      },
      forwardToMeshTab: forward,
      ...timers,
    });
    cleanups.push(registerMeshCheckNowPort(port), () => port.dispose());
    return { port, sent, forward, timers };
  }

  it("the wake on the wire is the bare envelope", () => {
    expect(docsCollabWakeMessage()).toEqual({ type: "wake", v: 1, kind: "check-now" });
  });

  it("a thread write in the document wakes its room, once per gap", () => {
    const { sent, timers } = setup();
    const target = [{ room: "doc" as const, collabRoom: "groups/studio/brief.md" }];
    wakeAfterWrite(target);
    wakeAfterWrite(target);
    expect(sent).toEqual([docsCollabWakeMessage()]);
    timers.advance(2_000);
    expect(sent).toHaveLength(2);
  });

  it("another document's write does not use this room", () => {
    const { sent } = setup();
    wakeAfterWrite([{ room: "doc", collabRoom: "groups/studio/other.md" }]);
    sendMeshRoomWake(["groups.studio"]);
    expect(sent).toEqual([]);
  });

  it("a tab without the mesh asks the tab that holds it", () => {
    const { sent, forward } = setup(false);
    wakeAfterWrite([{ room: "doc", collabRoom: "groups/studio/brief.md" }]);
    expect(sent).toEqual([]);
    expect(forward).toHaveBeenCalledTimes(1);
  });

  it("an inbound wake reaches the bell with the room and the roster's sender", () => {
    const { port } = setup();
    const heard: InboundWake[] = [];
    cleanups.push(subscribeMeshCheckNow((wake) => heard.push(wake)));
    expect(port.onMeshMessage(wakeFrom("gst-gina", { ids: ["secret"] }))).toBe(true);
    expect(heard).toEqual([
      { room: "doc:groups/studio/brief.md", sender: "gst-gina", heardOnOwnMesh: true },
    ]);
  });

  it("drops a wake from this user's own devices, a bad envelope and an unknown sender", () => {
    const { port } = setup();
    const heard: InboundWake[] = [];
    cleanups.push(subscribeMeshCheckNow((wake) => heard.push(wake)));
    expect(port.onMeshMessage(wakeFrom("Ada"))).toBe(true);
    expect(port.onMeshMessage(wakeFrom("bob", { v: 2 }))).toBe(true);
    expect(port.onMeshMessage(wakeFrom(""))).toBe(true);
    expect(heard).toEqual([]);
  });

  it("leaves every other collab message alone", () => {
    const { port } = setup();
    expect(port.onMeshMessage({ type: "link" })).toBe(false);
    expect(port.onMeshMessage({ type: "sync", u: new Uint8Array([0]) })).toBe(false);
  });

  it("does not count as a linked mesh for the bell (that comes with #2984)", () => {
    const { port } = setup();
    expect(port.meshLinked()).toBe(false);
  });
});

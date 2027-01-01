// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import { useDocsCollabAwarenessPresence } from "./use-docs-collab-awareness-presence";

function peerJoins(awareness: awarenessProtocol.Awareness, name: string) {
  const remote = new awarenessProtocol.Awareness(new Y.Doc());
  remote.setLocalStateField("user", { name, color: "#dc2626" });
  const update = awarenessProtocol.encodeAwarenessUpdate(remote, [remote.clientID]);
  awarenessProtocol.applyAwarenessUpdate(awareness, update, "test");
}

describe("useDocsCollabAwarenessPresence", () => {
  it("keeps the same list while only carets move, and a new one when a peer joins", () => {
    const awareness = new awarenessProtocol.Awareness(new Y.Doc());
    awareness.setLocalStateField("user", { name: "wouter", color: "#2563eb" });
    act(() => peerJoins(awareness, "admin"));
    const { result } = renderHook(() => useDocsCollabAwarenessPresence(awareness));
    const before = result.current;
    expect(before.map((peer) => peer.name)).toEqual(["admin"]);

    act(() => {
      awareness.setLocalStateField("cursor", { anchor: 1, head: 1 });
      awareness.setLocalStateField("cursor", { anchor: 2, head: 2 });
    });
    expect(result.current).toBe(before);

    act(() => peerJoins(awareness, "grace"));
    expect(result.current).not.toBe(before);
    expect(result.current.map((peer) => peer.name).sort()).toEqual(["admin", "grace"]);
  });
});

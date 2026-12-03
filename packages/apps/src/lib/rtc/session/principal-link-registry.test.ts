import { describe, expect, it, vi } from "vitest";
import {
  PrincipalLinkRegistry,
  getPrincipalLinkRegistry,
  resetPrincipalLinkRegistryForTests,
} from "@/lib/rtc/session/principal-link-registry";
import type { CollabReuseEnvelope } from "@/lib/rtc/session/collab-reuse-envelope";
import type { RtcSignalEnvelope } from "@/lib/rtc/session/peer-link-signal-envelope";

function openEnvelope(room = "doc-a"): CollabReuseEnvelope {
  return { v: 1, kind: "collab-reuse", room, op: "open", collabPeerId: "aa" };
}

function signal(
  room = "chat-1",
  channel: RtcSignalEnvelope["channel"] = "meet",
): RtcSignalEnvelope {
  return {
    v: 1,
    kind: "rtc-signal",
    channel,
    room,
    from: "a",
    to: "b",
    type: "ice",
    payload: { candidates: [] },
  };
}

describe("PrincipalLinkRegistry rtc-signal routing", () => {
  it("hands a frame only to the mesh of its channel and room", () => {
    const registry = new PrincipalLinkRegistry();
    const meet = vi.fn();
    const otherRoom = vi.fn();
    const collab = vi.fn();
    registry.subscribeSignal("meet", "chat-1", meet);
    registry.subscribeSignal("meet", "chat-2", otherRoom);
    registry.subscribeSignal("collab", "chat-1", collab);

    registry.receiveSignal("wouter", "p1", signal());

    expect(meet).toHaveBeenCalledWith("wouter", "p1", signal());
    expect(otherRoom).not.toHaveBeenCalled();
    expect(collab).not.toHaveBeenCalled();
  });

  it("stops delivering after unsubscribe", () => {
    const registry = new PrincipalLinkRegistry();
    const meet = vi.fn();
    const off = registry.subscribeSignal("meet", "chat-1", meet);
    off();
    registry.receiveSignal("wouter", "p1", signal());
    expect(meet).not.toHaveBeenCalled();
  });

  it("applies at most 100 frames per second per link and drops the rest", () => {
    const registry = new PrincipalLinkRegistry();
    const meet = vi.fn();
    registry.subscribeSignal("meet", "chat-1", meet);

    for (let i = 0; i < 130; i += 1) registry.receiveSignal("wouter", "p1", signal(), 1_000);
    // Another link has its own budget.
    registry.receiveSignal("wouter", "p2", signal(), 1_000);
    expect(meet).toHaveBeenCalledTimes(101);

    // The next second opens a new window.
    registry.receiveSignal("wouter", "p1", signal(), 2_000);
    expect(meet).toHaveBeenCalledTimes(102);
  });
});

describe("PrincipalLinkRegistry", () => {
  it("indexes open links by username and supports multi-tab fan-out", () => {
    const registry = new PrincipalLinkRegistry();
    const sendTab1 = vi.fn();
    const sendTab2 = vi.fn();
    const sendOther = vi.fn();
    registry.registerLink({ username: "admin", principalPeerId: "p1", send: sendTab1 });
    registry.registerLink({ username: "admin", principalPeerId: "p2", send: sendTab2 });
    registry.registerLink({ username: "wouter", principalPeerId: "p3", send: sendOther });

    expect(registry.hasOpenLink("admin")).toBe(true);
    expect(registry.hasOpenLink("carol")).toBe(false);
    expect(registry.sendToUsername("admin", openEnvelope())).toBe(2);
    expect(sendTab1).toHaveBeenCalledTimes(1);
    expect(sendTab2).toHaveBeenCalledTimes(1);
    expect(sendOther).not.toHaveBeenCalled();
  });

  it("retains only live principal peer ids", () => {
    const registry = new PrincipalLinkRegistry();
    registry.registerLink({ username: "admin", principalPeerId: "p1", send: vi.fn() });
    registry.registerLink({ username: "wouter", principalPeerId: "p2", send: vi.fn() });
    registry.retain(new Set(["p2"]));
    expect(registry.hasOpenLink("admin")).toBe(false);
    expect(registry.hasOpenLink("wouter")).toBe(true);
  });

  it("notifies link subscribers when a live principal link disappears", () => {
    const registry = new PrincipalLinkRegistry();
    const seen: string[] = [];
    registry.subscribeLinks(() => seen.push("drop"));
    registry.registerLink({ username: "wouter", principalPeerId: "p1", send: vi.fn() });
    registry.unregisterLink("p1");
    registry.unregisterLink("missing");
    registry.registerLink({ username: "admin", principalPeerId: "p2", send: vi.fn() });
    registry.retain(new Set());
    expect(seen).toEqual(["drop", "drop"]);
  });

  it("notifies link-open subscribers when a principal DC registers", () => {
    const registry = new PrincipalLinkRegistry();
    const opened: string[] = [];
    registry.subscribeLinkOpen((username, peerId) => opened.push(`${username}:${peerId}`));
    registry.registerLink({ username: "wouter", principalPeerId: "p1", send: vi.fn() });
    registry.registerLink({ username: "wouter", principalPeerId: "p1", send: vi.fn() });
    expect(opened).toEqual(["wouter:p1"]);
  });

  it("tracks usernames whose principal mesh link is still connecting", () => {
    const registry = new PrincipalLinkRegistry();
    registry.setConnectingUsernames(new Set(["admin"]));
    expect(registry.isConnectingTo("admin")).toBe(true);
    expect(registry.isConnectingTo("wouter")).toBe(false);
    registry.setConnectingUsernames(new Set());
    expect(registry.isConnectingTo("admin")).toBe(false);
  });

  it("dispatches inbound envelopes to subscribers", () => {
    const registry = new PrincipalLinkRegistry();
    const seen: string[] = [];
    const unsubscribe = registry.subscribe((username, peerId, envelope) => {
      seen.push(`${username}:${peerId}:${envelope.op}`);
    });
    registry.receive("admin", "p1", openEnvelope());
    unsubscribe();
    registry.receive("admin", "p1", openEnvelope());
    expect(seen).toEqual(["admin:p1:open"]);
  });

  it("waits for principal join attempt and resolves immediately once marked", async () => {
    vi.useFakeTimers();
    const registry = new PrincipalLinkRegistry();
    const pending = registry.waitForPrincipalJoinAttempt(5000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    registry.markPrincipalJoinAttempted();
    await pending;
    expect(settled).toBe(true);
    vi.useRealTimers();
  });

  it("times out principal join wait when presence never joins", async () => {
    vi.useFakeTimers();
    const registry = new PrincipalLinkRegistry();
    const pending = registry.waitForPrincipalJoinAttempt(2000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(settled).toBe(true);
    vi.useRealTimers();
  });
});

describe("PrincipalLinkRegistry principal wake", () => {
  it("kicks the principal poll once per user inside the cooldown", () => {
    const registry = new PrincipalLinkRegistry();
    const poll = vi.fn();
    registry.setPrincipalPoller(poll);

    expect(registry.requestPrincipalPoll("ann", 0)).toBe(true);
    expect(registry.requestPrincipalPoll("ann", 4_999)).toBe(false);
    expect(registry.requestPrincipalPoll("bob", 4_999)).toBe(true);
    expect(registry.requestPrincipalPoll("ann", 5_000)).toBe(true);
    expect(poll).toHaveBeenCalledTimes(3);
  });

  it("does nothing without a principal session or a username", () => {
    const registry = new PrincipalLinkRegistry();
    expect(registry.requestPrincipalPoll("ann", 0)).toBe(false);

    const poll = vi.fn();
    registry.setPrincipalPoller(poll);
    expect(registry.requestPrincipalPoll("", 0)).toBe(false);
    registry.setPrincipalPoller(null);
    expect(registry.requestPrincipalPoll("ann", 0)).toBe(false);
    expect(poll).not.toHaveBeenCalled();
  });
});

describe("principal link registry singleton", () => {
  it("resets between tests", () => {
    getPrincipalLinkRegistry().registerLink({
      username: "admin",
      principalPeerId: "p1",
      send: vi.fn(),
    });
    expect(getPrincipalLinkRegistry().hasOpenLink("admin")).toBe(true);
    resetPrincipalLinkRegistryForTests();
    expect(getPrincipalLinkRegistry().hasOpenLink("admin")).toBe(false);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RTC_SETTINGS } from "@/lib/rtc/types";
import { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import { PresenceRtcSession } from "@/presence-core/src/presence-rtc-session";
import type { PresenceMeshEvent } from "@/presence-core/src/presence-types";

type CapturedBinding = {
  onOpen: (remoteId: string) => void;
  onMessage: (remoteId: string, json: string, payload: Uint8Array | null) => void;
  onClose: () => void;
};

const captured = vi.hoisted(() => ({
  bindingOptions: null as CapturedBinding | null,
  pollIntervals: null as { steadyMs: number } | null,
  onPollData: null as ((data: { peers: Array<{ id: string }> }) => void) | null,
  onDialFailed: null as ((remoteId: string, count: number) => void) | null,
  onDialOk: null as ((remoteId: string) => void) | null,
  mesh: {
    getMyId: vi.fn((): string | null => "me"),
    getRoomPeers: vi.fn(() => [] as Array<{ id: string; name: string; user?: string }>),
    getDataChannel: vi.fn((_id: string) => null as { readyState: string } | null),
    getPeerConnection: vi.fn(() => null as { connectionState: string } | null),
    sendJsonTo: vi.fn(),
    broadcastJson: vi.fn(),
    join: vi.fn(async () => ({ peerId: "me" })),
    leave: vi.fn(async () => undefined),
    kickPoll: vi.fn(),
  },
}));

vi.mock("@/lib/rtc/session/bindings", () => ({
  createDataBinding: vi.fn((options: CapturedBinding) => {
    captured.bindingOptions = options;
    return { kind: "data" };
  }),
}));

vi.mock("@/lib/rtc/session/create-rtc-session", () => ({
  createRtcSession: vi.fn(
    (options: {
      pollIntervals: { steadyMs: number };
      onPollData: (data: { peers: Array<{ id: string }> }) => void;
      onDialFailed: (remoteId: string, count: number) => void;
      onDialOk: (remoteId: string) => void;
    }) => {
      captured.pollIntervals = options.pollIntervals;
      captured.onPollData = options.onPollData;
      captured.onDialFailed = options.onDialFailed;
      captured.onDialOk = options.onDialOk;
      return captured.mesh;
    },
  ),
}));

describe("PresenceRtcSession principal link publishing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    captured.bindingOptions = null;
    captured.pollIntervals = null;
    captured.mesh.getRoomPeers.mockReturnValue([]);
    captured.mesh.getDataChannel.mockReturnValue(null);
  });

  it("registers an open principal DC in the link registry", () => {
    const registry = new PrincipalLinkRegistry();
    new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
    ]);
    captured.mesh.getDataChannel.mockReturnValue({ readyState: "open" });

    captured.bindingOptions?.onOpen("prin-wouter");

    expect(registry.hasOpenLink("wouter")).toBe(true);
    registry.sendToUsername("wouter", { hello: 1 });
    expect(captured.mesh.sendJsonTo).toHaveBeenCalledWith("prin-wouter", { hello: 1 });
  });

  it("routes collab-reuse envelopes to the registry and keeps presence chat local", () => {
    const registry = new PrincipalLinkRegistry();
    const session = new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
    ]);
    const reuseEvents: string[] = [];
    registry.subscribe((username, peerId, envelope) => {
      reuseEvents.push(`${username}:${peerId}:${envelope.op}`);
    });
    const presenceEvents: PresenceMeshEvent[] = [];
    session.onEvent((event) => presenceEvents.push(event));

    captured.bindingOptions?.onMessage(
      "prin-wouter",
      JSON.stringify({
        v: 1,
        kind: "collab-reuse",
        room: "/doc.md",
        op: "open",
        collabPeerId: "bbbbbbbbbbbbbbbb",
      }),
      null,
    );
    captured.bindingOptions?.onMessage(
      "prin-wouter",
      JSON.stringify({ v: 1, kind: "typing" }),
      null,
    );

    expect(reuseEvents).toEqual(["wouter:prin-wouter:open"]);
    expect(presenceEvents).toEqual([
      { type: "envelope", peerId: "prin-wouter", envelope: { v: 1, kind: "typing" } },
    ]);
  });

  it("routes rtc-signal frames with the roster user of the link, never one from the frame", () => {
    const registry = new PrincipalLinkRegistry();
    const session = new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
      { id: "prin-guest", name: "Guest" },
    ]);
    const signals: string[] = [];
    registry.subscribeSignal("meet", "chat-1", (username, peerId, envelope) => {
      signals.push(`${username}:${peerId}:${envelope.type}`);
    });
    const presenceEvents: PresenceMeshEvent[] = [];
    session.onEvent((event) => presenceEvents.push(event));
    const frame = (extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        v: 1,
        kind: "rtc-signal",
        channel: "meet",
        room: "chat-1",
        from: "meet-a",
        to: "meet-b",
        type: "offer",
        payload: { type: "offer", sdp: "v=0" },
        user: "someone-else",
        ...extra,
      });

    captured.bindingOptions?.onMessage("prin-wouter", frame(), null);
    // A link whose roster row has no user carries no signals.
    captured.bindingOptions?.onMessage("prin-guest", frame(), null);
    // Over the size limit: dropped before parsing.
    captured.bindingOptions?.onMessage(
      "prin-wouter",
      frame({ payload: { type: "offer", sdp: "x".repeat(33 * 1024) } }),
      null,
    );

    expect(signals).toEqual(["wouter:prin-wouter:offer"]);
    expect(presenceEvents).toEqual([]);
  });

  it("drops registry links on leave", async () => {
    const registry = new PrincipalLinkRegistry();
    const session = new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
    ]);
    captured.mesh.getDataChannel.mockReturnValue({ readyState: "open" });
    captured.bindingOptions?.onOpen("prin-wouter");
    expect(registry.hasOpenLink("wouter")).toBe(true);

    await session.leave();
    expect(registry.hasOpenLink("wouter")).toBe(false);
  });

  it("marks usernames as connecting before the principal DC opens", () => {
    const registry = new PrincipalLinkRegistry();
    new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    captured.mesh.getMyId.mockReturnValue("me");
    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "me", name: "Self", user: "admin" },
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
    ]);
    captured.mesh.getDataChannel.mockImplementation((id: string) =>
      id === "me" ? { readyState: "open" } : { readyState: "connecting" },
    );

    captured.bindingOptions?.onOpen("me");

    expect(registry.isConnectingTo("wouter")).toBe(true);
    expect(registry.hasOpenLink("wouter")).toBe(false);
  });

  it("polls every 4s when the presence room is empty and 20s once peers are linked", () => {
    new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
    });
    captured.mesh.getRoomPeers.mockReturnValue([]);
    captured.bindingOptions?.onClose();
    expect(captured.pollIntervals?.steadyMs).toBe(4_000);

    captured.mesh.getRoomPeers.mockReturnValue([
      { id: "prin-wouter", name: "Wouter", user: "wouter" },
    ]);
    captured.mesh.getDataChannel.mockReturnValue({ readyState: "open" });
    captured.bindingOptions?.onOpen("prin-wouter");
    expect(captured.pollIntervals?.steadyMs).toBe(20_000);
  });
});

describe("PresenceRtcSession unlinked peers (#2156)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    captured.mesh.getRoomPeers.mockReturnValue([]);
    captured.mesh.getDataChannel.mockReturnValue(null);
  });

  it("stops polling fast for a peer that has not linked after 20s", () => {
    new PresenceRtcSession({ room: "workspace", rtcSettings: DEFAULT_RTC_SETTINGS });
    const ghost = { id: "prin-ghost", name: "Ghost", user: "ghost" };
    captured.mesh.getRoomPeers.mockReturnValue([ghost]);
    captured.onPollData?.({ peers: [ghost] });
    expect(captured.pollIntervals?.steadyMs).toBe(1_200);
    vi.setSystemTime(19_999);
    expect(captured.pollIntervals?.steadyMs).toBe(1_200);
    vi.setSystemTime(20_000);
    expect(captured.pollIntervals?.steadyMs).toBe(4_000);
    vi.useRealTimers();
  });

  it("stops polling fast for a vanished peer after its second failed dial (#2985)", () => {
    new PresenceRtcSession({ room: "workspace", rtcSettings: DEFAULT_RTC_SETTINGS });
    const gone = { id: "prin-gone", name: "Gone", user: "gone" };
    captured.mesh.getRoomPeers.mockReturnValue([gone]);
    captured.onPollData?.({ peers: [gone] });
    vi.setSystemTime(3_000);
    captured.onDialFailed?.("prin-gone", 1);
    expect(captured.pollIntervals?.steadyMs).toBe(1_200);
    captured.onDialFailed?.("prin-gone", 2);
    // Well inside the 20 s dial window, the room drops to the normal cadence.
    expect(captured.pollIntervals?.steadyMs).toBe(4_000);
    // It connects again: the next drop gets the fast poll back.
    captured.onDialOk?.("prin-gone");
    expect(captured.pollIntervals?.steadyMs).toBe(1_200);
    vi.useRealTimers();
  });

  it("polls at once when a link drops and keeps the fast poll from the drop on", () => {
    new PresenceRtcSession({ room: "workspace", rtcSettings: DEFAULT_RTC_SETTINGS });
    const bea = { id: "prin-bea", name: "Bea", user: "bea" };
    captured.mesh.getRoomPeers.mockReturnValue([bea]);
    captured.onPollData?.({ peers: [bea] });
    captured.mesh.getDataChannel.mockReturnValue({ readyState: "open" });
    captured.bindingOptions?.onOpen("prin-bea");
    expect(captured.pollIntervals?.steadyMs).toBe(20_000);

    // The link drops long after the last poll: the wait starts at the drop.
    vi.setSystemTime(100_000);
    captured.mesh.getDataChannel.mockReturnValue(null);
    captured.bindingOptions?.onClose();
    expect(captured.mesh.kickPoll).toHaveBeenCalledTimes(1);
    vi.setSystemTime(119_999);
    expect(captured.pollIntervals?.steadyMs).toBe(1_200);
    vi.setSystemTime(120_000);
    expect(captured.pollIntervals?.steadyMs).toBe(4_000);
    // A close that drops no link does not poll again.
    captured.bindingOptions?.onClose();
    expect(captured.mesh.kickPoll).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("PresenceRtcSession principal wake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets a collab room wake the principal poll while joined", async () => {
    const registry = new PrincipalLinkRegistry();
    const session = new PresenceRtcSession({
      room: "workspace",
      rtcSettings: DEFAULT_RTC_SETTINGS,
      linkRegistry: registry,
    });
    expect(registry.requestPrincipalPoll("wouter", 0)).toBe(false);

    await session.join("Admin");
    expect(registry.requestPrincipalPoll("wouter", 0)).toBe(true);
    expect(captured.mesh.kickPoll).toHaveBeenCalledTimes(1);

    await session.leave();
    expect(registry.requestPrincipalPoll("ann", 0)).toBe(false);
    expect(captured.mesh.kickPoll).toHaveBeenCalledTimes(1);
  });
});

/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapChatAdapter } from "@/lib/jmap-client";
import {
  StateChangeSubscription,
  type PushedState,
  type StateChangeListener,
} from "@/lib/jmap-client/push/state-change-subscription";
import { CHAT_CHANGES_POLL_MS, useMeetChatLiveInbound } from "./use-meet-chat-live-inbound";

/**
 * The real adapter, `useJmapStateChange` and the real per-subscription queue that
 * collapses pushes; the round itself (`syncMeetChatLiveRound`, tested with the mock
 * JMAP server in `meet-chat-jmap-pull.test.ts`) and the client are faked here.
 */
const mocks = vi.hoisted(() => ({
  states: new Map<string, string>(),
  cursor: null as null | Record<string, string>,
  round: vi.fn(),
  request: vi.fn(),
  connectFails: false,
  directoryRefresh: vi.fn(async () => undefined),
  hub: null as null | {
    connected: boolean;
    subscriptions: StateChangeSubscription[];
    status: Set<() => void>;
  },
}));

vi.mock("@/meet-core/src/use-meet-chat-directory-refresh", () => ({
  useMeetChatDirectoryRefresh: () => mocks.directoryRefresh,
}));

vi.mock("@/lib/api/wgw/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/http")>();
  return { ...actual, wgwLiveApiEnabled: () => true };
});

vi.mock("@/lib/api/wgw/meet-chat-jmap", () => ({
  meetChatJmap: async () => {
    if (mocks.connectFails) throw new Error("no chat capability");
    return {
      accountId: "bob",
      client: {
        isConnected: true,
        connect: vi.fn(),
        session: { capabilities: {} },
        primaryAccountId: () => "bob",
        getState: (_account: string, type: string) => mocks.states.get(type),
        setState: (_account: string, type: string, state: string) => mocks.states.set(type, state),
        request: mocks.request,
      },
    };
  },
}));

vi.mock("@/lib/offline/meet-chat/meet-chat-jmap-pull", () => ({
  readMeetChatCursor: async () => mocks.cursor,
}));

vi.mock("@/lib/offline/meet-chat/meet-chat-inbound-sync", () => ({
  syncMeetChatLiveRound: mocks.round,
}));

vi.mock("@/lib/api/wgw/jmap-push", () => ({
  defaultJmapPushHub: () => {
    const hub = mocks.hub!;
    return {
      get connected() {
        return hub.connected;
      },
      subscribe(types: readonly string[], listener: StateChangeListener) {
        const subscription = new StateChangeSubscription(types, listener, () => undefined);
        hub.subscriptions.push(subscription);
        return () => {
          subscription.dispose();
          hub.subscriptions = hub.subscriptions.filter((s) => s !== subscription);
        };
      },
      subscribeStatus(listener: () => void) {
        hub.status.add(listener);
        return () => hub.status.delete(listener);
      },
    };
  },
}));

/** The round stores the server's states, as `pullMeetChatChanges` does. */
function serverMovedTo(state: string, destroyedChannels: string[] = []) {
  mocks.round.mockImplementation(async () => {
    mocks.states.set("ChatChannel", state);
    mocks.states.set("ChatMessage", state);
    return { changed: true, usedFullResync: false, destroyedChannels };
  });
}

function push(states: Record<string, string>) {
  const pushed: Record<string, PushedState> = {};
  for (const [type, state] of Object.entries(states)) pushed[type] = { state, hash: null };
  for (const subscription of mocks.hub!.subscriptions) subscription.offer("bob", pushed);
}

/** Lets queued pushes run their round and its cache writes settle. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

function renderLiveInbound(patchFromCache = vi.fn(async () => undefined)) {
  const view = renderHook(() =>
    useMeetChatLiveInbound({ username: "bob", enabled: true, patchFromCache }),
  );
  return { ...view, patchFromCache };
}

const subscribedTypes = () => mocks.hub!.subscriptions.map((s) => [...s.types].sort());

describe("useMeetChatLiveInbound", () => {
  beforeEach(() => {
    mocks.states = new Map();
    mocks.cursor = { ChatChannel: "s1", ChatMessage: "s1" };
    mocks.connectFails = false;
    mocks.hub = { connected: false, subscriptions: [], status: new Set() };
    mocks.round.mockReset();
    mocks.request.mockReset();
    mocks.directoryRefresh.mockClear();
    serverMovedTo("s2");
  });

  it("subscribes to ChatChannel and ChatMessage once the adapter is ready", async () => {
    renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toEqual([["ChatChannel", "ChatMessage"]]));
  });

  it("starts from the stored cursor, without a request of its own", async () => {
    renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toHaveLength(1));
    expect(mocks.states.get("ChatMessage")).toBe("s1");
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.round).not.toHaveBeenCalled();
  });

  it("runs one coalesced round for differing pushed states and repaints", async () => {
    const { patchFromCache } = renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toHaveLength(1));

    // Both types in one push, and a second push in the same tick.
    push({ ChatChannel: "s2", ChatMessage: "s2" });
    push({ ChatMessage: "s2" });
    await settle();

    expect(mocks.round).toHaveBeenCalledTimes(1);
    expect(mocks.round).toHaveBeenCalledWith("bob", { reset: false });
    expect(patchFromCache).toHaveBeenCalled();
  });

  it("does not run a round when the pushed states equal the cursor", async () => {
    renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toHaveLength(1));

    push({ ChatChannel: "s1", ChatMessage: "s1" });
    await settle();

    expect(mocks.round).not.toHaveBeenCalled();
  });

  it("collapses pushes that arrive during a round into one next round", async () => {
    let release: () => void = () => undefined;
    mocks.round.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            mocks.states.set("ChatChannel", "s2");
            mocks.states.set("ChatMessage", "s2");
            resolve({ changed: true, usedFullResync: false, destroyedChannels: [] });
          };
        }),
    );
    renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toHaveLength(1));

    push({ ChatChannel: "s2", ChatMessage: "s2" });
    await settle();
    // While the first round runs, two newer states arrive.
    serverMovedTo("s4");
    push({ ChatMessage: "s3" });
    await settle();
    push({ ChatMessage: "s4" });
    release();
    await settle();

    expect(mocks.round).toHaveBeenCalledTimes(2);
  });

  it("refreshes who may be messaged when a channel was removed", async () => {
    serverMovedTo("s2", ["dm-closed"]);
    renderLiveInbound();
    await waitFor(() => expect(subscribedTypes()).toHaveLength(1));

    push({ ChatChannel: "s2" });
    await settle();

    expect(mocks.directoryRefresh).toHaveBeenCalled();
  });

  it("polls every 4 s only while push is not healthy", async () => {
    const startPolling = vi.spyOn(JmapChatAdapter.prototype, "startPolling");
    const stopPolling = vi.spyOn(JmapChatAdapter.prototype, "stopPolling");
    renderLiveInbound();
    await waitFor(() => expect(startPolling).toHaveBeenCalledWith(CHAT_CHANGES_POLL_MS));
    expect(CHAT_CHANGES_POLL_MS).toBe(4_000);
    const started = startPolling.mock.calls.length;

    mocks.hub!.connected = true;
    act(() => mocks.hub!.status.forEach((listener) => listener()));
    expect(stopPolling).toHaveBeenCalled();
    expect(startPolling).toHaveBeenCalledTimes(started);

    // Push drops (rate limit, offline): back to the chat cadence.
    mocks.hub!.connected = false;
    act(() => mocks.hub!.status.forEach((listener) => listener()));
    expect(startPolling).toHaveBeenCalledTimes(started + 1);
    expect(startPolling).toHaveBeenLastCalledWith(CHAT_CHANGES_POLL_MS);
    startPolling.mockRestore();
    stopPolling.mockRestore();
  });

  it("does not subscribe without the chat capability", async () => {
    mocks.connectFails = true;
    renderLiveInbound();
    await settle();
    expect(subscribedTypes()).toEqual([]);
  });

  it("does not run while disabled", async () => {
    renderHook(() =>
      useMeetChatLiveInbound({ username: "bob", enabled: false, patchFromCache: vi.fn() }),
    );
    await settle();
    expect(mocks.round).not.toHaveBeenCalled();
    expect(subscribedTypes()).toEqual([]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { JmapClient } from "../core/JmapClient.js";
import { MockJmapServer } from "../mock/MockJmapServer.js";
import { JmapChatAdapter } from "./JmapChatAdapter";

async function setup(options: Partial<ConstructorParameters<typeof JmapChatAdapter>[0]> = {}) {
  const server = new MockJmapServer();
  server.seedRecord("ChatChannel", { id: "c1", name: "General" });
  const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
  const adapter = new JmapChatAdapter({ client, ...options });
  await adapter.initialize();
  server.requestCount = 0;
  server.methodCalls.length = 0;
  return { server, client, adapter };
}

describe("JmapChatAdapter", () => {
  it("records both cursors in one request on start", async () => {
    const server = new MockJmapServer();
    const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
    const adapter = new JmapChatAdapter({ client });
    await adapter.initialize();
    expect(server.requestCount).toBe(1);
    expect(client.getState(adapter.accountId, "ChatChannel")).toBe(server.state);
    expect(client.getState(adapter.accountId, "ChatMessage")).toBe(server.state);
  });

  it("skips the round when the pushed states equal its own", async () => {
    const { server, client, adapter } = await setup();
    const states = {
      ChatChannel: client.getState(adapter.accountId, "ChatChannel")!,
      ChatMessage: client.getState(adapter.accountId, "ChatMessage")!,
    };
    await expect(adapter.syncIfStale(states)).resolves.toBe(true);
    expect(server.requestCount).toBe(0);
  });

  it("syncs a pushed change in one request and forwards the new message", async () => {
    const onRemoteMessage = vi.fn();
    const { server, adapter } = await setup({ onRemoteMessage });
    const message = { id: "msg-1", channelId: "c1", body: "hi" };
    server.remoteUpsertRecord("ChatMessage", message);

    await expect(
      adapter.syncIfStale({ ChatMessage: server.state }, adapter.accountId),
    ).resolves.toBe(true);

    expect(onRemoteMessage).toHaveBeenCalledWith(message);
    expect(server.requestCount).toBe(1);
    expect(server.methodCalls.map(([name]) => name)).toEqual([
      "ChatChannel/changes",
      "ChatChannel/get",
      "ChatChannel/get",
      "ChatMessage/changes",
      "ChatMessage/get",
      "ChatMessage/get",
    ]);
  });

  it("re-lists when the server cannot calculate changes", async () => {
    const onRefetchAll = vi.fn();
    const onSyncError = vi.fn();
    const { server, client, adapter } = await setup({ onRefetchAll, onSyncError });
    server.seedRecord("ChatMessage", { id: "msg-1", channelId: "c1" });
    client.setState(adapter.accountId, "ChatMessage", "stale");

    await adapter.sync();

    expect(onSyncError).not.toHaveBeenCalled();
    expect(onRefetchAll).toHaveBeenCalledTimes(1);
    expect(onRefetchAll.mock.calls[0]?.[0].messages.map((m: { id: string }) => m.id)).toEqual([
      "msg-1",
    ]);
  });

  it("falls back to chunked gets when the server refuses a referenced get as too large", async () => {
    const onRemoteMessage = vi.fn();
    const { server, client, adapter } = await setup({ onRemoteMessage });
    for (let i = 0; i < 3; i++) {
      server.remoteUpsertRecord("ChatMessage", { id: `msg-${i}`, channelId: "c1" });
    }
    // Like a `/changes` that ignores `maxChanges`: the referenced get exceeds the cap.
    const core = client.session.capabilities["urn:ietf:params:jmap:core"] as {
      maxObjectsInGet: number;
    };
    let first = true;
    server.beforeRequest = (calls) => {
      if (!first) return;
      first = false;
      for (const call of calls) {
        if (call[0] === "ChatMessage/get" && "#ids" in call[1]) {
          // Turn the referenced get into an over-cap explicit get.
          delete call[1]["#ids"];
          call[1].ids = Array.from({ length: core.maxObjectsInGet + 1 }, (_, i) => `x${i}`);
        }
      }
    };

    await adapter.sync();

    expect(onRemoteMessage.mock.calls.map(([m]) => m.id)).toEqual(["msg-0", "msg-1", "msg-2"]);
  });
});

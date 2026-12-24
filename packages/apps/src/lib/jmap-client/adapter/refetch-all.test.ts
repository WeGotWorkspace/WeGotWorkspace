import { describe, expect, it, vi } from "vitest";
import { JmapClient, type JmapFetch } from "../core/JmapClient.js";
import { MockJmapServer, type MockRecordType } from "../mock/MockJmapServer.js";
import { JmapChatAdapter } from "./JmapChatAdapter.js";
import { JmapContactsAdapter } from "./JmapContactsAdapter.js";
import type { JmapInboundAdapter } from "./JmapInboundAdapter.js";
import { JmapNotesAdapter } from "./JmapNotesAdapter.js";

/**
 * #1792: after `cannotCalculateChanges` the adapters re-list every record.
 * The server refuses a get-all above `maxObjectsInGet` (500), so the re-list
 * must go through `/query` and explicit-id `/get` chunks.
 */
const COUNT = 1200;
const MAX_OBJECTS_IN_GET = 500;

type Case = {
  type: MockRecordType;
  container: { type: MockRecordType; id: string };
  record: (index: number) => { id: string; [key: string]: unknown };
  adapter: (
    client: JmapClient,
    hooks: {
      onRefetchAll: (ids: string[]) => void;
      onRemote: (id: string) => void;
      onSyncError: (error: unknown) => void;
    },
  ) => JmapInboundAdapter;
};

const cases: Case[] = [
  {
    type: "Note",
    container: { type: "Notebook", id: "notes-general" },
    record: (index) => ({ id: `note-${index}`, notebookId: "notes-general", title: `${index}` }),
    adapter: (client, hooks) =>
      new JmapNotesAdapter({
        client,
        onSyncError: hooks.onSyncError,
        onRemoteNote: (note) => hooks.onRemote(note.id),
        onRefetchAll: ({ notes }) => hooks.onRefetchAll(notes.map((note) => note.id)),
      }),
  },
  {
    type: "ChatMessage",
    container: { type: "ChatChannel", id: "chat-general" },
    record: (index) => ({ id: `msg-${index}`, channelId: "chat-general", body: `${index}` }),
    adapter: (client, hooks) =>
      new JmapChatAdapter({
        client,
        onSyncError: hooks.onSyncError,
        onRemoteMessage: (message) => hooks.onRemote(message.id),
        onRefetchAll: ({ messages }) => hooks.onRefetchAll(messages.map((message) => message.id)),
      }),
  },
  {
    type: "ContactCard",
    container: { type: "AddressBook", id: "default" },
    record: (index) => ({ id: `card-${index}`, addressBookIds: { default: true } }),
    adapter: (client, hooks) =>
      new JmapContactsAdapter({
        client,
        onSyncError: hooks.onSyncError,
        onRemoteContactCard: (card) => hooks.onRemote(card.id),
        onRefetchAll: ({ cards }) => hooks.onRefetchAll(cards.map((card) => card.id)),
      }),
  },
];

function setup(testCase: Case, fetchOverride?: (fetch: JmapFetch) => JmapFetch) {
  const server = new MockJmapServer();
  server.seedRecord(testCase.container.type, { id: testCase.container.id, name: "Default" });
  for (let index = 0; index < COUNT; index++) {
    server.seedRecord(testCase.type, testCase.record(index));
  }
  const client = new JmapClient({
    sessionUrl: server.sessionUrl,
    fetch: fetchOverride ? fetchOverride(server.fetch) : server.fetch,
  });
  const hooks = { onRefetchAll: vi.fn(), onRemote: vi.fn(), onSyncError: vi.fn() };
  const adapter = testCase.adapter(client, hooks);
  return { server, client, hooks, adapter };
}

/** Explicit-id and get-all calls; a get whose ids reference a `/changes` result (#2986) is neither. */
function getCalls(server: MockJmapServer, type: string) {
  return server.methodCalls
    .filter(([name, args]) => name === `${type}/get` && !("#ids" in args))
    .map(([, args]) => args.ids as string[] | null | undefined);
}

describe.each(cases)("$type refetch after cannotCalculateChanges", (testCase) => {
  it(`delivers all ${COUNT} records without a get-all, in chunks of at most maxObjectsInGet`, async () => {
    const { server, client, hooks, adapter } = setup(testCase);
    await client.connect();
    // The mock cannot compute changes from a state it never issued.
    client.setState(adapter.accountId, testCase.type, "stale");

    await adapter.sync();

    expect(hooks.onSyncError).not.toHaveBeenCalled();
    const delivered = hooks.onRefetchAll.mock.calls[0]?.[0] as string[];
    expect(new Set(delivered)).toEqual(
      new Set(Array.from({ length: COUNT }, (_, index) => testCase.record(index).id)),
    );
    const gets = getCalls(server, testCase.type);
    expect(gets.every((ids) => Array.isArray(ids))).toBe(true);
    expect(Math.max(...gets.map((ids) => ids!.length))).toBeLessThanOrEqual(MAX_OBJECTS_IN_GET);
  });

  it("records the state from before the re-list, so a change made during it still arrives", async () => {
    const { server, client, hooks, adapter } = setup(testCase);
    await client.connect();
    client.setState(adapter.accountId, testCase.type, "stale");
    const startState = server.state;
    const late = { ...testCase.record(COUNT), id: `${testCase.type}-late` };
    server.beforeRequest = (calls) => {
      // First explicit-id get: the listing is done, the bodies are not.
      const bodies = calls.filter(
        ([name, args]) =>
          name === `${testCase.type}/get` && Array.isArray(args.ids) && args.ids.length > 0,
      );
      if (!bodies.length) return;
      server.beforeRequest = null;
      server.remoteUpsertRecord(testCase.type, late);
    };

    await adapter.sync();

    expect(client.getState(adapter.accountId, testCase.type)).toBe(startState);
    expect(hooks.onRefetchAll.mock.calls[0]?.[0]).not.toContain(late.id);

    await adapter.sync();

    expect(hooks.onRemote).toHaveBeenCalledWith(late.id);
    expect(hooks.onSyncError).not.toHaveBeenCalled();
  });

  it("lists every record again after the cache was wiped under a current cursor", async () => {
    const { client, hooks, adapter } = setup(testCase);
    await client.connect();
    await adapter.sync();
    hooks.onRefetchAll.mockClear();
    let mark: string | null = "wipe-1";
    adapter.setWipeResyncGate({
      pending: async () => mark,
      clear: async () => {
        mark = null;
      },
    });

    await expect(adapter.resyncAfterCacheWipe()).resolves.toBe(true);

    expect(hooks.onSyncError).not.toHaveBeenCalled();
    expect(hooks.onRefetchAll.mock.calls[0]?.[0]).toHaveLength(COUNT);
  });

  it("lists everything on the next sync() while the wipe mark is set, and keeps the mark if the list fails", async () => {
    let mark: string | null = "wipe-1";
    const gate = {
      pending: async () => mark,
      clear: async (token: string) => {
        if (mark === token) mark = null;
      },
    };
    const failQueryOnce = (fetch: JmapFetch): JmapFetch => {
      let failing = true;
      return async (input, init) => {
        if (failing && String(init?.body ?? "").includes(`"${testCase.type}/query"`)) {
          failing = false;
          return new Response("{}", { status: 503 });
        }
        return fetch(input, init);
      };
    };
    const { client, hooks, adapter } = setup(testCase, failQueryOnce);
    await client.connect();
    adapter.setWipeResyncGate(gate);
    // Primes the cursor; the mark is still set, so this first round fails its list.
    await adapter.sync();
    expect(hooks.onSyncError).toHaveBeenCalledTimes(1);
    expect(mark).toBe("wipe-1");

    await adapter.sync();

    expect(hooks.onRefetchAll.mock.calls[0]?.[0]).toHaveLength(COUNT);
    expect(mark).toBeNull();
  });

  it("keeps a mark a second wipe wrote during the re-list", async () => {
    let mark: string | null = "wipe-1";
    const gate = {
      pending: async () => mark,
      clear: async (token: string) => {
        if (mark === token) mark = null;
      },
    };
    const { client, hooks, adapter } = setup(testCase);
    hooks.onRefetchAll.mockImplementation(() => {
      mark = "wipe-2";
    });
    await client.connect();
    adapter.setWipeResyncGate(gate);

    await adapter.sync();

    expect(mark).toBe("wipe-2");
  });

  it("reports a failed re-list to onSyncError", async () => {
    const failQuery =
      (fetch: JmapFetch): JmapFetch =>
      async (input, init) =>
        String(init?.body ?? "").includes(`"${testCase.type}/query"`)
          ? new Response("{}", { status: 503 })
          : fetch(input, init);
    const { client, hooks, adapter } = setup(testCase, failQuery);
    await client.connect();
    client.setState(adapter.accountId, testCase.type, "stale");

    await expect(adapter.sync()).resolves.toBeUndefined();

    expect(hooks.onSyncError).toHaveBeenCalledTimes(1);
    expect(hooks.onRefetchAll).not.toHaveBeenCalled();
  });
});

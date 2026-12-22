import { describe, expect, it } from "vitest";
import { JmapChatClient } from "../chat/JmapChatClient.js";
import { JmapClient } from "../core/JmapClient.js";
import { MockJmapServer } from "../mock/MockJmapServer.js";
import { JmapChatAdapter } from "./JmapChatAdapter.js";

/**
 * Golden test for the one-request sync round (#2986): the same server history,
 * synced once by the multi-request round main used before (four requests:
 * channel changes, channel get, message changes, message get) and once by
 * {@link JmapChatAdapter}, must forward the same records and deletions in the
 * same order and leave the same cursors.
 */

type Forwarded = { events: string[]; states: Record<string, string | undefined> };

type Scenario = {
  name: string;
  /** History after the reader's cursor was taken. */
  change: (server: MockJmapServer) => void;
  /** Seeded before the cursor (no change-log entry). */
  seed?: (server: MockJmapServer) => void;
};

function channel(id: string, name = id) {
  return { id, name, kind: "channel" };
}

function message(id: string, channelId: string, body = id) {
  return { id, channelId, body };
}

const SCENARIOS: Scenario[] = [
  { name: "nothing changed", change: () => undefined },
  {
    name: "one new message",
    seed: (s) => s.seedRecord("ChatChannel", channel("c1")),
    change: (s) => s.remoteUpsertRecord("ChatMessage", message("m1", "c1")),
  },
  {
    name: "a new channel with its first messages",
    change: (s) => {
      s.remoteUpsertRecord("ChatChannel", channel("c2"));
      s.remoteUpsertRecord("ChatMessage", message("m1", "c2"));
      s.remoteUpsertRecord("ChatMessage", message("m2", "c2"));
    },
  },
  {
    name: "edits, deletes and a create-then-delete",
    seed: (s) => {
      s.seedRecord("ChatChannel", channel("c1"));
      s.seedRecord("ChatChannel", channel("c3"));
      s.seedRecord("ChatMessage", message("m1", "c1"));
      s.seedRecord("ChatMessage", message("m2", "c1"));
    },
    change: (s) => {
      s.remoteUpsertRecord("ChatMessage", message("m1", "c1", "edited"));
      s.remoteDestroyRecord("ChatMessage", "m2");
      s.remoteUpsertRecord("ChatMessage", message("m9", "c1"));
      s.remoteDestroyRecord("ChatMessage", "m9");
      s.remoteUpsertRecord("ChatChannel", channel("c1", "renamed"));
      s.remoteDestroyRecord("ChatChannel", "c3");
    },
  },
  {
    name: "more changes than one get may hold (paged)",
    seed: (s) => s.seedRecord("ChatChannel", channel("c1")),
    change: (s) => {
      for (let i = 0; i < 1_234; i++) {
        s.remoteUpsertRecord("ChatMessage", message(`m${String(i).padStart(4, "0")}`, "c1"));
      }
      s.remoteUpsertRecord("ChatMessage", message("m0003", "c1", "edited late"));
    },
  },
];

async function readerAt(server: MockJmapServer): Promise<JmapClient> {
  const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
  await client.connect();
  const chat = new JmapChatClient(client);
  await chat.getChannels(server.accountId, []);
  await chat.getMessages(server.accountId, []);
  return client;
}

function serverFor(scenario: Scenario): MockJmapServer {
  const server = new MockJmapServer();
  scenario.seed?.(server);
  return server;
}

function statesOf(client: JmapClient, accountId: string): Forwarded["states"] {
  return {
    ChatChannel: client.getState(accountId, "ChatChannel"),
    ChatMessage: client.getState(accountId, "ChatMessage"),
  };
}

/** The round as main sent it before #2986, request by request. */
async function multiRequestRound(client: JmapClient, accountId: string): Promise<string[]> {
  const chat = new JmapChatClient(client);
  const events: string[] = [];
  const drain = async (
    type: string,
    fetch: (since: string) => ReturnType<typeof chat.channelChanges>,
  ) => {
    let since = client.getState(accountId, type);
    if (!since) return null;
    const acc = {
      created: new Set<string>(),
      updated: new Set<string>(),
      destroyed: new Set<string>(),
    };
    for (let page = 0; page < 20; page++) {
      const changes = await fetch(since);
      for (const id of changes.created) acc.created.add(id);
      for (const id of changes.updated) acc.updated.add(id);
      for (const id of changes.destroyed) acc.destroyed.add(id);
      since = changes.newState;
      if (!changes.hasMoreChanges) break;
    }
    return acc;
  };
  const channels = await drain("ChatChannel", (since) => chat.channelChanges(accountId, since));
  if (channels) {
    const ids = [...channels.created, ...channels.updated].filter(
      (id) => !channels.destroyed.has(id),
    );
    if (ids.length) {
      for (const c of (await chat.getChannels(accountId, ids)).list)
        events.push(`channel ${JSON.stringify(c)}`);
    }
    for (const id of channels.destroyed) events.push(`channel-destroyed ${id}`);
  }
  const messages = await drain("ChatMessage", (since) => chat.messageChanges(accountId, since));
  if (messages) {
    const ids = [
      ...new Set(
        [...messages.created, ...messages.updated].filter((id) => !messages.destroyed.has(id)),
      ),
    ];
    if (ids.length) {
      for (const m of (await chat.getMessages(accountId, ids)).list)
        events.push(`message ${JSON.stringify(m)}`);
    }
    for (const id of messages.destroyed) events.push(`message-destroyed ${id}`);
  }
  return events;
}

async function oneRequestRound(client: JmapClient, accountId: string): Promise<string[]> {
  const events: string[] = [];
  const adapter = new JmapChatAdapter({
    client,
    accountId,
    onSyncError: (error) => {
      throw error;
    },
    onRemoteChannel: (c) => events.push(`channel ${JSON.stringify(c)}`),
    onRemoteChannelDestroyed: (id) => events.push(`channel-destroyed ${id}`),
    onRemoteMessage: (m) => events.push(`message ${JSON.stringify(m)}`),
    onRemoteMessageDestroyed: (id) => events.push(`message-destroyed ${id}`),
  });
  await adapter.sync();
  return events;
}

describe("chat sync round: one request, same result as the multi-request round (#2986)", () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const before = serverFor(scenario);
      const after = serverFor(scenario);
      const beforeClient = await readerAt(before);
      const afterClient = await readerAt(after);
      scenario.change(before);
      scenario.change(after);
      before.requestCount = 0;
      after.requestCount = 0;

      const golden: Forwarded = {
        events: await multiRequestRound(beforeClient, before.accountId),
        states: statesOf(beforeClient, before.accountId),
      };
      const actual: Forwarded = {
        events: await oneRequestRound(afterClient, after.accountId),
        states: statesOf(afterClient, after.accountId),
      };

      expect(actual).toEqual(golden);
      // Without paging, a round is one request whatever changed.
      if (scenario.name.includes("paged")) {
        expect(after.requestCount).toBeLessThan(before.requestCount);
      } else {
        expect(after.requestCount).toBe(1);
      }
    });
  }

  it("is four requests before and one after for one new message", async () => {
    const scenario = SCENARIOS[1]!;
    const before = serverFor(scenario);
    const after = serverFor(scenario);
    const beforeClient = await readerAt(before);
    const afterClient = await readerAt(after);
    scenario.change(before);
    scenario.change(after);
    before.requestCount = 0;
    after.requestCount = 0;
    await multiRequestRound(beforeClient, before.accountId);
    await oneRequestRound(afterClient, after.accountId);
    // The old round skips the channel get when no channel changed: 3 here, 4 with a channel change.
    expect(before.requestCount).toBeGreaterThanOrEqual(3);
    expect(after.requestCount).toBe(1);
  });
});

/**
 * @vitest-environment jsdom
 *
 * The Mail source on a device (#401 chunk H): a change the server refuses leaves no trace in the
 * mirror, and a send the server refuses for good is reported to the composer that waits for it.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createMailJmapSource,
  MAIL_ACCOUNT_CAPABILITY,
  MAIL_IETF_CAPABILITY,
} from "@/lib/api/wgw/mail-jmap-source";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { daysAgo, FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import { readMailEmails } from "@/lib/offline/mail/mail-offline-store";

const username = "source-user";

async function resetAll(): Promise<void> {
  localStorage.clear();
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

function clientFor(server: FakeMailServer): JmapClient {
  return {
    session: {
      username,
      uploadUrl: "/upload/{accountId}",
      downloadUrl: "/download/{accountId}/{blobId}/{name}",
      accounts: {
        [server.accountId]: {
          name: server.account.email,
          isPersonal: true,
          accountCapabilities: {
            [MAIL_IETF_CAPABILITY]: {},
            [MAIL_ACCOUNT_CAPABILITY]: {
              kind: "personal",
              email: server.account.email,
              displayName: server.account.displayName,
            },
          },
        },
      },
    },
    connect: async () => undefined,
    request: async (calls: Parameters<typeof server.call>[0]) => {
      const out = await server.call(calls);
      return { methodResponses: [...out].map(([id, [name, args]]) => [name, args, id]) };
    },
  } as unknown as JmapClient;
}

describe("mail source", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("shows a queued flag, and a refused flag leaves the mirror as the server has it", async () => {
    const server = new FakeMailServer();
    const message = server.add(daysAgo(1));
    const source = createMailJmapSource(clientFor(server));
    const data = await source.load();
    const thread = data.threads[0];
    expect(thread.starred).toBe(false);

    server.failUpdates = "forbidden";
    await source.operations.updateThreads?.([thread.id], { starred: true });
    // Let the flush and the sync that follows it finish.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const stored = await readMailEmails(username, server.accountId);
    expect(stored.find((email) => email.id === message.id)?.keywords).toEqual({});
    expect((await source.load()).threads[0].starred).toBe(false);
  });

  it("tells the composer a send the server refuses for good, and keeps no notice of it", async () => {
    const server = new FakeMailServer();
    server.add(daysAgo(1));
    const source = createMailJmapSource(clientFor(server));
    await source.load();
    server.failCreates = "tooLarge";
    const send = source.operations.sendMessage?.({
      accountId: server.accountId,
      to: [{ email: "carol@example.test" }],
      cc: [],
      bcc: [],
      subject: "Refused",
      html: "<p>x</p>",
      text: "x",
      attachments: [],
    });
    await expect(send).rejects.toMatchObject({ type: "notSent" });
    const heard: unknown[] = [];
    source.subscribeNotices?.((notices) => heard.push(...notices));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heard).toEqual([]);
  });
});

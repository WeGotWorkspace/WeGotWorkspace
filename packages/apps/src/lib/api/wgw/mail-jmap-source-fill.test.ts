/**
 * @vitest-environment jsdom
 *
 * A first fill in the background shows the list again at most every few seconds and once when a
 * mailbox is complete, not after every page: each showing reads the whole mirror and rebuilds
 * every thread.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMailJmapSource } from "@/lib/api/wgw/mail-jmap-source";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { setDeviceProfile } from "@/lib/offline/core/storage-policy";
import { FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import { MAIL_FILL_PAGE } from "@/lib/offline/mail/mail-sync";

// The browser-wide pacer spaces background requests seconds apart; here they run at once.
vi.mock("@/lib/offline/core/background-sync-pacer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/background-sync-pacer")>()),
  backgroundSyncPacer: () => ({
    acquire: async () => {},
    reportSuccess: () => {},
    reportRateLimited: () => {},
  }),
}));

const username = "fill-user";

async function resetAll(): Promise<void> {
  localStorage.clear();
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

function clientFor(server: FakeMailServer): JmapClient {
  return {
    connect: async () => {},
    session: {
      username,
      accounts: {
        [server.accountId]: {
          name: server.account.email,
          isPersonal: true,
          accountCapabilities: { "urn:ietf:params:jmap:mail": {} },
        },
      },
    },
    request: async (calls: Parameters<typeof server.call>[0]) => ({
      methodResponses: [...(await server.call(calls))].map(([id, [name, args]]) => [
        name,
        args,
        id,
      ]),
    }),
  } as unknown as JmapClient;
}

/** Four pages of mail: the load shows the first, the background fills the rest. */
const COUNT = MAIL_FILL_PAGE * 4;

async function fillAndCount(fillShowEveryMs: number | undefined, showings: number) {
  setDeviceProfile("own");
  const server = new FakeMailServer();
  const start = Date.now();
  for (let i = 0; i < COUNT; i += 1) {
    server.add(new Date(start - i * 60_000).toISOString(), { threadId: `t${i}` });
  }
  const source = createMailJmapSource(clientFor(server), {
    signedInUsername: () => null,
    fillShowEveryMs,
  });
  const shown: number[] = [];
  source.subscribe((data) => shown.push(data.threads.length));
  const first = await source.load();
  // Waits for the showings the fill makes (a slow machine takes longer), then checks none follow.
  await vi.waitFor(() => expect(shown.length).toBeGreaterThanOrEqual(showings), {
    timeout: 20_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { first: first.threads.length, shown };
}

describe("mail source: a first fill", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("shows the rest of the mail once, when the mailbox is complete", async () => {
    const { first, shown } = await fillAndCount(undefined, 1);
    expect(first).toBe(MAIL_FILL_PAGE);
    expect(shown).toEqual([COUNT]);
  });

  it("shows each page as before when asked to show at once", async () => {
    // Three fill pages, then the folder passes that complete the mailbox: seven showings, each
    // a full read of the mirror and a rebuild of every thread.
    const { shown } = await fillAndCount(0, 7);
    expect(shown.slice(0, 3)).toEqual([MAIL_FILL_PAGE * 2, MAIL_FILL_PAGE * 3, COUNT]);
    expect(shown).toHaveLength(7);
  });
});

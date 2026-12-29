/**
 * @vitest-environment jsdom
 *
 * The Mail mirror (#401 chunk H): a whole mailbox fills in pages and stays in step through
 * Email/changes, each mailbox keeps two time windows, shrinking one deletes exactly what it
 * counted, and a mailbox the user lost is wiped with its queued changes.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { listOutboxMutationsForDomain } from "@/lib/offline/core/outbox-store";
import {
  DEFAULT_MAIL_WINDOWS,
  mailWindows,
  setDeviceProfile,
  setMailWindows,
  type MailWindows,
} from "@/lib/offline/core/storage-policy";
import { daysAgo, FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import type { JmapMailboxRecord } from "@/lib/api/wgw/mail-jmap-mapping";
import {
  countOutsideMailWindows,
  measureMailStore,
  pruneMailWindows,
  readMailAccount,
  readMailBodies,
  readMailEmails,
} from "@/lib/offline/mail/mail-offline-store";
import { queueMailWrite } from "@/lib/offline/mail/mail-outbox";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import {
  dropLostMailboxes,
  MAIL_FILL_PAGE,
  prefetchMailBodies,
  refreshMailEmails,
  syncMailAccount,
} from "@/lib/offline/mail/mail-sync";

const username = "mail-user";
const ALL: MailWindows = { previews: "all", full: "all" };

async function resetAll(): Promise<void> {
  localStorage.clear();
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  await db.delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

async function fillAll(server: FakeMailServer, windows = ALL) {
  for (let i = 0; i < 50; i++) {
    const result = await syncMailAccount(username, server.account, server.call, {
      windows,
      maxPages: 1,
    });
    if (result.done) return;
  }
  throw new Error("fill did not finish");
}

describe("mail mirror", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("fills a mailbox larger than one page and keeps every message", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2 + 37;
    for (let n = 0; n < total; n++) server.add(daysAgo(n / 10));

    const first = await syncMailAccount(username, server.account, server.call, {
      windows: ALL,
      maxPages: 1,
    });
    expect(first.done).toBe(false);
    expect((await readMailEmails(username, server.accountId)).length).toBe(MAIL_FILL_PAGE);

    // Mail that arrives during the fill does not shift the pages: the next page starts after the
    // last stored message, and the new one comes in through Email/changes at the end.
    server.add(new Date().toISOString(), { subject: "During the fill" });
    await fillAll(server);

    const stored = await readMailEmails(username, server.accountId);
    expect(stored.length).toBe(total + 1);
    expect(stored.some((email) => email.subject === "During the fill")).toBe(true);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("stores only the preview window and follows changes after the fill", async () => {
    const server = new FakeMailServer();
    const recent = server.add(daysAgo(10));
    const old = server.add(daysAgo(400));
    const gone = server.add(daysAgo(20));
    await fillAll(server, { previews: "1y", full: "1m" });
    expect(
      (await readMailEmails(username, server.accountId)).map((email) => email.id).sort(),
    ).toEqual([recent.id, gone.id].sort());

    server.update(recent.id, { keywords: { $flagged: true } });
    server.remove(gone.id);
    server.update(old.id, { keywords: { $seen: true } });
    const result = await syncMailAccount(username, server.account, server.call, {
      windows: { previews: "1y", full: "1m" },
    });
    expect(result).toMatchObject({ changed: true, done: true });
    const stored = await readMailEmails(username, server.accountId);
    expect(stored.map((email) => email.id)).toEqual([recent.id]);
    expect(stored[0].keywords).toEqual({ $flagged: true });
  });

  it("fills again when the server cannot calculate the changes", async () => {
    const server = new FakeMailServer();
    server.add(daysAgo(1));
    await fillAll(server);
    server.add(daysAgo(0));
    server.floor = server.seq;
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(2);
  });

  it("fills further back when the preview window grows", async () => {
    const server = new FakeMailServer();
    server.add(daysAgo(10));
    server.add(daysAgo(800));
    await fillAll(server, { previews: "1y", full: "1m" });
    expect((await readMailEmails(username, server.accountId)).length).toBe(1);
    await fillAll(server, { previews: "5y", full: "1m" });
    expect((await readMailEmails(username, server.accountId)).length).toBe(2);
  });

  it("stores bodies only inside the full window and never one over the limit", async () => {
    const server = new FakeMailServer();
    const recent = server.add(daysAgo(5));
    const big = server.add(daysAgo(6));
    server.bodies.set(big.id, "x".repeat(300 * 1024));
    const older = server.add(daysAgo(200));
    await fillAll(server, DEFAULT_MAIL_WINDOWS);

    const first = await prefetchMailBodies(
      username,
      server.accountId,
      server.call,
      DEFAULT_MAIL_WINDOWS,
    );
    expect(first).toEqual({ fetched: 2, next: big.receivedAt });
    const second = await prefetchMailBodies(
      username,
      server.accountId,
      server.call,
      DEFAULT_MAIL_WINDOWS,
      first.next,
    );
    expect(second.fetched).toBe(0);
    const stored = await readMailBodies(username, server.accountId, [recent.id, big.id, older.id]);
    expect(stored.get(recent.id)?.body?.bodyValues["1"].value).toBe(`Body of ${recent.id}`);
    expect(stored.get(big.id)).toEqual({ body: null, tooLarge: true });
    expect(stored.has(older.id)).toBe(false);
  });

  it("fetches bodies in batches that each go on below the one before", async () => {
    const server = new FakeMailServer();
    for (let n = 0; n < 60; n += 1) server.add(daysAgo(1 + n / 10));
    await fillAll(server);
    const sizes: number[] = [];
    for (let before: string | null = null; ;) {
      const batch = await prefetchMailBodies(username, server.accountId, server.call, ALL, before);
      sizes.push(batch.fetched);
      if (batch.fetched === 0) break;
      before = batch.next;
    }
    expect(sizes).toEqual([25, 25, 10, 0]);
  });

  it("fills every message of a folder the server indexed only in part", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2 + 40;
    for (let n = 0; n < total; n++) server.add(daysAgo(n / 10));
    server.indexNewest(MAIL_FILL_PAGE);
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(total);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("fills a folder the server indexes by arrival order, not by date", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2 + 40;
    for (let n = 0; n < total; n++) server.add(daysAgo(n / 10));
    // Moved in last, so indexed first, though the oldest by date.
    for (let n = 0; n < 5; n++) server.add(daysAgo(3000 + n));
    server.indexNewest(MAIL_FILL_PAGE);
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(total + 5);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("keeps every message that shares an arrival time across a page", async () => {
    const server = new FakeMailServer();
    const same = daysAgo(2);
    const total = MAIL_FILL_PAGE + 30;
    for (let n = 0; n < total; n++) server.add(same);
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(total);
  });

  it("leaves the fill open while the server does not index the rest, then goes on", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2;
    for (let n = 0; n < total; n++) server.add(daysAgo(n / 10));
    server.indexNewest(MAIL_FILL_PAGE);
    server.loadOlderFails = true;
    for (let i = 0; i < 10; i++) {
      const result = await syncMailAccount(username, server.account, server.call, {
        windows: ALL,
        maxPages: 1,
      });
      if (result.done) break;
    }
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(false);
    expect((await readMailEmails(username, server.accountId)).length).toBe(MAIL_FILL_PAGE);

    server.loadOlderFails = false;
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(total);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("takes new mail during the folder pass while a folder stalls", async () => {
    const server = new FakeMailServer();
    for (let n = 0; n < MAIL_FILL_PAGE * 2; n++) server.add(daysAgo(1 + n / 10));
    server.indexNewest(MAIL_FILL_PAGE);
    server.loadOlderFails = true;
    for (let i = 0; i < 10; i++) {
      const result = await syncMailAccount(username, server.account, server.call, {
        windows: ALL,
        maxPages: 1,
      });
      if (result.done) break;
    }
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(false);
    const fresh = server.add(new Date().toISOString(), { subject: "Fresh" });
    await syncMailAccount(username, server.account, server.call, { windows: ALL, maxPages: 1 });
    const stored = await readMailEmails(username, server.accountId);
    expect(stored.some((email) => email.id === fresh.id)).toBe(true);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(false);
  });

  it("finishes the folder it was on when a folder before it goes away", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE + 30;
    for (let n = 0; n < total; n++) {
      server.add(daysAgo(1 + n / 10), { mailboxIds: { drafts: true } });
    }
    server.indexNewest(MAIL_FILL_PAGE);
    const first = await syncMailAccount(username, server.account, server.call, {
      windows: ALL,
      maxPages: 2,
    });
    expect(first.done).toBe(false);
    // The inbox sorts before Drafts: gone mid-fill, the list shifts by one.
    server.mailboxes = server.mailboxes.filter((box) => box.id !== "inbox");
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(total);
  });

  it("keeps every message when one leaves a folder between its pages", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2 + 30;
    for (let n = 0; n < total; n++) server.add(daysAgo(1 + n / 10));
    // Two pages indexed: the account-wide page stores the first, the folder pages reach the second.
    server.indexNewest(MAIL_FILL_PAGE * 2);
    // The account-wide page, then the first folder page: positions 0-499 stored.
    await syncMailAccount(username, server.account, server.call, { windows: ALL, maxPages: 1 });
    await syncMailAccount(username, server.account, server.call, { windows: ALL, maxPages: 1 });
    await syncMailAccount(username, server.account, server.call, { windows: ALL, maxPages: 1 });
    // The newest message is deleted: every later position shifts down by one.
    server.remove("e1");
    await fillAll(server);
    const stored = await readMailEmails(username, server.accountId);
    expect(stored.length).toBe(total - 1);
  });

  it("does not send a folder back to the start for a flag change", async () => {
    const server = new FakeMailServer();
    const total = MAIL_FILL_PAGE * 2 + 30;
    for (let n = 0; n < total; n++) server.add(daysAgo(1 + n / 10));
    const other = server.add(daysAgo(0.5), { mailboxIds: { drafts: true } });
    server.indexNewest(MAIL_FILL_PAGE);
    const positions: number[] = [];
    const call: typeof server.call = (calls) => {
      for (const [name, args] of calls) {
        const query = args as { position?: number; limit?: number };
        if (name === "Email/query" && query.limit === MAIL_FILL_PAGE) {
          positions.push(query.position ?? 0);
        }
      }
      return server.call(calls);
    };
    const step = () =>
      syncMailAccount(username, server.account, call, { windows: ALL, maxPages: 1 });
    // The account-wide page, then the first folder page: the next one starts at 500.
    await step();
    await step();
    await step();
    positions.length = 0;
    // A flag change, in another folder: the folder steps back one, not to the start.
    server.update(other.id, { keywords: { $seen: true } });
    await step();
    expect(positions).toEqual([MAIL_FILL_PAGE - 1]);
  });

  it("asks for at most one page of mail a call", async () => {
    const server = new FakeMailServer();
    for (let n = 0; n < MAIL_FILL_PAGE * 2 + 40; n++) server.add(daysAgo(n / 10));
    server.indexNewest(MAIL_FILL_PAGE);
    let queries = 0;
    const call: typeof server.call = (calls) => {
      queries += calls.filter(([name]) => name === "Email/query").length > 0 ? 1 : 0;
      return server.call(calls);
    };
    let done = false;
    for (let i = 0; i < 50 && !done; i++) {
      const before = queries;
      done = (await syncMailAccount(username, server.account, call, { windows: ALL, maxPages: 1 }))
        .done;
      expect(queries - before).toBeLessThanOrEqual(1);
    }
    expect(done).toBe(true);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("asks for the folders once per fill when each page hands them to the next (#3263)", async () => {
    const server = new FakeMailServer();
    for (let n = 0; n < MAIL_FILL_PAGE * 2 + 40; n++) server.add(daysAgo(n / 10));
    server.indexNewest(MAIL_FILL_PAGE);
    let folderAsks = 0;
    let requests = 0;
    const call: typeof server.call = (calls) => {
      requests += 1;
      if (calls.some(([name]) => name === "Mailbox/get")) folderAsks += 1;
      return server.call(calls);
    };
    let mailboxes: JmapMailboxRecord[] | undefined;
    let pages = 0;
    for (let done = false; !done && pages < 50; pages++) {
      const before = requests;
      const result = await syncMailAccount(username, server.account, call, {
        windows: ALL,
        maxPages: 1,
        mailboxes,
      });
      // Folders, changes, the page; with the folders known one less.
      expect(requests - before).toBeLessThanOrEqual(3);
      mailboxes = result.mailboxes;
      done = result.done;
    }
    expect(folderAsks).toBe(1);
    expect(pages).toBeGreaterThan(2);
    expect((await readMailAccount(username, server.accountId))?.complete).toBe(true);
  });

  it("shows a written email as the server has it while the first fill is still running", async () => {
    const server = new FakeMailServer();
    for (let n = 0; n < MAIL_FILL_PAGE + 20; n++) server.add(daysAgo(n / 10));
    const first = await syncMailAccount(username, server.account, server.call, {
      windows: ALL,
      maxPages: 1,
    });
    expect(first.done).toBe(false);
    server.update("e1", { keywords: { $flagged: true } });
    server.remove("e2");
    await refreshMailEmails(username, server.accountId, server.call, ALL, {
      ids: ["e1", "e2"],
      newest: false,
    });
    const stored = await readMailEmails(username, server.accountId);
    expect(stored.find((email) => email.id === "e1")?.keywords).toEqual({ $flagged: true });
    expect(stored.some((email) => email.id === "e2")).toBe(false);

    const sent = server.add(new Date().toISOString(), { mailboxIds: { sent: true } });
    await refreshMailEmails(username, server.accountId, server.call, ALL, {
      ids: [],
      newest: true,
    });
    expect(
      (await readMailEmails(username, server.accountId)).some((email) => email.id === sent.id),
    ).toBe(true);
  });

  it("counts exactly what shrinking a window deletes, per mailbox", async () => {
    const server = new FakeMailServer();
    for (const days of [5, 40, 100, 500, 900]) server.add(daysAgo(days));
    await fillAll(server);
    for (let before: string | null = null; ;) {
      const batch = await prefetchMailBodies(username, server.accountId, server.call, ALL, before);
      if (batch.fetched === 0) break;
      before = batch.next;
    }

    const smaller = { previews: "2y", full: "1m" } as const;
    const counted = await countOutsideMailWindows(username, server.accountId, smaller);
    expect(counted).toEqual({ previews: 1, full: 4 });
    const pruned = await pruneMailWindows(username, server.accountId, smaller);
    expect(pruned).toEqual(counted);
    const left = await measureMailStore(username, server.accountId);
    expect(left).toMatchObject({ previews: 4, bodies: 1 });
    expect(left.bytes).toBeGreaterThan(0);
  });

  it("wipes a mailbox the user lost, with its queued changes and windows", async () => {
    const server = new FakeMailServer();
    server.add(daysAgo(1));
    await fillAll(server);
    setMailWindows(server.accountId, { previews: "2y", full: "1y" });
    await queueMailWrite(username, { kind: "destroy", accountId: server.accountId, ids: ["e1"] });
    await queueMailWrite(username, { kind: "destroy", accountId: "other", ids: ["e9"] });

    expect(await dropLostMailboxes(username, ["other"])).toEqual([server.accountId]);
    expect(await readMailEmails(username, server.accountId)).toEqual([]);
    expect(await readMailAccount(username, server.accountId)).toBeNull();
    const rows = await listOutboxMutationsForDomain(username, MAIL_DOMAIN);
    expect(rows.map((row) => JSON.parse(row.payload).accountId)).toEqual(["other"]);
    expect(mailWindows(server.accountId)).toEqual(DEFAULT_MAIL_WINDOWS);
  });

  it("gives every mailbox, personal or Team, the same defaults", () => {
    expect(mailWindows("team-box")).toEqual(DEFAULT_MAIL_WINDOWS);
    expect(DEFAULT_MAIL_WINDOWS).toEqual({ previews: "all", full: "3m" });
  });

  it("keeps the mirror in memory only on a shared device", async () => {
    setDeviceProfile("shared");
    const server = new FakeMailServer();
    server.add(daysAgo(1));
    await fillAll(server);
    expect((await readMailEmails(username, server.accountId)).length).toBe(1);
    const durable = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    expect(await durable.table("mail_emails").count()).toBe(0);
  });
});

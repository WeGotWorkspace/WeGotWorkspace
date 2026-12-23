/**
 * @vitest-environment jsdom
 *
 * The Mail outbox (#401 chunk H): flags, moves, deletes and sends wait on the device and are
 * replayed in order on reconnect; a send that reached Drafts is only submitted again (never
 * stored twice); a refusal for good leaves a notice that says whether the message is in Drafts.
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
import { daysAgo, FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import {
  countQueuedMailSends,
  flushMailOutbox,
  queueMailWrite,
  readMailOutboxNotices,
  type MailSendPayload,
} from "@/lib/offline/mail/mail-outbox";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";

const username = "outbox-user";

async function resetAll(): Promise<void> {
  localStorage.clear();
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

function sendPayload(server: FakeMailServer, subject: string): MailSendPayload {
  return {
    kind: "send",
    accountId: server.accountId,
    drafts: "drafts",
    sent: "sent",
    subject,
    create: {
      subject,
      mailboxIds: { drafts: true },
      messageId: [`${subject.replace(/\W/g, "")}@x.test`],
    },
    replaces: null,
  };
}

const rows = () => listOutboxMutationsForDomain(username, MAIL_DOMAIN);

describe("mail outbox", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("replays queued flags, a move, a delete and a send in order after reconnect", async () => {
    const server = new FakeMailServer();
    const a = server.add(daysAgo(1));
    const b = server.add(daysAgo(2));
    const accountId = server.accountId;
    await queueMailWrite(username, {
      kind: "update",
      accountId,
      update: { [a.id]: { "keywords/$flagged": true } },
    });
    await queueMailWrite(username, {
      kind: "update",
      accountId,
      update: { [a.id]: { mailboxIds: { archive: true } } },
    });
    await queueMailWrite(username, { kind: "destroy", accountId, ids: [b.id] });
    await queueMailWrite(username, sendPayload(server, "Queued while offline"));
    expect(await countQueuedMailSends(username)).toBe(1);

    server.offline = true;
    const offline = await flushMailOutbox(username, server.call);
    expect(offline).toEqual({ flushed: 0, failed: 4 });
    expect((await rows()).length).toBe(4);

    server.offline = false;
    const online = await flushMailOutbox(username, server.call);
    expect(online).toEqual({ flushed: 4, failed: 0 });
    expect(await rows()).toEqual([]);
    expect(server.emails.get(a.id)).toMatchObject({
      keywords: { $flagged: true },
      mailboxIds: { archive: true },
    });
    expect(server.emails.has(b.id)).toBe(false);
    expect(server.submissions.length).toBe(1);
    expect(server.emails.get(server.submissions[0].emailId)?.mailboxIds).toEqual({ sent: true });
  });

  it("drops a change to a message someone else moved or deleted (last write wins on flags)", async () => {
    const server = new FakeMailServer();
    const a = server.add(daysAgo(1));
    await queueMailWrite(username, {
      kind: "update",
      accountId: server.accountId,
      update: { gone: { "keywords/$seen": true }, [a.id]: { "keywords/$seen": true } },
    });
    await queueMailWrite(username, { kind: "destroy", accountId: server.accountId, ids: ["gone"] });
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 2, failed: 0 });
    expect(server.emails.get(a.id)?.keywords).toEqual({ $seen: true });
    expect(await readMailOutboxNotices(username)).toEqual([]);
  });

  it("submits the stored draft again after a passing send failure, without a second copy", async () => {
    const server = new FakeMailServer();
    await queueMailWrite(username, sendPayload(server, "Password changed meanwhile"));
    server.failSubmissions = "forbiddenToSend";
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
    const waiting = await rows();
    expect(waiting.map((row) => row.op)).toEqual(["submit"]);
    expect(server.emails.size).toBe(1);

    // The Team admin saved the new password: the queued send goes out with it.
    server.failSubmissions = null;
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.emails.size).toBe(1);
    expect(server.submissions.length).toBe(1);
    expect(await countQueuedMailSends(username)).toBe(0);
  });

  it("says a refused send is saved as a draft only when it is", async () => {
    const server = new FakeMailServer();
    const rowId = await queueMailWrite(username, sendPayload(server, "Bad recipient"));
    server.failSubmissions = "invalidRecipients";
    await flushMailOutbox(username, server.call);
    expect(await rows()).toEqual([]);
    expect(await readMailOutboxNotices(username)).toEqual([
      {
        kind: "notSent",
        accountId: server.accountId,
        subject: "Bad recipient",
        savedAsDraft: true,
        reason: "invalidRecipients",
        rowId,
      },
    ]);
  });

  it("keeps the saved draft when the server refuses a create for good", async () => {
    const server = new FakeMailServer();
    const saved = server.add(daysAgo(0), {
      mailboxIds: { drafts: true },
      keywords: { $draft: true },
    });
    const rowId = await queueMailWrite(username, {
      ...sendPayload(server, "Too large"),
      replaces: saved.id,
    });
    server.failCreates = "tooLarge";
    await flushMailOutbox(username, server.call);
    expect(await rows()).toEqual([]);
    expect(server.emails.has(saved.id)).toBe(true);
    expect(await readMailOutboxNotices(username)).toEqual([
      {
        kind: "notSent",
        accountId: server.accountId,
        subject: "Too large",
        savedAsDraft: true,
        reason: "tooLarge",
        rowId,
      },
    ]);
  });

  it("removes the replaced draft once the new one is stored", async () => {
    const server = new FakeMailServer();
    const saved = server.add(daysAgo(0), {
      mailboxIds: { drafts: true },
      keywords: { $draft: true },
    });
    await queueMailWrite(username, { ...sendPayload(server, "Edited"), replaces: saved.id });
    await flushMailOutbox(username, server.call);
    expect(server.emails.has(saved.id)).toBe(false);
    expect(server.submissions.length).toBe(1);
  });

  it("does not store a send twice when the answer to its create was lost", async () => {
    const server = new FakeMailServer();
    await queueMailWrite(username, sendPayload(server, "Flaky create"));
    server.dropAnswerOf = "Email/set";
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
    expect(server.emails.size).toBe(1);
    expect(server.submissions.length).toBe(0);

    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.emails.size).toBe(1);
    expect(server.submissions.length).toBe(1);
    expect(await rows()).toEqual([]);
  });

  it("does not send twice when the answer to its submission was lost", async () => {
    const server = new FakeMailServer();
    await queueMailWrite(username, sendPayload(server, "Flaky submit"));
    server.dropAnswerOf = "EmailSubmission/set";
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
    expect(server.submissions.length).toBe(1);
    expect((await rows()).map((row) => row.op)).toEqual(["submit"]);

    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(server.emails.size).toBe(1);
    expect(await rows()).toEqual([]);
  });
});

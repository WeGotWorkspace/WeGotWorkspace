/**
 * @vitest-environment jsdom
 *
 * The Mail outbox (#401 chunk H): flags, moves, deletes and sends wait on the device and are
 * replayed in order on reconnect; a send reaches its recipients once, even when an answer is lost
 * on the way back; a refusal for good leaves a notice that says whether the message is in Drafts,
 * and keeps what was written when it is not.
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
  cancelHeldMailSend,
  flushMailOutbox,
  heldMailSend,
  pendingMailWrites,
  queueMailWrite,
  releaseMailSend,
  takeMailOutboxNotices,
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

function sendPayload(
  server: FakeMailServer,
  subject: string,
  replaces: string | null = null,
): MailSendPayload {
  return {
    kind: "send",
    accountId: server.accountId,
    drafts: "drafts",
    sent: "sent",
    subject,
    create: { subject, mailboxIds: { drafts: true }, messageId: [`${subject}@example.test`] },
    replaces,
    threadId: null,
    input: {
      accountId: server.accountId,
      to: [{ email: "bob@example.test" }],
      cc: [],
      bcc: [],
      subject,
      html: "<p>Written offline.</p>",
      text: "Written offline.",
      attachments: [],
    },
  };
}

const sends = async () =>
  (await pendingMailWrites(username)).filter(
    (write) => write.payload.kind === "send" || write.payload.kind === "submit",
  ).length;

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
    expect(await sends()).toBe(1);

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

  it("two rows from one Send note, flushed one after the other, send once", async () => {
    // A page closed between writing its row and dropping its note; a later load stored it again.
    const server = new FakeMailServer();
    const row = { ...sendPayload(server, "Noted at Send"), noteId: "note-1" };
    await queueMailWrite(username, row);
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    await queueMailWrite(username, row);
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(await rows()).toEqual([]);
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
    expect(await takeMailOutboxNotices(username)).toEqual([]);
  });

  it("tells about a change the server refused for good", async () => {
    const server = new FakeMailServer();
    const a = server.add(daysAgo(1));
    server.failUpdates = "forbidden";
    await queueMailWrite(username, {
      kind: "update",
      accountId: server.accountId,
      update: { [a.id]: { "keywords/$flagged": true } },
    });
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.emails.get(a.id)?.keywords).toEqual({});
    expect(await takeMailOutboxNotices(username)).toEqual([
      { kind: "notApplied", accountId: server.accountId, count: 1, reason: "forbidden" },
    ]);
    expect(await takeMailOutboxNotices(username)).toEqual([]);
  });

  it("keeps a change the server failed for a passing reason, and applies it on the next flush", async () => {
    const server = new FakeMailServer();
    const a = server.add(daysAgo(1));
    server.failUpdates = "serverFail";
    await queueMailWrite(username, {
      kind: "update",
      accountId: server.accountId,
      update: { [a.id]: { "keywords/$flagged": true } },
    });
    expect((await flushMailOutbox(username, server.call))?.flushed).toBe(0);
    expect(await takeMailOutboxNotices(username)).toEqual([]);

    server.failUpdates = null;
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.emails.get(a.id)?.keywords).toEqual({ $flagged: true });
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
    expect(await sends()).toBe(0);
  });

  it("says a refused send is saved as a draft only when it is", async () => {
    const server = new FakeMailServer();
    const rowId = await queueMailWrite(username, sendPayload(server, "Bad recipient"));
    server.failSubmissions = "invalidRecipients";
    await flushMailOutbox(username, server.call);
    expect(await rows()).toEqual([]);
    expect(await takeMailOutboxNotices(username)).toEqual([
      {
        kind: "notSent",
        accountId: server.accountId,
        subject: "Bad recipient",
        savedAsDraft: true,
        input: null,
        reason: "invalidRecipients",
        rowId,
      },
    ]);
  });

  it("keeps a draft saved before, and what was written, when the server refuses the message", async () => {
    const server = new FakeMailServer();
    const draft = server.add(daysAgo(0), {
      keywords: { $draft: true },
      mailboxIds: { drafts: true },
    });
    const payload = sendPayload(server, "Refused with a draft", draft.id);
    await queueMailWrite(username, payload);
    const bare = sendPayload(server, "Refused without a draft");
    const bareRow = await queueMailWrite(username, bare);
    server.failCreates = "invalidEmail";
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 2, failed: 0 });
    expect(server.emails.has(draft.id)).toBe(true);
    const notices = await takeMailOutboxNotices(username);
    // The draft saved before predates what was typed offline: both come back in the composer.
    expect(notices.map((notice) => notice.kind === "notSent" && notice.savedAsDraft)).toEqual([
      false,
      false,
    ]);
    expect(notices[0]).toMatchObject({ input: payload.input });
    expect(notices[1]).toMatchObject({ rowId: bareRow, input: bare.input });
  });

  it("sends once when the answer to the store is lost, and removes the draft saved before", async () => {
    const server = new FakeMailServer();
    const draft = server.add(daysAgo(0), {
      keywords: { $draft: true },
      mailboxIds: { drafts: true },
    });
    await queueMailWrite(username, sendPayload(server, "Flaky store", draft.id));
    server.dropAnswers = 1;
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
    expect((await rows()).map((row) => row.op)).toEqual(["send"]);
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(
      [...server.emails.values()].filter((email) => email.subject === "Flaky store"),
    ).toHaveLength(1);
    expect(server.emails.has(draft.id)).toBe(false);
  });

  describe("a send held in Sent (no Drafts folder), stored with $draft as the source does", () => {
    const heldInSent = (server: FakeMailServer, noteId?: string) => {
      const base = sendPayload(server, "No Drafts folder");
      return {
        ...base,
        drafts: null,
        create: { ...base.create, mailboxIds: { sent: true }, keywords: { $draft: true } },
        ...(noteId ? { noteId } : {}),
      };
    };

    it("from a Send note, is sent", async () => {
      const server = new FakeMailServer();
      await queueMailWrite(username, heldInSent(server, "note-3"));
      expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
      expect(server.submissions.length).toBe(1);
    });

    it("is sent once when the answer to its create is lost", async () => {
      const server = new FakeMailServer();
      await queueMailWrite(username, heldInSent(server));
      server.dropAnswers = 1;
      expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
      expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
      expect(server.submissions.length).toBe(1);
    });

    it("is sent after a submission that failed for now", async () => {
      const server = new FakeMailServer();
      await queueMailWrite(username, heldInSent(server));
      server.failSubmissions = "serverFail";
      expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 1 });
      server.failSubmissions = null;
      expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
      expect(server.submissions.length).toBe(1);
    });

    it("two rows from one Send note send once", async () => {
      const server = new FakeMailServer();
      await queueMailWrite(username, heldInSent(server, "note-4"));
      await queueMailWrite(username, heldInSent(server, "note-4"));
      await flushMailOutbox(username, server.call);
      expect(server.submissions.length).toBe(1);
      expect(await rows()).toEqual([]);
    });
  });

  it("two rows from one Send note, flushed together, send once", async () => {
    const server = new FakeMailServer();
    const payload = { ...sendPayload(server, "Noted twice"), noteId: "note-2" };
    await queueMailWrite(username, payload);
    await queueMailWrite(username, payload);
    await flushMailOutbox(username, server.call);
    expect(server.submissions.length).toBe(1);
    expect(await rows()).toEqual([]);
  });

  it("does not send again when the answer to the submission is lost", async () => {
    const server = new FakeMailServer();
    await queueMailWrite(username, sendPayload(server, "Flaky submit"));
    // The store answers; the submission runs, but its answer never arrives.
    const call = server.call;
    let calls = 0;
    const flaky: typeof call = async (invocations) => {
      calls += 1;
      if (calls === 2) server.dropAnswers = 1;
      return call(invocations);
    };
    expect(await flushMailOutbox(username, flaky)).toEqual({ flushed: 0, failed: 1 });
    expect((await rows()).map((row) => row.op)).toEqual(["submit"]);
    expect(server.submissions.length).toBe(1);
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(await rows()).toEqual([]);
  });

  it("stores a send-later message in Drafts with its time, replaces the earlier draft and does not submit it", async () => {
    const server = new FakeMailServer();
    const draft = server.add(daysAgo(0), {
      keywords: { $draft: true },
      mailboxIds: { drafts: true },
    });
    const payload = sendPayload(server, "Later", draft.id);
    const sendAt = "2026-12-24T09:00:00.000Z";
    await queueMailWrite(username, {
      ...payload,
      sent: null,
      create: { ...payload.create, sendAt },
    });
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions).toEqual([]);
    const stored = [...server.emails.values()].filter((email) => email.subject === "Later");
    expect(stored).toHaveLength(1);
    expect(stored[0].mailboxIds).toEqual({ drafts: true });
    expect(stored[0].sendAt).toBe(sendAt);
    expect(server.emails.has(draft.id)).toBe(false);
    expect(await rows()).toEqual([]);
  });

  it("keeps a send-later row while the earlier draft cannot be removed, then replaces it once", async () => {
    const server = new FakeMailServer();
    const draft = server.add(daysAgo(0), {
      keywords: { $draft: true },
      mailboxIds: { drafts: true },
    });
    const payload = sendPayload(server, "Later", draft.id);
    const sendAt = "2099-12-24T09:00:00.000Z";
    await queueMailWrite(username, {
      ...payload,
      sent: null,
      create: { ...payload.create, messageId: ["later-1@example.test"], sendAt },
    });
    server.failDestroys = "serverFail";
    expect((await flushMailOutbox(username, server.call))?.flushed).toBe(0);
    expect(server.emails.has(draft.id)).toBe(true);
    expect(await rows()).toHaveLength(1);

    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    const stored = [...server.emails.values()].filter((email) => email.subject === "Later");
    expect(stored).toHaveLength(1);
    expect(server.emails.has(draft.id)).toBe(false);
    expect(await rows()).toEqual([]);
  });

  it("says so when a send went out but its move to Sent failed", async () => {
    const server = new FakeMailServer();
    server.failSentMove = "serverFail";
    await queueMailWrite(username, sendPayload(server, "No copy in Sent"));
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    const notices = await takeMailOutboxNotices(username);
    expect(notices).toEqual([
      expect.objectContaining({ kind: "notApplied", count: 1, reason: "serverFail" }),
    ]);
  });

  it("holds a send while Undo is offered, and sends it once when released", async () => {
    const server = new FakeMailServer();
    const held = { ...sendPayload(server, "Held for Undo"), holdUntil: Date.now() + 60_000 };
    const rowId = await queueMailWrite(username, held);
    // Another tab's flush (or the doorbell) passes over it.
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 0, failed: 0 });
    expect(server.submissions.length).toBe(0);
    expect(await sends()).toBe(1);

    expect(await releaseMailSend(username, rowId)).toBe(true);
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(await cancelHeldMailSend(username, rowId)).toBe(false);
  });

  it("Undo removes a held send; a released one is left to go", async () => {
    const server = new FakeMailServer();
    const stored = queueMailWrite(username, {
      ...sendPayload(server, "Undone"),
      holdUntil: Date.now() + 60_000,
    });
    let finished = 0;
    let dropped = 0;
    const send = heldMailSend(
      username,
      stored,
      async () => void (finished += 1),
      async () => void (dropped += 1),
    );
    await send.cancel();
    expect(await sends()).toBe(0);
    expect(dropped).toBe(1);
    await send.release();
    expect(finished).toBe(0);
    await flushMailOutbox(username, server.call);
    expect(server.submissions.length).toBe(0);

    const kept = await queueMailWrite(username, {
      ...sendPayload(server, "Released"),
      holdUntil: Date.now() + 60_000,
    });
    await releaseMailSend(username, kept);
    expect(await cancelHeldMailSend(username, kept)).toBe(false);
    expect(await sends()).toBe(1);
  });

  it("Undo racing the release does not put a removed send back, and an expired hold is not undone", async () => {
    const server = new FakeMailServer();
    const rowId = await queueMailWrite(username, {
      ...sendPayload(server, "Raced"),
      holdUntil: Date.now() + 60_000,
    });
    // Both start before either writes: one of them wins, the row is never recreated after Undo.
    const [cancelled, released] = await Promise.all([
      cancelHeldMailSend(username, rowId),
      releaseMailSend(username, rowId),
    ]);
    await flushMailOutbox(username, server.call);
    expect(server.submissions.length).toBe(cancelled ? 0 : 1);
    expect(released).toBe(!cancelled);

    const late = await queueMailWrite(username, {
      ...sendPayload(server, "Late"),
      holdUntil: Date.now() - 1,
    });
    expect(await cancelHeldMailSend(username, late)).toBe(false);
    expect(await sends()).toBe(1);
  });

  it("sends a held send from a page that closed during Undo on the next flush after the hold", async () => {
    const server = new FakeMailServer();
    // The page closed 20 s ago, inside its Undo window: the row was never released.
    await queueMailWrite(username, {
      ...sendPayload(server, "Closed during Undo"),
      holdUntil: Date.now() - 5_000,
    });
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.submissions.length).toBe(1);
    expect(await sends()).toBe(0);
  });

  it("replays a snooze written offline", async () => {
    const server = new FakeMailServer();
    const email = server.add(daysAgo(1));
    const until = "2026-12-25T08:00:00.000Z";
    await queueMailWrite(username, {
      kind: "update",
      accountId: server.accountId,
      update: { [email.id]: { snoozedUntil: until } },
    });
    expect(await flushMailOutbox(username, server.call)).toEqual({ flushed: 1, failed: 0 });
    expect(server.emails.get(email.id)?.snoozedUntil).toBe(until);
  });
});

/**
 * @vitest-environment jsdom
 *
 * The belt under a held send (#401): a send is noted synchronously at Send, so a page that
 * closes before its outbox row is written still sends it, once, from a later load.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailSendInput } from "@/lib/models/mail-types";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { MailError } from "@/lib/offline/mail/mail-error";
import {
  pendingMailWrites,
  queueMailWrite,
  takeMailOutboxNotices,
} from "@/lib/offline/mail/mail-outbox";
import {
  heldMailSendWithBelt,
  importPendingMailSends,
  notePendingMailSend,
  pendingMessageId,
  type PendingMailSend,
} from "@/lib/offline/mail/mail-pending-sends";

const username = "belt-user";
const key = `wgw.offline.mail-pending-sends:${username}`;

const input: MailSendInput = {
  accountId: "a1",
  to: [{ email: "bob@example.test" }],
  cc: [],
  bcc: [],
  subject: "Closed at once",
  html: "<p>Hi</p>",
  text: "Hi",
  attachments: [],
};

const noted = (): PendingMailSend[] => JSON.parse(localStorage.getItem(key) ?? "[]");

async function resetAll(): Promise<void> {
  vi.useRealTimers();
  localStorage.clear();
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

/** A store that writes a send row with the note's Message-ID, as the source does. */
const storeRow = vi.fn(async (pending: PendingMailSend) =>
  queueMailWrite(username, {
    kind: "send",
    accountId: "a1",
    drafts: "drafts",
    sent: "sent",
    subject: pending.input.subject,
    create: { messageId: [pendingMessageId(pending, "example.test")] },
    replaces: pending.replaces,
    threadId: null,
    input: pending.input,
    noteId: pending.id,
  }),
);

/** What a page that closed before its row was written leaves: the note, and no page behind it. */
const leftover = () =>
  notePendingMailSend(username, { input, replaces: "draft-1", holdUntil: Date.now() - 1 });

const hold = (store: (pending: PendingMailSend | undefined) => Promise<string>) =>
  heldMailSendWithBelt({
    username,
    note: true,
    input,
    replaces: "draft-1",
    holdUntil: Date.now() - 1,
    store,
    finish: async () => {},
    cancelled: async () => {},
  });

describe("mail send belt", () => {
  beforeEach(async () => {
    await resetAll();
    storeRow.mockClear();
  });
  afterEach(resetAll);

  it("notes the send before the first await, with the draft it replaces", () => {
    hold(() => new Promise<string>(() => {}));
    const [entry] = noted();
    expect(entry.input.subject).toBe("Closed at once");
    expect(entry.replaces).toBe("draft-1");
  });

  it("a page closed before its row was written: the next load stores it, once", async () => {
    leftover();
    expect(await importPendingMailSends(username, storeRow)).toBe(1);
    expect(await importPendingMailSends(username, storeRow)).toBe(0);
    const writes = await pendingMailWrites(username);
    expect(writes).toHaveLength(1);
    expect(writes[0].payload.kind === "send" && writes[0].payload.replaces).toBe("draft-1");
    expect(noted()).toEqual([]);
  });

  it("a note whose row was written, as a send or as the submission it became, is not stored again", async () => {
    // The page closed between writing its row and dropping the note.
    await storeRow(leftover());
    expect(await importPendingMailSends(username, storeRow)).toBe(0);
    expect(await pendingMailWrites(username)).toHaveLength(1);
    expect(noted()).toEqual([]);
    const entry = leftover();
    await queueMailWrite(username, {
      kind: "submit",
      accountId: "a1",
      drafts: "drafts",
      sent: "sent",
      subject: "Closed at once",
      emailId: "e1",
      replaces: null,
      threadId: null,
      input,
      noteId: entry.id,
    });
    expect(await importPendingMailSends(username, storeRow)).toBe(0);
    expect(noted()).toEqual([]);
  });

  it("a note this page is still storing is not imported, even after its hold", async () => {
    // A slow upload: the original store runs past the hold while a flush imports.
    let finish: (pending: PendingMailSend | undefined) => void = () => {};
    hold(
      () =>
        new Promise<string>((resolve) => {
          finish = (entry) => void storeRow(entry!).then(resolve);
        }),
    );
    let entry: PendingMailSend | undefined;
    hold(async (pending) => {
      entry = pending;
      return new Promise<string>(() => {});
    });
    expect(await importPendingMailSends(username, storeRow)).toBe(0);
    expect(await pendingMailWrites(username)).toHaveLength(0);
    finish(noted().find((note) => note.id !== entry!.id));
    await vi.waitFor(async () => expect(await pendingMailWrites(username)).toHaveLength(1));
  });

  it("a note that can never be stored is dropped, and the user gets what was written back", async () => {
    leftover();
    const gone = vi.fn(async () => {
      throw new MailError("invalidProperties", "An attachment is no longer available.");
    });
    expect(await importPendingMailSends(username, gone)).toBe(0);
    expect(noted()).toEqual([]);
    const notices = await takeMailOutboxNotices(username);
    expect(notices).toHaveLength(1);
    expect(notices[0].kind === "notSent" && notices[0].input?.subject).toBe("Closed at once");
  });

  it("Undo and a refused store drop the note at once", async () => {
    const undone = hold(() => new Promise<string>(() => {}));
    expect(noted()).toHaveLength(1);
    void undone.cancel();
    expect(noted()).toEqual([]);
    const refused = hold(async () => {
      throw new Error("offline");
    });
    await refused.release().catch(() => {});
    expect(noted()).toEqual([]);
  });

  it("concurrent loads store a note once", async () => {
    leftover();
    const counts = await Promise.all([
      importPendingMailSends(username, storeRow),
      importPendingMailSends(username, storeRow),
    ]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await pendingMailWrites(username)).toHaveLength(1);
  });

  it("waits for the hold before storing; a store that fails keeps the note", async () => {
    heldMailSendWithBelt({
      username,
      note: true,
      input,
      replaces: null,
      holdUntil: Date.now() + 60_000,
      store: () => new Promise<string>(() => {}),
      finish: async () => {},
      cancelled: async () => {},
    });
    expect(await importPendingMailSends(username, storeRow)).toBe(0);
    expect(noted()).toHaveLength(1);
    localStorage.clear();
    leftover();
    const failing = vi.fn(async () => {
      throw new MailError("offline");
    });
    expect(await importPendingMailSends(username, failing)).toBe(0);
    expect(noted()).toHaveLength(1);
  });

  it("a store that fails for good drops the note and leaves a notice with what was written", async () => {
    hold(() => new Promise<string>(() => {}));
    const gone = vi.fn(async () => {
      throw new MailError("invalidProperties", "An attachment is no longer available.");
    });
    expect(await importPendingMailSends(username, gone)).toBe(0);
    expect(noted()).toEqual([]);
    const [notice] = await takeMailOutboxNotices(username);
    expect(notice).toMatchObject({ kind: "notSent", savedAsDraft: false, input });
  });
});

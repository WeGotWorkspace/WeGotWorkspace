/**
 * @vitest-environment jsdom
 *
 * The queued draft row (#401) while its flush is on its way: a newer save is stored after it and
 * replaces it, and a send that takes the draft over meanwhile leaves no draft behind.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JmapInvocation } from "@/lib/jmap-client/core/types";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import {
  keepMailDraft,
  queuedMailDraft,
  takeOverQueuedMailDraft,
} from "@/lib/offline/mail/mail-draft-queue";
import { FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import {
  flushMailOutbox,
  pendingMailWrites,
  takeMailOutboxNotices,
} from "@/lib/offline/mail/mail-outbox";
import type { MailJmapCall } from "@/lib/offline/mail/mail-sync";

let runs = 0;
let username = "draft-queue-0";

async function resetAll(): Promise<void> {
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

function content(server: FakeMailServer, subject: string) {
  return {
    accountId: server.accountId,
    draftId: "draft-1",
    drafts: "drafts",
    subject,
    input: {
      accountId: server.accountId,
      to: [],
      cc: [],
      bcc: [],
      subject,
      html: `<p>${subject}</p>`,
      text: subject,
      attachments: [],
    },
    create: {
      subject,
      mailboxIds: { drafts: true },
      messageId: [`${crypto.randomUUID()}@example.test`],
    },
  };
}

/** The server's calls, running `during` once right after the first draft create is stored. */
function callWith(server: FakeMailServer, during: () => Promise<void>): MailJmapCall {
  let done = false;
  return async (calls: JmapInvocation[]) => {
    const out = await server.call(calls);
    const creates = calls.some(([name, args]) => name === "Email/set" && "create" in args);
    if (creates && !done) {
      done = true;
      await during();
    }
    return out;
  };
}

const drafts = (server: FakeMailServer) =>
  [...server.emails.values()].filter((email) => email.mailboxIds.drafts);

describe("mail draft queue", () => {
  beforeEach(async () => {
    runs += 1;
    username = `draft-queue-${runs}`;
    await resetAll();
  });
  afterEach(resetAll);

  it("a save during the flush is stored after it, replacing what the flush stored", async () => {
    const server = new FakeMailServer();
    await keepMailDraft(username, null, content(server, "First"), null);
    const call = callWith(server, async () => {
      const queued = await queuedMailDraft(username, "draft-1");
      await keepMailDraft(username, queued, content(server, "Second"), null);
    });
    await flushMailOutbox(username, call);
    expect(await pendingMailWrites(username)).toHaveLength(0);
    expect(drafts(server).map((email) => email.subject)).toEqual(["Second"]);
  });

  it("a send that takes the draft over during the flush leaves no draft", async () => {
    const server = new FakeMailServer();
    const stored = server.add(new Date().toISOString(), {
      mailboxIds: { drafts: true },
      keywords: { $draft: true },
    });
    await keepMailDraft(username, null, content(server, "Edited"), stored.id);
    let replaces: string | null = null;
    const call = callWith(server, async () => {
      replaces = (await takeOverQueuedMailDraft(username, "draft-1"))?.replaces ?? null;
    });
    await flushMailOutbox(username, call);
    // The send removes what it was told it replaces; the copy the flush stored is taken back.
    if (replaces) server.remove(replaces);
    expect(await pendingMailWrites(username)).toHaveLength(0);
    expect(drafts(server)).toHaveLength(0);
  });

  it("a draft the server refuses for good gives back what was typed offline", async () => {
    const server = new FakeMailServer();
    const typed = content(server, "Typed offline");
    await keepMailDraft(username, null, typed, null);
    server.failCreates = "invalidProperties";
    await flushMailOutbox(username, server.call);
    expect(await pendingMailWrites(username)).toHaveLength(0);
    expect(await takeMailOutboxNotices(username)).toEqual([
      expect.objectContaining({
        kind: "notSent",
        savedAsDraft: false,
        input: typed.input,
        reason: "invalidProperties",
      }),
    ]);
  });

  it("a stale copy whose probe is refused for good does not hold the draft back", async () => {
    const server = new FakeMailServer();
    const queued = await keepMailDraft(username, null, content(server, "First"), null, true);
    await keepMailDraft(username, queued, content(server, "Second"), null);
    let creates = 0;
    const call: MailJmapCall = async (calls) => {
      if (calls.some(([name, args]) => name === "Email/set" && "create" in args)) {
        // The probe for the stale Message-ID is refused; the draft itself is stored.
        server.failCreates = creates++ === 0 ? "invalidProperties" : null;
      }
      return server.call(calls);
    };
    await flushMailOutbox(username, call);
    expect(await pendingMailWrites(username)).toHaveLength(0);
    expect(drafts(server).map((email) => email.subject)).toEqual(["Second"]);
    expect(await takeMailOutboxNotices(username)).toEqual([]);
  });
});

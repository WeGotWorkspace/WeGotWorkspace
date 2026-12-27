/**
 * @vitest-environment jsdom
 *
 * Drafts saved without a connection (#401): kept on the device as one outbox row per draft, stored
 * in Drafts once the connection is back (one draft, the latest text), never left behind by a send,
 * and listed in Drafts after a reload. A refusal, a shared device and a new attachment stay errors.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberMailAttachmentFile } from "@/lib/mail/mail-attachment-files";
import { createMailJmapSource } from "@/lib/api/wgw/mail-jmap-source";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapRequestError } from "@/lib/jmap-client/core/errors";
import type { MailSendInput } from "@/lib/models/mail-types";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { setDeviceProfile } from "@/lib/offline/core/storage-policy";
import { FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import {
  flushedMailDrafts,
  pendingMailWrites,
  queueMailWrite,
} from "@/lib/offline/mail/mail-outbox";

// Files are uploaded through `wgwFetch`: a fake store that answers a blob id.
const uploads = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/api/wgw/http", async (original) => ({
  ...(await original<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch: async () => {
    uploads.calls += 1;
    return Response.json({ blobId: "b-uploaded" });
  },
}));

// One user per test: retries and flushed drafts a test leaves behind never reach the next one.
let runs = 0;
let username = "drafts-user-0";
let onLine = true;

async function resetAll(): Promise<void> {
  localStorage.clear();
  await offlineDbForAccount(offlineAccountKeyFromUsername(username)).delete();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

/** A client that cannot connect while the server is offline, as after a reload without one. */
function clientFor(server: FakeMailServer): JmapClient {
  return {
    connect: async () => {
      if (server.offline) throw new TypeError("Failed to fetch");
    },
    session: {
      username,
      uploadUrl: "/upload/{accountId}/",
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

const input = (server: FakeMailServer, text: string, extra: Partial<MailSendInput> = {}) => ({
  accountId: server.accountId,
  to: [{ email: "carol@example.test" }],
  cc: [],
  bcc: [],
  subject: text,
  html: `<p>${text}</p>`,
  text,
  attachments: [],
  draftId: "draft-1",
  ...extra,
});

const offline = (server: FakeMailServer) => {
  onLine = false;
  server.offline = true;
};
const online = (server: FakeMailServer) => {
  onLine = true;
  server.offline = false;
};
const draftRows = async () =>
  (await pendingMailWrites(username)).filter((write) => write.payload.kind === "draft");
const serverDrafts = (server: FakeMailServer) =>
  [...server.emails.values()].filter((email) => email.mailboxIds.drafts);

async function opened() {
  const server = new FakeMailServer();
  const source = createMailJmapSource(clientFor(server));
  await source.load();
  return { server, source, save: source.operations.saveDraft! };
}

describe("mail source: drafts without a connection", () => {
  beforeEach(async () => {
    runs += 1;
    username = `drafts-user-${runs}`;
    await resetAll();
    onLine = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => onLine);
    setDeviceProfile("own");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return resetAll();
  });

  it("an offline save waits as one outbox row", async () => {
    const { server, save } = await opened();
    offline(server);
    await save(input(server, "Written on the train"));
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ kind: "draft", subject: "Written on the train" });
  });

  it("three offline saves keep one row with the last text", async () => {
    const { server, save } = await opened();
    offline(server);
    await save(input(server, "One"));
    await save(input(server, "Two"));
    await save(input(server, "Three"));
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Three", input: { text: "Three" } });
  });

  it("the flush stores one draft that replaces the one stored before", async () => {
    const { server, source, save } = await opened();
    await save(input(server, "Stored online"));
    const [before] = serverDrafts(server);
    offline(server);
    await save(input(server, "Edited offline"));
    await save(input(server, "Edited again"));
    online(server);
    await source.load();
    expect(await draftRows()).toHaveLength(0);
    expect(server.emails.has(before.id)).toBe(false);
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Edited again"]);
    // The page learns what the flush stored: the next save online replaces it.
    await save(input(server, "Back online"));
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Back online"]);
  });

  it("a draft another tab stored is replaced by the next save here, not copied", async () => {
    const { server, save } = await opened();
    offline(server);
    await save(input(server, "Written in this tab"));
    online(server);
    // Another tab: its own copy of the modules, the same IndexedDB, a BroadcastChannel between.
    vi.resetModules();
    const { createMailJmapSource: otherTab } = await import("@/lib/api/wgw/mail-jmap-source");
    await otherTab(clientFor(server)).load();
    expect(await draftRows()).toHaveLength(0);
    expect(serverDrafts(server)).toHaveLength(1);
    await vi.waitFor(() => expect(flushedMailDrafts(username)).toHaveLength(1));
    // The composer here is still open on the same draft: its next save replaces that copy.
    await save(input(server, "Still typing here"));
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Still typing here"]);
  });

  it("a replay after a lost answer mid-flush leaves one draft", async () => {
    const { server, source, save } = await opened();
    offline(server);
    await save(input(server, "Saved offline"));
    online(server);
    // The create is stored, but the answer never comes back: the row stays, as after a crash.
    server.dropAnswers = 1;
    const lost = await source.load();
    expect(await draftRows()).toHaveLength(1);
    // The stored copy is in the mirror now, but the queued draft is the one that shows.
    expect(
      lost.threads.filter((thread) => thread.mailboxId === `${server.accountId}:drafts`),
    ).toHaveLength(1);
    await source.load();
    expect(await draftRows()).toHaveLength(0);
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Saved offline"]);
  });

  it("a discard after a lost answer stays gone after a reload without the server", async () => {
    const { server, source, save } = await opened();
    offline(server);
    await save(input(server, "Saved offline"));
    online(server);
    server.dropAnswers = 1;
    const lost = await source.load();
    const draft = lost.threads.find((thread) => thread.mailboxId === `${server.accountId}:drafts`);
    offline(server);
    await source.operations.deleteThreads!([draft!.id]);
    const data = await createMailJmapSource(clientFor(server)).load();
    expect(
      data.threads.filter((thread) => thread.mailboxId === `${server.accountId}:drafts`),
    ).toHaveLength(0);
  });

  it("a save after a lost answer replaces the copy that may be stored", async () => {
    const { server, source, save } = await opened();
    offline(server);
    await save(input(server, "First"));
    online(server);
    server.dropAnswers = 1;
    await source.load();
    offline(server);
    await save(input(server, "Second"));
    online(server);
    await source.load();
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Second"]);
  });

  it("Send then Undo keeps a draft written offline, after a reload too", async () => {
    const { server, save, source } = await opened();
    offline(server);
    await save(input(server, "Written offline"));
    const held = source.operations.holdMessage!(input(server, "Written offline"));
    await held.cancel();
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Written offline" });
    online(server);
    await source.load();
    expect(server.submissions).toHaveLength(0);
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Written offline"]);
  });

  it("Send then Undo of an offline edit keeps the edit, not the older stored draft", async () => {
    const { server, save, source } = await opened();
    await save(input(server, "Stored online"));
    offline(server);
    await save(input(server, "Edited offline"));
    const held = source.operations.holdMessage!(input(server, "Edited offline"));
    await held.cancel();
    online(server);
    await source.load();
    expect(server.submissions).toHaveLength(0);
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Edited offline"]);
  });

  it("a send after a queued save leaves no draft", async () => {
    const { server, save, source } = await opened();
    await save(input(server, "Stored online"));
    offline(server);
    await save(input(server, "Edited offline"));
    online(server);
    await source.operations.sendMessage!(input(server, "Sent"));
    expect(server.submissions).toHaveLength(1);
    expect(serverDrafts(server)).toHaveLength(0);
    expect(await draftRows()).toHaveLength(0);
  });

  it("a send after a save whose answer was lost leaves no draft", async () => {
    const { server, save, source } = await opened();
    offline(server);
    await save(input(server, "Saved offline"));
    online(server);
    server.dropAnswers = 1;
    await source.load();
    await source.operations.sendMessage!(input(server, "Sent"));
    await vi.waitFor(async () => expect(await pendingMailWrites(username)).toHaveLength(0));
    expect(server.submissions).toHaveLength(1);
    expect(serverDrafts(server)).toHaveLength(0);
  });

  it("a send of an offline edit keeps the older stored draft out of Drafts after a reload", async () => {
    const { server, save, source } = await opened();
    await save(input(server, "Stored online"));
    offline(server);
    await save(input(server, "Edited offline"));
    await source.operations.sendMessage!(input(server, "Sent offline"));
    const data = await createMailJmapSource(clientFor(server)).load();
    const drafts = data.threads.filter(
      (thread) => thread.mailboxId === `${server.accountId}:drafts`,
    );
    expect(drafts.map((thread) => thread.subject)).toEqual([]);
  });

  it("a send of an offline edit after a lost answer leaves no draft after a reload", async () => {
    const { server, save, source } = await opened();
    await save(input(server, "Stored online"));
    offline(server);
    await save(input(server, "Edited offline"));
    online(server);
    server.dropAnswers = 1;
    await source.load();
    offline(server);
    await source.operations.sendMessage!(input(server, "Sent offline"));
    const data = await createMailJmapSource(clientFor(server)).load();
    const drafts = data.threads.filter(
      (thread) => thread.mailboxId === `${server.accountId}:drafts`,
    );
    expect(drafts.map((thread) => thread.subject)).toEqual([]);
  });

  it("after a reload without the server the queued draft shows in Drafts and opens again", async () => {
    const { server, save } = await opened();
    offline(server);
    await save(input(server, "Kept on the device"));
    const reloaded = createMailJmapSource(clientFor(server));
    const data = await reloaded.load();
    const drafts = data.threads.filter(
      (thread) => thread.mailboxId === `${server.accountId}:drafts`,
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0].subject).toBe("Kept on the device");
    expect(drafts[0].messages[0]).toMatchObject({ draft: true, body: ["Kept on the device"] });
    expect(drafts[0].messages[0].html).toBe("<p>Kept on the device</p>");
    // Opened from the list, the composer saves under the thread's id: the same row.
    await reloaded.operations.saveDraft!(input(server, "Edited", { draftId: drafts[0].id }));
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Edited" });
  });

  it("a network error while the browser says online keeps the save", async () => {
    const { server, save } = await opened();
    server.offline = true;
    await save(input(server, "Connection dropped"));
    expect(await draftRows()).toHaveLength(1);
  });

  it("a lost answer to an online save is stored once by the flush", async () => {
    const { server, source, save } = await opened();
    server.dropAnswers = 1;
    await save(input(server, "Answer lost"));
    expect(await draftRows()).toHaveLength(1);
    await source.load();
    expect(serverDrafts(server).map((email) => email.subject)).toEqual(["Answer lost"]);
  });

  it("a refusal (notCreated) is still an error and queues nothing", async () => {
    const { server, save } = await opened();
    server.failCreates = "invalidProperties";
    await expect(save(input(server, "Refused"))).rejects.toMatchObject({
      type: "invalidProperties",
    });
    expect(await draftRows()).toHaveLength(0);
  });

  it("an HTTP 4xx is still an error and queues nothing", async () => {
    const server = new FakeMailServer();
    const client = clientFor(server);
    const source = createMailJmapSource(client);
    await source.load();
    client.request = async () => {
      throw new JmapRequestError("JMAP request failed (403)", { status: 403 });
    };
    await expect(source.operations.saveDraft!(input(server, "Forbidden"))).rejects.toBeInstanceOf(
      JmapRequestError,
    );
    expect(await draftRows()).toHaveLength(0);
  });

  it("on a shared device an offline save is an error", async () => {
    setDeviceProfile("shared");
    const { server, save } = await opened();
    offline(server);
    await expect(save(input(server, "Shared"))).rejects.toMatchObject({ type: "offline" });
    expect(await draftRows()).toHaveLength(0);
  });

  it("after a reload an offline edit of a stored draft shows once, not beside the old one", async () => {
    const { server, save, source } = await opened();
    await save(input(server, "Stored online"));
    // The device's copy of Drafts now holds the stored draft.
    await source.load();
    offline(server);
    await save(input(server, "Edited offline"));
    const data = await createMailJmapSource(clientFor(server)).load();
    const drafts = data.threads.filter(
      (thread) => thread.mailboxId === `${server.accountId}:drafts`,
    );
    expect(drafts.map((thread) => thread.subject)).toEqual(["Edited offline"]);
  });

  it("after a reload a queued draft keeps its uploaded file: the next offline save works", async () => {
    const { server } = await opened();
    offline(server);
    const file = {
      id: `${server.accountId}:b-file`,
      name: "a.pdf",
      sizeBytes: 10,
      contentType: "application/pdf",
    };
    const queued = input(server, "With a file", { attachments: [file] });
    await queueMailWrite(username, {
      kind: "draft",
      accountId: server.accountId,
      draftId: "draft-1",
      drafts: "drafts",
      subject: queued.subject,
      input: queued,
      create: {
        subject: queued.subject,
        attachments: [{ blobId: "b-file", name: "a.pdf", type: "application/pdf" }],
        messageId: ["m1@example.test"],
      },
      replaces: null,
    });
    const reloaded = createMailJmapSource(clientFor(server));
    await reloaded.load();
    await reloaded.operations.saveDraft!({ ...queued, subject: "Still with the file" });
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Still with the file" });
  });

  it("a new attachment offline is an error: it needs the upload", async () => {
    const { server, save } = await opened();
    offline(server);
    const file = { id: "local-file", name: "a.pdf", sizeBytes: 10, contentType: "application/pdf" };
    await expect(save(input(server, "With a file", { attachments: [file] }))).rejects.toMatchObject(
      { type: "offline", message: expect.stringMatching(/connection/) },
    );
    expect(await draftRows()).toHaveLength(0);
  });

  it("Send then Undo of a draft opened from the list after a reload keeps one draft", async () => {
    const { server, save } = await opened();
    offline(server);
    await save(input(server, "Written offline"));
    const reloaded = createMailJmapSource(clientFor(server));
    const data = await reloaded.load();
    const [thread] = data.threads.filter(
      (entry) => entry.mailboxId === `${server.accountId}:drafts`,
    );
    const reopened = input(server, "Written offline", { draftId: thread.id });
    await reloaded.operations.holdMessage!(reopened).cancel();
    await reloaded.operations.saveDraft!({ ...reopened, subject: "Edited again" });
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Edited again" });
  });

  it("a file uploaded in this composer does not stop a later offline save", async () => {
    const { server, save } = await opened();
    const file = { id: "upload-1", name: "a.pdf", sizeBytes: 10, contentType: "application/pdf" };
    rememberMailAttachmentFile(file.id, new File(["x"], "a.pdf", { type: "application/pdf" }));
    await save(input(server, "With a file", { attachments: [file] }));
    offline(server);
    await save(input(server, "Edited offline", { attachments: [file] }));
    const rows = await draftRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ subject: "Edited offline" });
  });

  it("an online save uploads a held file again: an earlier upload blob may have expired", async () => {
    const { server, save } = await opened();
    const file = { id: "upload-2", name: "a.pdf", sizeBytes: 10, contentType: "application/pdf" };
    rememberMailAttachmentFile(file.id, new File(["x"], "a.pdf", { type: "application/pdf" }));
    uploads.calls = 0;
    await save(input(server, "With a file", { attachments: [file] }));
    await save(input(server, "With a file, again", { attachments: [file] }));
    expect(uploads.calls).toBe(2);
  });
});

/**
 * @vitest-environment jsdom
 *
 * A draft opened from Drafts stands for the Email stored there: saving or sending it replaces that
 * Email, so a scheduled draft is never sent twice, and an edit keeps its time.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiThreadId } from "@/lib/api/wgw/mail-jmap-mapping";
import { createMailJmapSource } from "@/lib/api/wgw/mail-jmap-source";
import type { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { pendingMailWrites } from "@/lib/offline/mail/mail-outbox";
import { FakeMailServer } from "@/lib/offline/mail/mail-fake-jmap";
import type { MailSendInput } from "@/lib/models/mail-types";

const username = "source-user";
// Far ahead, so the fixture never turns into a time that has passed.
const later = "2099-12-24T09:00:00.000Z";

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

const input = (server: FakeMailServer, draftId: string, extra: Partial<MailSendInput> = {}) => ({
  accountId: server.accountId,
  to: [{ email: "bob@example.test" }],
  cc: [],
  bcc: [],
  subject: "Edited",
  html: "<p>Fixed.</p>",
  text: "Fixed.",
  attachments: [],
  draftId,
  ...extra,
});

describe("mail source: editing a stored draft", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  async function open() {
    const server = new FakeMailServer();
    const stored = server.add(new Date().toISOString(), {
      subject: "Typo",
      mailboxIds: { drafts: true },
      keywords: { $draft: true },
      sendAt: later,
    });
    const source = createMailJmapSource(clientFor(server));
    await source.load();
    const draftId = uiThreadId(server.accountId, stored.threadId, "drafts");
    return { server, source, stored, draftId };
  }

  const scheduled = (server: FakeMailServer) =>
    [...server.emails.values()].filter((email) => email.sendAt);

  it("sending an opened scheduled draft leaves nothing scheduled", async () => {
    const { server, source, stored, draftId } = await open();
    await source.operations.sendMessage?.(input(server, draftId));
    expect(server.emails.has(stored.id)).toBe(false);
    expect(scheduled(server)).toHaveLength(0);
  });

  it("rescheduling an opened scheduled draft keeps one scheduled message", async () => {
    const { server, source, stored, draftId } = await open();
    const again = "2099-12-25T09:00:00.000Z";
    await source.operations.sendMessage?.(input(server, draftId, { sendAt: again }));
    expect(server.emails.has(stored.id)).toBe(false);
    expect(scheduled(server).map((email) => email.sendAt)).toEqual([again]);
  });

  it("saving an opened scheduled draft replaces it and keeps its time", async () => {
    const { server, source, stored, draftId } = await open();
    await source.operations.saveDraft?.(input(server, draftId));
    expect(server.emails.has(stored.id)).toBe(false);
    const left = [...server.emails.values()];
    expect(left).toHaveLength(1);
    expect(left[0].subject).toBe("Edited");
    expect(left[0].sendAt).toBe(later);
  });

  it("saving an opened scheduled draft twice keeps one message with its time", async () => {
    const { server, source, draftId } = await open();
    await source.operations.saveDraft?.(input(server, draftId));
    await source.operations.saveDraft?.(input(server, draftId, { subject: "Again" }));
    const left = [...server.emails.values()];
    expect(left).toHaveLength(1);
    expect(left[0].sendAt).toBe(later);
  });

  it("a refused send later followed by another replaces the stored draft", async () => {
    const { server, source, draftId } = await open();
    await source.operations.saveDraft?.(input(server, draftId));
    server.failCreates = "invalidEmail";
    await expect(
      source.operations.sendMessage?.(input(server, draftId, { sendAt: later })),
    ).rejects.toBeDefined();
    server.failCreates = null;
    await source.operations.sendMessage?.(input(server, draftId, { sendAt: later }));
    expect(scheduled(server).map((email) => email.sendAt)).toEqual([later]);
  });

  it("a refused save leaves the stored scheduled draft as it was", async () => {
    const { server, source, stored, draftId } = await open();
    server.failCreates = "invalidEmail";
    await expect(source.operations.saveDraft?.(input(server, draftId))).rejects.toBeDefined();
    server.failCreates = null;
    expect(server.emails.has(stored.id)).toBe(true);
    expect(scheduled(server).map((email) => email.sendAt)).toEqual([later]);
  });

  it("a failed destroy of the replaced draft does not leave two scheduled messages", async () => {
    const { server, source, stored, draftId } = await open();
    server.failDestroys = "forbidden";
    await expect(source.operations.saveDraft?.(input(server, draftId))).rejects.toBeDefined();
    expect(server.emails.has(stored.id)).toBe(true);
    expect(scheduled(server)).toHaveLength(1);
  });

  it("discarding an opened scheduled draft leaves nothing scheduled", async () => {
    const { server, source, stored, draftId } = await open();
    await source.operations.deleteThreads?.([draftId]);
    await vi.waitFor(() => expect(server.emails.has(stored.id)).toBe(false));
    expect(scheduled(server)).toHaveLength(0);
  });
});

describe("mail source: a held send", () => {
  beforeEach(resetAll);
  afterEach(() => {
    vi.restoreAllMocks();
    return resetAll();
  });

  it("can be undone when storing it outlasts the hold", async () => {
    const server = new FakeMailServer();
    const client = clientFor(server);
    const source = createMailJmapSource(client);
    await source.load();
    const real = Date.now();
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real + skew);
    // Storing takes a minute, longer than the hold: the message id is chosen late in `storeSend`.
    const randomUUID = crypto.randomUUID.bind(crypto);
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      skew = 60_000;
      return randomUUID();
    });
    const held = source.operations.holdMessage!(input(server, ""));
    await held.cancel();
    expect(await pendingMailWrites(username)).toHaveLength(0);
  });

  it("sent while an autosave is in flight, replaces the draft that save stores", async () => {
    const server = new FakeMailServer();
    const client = clientFor(server);
    const answer = client.request.bind(client);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = true;
    client.request = (async (calls: Parameters<typeof server.call>[0]) => {
      const result = await answer(calls);
      // The save is stored on the server, but its answer is held back.
      if (held && calls.some(([name]) => name === "Email/set")) {
        held = false;
        await gate;
      }
      return result;
    }) as typeof client.request;
    const source = createMailJmapSource(client);
    await source.load();
    const draftId = "draft-1";
    const saving = source.operations.saveDraft!(input(server, draftId));
    await vi.waitFor(() => expect(held).toBe(false));
    const sending = source.operations.holdMessage!(input(server, draftId));
    release();
    await saving;
    await sending.release();
    await vi.waitFor(() => expect(server.submissions).toHaveLength(1));
    const left = [...server.emails.values()].filter((email) => email.keywords?.$draft);
    expect(left).toHaveLength(0);
  });
});

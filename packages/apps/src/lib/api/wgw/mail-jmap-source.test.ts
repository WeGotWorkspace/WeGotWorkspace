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
import { setDeviceProfile } from "@/lib/offline/core/storage-policy";
import { pendingMailWrites } from "@/lib/offline/mail/mail-outbox";
import { notePendingMailSend } from "@/lib/offline/mail/mail-pending-sends";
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

  it("replaces the draft an autosave still running stores, so none is left in Drafts", async () => {
    setDeviceProfile("own");
    const server = new FakeMailServer();
    const client = clientFor(server);
    const request = client.request.bind(client);
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let held = true;
    client.request = (async (...args: Parameters<typeof request>) => {
      if (held) await gate;
      return request(...args);
    }) as typeof client.request;
    const source = createMailJmapSource(client);
    held = false;
    await source.load();
    held = true;
    // The autosave's answer is still out when Send is pressed.
    const saving = source.operations.saveDraft!(input(server, "draft-1"));
    const send = source.operations.holdMessage!(input(server, "draft-1"));
    held = false;
    open();
    await saving;
    await send.release();
    expect(server.submissions).toHaveLength(1);
    const drafts = [...server.emails.values()].filter((email) => email.mailboxIds.drafts);
    expect(drafts).toHaveLength(0);
  });

  it("a leftover Send note does not wait on a draft of the same local id open here", async () => {
    setDeviceProfile("own");
    const server = new FakeMailServer();
    const source = createMailJmapSource(clientFor(server));
    await source.load();
    // Another page noted it; its local draft id happens to name the draft open here.
    notePendingMailSend(username, {
      input: { ...input(server, "draft-1"), subject: "Left over" },
      replaces: null,
      holdUntil: Date.now() - 1,
    });
    await source.operations.sendMessage!(input(server, "draft-1", { sendAt: later }));
    await vi.waitFor(() => expect(server.submissions).toHaveLength(1));
  });
});

describe("mail source: remote images", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it("asks Email/get for the signed remote images with every body", async () => {
    const server = new FakeMailServer();
    const stored = server.add(new Date().toISOString(), { subject: "Newsletter" });
    const client = clientFor(server);
    const bodyCalls: string[][] = [];
    const request = client.request.bind(client);
    client.request = (async (calls: [string, Record<string, unknown>, string][]) => {
      for (const [name, args] of calls) {
        const properties = args.properties as string[] | undefined;
        if (name === "Email/get" && properties?.includes("bodyValues")) bodyCalls.push(properties);
      }
      return request(calls as never);
    }) as typeof client.request;
    const source = createMailJmapSource(client);
    await source.load();
    await source.operations.loadThread?.(uiThreadId(server.accountId, stored.threadId, "inbox"));
    expect(bodyCalls.length).toBeGreaterThan(0);
    for (const properties of bodyCalls) expect(properties).toContain("remoteImages");
  });
});

describe("mail source: a warm start", () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  /** A mirror from an earlier visit, then a client whose connect waits until released. */
  async function warmDevice() {
    setDeviceProfile("own");
    const server = new FakeMailServer();
    server.add(new Date(Date.now() - 60_000).toISOString(), { subject: "Kept" });
    await createMailJmapSource(clientFor(server), { signedInUsername: () => username }).load();
    server.add(new Date().toISOString(), { subject: "New on the server" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const client = { ...clientFor(server), connect: () => gate } as unknown as JmapClient;
    return { client, release };
  }

  it("shows the signed-in user's mirror at once, then the server's mail", async () => {
    const { client, release } = await warmDevice();
    const source = createMailJmapSource(client, { signedInUsername: () => username });
    const updates: string[][] = [];
    source.subscribe((data) => updates.push(data.threads.map((thread) => thread.subject)));
    const first = await source.load();
    expect(first.threads.map((thread) => thread.subject)).toEqual(["Kept"]);
    release();
    await vi.waitFor(() => expect(updates.at(-1)?.sort()).toEqual(["Kept", "New on the server"]));
  });

  it("waits for the server when the mirror is someone else's", async () => {
    const { client, release } = await warmDevice();
    const source = createMailJmapSource(client, { signedInUsername: () => "someone-else" });
    let answered = false;
    const loading = source.load().then(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    release();
    await loading;
  });
});

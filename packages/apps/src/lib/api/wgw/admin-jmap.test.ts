/** @vitest-environment jsdom */
// The admin page over JMAP (#3231): one request per action after the session, a refusal keeps
// the server's sentence, code and the status the REST route answered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = [string, Record<string, unknown>, string];

const sent: { url: string; calls: Call[]; headers: Headers; long: boolean }[] = [];
let answer: (call: Call) => [string, unknown] = (call) => [call[0], {}];

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetch: vi.fn(async (url: string, init: RequestInit & { noResponseTimeout?: boolean }) => {
    if (url === "/jmap/session") {
      return Response.json({
        capabilities: { "urn:ietf:params:jmap:core": {}, "urn:wgw:jmap:admin": {} },
        primaryAccounts: { "urn:wgw:jmap:admin": "alice" },
        apiUrl: "/api/v1/jmap",
        state: "s1",
      });
    }
    if (url.startsWith("/jmap/download-tickets/")) {
      return Response.json({ url: "/api/v1/jmap/download/t1", expiresAt: "2026-12-31T00:00:00Z" });
    }
    const body = JSON.parse(String(init.body)) as { methodCalls: Call[] };
    sent.push({
      url,
      calls: body.methodCalls,
      headers: new Headers(init.headers),
      long: init.noResponseTimeout === true,
    });
    return Response.json({
      sessionState: "s1",
      methodResponses: body.methodCalls.map((call) => {
        const [name, args] = answer(call);
        return [name, args, call[2]];
      }),
    });
  }),
}));

const { startNativeDownload } = vi.hoisted(() => ({ startNativeDownload: vi.fn() }));
vi.mock("@/lib/api/wgw/drive-download-ticket", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/wgw/drive-download-ticket")>(
    "@/lib/api/wgw/drive-download-ticket",
  );
  return { ...actual, startNativeDownload };
});

import {
  deleteAdminBackup,
  downloadAdminBackup,
  fetchAdminJobProgress,
  fetchAdminPage,
  resetAdminJmapClientForTests,
  sendAdminMailDeliveryTest,
  startAdminJob,
  updateAdminSingleton,
} from "@/lib/api/wgw/admin-jmap";

describe("admin JMAP client", () => {
  beforeEach(() => {
    sent.length = 0;
    answer = (call) => [call[0], {}];
    resetAdminJmapClientForTests();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reads the whole admin page in one request", async () => {
    answer = ([name]) => {
      if (name === "AdminSettings/get") return [name, { list: [{ id: "singleton", appUrl: "" }] }];
      if (name === "AdminJob/get")
        return [name, { list: [{ id: "update", logLines: [] }, { id: "search_reindex" }] }];
      if (name === "AdminBackup/query") return [name, { ids: ["a.zip"], total: 1 }];
      return [name, { list: [{ id: "a.zip", name: "a.zip" }] }];
    };

    const page = await fetchAdminPage();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.calls.map((call) => call[0])).toEqual([
      "AdminSettings/get",
      "AdminJob/get",
      "AdminBackup/query",
      "AdminBackup/get",
    ]);
    expect(sent[0]?.calls[3]?.[1]).toMatchObject({
      "#ids": { resultOf: "bq", name: "AdminBackup/query", path: "/ids" },
    });
    expect(page.accountId).toBe("alice");
    expect(page.update.id).toBe("update");
    expect(page.searchReindex.id).toBe("search_reindex");
    expect(page.backups).toHaveLength(1);
  });

  it("asks only the progress properties of the update job", async () => {
    answer = ([name, args]) => [name, { list: [{ id: (args.ids as string[])[0] }] }];

    await fetchAdminJobProgress();

    const [update, search] = sent[0]?.calls ?? [];
    expect(update?.[1]).toMatchObject({
      ids: ["update"],
      properties: expect.arrayContaining(["inProgress"]),
    });
    expect(search?.[1]).toMatchObject({ ids: ["search_reindex"] });
    expect(search?.[1]).not.toHaveProperty("properties");
  });

  it("a refused settings write keeps the server's sentence, code and status", async () => {
    answer = ([name]) =>
      name === "AdminSettings/set"
        ? [
            name,
            {
              notUpdated: {
                singleton: {
                  type: "forbidden",
                  description: "The .env file is not writable.",
                  code: "env_not_writable",
                  status: 409,
                },
              },
            },
          ]
        : [name, { list: [{ id: "singleton" }] }];

    await expect(
      updateAdminSingleton("AdminSettings", { appUrl: "https://example.test" }),
    ).rejects.toMatchObject({
      message: "The .env file is not writable.",
      status: 409,
      code: "env_not_writable",
    });
  });

  it("a method error becomes the status the route answered", async () => {
    answer = () => ["error", { type: "rateLimit", description: "Too many test messages." }];

    await expect(sendAdminMailDeliveryTest({ to: "a@example.test" })).rejects.toMatchObject({
      status: 429,
      code: "rateLimit",
      message: "Too many test messages.",
    });
    expect(sent[0]?.calls[0]?.[1]).toEqual({ accountId: "alice", to: "a@example.test" });
  });

  it("starting a job is a long request and reads the job back", async () => {
    answer = ([name]) =>
      name === "AdminJob/set"
        ? [name, { created: { job: { id: "update" } } }]
        : [name, { list: [{ id: "update", inProgress: true }] }];

    const job = await startAdminJob({ kind: "update", action: "apply", version: "1.2.0" });

    expect(job.inProgress).toBe(true);
    expect(sent[0]?.long).toBe(true);
    expect(sent[0]?.headers.has("X-Wgw-Long-Request")).toBe(false);
    expect(sent[0]?.calls[0]?.[1]).toMatchObject({
      create: { job: { kind: "update", action: "apply", version: "1.2.0" } },
    });
  });

  it("a backup that is gone is a 404", async () => {
    answer = ([name]) => [name, { notDestroyed: { "a.zip": { type: "notFound" } } }];

    await expect(deleteAdminBackup("a.zip")).rejects.toMatchObject({ status: 404 });
  });

  it("downloads a backup through a ticket, natively", async () => {
    answer = ([name]) => [name, { list: [{ id: "a.zip", blobId: "ab-a.zip" }] }];

    await downloadAdminBackup("a.zip");

    expect(startNativeDownload).toHaveBeenCalledWith("/api/v1/jmap/download/t1", "a.zip");
  });

  it("a backup without a blob is refused before any ticket", async () => {
    answer = ([name]) => [name, { list: [{ id: "a.sql", blobId: null }] }];

    await expect(downloadAdminBackup("a.sql")).rejects.toMatchObject({ status: 400 });
    expect(startNativeDownload).not.toHaveBeenCalled();
  });
});

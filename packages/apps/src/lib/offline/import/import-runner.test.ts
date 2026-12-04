import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { simulateOrigin } from "@/lib/cross-tab/test-utils/simulated-origin";
import { memoryLocalStorage } from "@/lib/offline/drive/upload/drive-upload-fake-server.fixture";
import { JmapRequestError } from "@/lib/jmap-client";
import { ImportClientError } from "@/lib/offline/import/import-client";
import { MockImportServer } from "@/lib/offline/import/import-client-mock";
import { resetImportEventsForTests } from "@/lib/offline/import/import-events";
import { Importer, importRetryDelay } from "@/lib/offline/import/import-runner";
import {
  enqueueImportJob,
  readImportJob,
  readImportJobs,
  retryImportJob,
} from "@/lib/offline/import/import-store";
import {
  clearImportTestDb,
  FakeChunkedSend,
  IMPORT_TEST_USER as user,
  noPacer,
  vcardFile,
} from "@/lib/offline/import/import-test-helpers.fixture";

const online = vi.hoisted(() => ({ value: true }));

vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  readBrowserOnline: () => online.value,
  getConnectivitySnapshot: () => online.value,
}));

const target = { collectionId: "book-1", label: "Contacts" };

let server: MockImportServer;
let upload: FakeChunkedSend;
const importers: Importer[] = [];

function newImporter(tab = "tab-a", origin = simulateOrigin()): Importer {
  const importer = new Importer(user, {
    lock: createCrossTabLock(origin.tab(tab)),
    client: server,
    send: upload.send,
    session: async () => ({}) as never,
    pacer: noPacer,
  });
  importers.push(importer);
  return importer;
}

async function run(importer = newImporter()): Promise<Importer> {
  importer.wake();
  await importer.whenIdle();
  return importer;
}

async function queueVcard(count: number, name?: string): Promise<string> {
  return enqueueImportJob(user, {
    app: "contacts",
    kind: "vcard",
    target,
    files: [vcardFile(count, name)],
  });
}

describe("import queue importer (server steps)", () => {
  beforeEach(async () => {
    online.value = true;
    server = new MockImportServer();
    server.itemsPerStep = 10;
    upload = new FakeChunkedSend(server);
    vi.stubGlobal("localStorage", memoryLocalStorage());
    resetImportEventsForTests();
    await clearImportTestDb();
  });

  afterEach(async () => {
    await Promise.all(importers.splice(0).map((importer) => importer.stop()));
  });

  it("uploads the file, creates the job and steps until every card has a result", async () => {
    const id = await queueVcard(25);

    await run();

    const job = await readImportJob(user, id);
    expect(job).toMatchObject({
      status: "done",
      cursor: 25,
      total: 25,
      counts: { imported: 25, alreadyThere: 0, tooLarge: 0, failed: 0 },
      localCopy: false,
    });
    expect(server.calls.map((call) => call.name)).toEqual(["set", "step", "step", "step"]);
    expect(server.calls.filter((call) => call.name === "set")).toHaveLength(1);
  });

  it("keeps per-job result states: imported, already there, too large, failed", async () => {
    upload.partBytes = 10_000;
    const id = await queueVcard(4);
    // The fake upload registers all-imported; override the blob's per-item results.
    const originalSend = upload.send;
    const send = async (input: Parameters<typeof originalSend>[0]) => {
      const blobId = await originalSend(input);
      server.addBlob(blobId, ["imported", "alreadyThere", "tooLarge", "failed"]);
      return blobId;
    };
    const importer = new Importer(user, {
      lock: createCrossTabLock(simulateOrigin().tab("t")),
      client: server,
      send,
      session: async () => ({}) as never,
      pacer: noPacer,
    });
    importers.push(importer);

    await run(importer);

    expect(await readImportJob(user, id)).toMatchObject({
      status: "done",
      counts: { imported: 1, alreadyThere: 1, tooLarge: 1, failed: 1 },
      firstErrors: [{ index: 3 }],
    });
  });

  it("resumes an interrupted upload from the next part after a reload", async () => {
    const id = await queueVcard(12);
    const first = newImporter("tab-a");
    upload.afterPart = (count) => {
      if (count === 2) void first.stop(); // the tab closes mid-upload
    };

    first.wake();
    await first.whenIdle();
    expect(await readImportJob(user, id)).toMatchObject({ status: "queued" });
    expect(upload.partsSent).toEqual([0, 40]);

    upload.afterPart = undefined;
    await run(newImporter("tab-b")); // a reload: a fresh importer

    expect(new Set(upload.partsSent).size).toBe(upload.partsSent.length);
    expect(await readImportJob(user, id)).toMatchObject({ status: "done", cursor: 12 });
  });

  it("resumes with the next Import/step after a reload, without a second Import/set", async () => {
    const id = await queueVcard(30);
    const first = newImporter("tab-a");
    // Stop after the first step lands: the server steps are 10 items.
    let steps = 0;
    const original = server.step.bind(server);
    server.step = async (jobId) => {
      const state = await original(jobId);
      steps += 1;
      if (steps === 1) void first.stop();
      return state;
    };

    first.wake();
    await first.whenIdle();
    expect(await readImportJob(user, id)).toMatchObject({ cursor: 10 });

    server.step = original;
    await run(newImporter("tab-b"));

    expect(await readImportJob(user, id)).toMatchObject({ status: "done", cursor: 30 });
    expect(server.calls.filter((call) => call.name === "set")).toHaveLength(1);
  });

  it("sends no request while offline and starts the job when the device is back online", async () => {
    online.value = false;
    const id = await queueVcard(5);
    const importer = newImporter();

    await run(importer);
    expect(server.calls).toEqual([]);
    expect(upload.calls).toBe(0);
    expect(await readImportJob(user, id)).toMatchObject({ status: "queued" });

    online.value = true;
    importer.wake(); // what the `online` event does
    await vi.waitFor(async () => expect((await readImportJob(user, id))?.status).toBe("done"));
  });

  it("works from one tab at a time and the other tab takes over when the holder closes", async () => {
    const origin = simulateOrigin();
    let active = 0;
    let maxActive = 0;
    const original = server.step.bind(server);
    server.step = async (jobId) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      const state = await original(jobId);
      active -= 1;
      return state;
    };
    await queueVcard(40);
    const tabA = newImporter("a", origin);
    const tabB = newImporter("b", origin);

    tabA.wake();
    tabB.wake();
    await vi.waitFor(async () =>
      expect((await readImportJobs(user)).map((job) => job.status)).toEqual(["done"]),
    );
    await Promise.all([tabA.whenIdle(), tabB.whenIdle()]);

    expect(maxActive).toBe(1);
    expect(server.calls.filter((call) => call.name === "set")).toHaveLength(1);
  });

  it("fails with 'upload again' when the server forgot the job, and Retry uploads from the kept Blob", async () => {
    const id = await queueVcard(20);
    const original = server.step.bind(server);
    let expired = false;
    server.step = async (jobId) => {
      if (!expired) {
        expired = true;
        const state = await original(jobId);
        server.expire(jobId);
        return state;
      }
      return original(jobId);
    };

    const importer = await run();
    const failed = await readImportJob(user, id);
    expect(failed).toMatchObject({
      status: "failed",
      error: { code: "job_expired" },
      localCopy: true,
    });

    expect(await retryImportJob(user, id)).toBe(true);
    expect(await readImportJob(user, id)).toMatchObject({
      status: "queued",
      counts: { imported: 0 },
      cursor: 0,
    });
    await run(importer);

    expect(await readImportJob(user, id)).toMatchObject({ status: "done", cursor: 20 });
    expect(server.calls.filter((call) => call.name === "set")).toHaveLength(2);
  });

  it.each([
    ["forbidden", "forbidden"],
    ["missing", "target_missing"],
  ] as const)("stops and names the reason when the collection is %s", async (access, code) => {
    const id = await queueVcard(30);
    const original = server.step.bind(server);
    let steps = 0;
    server.step = async (jobId) => {
      steps += 1;
      if (steps === 2) server.targetAccess = access;
      return original(jobId);
    };

    await run();

    const job = await readImportJob(user, id);
    expect(job).toMatchObject({ status: "failed", error: { code }, cursor: 10 });
    // Created items stay: the counts of the first step are kept.
    expect(job?.counts.imported).toBe(10);
  });

  it("fails a file without importable items and releases its Blob", async () => {
    const id = await queueVcard(3);
    server.refuseSet = [new ImportClientError("no_items")];

    await run();

    expect(await readImportJob(user, id)).toMatchObject({
      status: "failed",
      error: { code: "no_items" },
      localCopy: false,
    });
    const { importBlobsTable } = await import("@/lib/offline/import/import-schema");
    const { importTestDb } = await import("@/lib/offline/import/import-test-helpers.fixture");
    expect(await importBlobsTable(importTestDb()).count()).toBe(0);
  });

  it("waits with Drive's backoff after a server hiccup and counts it", async () => {
    const id = await queueVcard(5);
    const original = server.step.bind(server);
    let failed = false;
    server.step = async (jobId) => {
      if (!failed) {
        failed = true;
        throw new JmapRequestError("Service Unavailable", { status: 503 });
      }
      return original(jobId);
    };
    const before = Date.now();

    await run();

    const job = await readImportJob(user, id);
    expect(job).toMatchObject({ status: "queued", transientFailures: 1 });
    expect(job!.retryAt! - before).toBeGreaterThanOrEqual(importRetryDelay(1) - 50);
    expect(job!.serverJobId).toBeDefined();
  });

  it("does not create a second server job when it resumes after a hiccup", async () => {
    const id = await queueVcard(5);
    const original = server.step.bind(server);
    let failed = false;
    server.step = async (jobId) => {
      if (!failed) {
        failed = true;
        throw new TypeError("Failed to fetch");
      }
      return original(jobId);
    };
    await run();
    await vi.waitFor(async () => expect((await readImportJob(user, id))?.retryAt).toBeDefined());
    const { patchImportJob } = await import("@/lib/offline/import/import-store");
    await patchImportJob(user, id, { clearRetryAt: true });

    await run();

    expect(await readImportJob(user, id)).toMatchObject({ status: "done" });
    expect(server.calls.filter((call) => call.name === "set")).toHaveLength(1);
  });

  it("goes through the background pacer before every request, one at a time", async () => {
    const calls: string[] = [];
    const pacer = {
      acquire: vi.fn(async () => void calls.push("acquire")),
      reportRateLimited: vi.fn(),
      reportSuccess: vi.fn(),
    };
    const importer = new Importer(user, {
      lock: createCrossTabLock(simulateOrigin().tab("t")),
      client: server,
      send: upload.send,
      session: async () => ({}) as never,
      pacer,
    });
    importers.push(importer);
    await queueVcard(25);

    await run(importer);

    // upload + set + 3 steps
    expect(pacer.acquire).toHaveBeenCalledTimes(5);
    expect(pacer.reportSuccess).toHaveBeenCalledTimes(5);
  });
});

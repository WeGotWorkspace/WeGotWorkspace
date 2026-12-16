import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { simulateOrigin } from "@/lib/cross-tab/test-utils/simulated-origin";
import { memoryLocalStorage } from "@/lib/offline/drive/upload/drive-upload-fake-server.fixture";
import { MockImportServer } from "@/lib/offline/import/import-client-mock";
import { resetImportEventsForTests } from "@/lib/offline/import/import-events";
import {
  registerImportKind,
  unregisterImportKindForTests,
  type ImportClientItemContext,
  type ImportClientItemOutcome,
} from "@/lib/offline/import/import-kinds";
import { Importer } from "@/lib/offline/import/import-runner";
import { enqueueImportJob, readImportJob } from "@/lib/offline/import/import-store";
import {
  clearImportTestDb,
  IMPORT_TEST_USER as user,
  noPacer,
} from "@/lib/offline/import/import-test-helpers.fixture";

const online = vi.hoisted(() => ({ value: true }));

vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  readBrowserOnline: () => online.value,
  getConnectivitySnapshot: () => online.value,
}));

const KIND = "test-notes";
const target = { collectionId: "notes-folder" };
const importers: Importer[] = [];
let handled: string[] = [];
let handler: (context: ImportClientItemContext) => Promise<ImportClientItemOutcome>;

function newImporter(): Importer {
  const importer = new Importer(user, {
    lock: createCrossTabLock(simulateOrigin().tab("t")),
    client: new MockImportServer(),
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

const files = (...names: string[]) => names.map((name) => new File([name], name));

describe("import queue importer (browser steps)", () => {
  beforeEach(async () => {
    online.value = true;
    handled = [];
    handler = async ({ fileName }) => {
      handled.push(fileName);
      return { result: "imported" };
    };
    registerImportKind(KIND, { shape: "client", runItem: (context) => handler(context) });
    vi.stubGlobal("localStorage", memoryLocalStorage());
    resetImportEventsForTests();
    await clearImportTestDb();
  });

  afterEach(async () => {
    unregisterImportKindForTests(KIND);
    await Promise.all(importers.splice(0).map((importer) => importer.stop()));
  });

  it("runs one browser step per file, in order, and counts each result", async () => {
    handler = async ({ fileName }) => {
      handled.push(fileName);
      if (fileName === "b.md") return { result: "failed", message: "Could not read b.md" };
      if (fileName === "c.md") return { result: "alreadyThere" };
      return { result: "imported" };
    };
    const id = await enqueueImportJob(user, {
      app: "notes",
      kind: KIND,
      target,
      files: files("a.md", "b.md", "c.md"),
    });

    await run();

    expect(handled).toEqual(["a.md", "b.md", "c.md"]);
    expect(await readImportJob(user, id)).toMatchObject({
      status: "done",
      cursor: 3,
      total: 3,
      counts: { imported: 1, alreadyThere: 1, tooLarge: 0, failed: 1 },
      firstErrors: [{ index: 1, label: "b.md", message: "Could not read b.md" }],
    });
  });

  it("resumes at the next file after a reload, without handling a file twice", async () => {
    const id = await enqueueImportJob(user, {
      app: "notes",
      kind: KIND,
      target,
      files: files("a.md", "b.md", "c.md"),
    });
    const first = newImporter();
    handler = async ({ fileName }) => {
      handled.push(fileName);
      if (fileName === "b.md") void first.stop(); // the tab closes after b.md
      return { result: "imported" };
    };

    first.wake();
    await first.whenIdle();
    expect(handled).toEqual(["a.md", "b.md"]);
    expect(await readImportJob(user, id)).toMatchObject({ cursor: 2 });

    handler = async ({ fileName }) => {
      handled.push(fileName);
      return { result: "imported" };
    };
    await run();

    expect(handled).toEqual(["a.md", "b.md", "c.md"]);
    expect(await readImportJob(user, id)).toMatchObject({
      status: "done",
      counts: { imported: 3 },
    });
  });

  it("counts a step that throws as that item failed and goes on", async () => {
    handler = async ({ fileName }) => {
      handled.push(fileName);
      if (fileName === "a.md") throw new Error("boom");
      return { result: "imported" };
    };
    const id = await enqueueImportJob(user, {
      app: "notes",
      kind: KIND,
      target,
      files: files("a.md", "b.md"),
    });

    await run();

    expect(await readImportJob(user, id)).toMatchObject({
      status: "done",
      counts: { imported: 1, failed: 1 },
    });
  });

  it("tries the same file again after a network hiccup instead of counting it failed", async () => {
    let first = true;
    handler = async ({ fileName }) => {
      if (fileName === "a.md" && first) {
        first = false;
        throw new TypeError("Failed to fetch");
      }
      handled.push(fileName);
      return { result: "imported" };
    };
    const id = await enqueueImportJob(user, {
      app: "notes",
      kind: KIND,
      target,
      files: files("a.md", "b.md"),
    });

    await run();

    expect(await readImportJob(user, id)).toMatchObject({
      status: "queued",
      cursor: 0,
      transientFailures: 0,
      counts: { failed: 0 },
    });
    expect(await readImportJob(user, id).then((job) => job?.retryAt)).toBeDefined();
  });

  it("starts no step while offline", async () => {
    online.value = false;
    await enqueueImportJob(user, { app: "notes", kind: KIND, target, files: files("a.md") });

    await run();

    expect(handled).toEqual([]);
  });

  it("fails a job of a kind this build does not know, without touching its file", async () => {
    unregisterImportKindForTests(KIND);
    const { importJobsTable } = await import("@/lib/offline/import/import-schema");
    const { importTestDb } = await import("@/lib/offline/import/import-test-helpers.fixture");
    // A job left by a newer build.
    await importJobsTable(importTestDb()).put({
      id: "old",
      app: "notes",
      kind: "from-the-future",
      shape: "client",
      target,
      fileName: "a.md",
      size: 1,
      mimeType: "text/markdown",
      status: "queued",
      createdAt: 1,
      updatedAt: 1,
      cursor: 0,
      counts: { imported: 0, alreadyThere: 0, tooLarge: 0, failed: 0 },
      firstErrors: [],
      fileCount: 1,
      localCopy: true,
      bytesDone: 0,
      transientFailures: 0,
    });

    await run();

    expect(await readImportJob(user, "old")).toMatchObject({
      status: "failed",
      error: { code: "unknown_kind" },
    });
  });
});

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { countDiscardedUnfinishedImports } from "@/lib/offline/core/offline-wipe";
import { memoryLocalStorage } from "@/lib/offline/drive/upload/drive-upload-fake-server.fixture";
import {
  resetImportEventsForTests,
  onImportQueueChanged,
} from "@/lib/offline/import/import-events";
import { importerLockName } from "@/lib/offline/import/import-lock-name";
import { importBlobsTable } from "@/lib/offline/import/import-schema";
import {
  clearFinishedImportJobs,
  countUnfinishedImportJobs,
  enqueueImportJob,
  failImportJob,
  ImportEnqueueError,
  readImportJob,
  readImportJobs,
  removeImportJob,
} from "@/lib/offline/import/import-store";
import {
  importJobsOfApp,
  readImportQueueSnapshot,
  subscribeImportQueue,
} from "@/lib/offline/import/import-subscription";
import {
  clearImportTestDb,
  importTestDb,
  IMPORT_TEST_USER as user,
  vcardFile,
} from "@/lib/offline/import/import-test-helpers.fixture";

const target = { collectionId: "book-1" };
const enqueue = (app: string, kind = "vcard") =>
  enqueueImportJob(user, { app, kind, target, files: [vcardFile(2)] });

describe("import queue store", () => {
  beforeEach(async () => {
    vi.stubGlobal("localStorage", memoryLocalStorage());
    resetImportEventsForTests();
    await clearImportTestDb();
  });

  it("keeps the job row and the file Blob on the device until the job is removed", async () => {
    const id = await enqueue("contacts");

    expect(await readImportJob(user, id)).toMatchObject({
      app: "contacts",
      kind: "vcard",
      shape: "server",
      target,
      fileName: "contacts.vcf",
      status: "queued",
      localCopy: true,
      counts: { imported: 0, alreadyThere: 0, tooLarge: 0, failed: 0 },
    });
    expect(await importBlobsTable(importTestDb()).count()).toBe(1);

    await removeImportJob(user, id);
    expect(await importBlobsTable(importTestDb()).count()).toBe(0);
    expect(await readImportJobs(user)).toEqual([]);
  });

  it("refuses an unknown kind, an empty file list, and several files for a server kind", async () => {
    await expect(enqueue("contacts", "nope")).rejects.toBeInstanceOf(ImportEnqueueError);
    await expect(
      enqueueImportJob(user, { app: "contacts", kind: "vcard", target, files: [] }),
    ).rejects.toBeInstanceOf(ImportEnqueueError);
    await expect(
      enqueueImportJob(user, {
        app: "contacts",
        kind: "vcard",
        target,
        files: [vcardFile(1), vcardFile(1)],
      }),
    ).rejects.toBeInstanceOf(ImportEnqueueError);
  });

  it("names the importer lock per account, apart from Drive's uploader lock", () => {
    expect(importerLockName("Ada ")).toBe("wgw-importer:ada");
  });

  it("counts and lists only one app's jobs for its Import item", async () => {
    await enqueue("contacts");
    await enqueue("calendar", "ics-events");

    expect(await countUnfinishedImportJobs(user, "contacts")).toBe(1);
    expect(await countUnfinishedImportJobs(user, "tasks")).toBe(0);
    expect(await countUnfinishedImportJobs(user)).toBe(2);
    const snapshot = await readImportQueueSnapshot(user);
    expect(importJobsOfApp(snapshot, "calendar").map((job) => job.kind)).toEqual(["ics-events"]);
  });

  it("clears finished jobs of one app when the person leaves its view", async () => {
    const contacts = await enqueue("contacts");
    const calendar = await enqueue("calendar", "ics-events");
    const running = await enqueue("contacts");
    for (const id of [contacts, calendar]) {
      const job = (await readImportJob(user, id))!;
      await failImportJob(user, job, { code: "no_items", message: "Nothing" });
    }

    expect(await clearFinishedImportJobs(user, "contacts")).toBe(1);

    expect((await readImportJobs(user)).map((job) => job.id).sort()).toEqual(
      [calendar, running].sort(),
    );
  });

  it("counts unfinished imports for the sign-out confirm, a retryable failure included", async () => {
    const queued = await enqueue("contacts");
    const noItems = await enqueue("contacts");
    await failImportJob(user, (await readImportJob(user, noItems))!, {
      code: "no_items",
      message: "Nothing",
    });
    const forbidden = await enqueue("contacts");
    await failImportJob(
      user,
      (await readImportJob(user, forbidden))!,
      { code: "forbidden", message: "No access" },
      { keepFiles: true },
    );

    expect(queued).toBeDefined();
    expect(await countDiscardedUnfinishedImports()).toBe(2);
  });

  it("tells every tab and the live snapshot when the queue changes", async () => {
    const changed = vi.fn();
    const stop = onImportQueueChanged(user, changed);
    const snapshots: number[] = [];
    const unsubscribe = subscribeImportQueue(user, (snapshot) =>
      snapshots.push(snapshot.jobs.length),
    );
    await vi.waitFor(() => expect(snapshots).toContain(0));

    await enqueue("contacts");

    expect(changed).toHaveBeenCalled();
    await vi.waitFor(() => expect(snapshots.at(-1)).toBe(1));
    stop();
    unsubscribe();
  });
});

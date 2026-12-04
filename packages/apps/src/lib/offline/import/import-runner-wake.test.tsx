import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { simulateOrigin } from "@/lib/cross-tab/test-utils/simulated-origin";
import { MockImportServer } from "@/lib/offline/import/import-client-mock";
import { resetImportEventsForTests } from "@/lib/offline/import/import-events";
import { Importer } from "@/lib/offline/import/import-runner";
import { enqueueImportJob, readImportJob } from "@/lib/offline/import/import-store";
import {
  clearImportTestDb,
  FakeChunkedSend,
  IMPORT_TEST_USER as user,
  noPacer,
  vcardFile,
} from "@/lib/offline/import/import-test-helpers.fixture";

let importer: Importer | null = null;

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value });
}

describe("importer wake events", () => {
  beforeEach(async () => {
    resetImportEventsForTests();
    await clearImportTestDb();
  });

  afterEach(async () => {
    await importer?.stop();
    importer = null;
    setOnline(true);
  });

  it.each(["online", "pageshow"])(
    "holds a job queued while offline and starts it on `%s`",
    async (eventName) => {
      setOnline(false);
      const server = new MockImportServer();
      const upload = new FakeChunkedSend(server);
      upload.items = 3;
      importer = new Importer(user, {
        lock: createCrossTabLock(simulateOrigin().tab("t")),
        client: server,
        send: upload.send,
        session: async () => ({}) as never,
        pacer: noPacer,
      });
      const id = await enqueueImportJob(user, {
        app: "contacts",
        kind: "vcard",
        target: { collectionId: "book" },
        files: [vcardFile(3)],
      });

      importer.wake();
      await importer.whenIdle();
      expect(server.calls).toEqual([]);
      expect(upload.calls).toBe(0);
      expect((await readImportJob(user, id))?.status).toBe("queued");

      setOnline(true);
      window.dispatchEvent(new Event(eventName));
      // jsdom cannot hand a Blob back from IndexedDB, so the start is what counts here;
      // the full run is covered by the node tests.
      await vi.waitFor(() => expect(upload.calls).toBe(1));
    },
  );
});

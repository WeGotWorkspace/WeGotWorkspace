import "fake-indexeddb/auto";
import { execFileSync } from "node:child_process";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { simulateOrigin } from "@/lib/cross-tab/test-utils/simulated-origin";
import { memoryLocalStorage } from "@/lib/offline/drive/upload/drive-upload-fake-server.fixture";
import { resetImportEventsForTests } from "@/lib/offline/import/import-events";
import { Importer } from "@/lib/offline/import/import-runner";
import { enqueueImportJob, readImportJob, retryImportJob } from "@/lib/offline/import/import-store";
import { clearImportTestDb, noPacer } from "@/lib/offline/import/import-test-helpers.fixture";

/**
 * Opt-in live check of the client queue against a real API that serves
 * `urn:wgw:jmap:import` (Epic #2388). Not part of the normal suite: it runs
 * only with WGW_IMPORT_LIVE_API (API root incl. /api/v1) and the account's
 * credentials, plus WGW_IMPORT_LIVE_DB (the API's sqlite file, to count cards
 * and to age a job the way the server sweep would).
 *
 *   WGW_IMPORT_LIVE_API=http://127.0.0.1:9290/api/v1 WGW_IMPORT_LIVE_USER=admin \
 *   WGW_IMPORT_LIVE_PASSWORD=… WGW_IMPORT_LIVE_DB=/path/db.sqlite \
 *   pnpm --dir packages/apps exec vitest run src/lib/offline/import/import-live.test.ts
 */
const API = process.env.WGW_IMPORT_LIVE_API ?? "";
const USER = process.env.WGW_IMPORT_LIVE_USER ?? "admin";
const PASSWORD = process.env.WGW_IMPORT_LIVE_PASSWORD ?? "";
const DB = process.env.WGW_IMPORT_LIVE_DB ?? "";
const CARDS = Number(process.env.WGW_IMPORT_LIVE_CARDS ?? 6000);

const net = vi.hoisted(() => ({
  online: true,
  token: "",
  requests: [] as Array<{ method: string; path: string; body?: string }>,
  inFlight: 0,
  maxInFlight: 0,
  /** Called before each request is sent; a scenario hooks in here. */
  before: undefined as undefined | ((path: string) => void),
}));

vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  readBrowserOnline: () => net.online,
  getConnectivitySnapshot: () => net.online,
}));

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch: async (path: string, init: RequestInit & { onUploadProgress?: unknown } = {}) => {
    if (!net.online) throw new TypeError("Failed to fetch");
    net.before?.(path);
    const { onUploadProgress: _ignored, ...rest } = init;
    const headers = new Headers(rest.headers);
    headers.set("Authorization", `Bearer ${net.token}`);
    const method = (rest.method ?? "GET").toUpperCase();
    const body = typeof rest.body === "string" ? rest.body : undefined;
    net.requests.push({ method, path, ...(body ? { body } : {}) });
    net.inFlight += 1;
    net.maxInFlight = Math.max(net.maxInFlight, net.inFlight);
    try {
      return await fetch(`${API}${path}`, { ...rest, headers });
    } finally {
      net.inFlight -= 1;
    }
  },
}));

const sqlite = (sql: string) => execFileSync("sqlite3", [DB, sql], { encoding: "utf8" }).trim();
const cardCount = () => Number(sqlite("select count(*) from cards"));
const importCalls = (name: string) =>
  net.requests.filter((r) => r.path.endsWith("/jmap") && r.body?.includes(`"${name}"`)).length;

let run = 0;
/** A vCard file with `count` cards of its own UIDs, plus one oversized and one broken card. */
function vcards(count: number, extra = true): File {
  run += 1;
  const tag = `live${Date.now().toString(36)}${run}`;
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const lines = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      // Every fifth card has no UID: it gets a seeded one from its text.
      ...(i % 5 === 0 ? [] : [`UID:${tag}-${i}`]),
      `FN:Live ${tag} ${i}`,
      `N:${tag};Live ${i};;;`,
      `EMAIL:live-${tag}-${i}@example.test`,
      "END:VCARD",
    ];
    parts.push(lines.join("\r\n") + "\r\n");
  }
  if (extra) {
    // Over the per-item cap (512 KiB): counted as too large, siblings go on.
    parts.push(
      `BEGIN:VCARD\r\nVERSION:4.0\r\nUID:${tag}-big\r\nFN:Big\r\nNOTE:${"x".repeat(600 * 1024)}\r\nEND:VCARD\r\n`,
    );
  }
  return new File(parts, `live-${tag}.vcf`, { type: "text/vcard" });
}

const importers: Importer[] = [];
function importer(tab = "tab-a", origin = simulateOrigin()): Importer {
  const created = new Importer(USER, {
    lock: createCrossTabLock(origin.tab(tab)),
    pacer: noPacer,
  });
  importers.push(created);
  return created;
}

function queue(file: File): Promise<string> {
  return enqueueImportJob(USER, {
    app: "contacts",
    kind: "vcard",
    target: { collectionId: "default" },
    files: [file],
  });
}

async function finish(id: string, worker: Importer): Promise<void> {
  worker.wake();
  await vi.waitFor(
    async () => expect((await readImportJob(USER, id))?.status).toMatch(/done|failed/),
    {
      timeout: 240_000,
      interval: 250,
    },
  );
  await worker.whenIdle();
}

describe.skipIf(!API || !PASSWORD || !DB)(
  "import queue against the real server",
  { timeout: 300_000 },
  () => {
    beforeAll(async () => {
      const res = await fetch(`${API}/auth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: USER, password: PASSWORD }),
      });
      net.token = ((await res.json()) as { access_token: string }).access_token;
      expect(net.token).not.toBe("");
    });

    beforeEach(async () => {
      net.online = true;
      net.requests = [];
      net.inFlight = 0;
      net.maxInFlight = 0;
      net.before = undefined;
      vi.stubGlobal("localStorage", memoryLocalStorage());
      resetImportEventsForTests();
      await clearImportTestDb();
    });

    afterEach(async () => {
      await Promise.all(importers.splice(0).map((each) => each.stop()));
    });

    it("imports a large file in steps, then a repeat of the same file is all already there", async () => {
      const file = vcards(CARDS);
      const before = cardCount();
      const id = await queue(file);

      await finish(id, importer());

      const first = (await readImportJob(USER, id))!;
      console.log(
        "first import",
        JSON.stringify({
          steps: importCalls("Import/step"),
          ...first.counts,
          total: first.total,
          errors: first.firstErrors.length,
        }),
      );
      expect(first.status).toBe("done");
      expect(first.total).toBe(CARDS + 1);
      expect(first.counts).toMatchObject({ imported: CARDS, tooLarge: 1, failed: 0 });
      expect(cardCount() - before).toBe(CARDS);
      expect(importCalls("Import/set")).toBe(1);
      expect(importCalls("Import/step")).toBeGreaterThan(1);

      const again = await queue(file);
      await finish(again, importer("tab-b"));
      const second = (await readImportJob(USER, again))!;
      console.log("repeat import", JSON.stringify(second.counts));
      expect(second.status).toBe("done");
      expect(second.counts).toMatchObject({ imported: 0, alreadyThere: CARDS, tooLarge: 1 });
      expect(cardCount() - before).toBe(CARDS);
    });

    it("resumes after a reload mid-import without a second Import/set or a duplicate", async () => {
      const before = cardCount();
      const id = await queue(vcards(CARDS, false));
      const first = importer("tab-a");
      let steps = 0;
      net.before = (path) => {
        if (path.endsWith("/jmap") && ++steps === 4) void first.stop(); // after set + 2 steps
      };

      first.wake();
      await first.whenIdle();
      const partial = (await readImportJob(USER, id))!;
      console.log(
        "after the tab closed",
        JSON.stringify({ cursor: partial.cursor, total: partial.total, status: partial.status }),
      );
      expect(partial.cursor).toBeGreaterThan(0);
      expect(partial.cursor).toBeLessThan(CARDS);
      net.before = undefined;

      await finish(id, importer("tab-b"));

      const job = (await readImportJob(USER, id))!;
      expect(job).toMatchObject({ status: "done", counts: { imported: CARDS, alreadyThere: 0 } });
      expect(cardCount() - before).toBe(CARDS);
      expect(importCalls("Import/set")).toBe(1);
    });

    it("sends nothing while offline and continues when the device is back", async () => {
      const before = cardCount();
      const id = await queue(vcards(CARDS, false));
      const worker = importer();
      let steps = 0;
      net.before = (path) => {
        if (path.endsWith("/jmap") && ++steps === 3) net.online = false;
      };

      worker.wake();
      await worker.whenIdle();
      const paused = (await readImportJob(USER, id))!;
      const sent = net.requests.length;
      expect(paused.status).toBe("queued");
      expect(paused.cursor).toBeLessThan(CARDS);
      worker.wake();
      await worker.whenIdle();
      expect(net.requests.length).toBe(sent);
      console.log("offline: requests while offline after pause", net.requests.length - sent);

      net.online = true;
      net.before = undefined;
      await finish(id, worker);

      expect((await readImportJob(USER, id))!.counts.imported).toBe(CARDS);
      expect(cardCount() - before).toBe(CARDS);
      expect(importCalls("Import/set")).toBe(1);
    });

    it("runs one importer at a time across two tabs", async () => {
      const origin = simulateOrigin();
      const before = cardCount();
      const id = await queue(vcards(CARDS, false));
      const tabA = importer("a", origin);
      const tabB = importer("b", origin);

      tabA.wake();
      tabB.wake();
      await vi.waitFor(async () => expect((await readImportJob(USER, id))?.status).toBe("done"), {
        timeout: 240_000,
        interval: 250,
      });
      await Promise.all([tabA.whenIdle(), tabB.whenIdle()]);

      expect(net.maxInFlight).toBe(1);
      expect(importCalls("Import/set")).toBe(1);
      expect(cardCount() - before).toBe(CARDS);
    });

    it("fails with 'upload again' when the server swept the job, and Retry finishes it", async () => {
      const before = cardCount();
      const id = await queue(vcards(CARDS, false));
      const worker = importer();
      let steps = 0;
      net.before = (path) => {
        if (path.endsWith("/jmap") && ++steps === 3) {
          // The job's time is up on the server (what the sweep removes).
          sqlite("update import_jobs set expires_at = '2000-01-01 00:00:00'");
          sqlite("delete from import_jobs");
        }
      };

      await finish(id, worker);

      const failed = (await readImportJob(USER, id))!;
      console.log(
        "swept",
        JSON.stringify({ status: failed.status, error: failed.error, cursor: failed.cursor }),
      );
      expect(failed).toMatchObject({
        status: "failed",
        error: { code: "job_expired" },
        localCopy: true,
      });
      const created = cardCount() - before;
      expect(created).toBeGreaterThan(0);
      expect(created).toBeLessThan(CARDS);
      net.before = undefined;

      expect(await retryImportJob(USER, id)).toBe(true);
      await finish(id, worker);

      const done = (await readImportJob(USER, id))!;
      console.log("retry after sweep", JSON.stringify(done.counts));
      expect(done.status).toBe("done");
      expect(done.counts.imported + done.counts.alreadyThere).toBe(CARDS);
      expect(done.counts.alreadyThere).toBeGreaterThanOrEqual(created);
      expect(cardCount() - before).toBe(CARDS);
    });
  },
);

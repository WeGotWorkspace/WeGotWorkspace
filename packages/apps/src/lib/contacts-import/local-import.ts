/**
 * Spike (#2388 direction): vCard import that is local-first. The file is
 * parsed in a worker, every card is written to this device as a `pendingSync`
 * create (a deterministic local id from its UID, so a re-import adds nothing),
 * and the outbox gets ONE `createBatch` row per chunk. The normal outbox flush
 * (see `batch-send.ts`) then sends the chunks, paced, one request at a time.
 */
import {
  contactsCardsTable,
  type OfflineContactCardRow,
} from "@/lib/offline/contacts/contacts-schema";
import { CONTACTS_DOMAIN } from "@/lib/offline/contacts/contacts-schema";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { getContactsSyncRunner } from "@/lib/offline/contacts/contacts-hybrid-operations";
import {
  contactsImportStore,
  bumpRecord,
  dbFor,
  emptyRecord,
  IMPORT_RECORD_KEY,
  IMPORT_SOURCE_KEY,
  readImportRecord,
  type LocalImportRecord,
} from "./import-record";
import { normalizeContactUidForMatch } from "./vcard-to-jscontact";
import { sha256Base64Url } from "./sha256";
import { notifyImportProgress } from "./notify";
import { commitChunk, finishIfDrained } from "@/lib/local-import/commit-chunk";
import type { WorkerIn } from "./import-worker";
import { runVcardParse, type WorkerItem, type WorkerOut } from "./vcard-parse-run";

/** Cards per chunk = per IndexedDB transaction = per outbox row = per ContactCard/set (server maxObjectsInSet is 200). */
export const IMPORT_CHUNK_CARDS = 200;

export type LocalImportTimings = {
  readMs: number;
  splitMs: number;
  convertMs: number;
  /** Time on the main thread inside IndexedDB writes. */
  writeMs: number;
  /** Wall clock from start to the first chunk committed. */
  firstChunkMs: number;
  /** Wall clock from start to the last chunk committed. */
  totalSaveMs: number;
  /** Longest single main-thread block we caused (one chunk write incl. JSON.stringify). */
  longestChunkMs: number;
  existingScanMs: number;
};

export type StartLocalImportOptions = {
  username: string;
  file?: File;
  /** Resume from the saved source text. */
  text?: string;
  addressBookId: string;
  recordId?: string;
  onFirstChunk?: () => void;
  onChunk?: (record: LocalImportRecord) => void;
  /** Overrides for measurement runs. */
  chunkSize?: number;
};

export function localImportEnabled(): boolean {
  try {
    return window.localStorage.getItem("wgw.spike.localFirstImport") === "1";
  } catch {
    return false;
  }
}

export function localCardId(key: string): string {
  return `local-${sha256Base64Url(key, 12)}`;
}

function spikeLog(...args: unknown[]): void {
  (window as unknown as { __importLog?: unknown[][] }).__importLog ??= [];
  (window as unknown as { __importLog: unknown[][] }).__importLog.push([Date.now(), ...args]);
}

/** UIDs already on this device in the book, by the server's match key. */
async function existingKeys(username: string, addressBookId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  const table = contactsCardsTable(dbFor(username));
  await table
    .where("addressBookId")
    .equals(addressBookId)
    .each((row) => {
      // The uid is near the front of the JSON; avoid a full parse of every stored card.
      const m = /"uid":"((?:[^"\\]|\\.)*)"/.exec(row.data);
      if (m) keys.add(normalizeContactUidForMatch(JSON.parse(`"${m[1]}"`) as string));
    });
  return keys;
}

function createBody(card: Record<string, unknown>, addressBookId: string): Record<string, unknown> {
  const body = { ...card };
  delete body.id;
  delete body.etag;
  delete body.memberCardIds;
  body.addressBookIds = { [addressBookId]: true };
  return body;
}

function newRows(
  items: WorkerItem[],
  seen: Set<string>,
  addressBookId: string,
  counters: { skipped: number; failedLocal: number },
): { rows: OfflineContactCardRow[]; ids: string[] } {
  const rows: OfflineContactCardRow[] = [];
  const ids: string[] = [];
  const now = Date.now();
  for (const item of items) {
    if (seen.has(item.key)) {
      counters.skipped += 1;
      continue;
    }
    seen.add(item.key);
    const id = localCardId(item.key);
    if (item.error || !item.card) {
      // Not convertible on this device (#162 limits): keep a stub so the person sees it failed.
      counters.failedLocal += 1;
      const stub = {
        "@type": "Card",
        version: "1.0",
        id,
        uid: item.uid,
        state: `local-state-${id}`,
        addressBookIds: { [addressBookId]: true },
        name: { "@type": "Name", full: item.name || item.uid || "Unreadable contact" },
      };
      rows.push({
        id,
        addressBookId,
        data: JSON.stringify(stub),
        pendingSync: true,
        updatedAt: now,
        syncError: item.error ?? "invalid",
      });
      continue;
    }
    const optimistic = { ...createBody(item.card, addressBookId), id, state: `local-state-${id}` };
    rows.push({
      id,
      addressBookId,
      data: JSON.stringify(optimistic),
      pendingSync: true,
      updatedAt: now,
    });
    ids.push(id);
  }
  return { rows, ids };
}

export async function startLocalImport(opts: StartLocalImportOptions): Promise<LocalImportTimings> {
  const { username, addressBookId } = opts;
  const db = dbFor(username);
  const cards = contactsCardsTable(db);
  const t0 = performance.now();
  const timings: LocalImportTimings = {
    readMs: 0,
    splitMs: 0,
    convertMs: 0,
    writeMs: 0,
    firstChunkMs: 0,
    totalSaveMs: 0,
    longestChunkMs: 0,
    existingScanMs: 0,
  };

  // Persist the source first: a reload mid-way resumes from it (re-reading is idempotent by UID).
  let sourceText = opts.text;
  if (!sourceText && opts.file) {
    sourceText = await opts.file.text();
    await db.meta.put({ key: IMPORT_SOURCE_KEY, value: sourceText });
  }

  const s0 = performance.now();
  const seen = await existingKeys(username, addressBookId);
  timings.existingScanMs = performance.now() - s0;

  const groups: WorkerItem[] = [];
  let first = true;
  let recordId = opts.recordId ?? crypto.randomUUID();
  const counters = { skipped: 0, failedLocal: 0 };

  const writeChunk = async (items: WorkerItem[]): Promise<void> => {
    const w0 = performance.now();
    const { rows, ids } = newRows(items, seen, addressBookId, counters);
    await commitChunk({
      db,
      store: contactsImportStore,
      table: cards,
      outboxDomain: CONTACTS_DOMAIN,
      importId: recordId,
      rows,
      sendIds: ids,
      counters,
      first,
    });
    counters.failedLocal = 0;
    counters.skipped = 0;
    const ms = performance.now() - w0;
    timings.writeMs += ms;
    timings.longestChunkMs = Math.max(timings.longestChunkMs, ms);
    if (first) {
      first = false;
      timings.firstChunkMs = performance.now() - t0;
      opts.onFirstChunk?.();
    }
    notifyImportProgress(username);
    opts.onChunk?.((await readImportRecord(username))!);
    // Sync overlaps writing: one extra flush after the in-flight one covers rows written meanwhile.
    if (readBrowserOnline()) void getContactsSyncRunner(username).flushAfterWrite();
  };

  /** One message of the parser (from the worker or from the inline fallback); resolves when ready for the next. */
  const handle = async (m: WorkerOut): Promise<void> => {
    if (m.type === "total") {
      timings.readMs = m.readMs;
      timings.splitMs = m.splitMs;
      const existing = await readImportRecord(username);
      if (existing && existing.id === recordId && existing.phase === "saving") {
        // Resumed: keep its counters; the total is the same file.
      } else {
        recordId = opts.recordId ?? crypto.randomUUID();
        await db.meta.put({
          key: IMPORT_RECORD_KEY,
          value: JSON.stringify(
            emptyRecord(recordId, opts.file?.name ?? "import.vcf", addressBookId, m.total),
          ),
        });
      }
    } else if (m.type === "chunk") {
      groups.push(...m.items.filter((i) => i.isGroup));
      await writeChunk(m.items.filter((i) => !i.isGroup));
    } else {
      timings.convertMs = m.convertMs;
      // Groups last, so their members already exist on the server when they are created.
      for (let i = 0; i < groups.length; i += IMPORT_CHUNK_CARDS) {
        await writeChunk(groups.slice(i, i + IMPORT_CHUNK_CARDS));
      }
    }
  };
  const chunkSize = opts.chunkSize ?? IMPORT_CHUNK_CARDS;

  const viaWorker = (): Promise<"ok" | "unavailable"> =>
    new Promise((resolve, reject) => {
      let worker: Worker;
      let gotMessage = false;
      try {
        worker = new Worker(new URL("./import-worker.ts", import.meta.url), { type: "module" });
      } catch {
        resolve("unavailable");
        return;
      }
      const finish = (fn: () => void) => {
        worker.terminate();
        fn();
      };
      // The worker script could not be loaded (offline from a cold start): nothing was parsed yet.
      worker.onerror = (e) =>
        finish(() => (gotMessage ? reject(new Error(e.message)) : resolve("unavailable")));
      worker.onmessage = async (event: MessageEvent<WorkerOut>) => {
        gotMessage = true;
        try {
          await handle(event.data);
          if (event.data.type === "done") finish(() => resolve("ok"));
          else worker.postMessage({ type: "ack" } satisfies WorkerIn);
        } catch (error) {
          finish(() => reject(error));
        }
      };
      worker.postMessage({
        type: "start",
        ...(sourceText ? { text: sourceText } : { file: opts.file }),
        chunkSize,
      } satisfies WorkerIn);
    });

  if ((await viaWorker()) === "unavailable") {
    spikeLog("worker unavailable: parsing on the main thread in chunks");
    await runVcardParse(
      sourceText ? { text: sourceText } : { file: opts.file },
      chunkSize,
      async (m) => {
        await handle(m);
        // Let the page paint and handle input between chunks.
        await new Promise<void>((r) => setTimeout(r, 0));
      },
    );
  }

  timings.totalSaveMs = performance.now() - t0;
  await db.transaction("rw", db.meta, async () => {
    await bumpRecord(db, (r) => {
      r.phase = "syncing";
      r.savedAt = Date.now();
    });
    await db.meta.delete(IMPORT_SOURCE_KEY);
  });
  // A re-import where every card was already here queues nothing: it is done at once.
  await finishIfDrained(db, contactsImportStore, CONTACTS_DOMAIN, username);
  spikeLog("saved", timings);
  if (readBrowserOnline()) void getContactsSyncRunner(username).flushAfterWrite();
  return timings;
}

/**
 * After a reload: finish an import that was still parsing/writing (from the
 * saved source), and restart the flush for one that was still sending.
 * Only one tab does it (Web Lock); the others just show the progress.
 */
export async function resumeLocalImport(
  username: string,
  addressBookFallback?: string,
): Promise<void> {
  const db = dbFor(username);
  const record = await readImportRecord(username);
  if (!record || record.phase === "done") return;
  const run = async () => {
    if (record.phase === "saving") {
      const src = await db.meta.get(IMPORT_SOURCE_KEY);
      if (src) {
        await startLocalImport({
          username,
          text: src.value,
          addressBookId: record.containerId || addressBookFallback || "",
          recordId: record.id,
        });
      }
    } else if (readBrowserOnline()) {
      void getContactsSyncRunner(username).flush();
    }
  };
  if (typeof navigator !== "undefined" && navigator.locks) {
    await navigator.locks.request(
      `wgw-local-import:${username}`,
      { ifAvailable: true },
      async (lock) => {
        if (lock) await run();
      },
    );
  } else {
    await run();
  }
}

/**
 * vCard import that is local-first (Epic #2388). The file is read losslessly (see
 * `lib/local-import/vcard`), parsed in a worker, and every piece of it is written to this device:
 * a readable card as a `pendingSync` create (a deterministic local id from its UID, so a
 * re-import adds nothing), an unreadable one as a visible error card that keeps its source text.
 * The outbox gets ONE `createBatch` row per chunk; the normal flush (`batch-send.ts`) sends the
 * chunks, paced, one request at a time. `importReport` says whether the numbers add up.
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
import { normalizeContactUidForMatch } from "@/lib/local-import/vcard/vcard-to-jscontact";
import { sha256Base64Url } from "@/lib/local-import/vcard/sha256";
import { readVcardSource } from "@/lib/local-import/vcard/decode";
import { notifyImportProgress } from "./notify";
import { contactsJmapClient } from "@/lib/api/wgw/contacts";
import { requestBudgetBytes, serializedBytes, splitBySize } from "@/lib/local-import/request-size";
import { commitChunk, finishIfDrained } from "@/lib/local-import/commit-chunk";
import type { WorkerIn } from "@/lib/local-import/vcard/import-worker";
import {
  runVcardParse,
  type WorkerItem,
  type WorkerOut,
} from "@/lib/local-import/vcard/vcard-parse-run";

/** Cards per chunk = per IndexedDB transaction = per outbox row = per ContactCard/set (server maxObjectsInSet is 200). */
export const IMPORT_CHUNK_CARDS = 200;

export type StartLocalImportOptions = {
  username: string;
  file?: File;
  /** Resume from the saved source text. */
  text?: string;
  addressBookId: string;
  recordId?: string;
  onFirstChunk?: () => void;
  onChunk?: (record: LocalImportRecord) => void;
  /** Cards per chunk (tests). */
  chunkSize?: number;
};

export function localCardId(key: string): string {
  return `local-${sha256Base64Url(key, 12)}`;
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
  counters: { skipped: number; failedLocal: number; unconverted: number },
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
      // Unreadable or over a limit: keep a visible error card WITH the original text, never drop it.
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
        syncError: item.detail
          ? `${item.error ?? "invalid"}: ${item.detail}`
          : (item.error ?? "invalid"),
        importSource: item.sourceText,
      });
      continue;
    }
    counters.unconverted += item.unconverted;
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

export async function startLocalImport(opts: StartLocalImportOptions): Promise<LocalImportRecord> {
  const { username, addressBookId } = opts;
  const db = dbFor(username);
  const cards = contactsCardsTable(db);

  // Decode once, without replacing bad bytes, and persist the text first: a reload mid-way resumes
  // from it (re-reading is idempotent by UID), and it stays until the server confirmed every card.
  let sourceText = opts.text;
  let charset = "utf-8";
  if (sourceText === undefined && opts.file) {
    const decoded = await readVcardSource({ file: opts.file });
    sourceText = decoded.text;
    charset = decoded.charset;
    await db.meta.put({ key: IMPORT_SOURCE_KEY, value: sourceText });
  }
  const input = { text: sourceText ?? "" };

  const seen = await existingKeys(username, addressBookId);
  const groups: WorkerItem[] = [];
  let first = true;
  let recordId = opts.recordId ?? crypto.randomUUID();
  const counters = { skipped: 0, failedLocal: 0, unconverted: 0 };
  // On a resume: items the first pass already wrote (a prefix of the write order), not counted again.
  let alreadyWritten = 0;
  const dropWritten = (items: WorkerItem[]): WorkerItem[] => {
    const n = Math.min(alreadyWritten, items.length);
    alreadyWritten -= n;
    return items.slice(n);
  };

  /** One chunk = one outbox row = one request: capped by object count AND by serialized size. */
  const writeChunk = async (items: WorkerItem[]): Promise<void> => {
    const client = contactsJmapClient();
    const budget = requestBudgetBytes(client.isConnected ? client.session : null);
    const sizes = items.map((i) =>
      i.card && !i.error ? serializedBytes(JSON.stringify(i.card)) : 0,
    );
    let from = 0;
    for (const end of splitBySize(sizes, budget, IMPORT_CHUNK_CARDS)) {
      await writeOneChunk(items.slice(from, end));
      from = end;
    }
  };

  const writeOneChunk = async (items: WorkerItem[]): Promise<void> => {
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
    counters.unconverted = 0;
    if (first) {
      first = false;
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
      const existing = await readImportRecord(username);
      if (existing && existing.id === recordId && existing.phase === "saving") {
        // Resumed: keep its counters; the total is the same file. Its saved/skipped/failedLocal
        // items are the first ones in write order (non-groups in file order, then groups).
        alreadyWritten = existing.saved + existing.skipped + existing.failedLocal;
      } else {
        recordId = opts.recordId ?? crypto.randomUUID();
        const record = emptyRecord(
          recordId,
          opts.file?.name ?? "import.vcf",
          addressBookId,
          m.total,
        );
        record.empty = m.empty;
        if (charset !== "utf-8") record.charset = charset;
        await db.meta.put({ key: IMPORT_RECORD_KEY, value: JSON.stringify(record) });
      }
    } else if (m.type === "chunk") {
      groups.push(...m.items.filter((i) => i.isGroup));
      await writeChunk(dropWritten(m.items.filter((i) => !i.isGroup)));
    } else {
      // Groups last, so their members already exist on the server when they are created.
      const pending = dropWritten(groups);
      for (let i = 0; i < pending.length; i += IMPORT_CHUNK_CARDS) {
        await writeChunk(pending.slice(i, i + IMPORT_CHUNK_CARDS));
      }
    }
  };
  const chunkSize = opts.chunkSize ?? IMPORT_CHUNK_CARDS;

  const viaWorker = (): Promise<"ok" | "unavailable"> =>
    new Promise((resolve, reject) => {
      let worker: Worker;
      let gotMessage = false;
      try {
        worker = new Worker(new URL("../local-import/vcard/import-worker.ts", import.meta.url), {
          type: "module",
        });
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
      worker.postMessage({ type: "start", ...input, chunkSize } satisfies WorkerIn);
    });

  if ((await viaWorker()) === "unavailable") {
    // No worker (offline from a cold start, or unsupported): same loop on the main thread, in chunks.
    await runVcardParse(input, chunkSize, async (m) => {
      await handle(m);
      // Let the page paint and handle input between chunks.
      await new Promise<void>((r) => setTimeout(r, 0));
    });
  }

  await db.transaction("rw", db.meta, async () => {
    await bumpRecord(db, (r) => {
      r.phase = "syncing";
      r.savedAt = Date.now();
    });
  });
  // A re-import where every card was already here queues nothing: it is done at once.
  await finishIfDrained(db, contactsImportStore, CONTACTS_DOMAIN, username);
  if (readBrowserOnline()) void getContactsSyncRunner(username).flushAfterWrite();
  return (await readImportRecord(username))!;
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

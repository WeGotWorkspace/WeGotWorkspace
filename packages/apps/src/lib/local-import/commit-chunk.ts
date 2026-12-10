import type { EntityTable } from "dexie";
import type { WgwOfflineDatabase } from "@/lib/offline/core/offline-db";
import { OUTBOX_CREATE_BATCH, type CreateBatchPayload } from "./types";
import type { ImportStore } from "./import-store";
import { importReport } from "./report";

export type ChunkCounters = { skipped: number; failedLocal: number; unconverted?: number };

/**
 * Seam (b): the one writer. Puts a chunk of local objects, ONE outbox
 * `createBatch` row naming them, and the record bump into a single IndexedDB
 * transaction, so a crash never leaves objects without a row to send them or
 * the reverse. `rows` is whatever the domain's table stores (`pendingSync: true`).
 */
export async function commitChunk<Row extends { id: string }>(args: {
  db: WgwOfflineDatabase;
  store: ImportStore;
  /** The domain's object table. */
  table: EntityTable<Row, "id">;
  /** Outbox `domain` value. */
  outboxDomain: string;
  importId: string;
  rows: Row[];
  /** Ids of the rows that need a server create (error stubs are saved but not sent). */
  sendIds: string[];
  counters: ChunkCounters;
  first: boolean;
  /** Extra outbox rows written in the same transaction (e.g. a domain's follow-up jobs). */
  extraOutbox?: import("@/lib/offline/core/types").OfflineOutboxRow[];
}): Promise<void> {
  const { db, store, table, rows, sendIds, counters } = args;
  await db.transaction("rw", table, db.outbox, db.meta, async () => {
    if (rows.length) await table.bulkPut(rows);
    if (sendIds.length) {
      const payload: CreateBatchPayload = { importId: args.importId, ids: sendIds };
      await db.outbox.put({
        id: crypto.randomUUID(),
        domain: args.outboxDomain,
        op: OUTBOX_CREATE_BATCH,
        payload: JSON.stringify(payload),
        createdAt: Date.now(),
        retries: 0,
      });
    }
    if (args.extraOutbox?.length) await db.outbox.bulkPut(args.extraOutbox);
    await store.bumpRecord(db, (r) => {
      r.saved += sendIds.length;
      r.failedLocal += counters.failedLocal;
      r.unconverted += counters.unconverted ?? 0;
      r.skipped += counters.skipped;
      if (args.first) r.firstVisibleAt = Date.now();
    });
  });
}

/**
 * Seam (c), settle half: applies the answers of one batched `.../set` to the
 * local rows in ONE transaction. The domain supplies how a created / refused
 * row looks; the shared part owns the counters and the outbox row removal.
 */
export async function settleBatch<Row extends { id: string }>(args: {
  db: WgwOfflineDatabase;
  store: ImportStore;
  table: EntityTable<Row, "id">;
  outboxRowId: string;
  rows: Row[];
  outcome: (row: Row) => import("./types").SetOutcome;
  onCreated: (row: Row, serverId: string, state?: string) => Row;
  onRefused: (row: Row, reason: string) => Row;
  /** Keep the outbox row with this payload (the ids not answered yet) instead of deleting it. */
  remainingPayload?: string;
}): Promise<{ ok: number; dup: number; refused: number }> {
  const { db, store, table } = args;
  let ok = 0;
  let dup = 0;
  let refused = 0;
  await db.transaction("rw", table, db.outbox, db.meta, async () => {
    const put: Row[] = [];
    const del: string[] = [];
    for (const row of args.rows) {
      const outcome = args.outcome(row);
      if (outcome.kind === "created") {
        ok += 1;
        del.push(row.id);
        put.push(args.onCreated(row, outcome.serverId, outcome.state));
      } else if (outcome.kind === "alreadyExists") {
        dup += 1;
        del.push(row.id);
      } else {
        refused += 1;
        put.push(args.onRefused(row, outcome.reason));
      }
    }
    if (del.length) await table.bulkDelete(del as never);
    if (put.length) await table.bulkPut(put);
    if (args.remainingPayload !== undefined) {
      await db.outbox.update(args.outboxRowId, { payload: args.remainingPayload });
    } else {
      await db.outbox.delete(args.outboxRowId);
    }
    await store.bumpRecord(db, (r) => {
      r.synced += ok + dup;
      r.alreadyOnServer += dup;
      r.failedServer += refused;
    });
  });
  return { ok, dup, refused };
}

/** True when no `createBatch` row of this outbox domain is left. */
export async function importDrained(
  db: WgwOfflineDatabase,
  outboxDomain: string,
): Promise<boolean> {
  const rows = await db.outbox.where("domain").equals(outboxDomain).toArray();
  return !rows.some((r) => r.op === OUTBOX_CREATE_BATCH);
}

/**
 * True while a `createBatch` row is queued that has not failed yet, i.e. one the next flush will
 * still send. A row that already errored (offline, 429, 5xx) is retried with back-off by the
 * runner and must not hold the pull of server changes back forever.
 */
export async function importHasFreshBatch(
  db: WgwOfflineDatabase,
  outboxDomain: string,
): Promise<boolean> {
  const rows = await db.outbox.where("domain").equals(outboxDomain).toArray();
  return rows.some((r) => r.op === OUTBOX_CREATE_BATCH && !r.lastError);
}

/**
 * Marks the import done once everything it queued has been answered AND the numbers add up
 * (`importReport`). When the queue is empty but they do not, the phase becomes `incomplete`, so the
 * status never claims "done" for an import that lost track of something. The saved source text is
 * deleted only when the server confirmed every object and nothing failed.
 */
export async function finishIfDrained(
  db: WgwOfflineDatabase,
  store: ImportStore,
  outboxDomain: string,
  username: string,
): Promise<void> {
  const record = await store.readImportRecord(username);
  if (!record || record.phase !== "syncing") return;
  if (!(await importDrained(db, outboxDomain))) return;
  await db.transaction("rw", db.meta, async () => {
    const final = await store.bumpRecord(db, (r) => {
      const report = importReport(r);
      r.phase = report.addsUp && report.serverAnswered ? "done" : "incomplete";
      r.syncedAt = Date.now();
    });
    if (final && importReport(final).allConfirmed) await db.meta.delete(store.sourceKey);
  });
}

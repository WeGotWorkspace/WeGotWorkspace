/**
 * Spike: the outbox op `createBatch`: several creates per `ContactCard/set`.
 * One request per outbox row, paced like every other background request, and
 * settled in ONE IndexedDB transaction (re-key the local rows to their server
 * ids, drop the ones the server already had, mark the refused ones).
 */
import { connectedContacts } from "@/lib/api/wgw/contacts";
import type { ContactCard } from "@/lib/models/contacts-types";
import { sendPaced } from "@/lib/local-import/paced-set";
import { isAlreadyExistsError } from "@/lib/local-import/types";
import {
  settleBatch,
  importDrained as importDrainedShared,
  finishIfDrained,
} from "@/lib/local-import/commit-chunk";
import {
  contactsCardsTable,
  CONTACTS_DOMAIN,
  type OfflineContactCardRow,
} from "@/lib/offline/contacts/contacts-schema";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import { contactsImportStore, dbFor } from "./import-record";
import { notifyImportProgress } from "./notify";
import { setImportSending } from "./import-active";

type SetEntry = { id?: string; state?: string };
type SetErrors = Record<string, import("@/lib/local-import/types").SetErrorLike> | undefined;

export type BatchTiming = {
  at: number;
  ms: number;
  cards: number;
  created: number;
  alreadyExists: number;
  refused: number;
};

function log(entry: BatchTiming): void {
  const w = window as unknown as { __batchLog?: BatchTiming[] };
  (w.__batchLog ??= []).push(entry);
}

async function sendBatchRequest(create: Record<string, unknown>): Promise<{
  created: Record<string, SetEntry>;
  notCreated: SetErrors;
  requestMs: number;
}> {
  const { value, requestMs } = await sendPaced(async () => {
    const { contacts, accountId } = await connectedContacts();
    return (await contacts.setContactCards({
      accountId,
      create: create as never,
    })) as unknown as { created?: Record<string, SetEntry>; notCreated?: SetErrors };
  });
  return { created: value.created ?? {}, notCreated: value.notCreated, requestMs };
}

/** Sends one `createBatch` row. Returns normally when the row is settled. */
export async function sendCreateBatch(username: string, row: OfflineOutboxRow): Promise<void> {
  const db = dbFor(username);
  const cards = contactsCardsTable(db);
  const payload = JSON.parse(row.payload) as { importId?: string; ids: string[] };
  const localRows = (await cards.bulkGet(payload.ids)).filter((r): r is OfflineContactCardRow =>
    Boolean(r),
  );
  // Rows that settled in an earlier, interrupted send are gone from the table already.
  const create: Record<string, unknown> = {};
  const byId = new Map<string, ContactCard>();
  for (const localRow of localRows) {
    const card = JSON.parse(localRow.data) as ContactCard & Record<string, unknown>;
    byId.set(localRow.id, card);
    const body = { ...card } as Record<string, unknown>;
    delete body.id;
    delete body.state;
    create[localRow.id] = body;
  }
  if (Object.keys(create).length === 0) {
    await db.outbox.delete(row.id);
    return;
  }

  setImportSending(true);
  const { created, notCreated, requestMs } = await sendBatchRequest(create);
  const t0 = performance.now() - requestMs;

  const { ok, dup, refused } = await settleBatch<OfflineContactCardRow>({
    db,
    store: contactsImportStore,
    table: cards,
    outboxRowId: row.id,
    rows: localRows,
    outcome: (r) => {
      const made = created[r.id];
      const err = notCreated?.[r.id];
      if (made?.id) return { kind: "created", serverId: made.id, state: made.state };
      if (isAlreadyExistsError(err)) return { kind: "alreadyExists" };
      return {
        kind: "refused",
        reason: `${err?.type ?? "unknown"}: ${err?.description ?? ""}`.slice(0, 200),
      };
    },
    onCreated: (r, serverId, state) => ({
      id: serverId,
      addressBookId: r.addressBookId,
      data: JSON.stringify({ ...byId.get(r.id)!, id: serverId, ...(state ? { state } : {}) }),
      pendingSync: false,
      updatedAt: Date.now(),
      fromImport: true,
    }),
    onRefused: (r, reason) => ({ ...r, syncError: reason }),
  });
  notifyImportProgress(username);
  log({
    at: Date.now(),
    ms: performance.now() - t0,
    cards: byId.size,
    created: ok,
    alreadyExists: dup,
    refused,
  });
}

/** True when no `createBatch` row is left in the outbox. */
export const importDrained = (username: string): Promise<boolean> =>
  importDrainedShared(dbFor(username), CONTACTS_DOMAIN);

/** Marks the import done once everything it queued has been answered. */
export async function finishImportIfDrained(username: string): Promise<void> {
  if (await importDrained(username)) setImportSending(false);
  await finishIfDrained(dbFor(username), contactsImportStore, CONTACTS_DOMAIN, username);
}

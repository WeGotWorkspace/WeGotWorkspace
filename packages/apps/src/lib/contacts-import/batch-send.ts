/**
 * The outbox op `createBatch`: several creates per `ContactCard/set`.
 * One or more requests per outbox row (split by the live size limit), paced like every other background request, and
 * settled in ONE IndexedDB transaction (re-key the local rows to their server
 * ids, drop the ones the server already had, mark the refused ones).
 */
import { connectedContacts, contactsJmapClient } from "@/lib/api/wgw/contacts";
import type { ContactCard } from "@/lib/models/contacts-types";
import { sendPaced } from "@/lib/local-import/paced-set";
import { requestBudgetBytes, serializedBytes, splitBySize } from "@/lib/local-import/request-size";
import { isRefusedRequest } from "@/lib/local-import/refused-request";
import { isAlreadyExistsError } from "@/lib/local-import/types";
import {
  settleBatch,
  importDrained as importDrainedShared,
  importHasFreshBatch,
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

async function sendBatchRequest(create: Record<string, unknown>): Promise<{
  created: Record<string, SetEntry>;
  notCreated: SetErrors;
}> {
  const { value } = await sendPaced(async () => {
    const { contacts, accountId } = await connectedContacts();
    return (await contacts.setContactCards({
      accountId,
      create: create as never,
    })) as unknown as { created?: Record<string, SetEntry>; notCreated?: SetErrors };
  });
  return { created: value.created ?? {}, notCreated: value.notCreated };
}

/** The server's `maxObjectsInSet` (200 on this server); a chunk never holds more. */
const MAX_OBJECTS_PER_REQUEST = 200;

function refusalReason(error: unknown): string {
  const e = error as {
    status?: number;
    problemType?: string;
    errorType?: string;
    message?: string;
  };
  const code = e.problemType ?? e.errorType ?? (e.status ? `http-${e.status}` : "refused");
  return `${code.split(":").pop()}: ${e.message ?? ""}`.slice(0, 200);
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
  const created: Record<string, SetEntry> = {};
  const notCreated: NonNullable<SetErrors> = {};
  // Ids whose request already returned: their answers count even when a later request of this row fails.
  const answered = new Set<string>();
  let failure: unknown;
  try {
    // Split by the live session limit: the rows were sized when written, the limit may have changed.
    const entries = Object.entries(create);
    const client = contactsJmapClient();
    const session = client.isConnected ? client.session : null;
    const sizes = entries.map(([, body]) => serializedBytes(JSON.stringify(body)));
    let from = 0;
    for (const end of splitBySize(sizes, requestBudgetBytes(session), MAX_OBJECTS_PER_REQUEST)) {
      const part = entries.slice(from, end);
      from = end;
      const answer = await sendBatchRequest(Object.fromEntries(part));
      Object.assign(created, answer.created);
      Object.assign(notCreated, answer.notCreated ?? {});
      for (const [id] of part) answered.add(id);
    }
  } catch (error) {
    failure = error;
  }
  if (failure !== undefined) setImportSending(false);

  const refused = failure !== undefined && isRefusedRequest(failure);
  const transient = failure !== undefined && !refused;
  const reason = refused ? refusalReason(failure) : "";
  const settleRows =
    failure === undefined ? localRows : localRows.filter((r) => answered.has(r.id));
  if (transient && settleRows.length === 0) {
    // Transient (offline, 429, 5xx): the row stays queued and the runner retries with back-off.
    throw failure;
  }
  // A refusal settles the unsent cards as refused (the server would refuse them again), so the
  // import ends honestly and the pull of server changes carries on.
  const rows = refused ? localRows : settleRows;
  const remainingIds = localRows.filter((r) => !answered.has(r.id)).map((r) => r.id);

  await settleBatch<OfflineContactCardRow>({
    db,
    store: contactsImportStore,
    table: cards,
    outboxRowId: row.id,
    rows,
    outcome: (r) => {
      if (!answered.has(r.id) && failure !== undefined) return { kind: "refused", reason };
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
    onRefused: (r, why) => ({ ...r, syncError: why }),
    remainingPayload: transient ? JSON.stringify({ ...payload, ids: remainingIds }) : undefined,
  });
  notifyImportProgress(username);
  // Transient failure after a partial answer: the answered cards are settled, the rest retries.
  if (transient) throw failure;
}

/** True when no `createBatch` row is left in the outbox. */
export const importDrained = (username: string): Promise<boolean> =>
  importDrainedShared(dbFor(username), CONTACTS_DOMAIN);

/** True while a chunk is queued that the next flush still has to send: the pull waits for it. */
export const importHasFreshBatchFor = (username: string): Promise<boolean> =>
  importHasFreshBatch(dbFor(username), CONTACTS_DOMAIN);

/** Marks the import done once everything it queued has been answered. */
export async function finishImportIfDrained(username: string): Promise<void> {
  if (await importDrained(username)) setImportSending(false);
  await finishIfDrained(dbFor(username), contactsImportStore, CONTACTS_DOMAIN, username);
}

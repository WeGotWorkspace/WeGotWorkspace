/**
 * The outbox op `createBatch`: several creates per `ContactCard/set`.
 * One request per outbox row, paced like every other background request, and
 * settled in ONE IndexedDB transaction (re-key the local rows to their server
 * ids, drop the ones the server already had, mark the refused ones).
 */
import { connectedContacts } from "@/lib/api/wgw/contacts";
import { JmapMethodError, JmapRequestError } from "@/lib/jmap-client";
import type { ContactCard } from "@/lib/models/contacts-types";
import { OUTBOX_CREATE_BATCH } from "@/lib/local-import/types";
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

/**
 * The server will never accept this request, however often it is sent: a 4xx other than a timeout
 * or rate limit (403 read-only book, 413, ...), a JMAP limit/`notRequest` problem, or `requestTooLarge`.
 */
export function isPermanentRequestRefusal(error: unknown): boolean {
  if (error instanceof JmapMethodError) return error.errorType === "requestTooLarge";
  if (!(error instanceof JmapRequestError)) return false;
  const status = error.status;
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return true;
  }
  return /(?:limit|notRequest)$/i.test(error.problemType ?? "");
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
  let answer: Awaited<ReturnType<typeof sendBatchRequest>>;
  try {
    answer = await sendBatchRequest(create);
  } catch (error) {
    // The row stays queued (retried later) unless the whole request is refused for good;
    // live pulls must not stay paused behind a failing send.
    setImportSending(false);
    if (!isPermanentRequestRefusal(error)) throw error;
    answer = {
      created: {},
      notCreated: Object.fromEntries(
        Object.keys(create).map((id) => [
          id,
          {
            type: "requestRefused",
            description: error instanceof Error ? error.message : String(error),
          },
        ]),
      ),
    };
  }
  const { created, notCreated } = answer;

  await settleBatch<OfflineContactCardRow>({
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
}

/** True when no `createBatch` row is left in the outbox. */
export const importDrained = async (
  username: string,
  opts: { ignoreErrored?: boolean } = {},
): Promise<boolean> => {
  if (!opts.ignoreErrored) return importDrainedShared(dbFor(username), CONTACTS_DOMAIN);
  const rows = await dbFor(username).outbox.where("domain").equals(CONTACTS_DOMAIN).toArray();
  return !rows.some((r) => r.op === OUTBOX_CREATE_BATCH && !r.lastError);
};

/** Marks the import done once everything it queued has been answered. */
export async function finishImportIfDrained(username: string): Promise<void> {
  if (await importDrained(username)) setImportSending(false);
  await finishIfDrained(dbFor(username), contactsImportStore, CONTACTS_DOMAIN, username);
}

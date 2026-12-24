import { sendMeshCheckNow } from "@/lib/jmap-client/push/mesh-check-now";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import type { WakeTarget } from "@/lib/live/wake/wake-rooms";
import {
  addressBookWakeTargets,
  collectionWakeTargets,
  type WakeCollectionScope,
} from "@/lib/live/wake/wake-targets";
import {
  calendarsCalendarsTable,
  calendarsEventsTable,
} from "@/lib/offline/calendars/calendars-schema";
import { contactsBooksTable, contactsCardsTable } from "@/lib/offline/contacts/contacts-schema";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { notesNotebooksTable, notesNotesTable } from "@/lib/offline/notes/notes-schema";
import {
  readOfflineCalendarsUsername,
  readOfflineContactsUsername,
  readOfflineNotesUsername,
  readOfflineTasksUsername,
} from "@/lib/offline/core/offline-session";
import { tasksItemsTable, tasksListsTable } from "@/lib/offline/tasks/tasks-schema";
import { isShareGroupId, type CollectionShareWith } from "@/lib/sharing/collection-share";

/**
 * Silent news over the mesh after a write to a collection.
 * - Rooms (#2983): a Team collection wakes its Team room, a Project collection its Project room
 *   and Team room, a group grant the granted Team. A sharee's write reaches the same rooms.
 * - Names (#1662): the collection's `shareWith` user grants, which the server only sends to
 *   whoever may share it (the owner).
 * Whoever is in neither gets the change from the bell.
 */
export type CheckNowDomain = "notes" | "tasks" | "calendars" | "contacts";

/** Usernames with a user grant in `shareWith`; group grants are skipped. */
export function shareWithAudience(shareWith: CollectionShareWith | null | undefined): string[] {
  if (!shareWith) return [];
  return Object.entries(shareWith)
    .filter(([id, rights]) => rights != null && id.trim() !== "" && !isShareGroupId(id))
    .map(([id]) => id.trim());
}

function offlineUsername(domain: CheckNowDomain): string | null {
  switch (domain) {
    case "notes":
      return readOfflineNotesUsername();
    case "tasks":
      return readOfflineTasksUsername();
    case "calendars":
      return readOfflineCalendarsUsername();
    case "contacts":
      return readOfflineContactsUsername();
  }
}

/** Who a write reaches: users by name and rooms. */
export type WriteAudience = { usernames: string[]; targets: WakeTarget[] };

const NOBODY: WriteAudience = { usernames: [], targets: [] };

function parseCollection(data: string | undefined): WakeCollectionScope | null {
  if (!data) return null;
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return {
      scope: text(parsed.scope),
      groupSlug: text(parsed.groupSlug),
      projectId: text(parsed.projectId),
      shareWith:
        parsed.shareWith && typeof parsed.shareWith === "object"
          ? (parsed.shareWith as CollectionShareWith)
          : null,
    };
  } catch {
    return null;
  }
}

/** The audience of one collection, from its cached row (or just its id for address books). */
function collectionAudience(
  domain: CheckNowDomain,
  collectionId: string,
  collection: WakeCollectionScope | null,
): WriteAudience {
  return {
    usernames: shareWithAudience(collection?.shareWith as CollectionShareWith | null | undefined),
    targets: [
      ...(domain === "contacts" ? addressBookWakeTargets(collectionId) : []),
      ...collectionWakeTargets(collection),
    ],
  };
}

async function cachedCollection(
  domain: CheckNowDomain,
  collectionId: string,
): Promise<WakeCollectionScope | null> {
  const username = offlineUsername(domain);
  if (!username || !collectionId) return null;
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), domain);
  const table = {
    notes: notesNotebooksTable,
    tasks: tasksListsTable,
    calendars: calendarsCalendarsTable,
    contacts: contactsBooksTable,
  }[domain](db);
  return parseCollection((await table.get(collectionId))?.data);
}

async function cachedItemCollectionId(
  domain: CheckNowDomain,
  itemId: string,
): Promise<string | null> {
  const username = offlineUsername(domain);
  if (!username || !itemId) return null;
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), domain);
  switch (domain) {
    case "notes":
      return (await notesNotesTable(db).get(itemId))?.notebookId ?? null;
    case "tasks":
      return (await tasksItemsTable(db).get(itemId))?.taskListId ?? null;
    case "calendars":
      return (await calendarsEventsTable(db).get(itemId))?.calendarId ?? null;
    case "contacts":
      return (await contactsCardsTable(db).get(itemId))?.addressBookId ?? null;
  }
}

/** The audience of these collections as the local cache knows it now. Never throws. */
export async function cachedCollectionAudience(
  domain: CheckNowDomain,
  collectionIds: readonly (string | null | undefined)[],
): Promise<WriteAudience> {
  const ids = [...new Set(collectionIds.filter((id): id is string => !!id))];
  const rows = await Promise.all(
    ids.map(async (id) => {
      try {
        return collectionAudience(domain, id, await cachedCollection(domain, id));
      } catch {
        return collectionAudience(domain, id, null);
      }
    }),
  );
  return {
    usernames: rows.flatMap((row) => row.usernames),
    targets: rows.flatMap((row) => row.targets),
  };
}

/** The audience of the collection holding a cached item (read it before a delete). */
export async function cachedItemAudience(
  domain: CheckNowDomain,
  itemId: string,
): Promise<WriteAudience> {
  try {
    return await cachedCollectionAudience(domain, [await cachedItemCollectionId(domain, itemId)]);
  } catch {
    return NOBODY;
  }
}

/**
 * Fire-and-forget wake after a successful write. Each audience is a lookup;
 * start the one for a removed or moved row before the request, while the cache
 * still has it. `written` (the collection from the response) is added, so a
 * changed share list or scope reaches both the old and the new audience.
 */
export function wakeAfterCollectionWrite(
  audiences: readonly Promise<WriteAudience>[],
  written: WakeCollectionScope | null | undefined = null,
): void {
  void Promise.all(audiences.map((audience) => audience.catch(() => NOBODY))).then((rows) => {
    sendMeshCheckNow([
      ...rows.flatMap((row) => row.usernames),
      ...shareWithAudience(written?.shareWith as CollectionShareWith | null | undefined),
    ]);
    wakeAfterWrite([...rows.flatMap((row) => row.targets), ...collectionWakeTargets(written)]);
  });
}

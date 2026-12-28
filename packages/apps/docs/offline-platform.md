# Offline platform — adding offline support to a new app

The generic offline platform lives under [`packages/apps/src/lib/offline/core/`](../src/lib/offline/core). It is **app-agnostic**: it owns the per-account Dexie database, a domain table/version registry, generic outbox + meta stores, connectivity detection, serialized sync runners, the hybrid-bootstrap hook, the account-session helpers, a generic conflict channel, outbox coalescing, and the shell offline indicator.

A **domain plugin** registers its tables, implements a small store/flush/operations layer on top of the core, and wires the shared hooks. Contacts + Notes are live Dexie domains that illustrate the patterns.

Docs now uses the collaboration stack for editable text files:

- `Y.Doc` + `y-indexeddb` persistence in `text-editor-core/docs-collab`
- Deferred server save + reconnect flush via `use-docs-collab`
- Drive REST operations only for browse/rename/non-text file actions (`docs-drive-operations.ts`)

## What the core gives you

| Concern                                                                                                                                                        | Module                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Dexie factory + version/migration registry                                                                                                                     | [`core/offline-db.ts`](../src/lib/offline/core/offline-db.ts)                                                                      |
| Enforced per-domain Dexie version blocks                                                                                                                       | [`core/offline-version-allocation.ts`](../src/lib/offline/core/offline-version-allocation.ts)                                      |
| Generic outbox CRUD (`enqueue`/`list`/`remove`/`markError`/`isRetryable`)                                                                                      | [`core/outbox-store.ts`](../src/lib/offline/core/outbox-store.ts)                                                                  |
| Coalesce pending update rows for the same entity                                                                                                               | [`core/outbox-coalescing.ts`](../src/lib/offline/core/outbox-coalescing.ts)                                                        |
| Send one domain's queued rows (list oldest first, send, remove or record the error); Drive and Docs bind it, the other flushes move onto it one by one (#1565) | [`core/outbox-flush.ts`](../src/lib/offline/core/outbox-flush.ts)                                                                  |
| Key/value meta + sync tokens                                                                                                                                   | [`core/meta-store.ts`](../src/lib/offline/core/meta-store.ts)                                                                      |
| Online/offline detection + snapshots                                                                                                                           | [`core/browser-online.ts`](../src/lib/offline/core/browser-online.ts) (via [`use-connectivity`](../src/hooks/use-connectivity.ts)) |
| Serialized flush runner + per-account registry                                                                                                                 | [`core/connectivity-sync-runner.ts`](../src/lib/offline/core/connectivity-sync-runner.ts)                                          |
| Cache-then-network bootstrap                                                                                                                                   | [`core/use-hybrid-bootstrap.ts`](../src/lib/offline/core/use-hybrid-bootstrap.ts)                                                  |
| Per-domain account session (`wgw.offline.<domain>.username`)                                                                                                   | [`core/offline-account.ts`](../src/lib/offline/core/offline-account.ts)                                                            |
| Generic conflict channel `createSyncConflictChannel<TId>()`                                                                                                    | [`core/sync-conflicts.ts`](../src/lib/offline/core/sync-conflicts.ts)                                                              |
| Sidebar connectivity pip (green online; amber + italic "Offline" line when offline)                                                                            | [`workspace-app-layout.tsx`](../src/workspace-shell/src/workspace-app-layout.tsx) (`WorkspaceUserFooter`)                          |
| Shared type contracts                                                                                                                                          | [`core/types.ts`](../src/lib/offline/core/types.ts)                                                                                |

The core defines Dexie **version 1** = `{ meta, outbox }`. Each domain owns a **non-overlapping version block** enforced at registration time (see [Version allocation](#version-allocation)). Contacts uses **2–9**, Notes **10–19**.

## Version allocation

Before registering tables, claim a version block in `OFFLINE_DOMAIN_VERSION_RANGES` inside [`offline-version-allocation.ts`](../src/lib/offline/core/offline-version-allocation.ts):

| Domain    | Dexie versions |
| --------- | -------------- |
| core      | 1              |
| contacts  | 2–9            |
| notes     | 10–19          |
| docs      | 20–29          |
| drive     | 30–39          |
| tasks     | 40–49          |
| calendars | 50–59          |

Claim the next free block for a new domain before registering tables. Each version step you register must fall inside your block. `registerOfflineDomainTables` calls `claimOfflineDomainVersions`, which **throws** if:

- the domain has no entry in `OFFLINE_DOMAIN_VERSION_RANGES`;
- a version is outside the allocated range;
- two domains declare the same version number.

Define named constants for your steps (contacts uses `CONTACTS_OFFLINE_VERSION`, notes `NOTES_OFFLINE_VERSION`) so migrations stay readable and stay inside the block.

## Reference implementations

Two shipped Dexie domains cover the main offline shapes. Pick the one closest to your API and copy its file layout.

| Domain   | API shape                                  | Cache model                                                                                                                                                                                        | Cross-tab sync                                                                                                                                                     | Key files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contacts | Entity REST (cards, address books)         | Bootstrap + per-entity rows                                                                                                                                                                        | —                                                                                                                                                                  | [`contacts-schema.ts`](../src/lib/offline/contacts/contacts-schema.ts), [`contacts-offline-store.ts`](../src/lib/offline/contacts/contacts-offline-store.ts), [`contacts-outbox-flush.ts`](../src/lib/offline/contacts/contacts-outbox-flush.ts), [`contacts-hybrid-operations.ts`](../src/lib/offline/contacts/contacts-hybrid-operations.ts), [`contacts/contacts-patch-merge.ts`](../src/lib/offline/contacts/contacts-patch-merge.ts)                                                                                                                                                              |
| Notes    | VJOURNAL + Dexie + UID collab session      | Dexie is the only UI working set; live inbound `POST /jmap` `Note/changes` upserts Dexie and skips pending; `Y.Doc` + `y-indexeddb` keyed by UID                                                   | [`notes-bootstrap-sync.ts`](../src/lib/offline/notes/notes-bootstrap-sync.ts) — BroadcastChannel + localStorage fallback notifies other tabs after flush/reconnect | [`notes/notes-schema.ts`](../src/lib/offline/notes/notes-schema.ts), [`notes-offline-store.ts`](../src/lib/offline/notes/notes-offline-store.ts), [`notes-jmap-inbound.ts`](../src/lib/offline/notes/notes-jmap-inbound.ts), [`notes-outbox-flush.ts`](../src/lib/offline/notes/notes-outbox-flush.ts), [`notes-hybrid-operations.ts`](../src/lib/offline/notes/notes-hybrid-operations.ts), [`use-notes-api.ts`](../src/notes-core/src/use-notes-api.ts), [`note-text-editor-body.tsx`](../src/note-detail-view/src/note-text-editor-body.tsx) — see [Notes VJOURNAL + Dexie](#notes-vjournal--dexie) |
| Docs     | Text collaboration + REST sidecar          | `Y.Doc` + `y-indexeddb` per collab room; Dexie `docs_availability` auto-sync index; home lists read Drive's `drive_entries` tree                                                                   | Yjs provider sync + room-scoped registry (`docs-collab-sync-registry.ts`)                                                                                          | [`use-docs-collab.ts`](../src/text-editor-core/docs-collab/use-docs-collab.ts), [`docs-availability-store.ts`](../src/lib/offline/docs/docs-availability-store.ts), [`docs-pin-hydrate.ts`](../src/lib/offline/docs/docs-pin-hydrate.ts), [`docs-file-operations.ts`](../src/lib/offline/docs/docs-file-operations.ts), [`docs-outbox-flush.ts`](../src/lib/offline/docs/docs-outbox-flush.ts), [`use-offline-sync-toast.tsx`](../src/hooks/use-offline-sync-toast.tsx), [`docs-conflict-dialog.tsx`](../src/docs-core/src/collab/docs-conflict-dialog.tsx)                                            |
| Drive    | JMAP FileNode tree + binary/text content   | Dexie `drive_entries` file tree (always synced, see [One file tree](#one-file-tree-for-drive-and-docs)); `drive_content_blobs` for binaries; text → shared y-indexeddb; `drive_availability` index | —                                                                                                                                                                  | [`drive-schema.ts`](../src/lib/offline/drive/drive-schema.ts), [`drive-tree-sync.ts`](../src/lib/offline/drive/drive-tree-sync.ts), [`drive-content-sync.ts`](../src/lib/offline/drive/drive-content-sync.ts), [`drive-hybrid-operations.ts`](../src/lib/offline/drive/drive-hybrid-operations.ts), [`offline-device-settings.ts`](../src/lib/offline/core/offline-device-settings.ts), [`use-drive-api.ts`](../src/drive-core/src/use-drive-api.ts)                                                                                                                                                   |
| Calendar | JMAP CalendarEvent + hybrid outbox         | Dexie calendars/events/groups/inbox/availability (50–53); Lit working set is the only EventsAPI; inbound `/changes` upserts Dexie and skips pending outbox                                         | —                                                                                                                                                                  | [`calendars-schema.ts`](../src/lib/offline/calendars/calendars-schema.ts), [`calendars-offline-store.ts`](../src/lib/offline/calendars/calendars-offline-store.ts), [`calendars-hybrid-operations.ts`](../src/lib/offline/calendars/calendars-hybrid-operations.ts), [`calendars-jmap-inbound.ts`](../src/lib/offline/calendars/calendars-jmap-inbound.ts), [`calendar-events-api.ts`](../src/calendar-core/src/calendar-events-api.ts), [`use-calendar-surface.ts`](../src/calendar-core/src/use-calendar-surface.ts)                                                                                 |
| Tasks    | JMAP TaskList / Task (-07) + hybrid outbox | Dexie task lists and tasks (40–49) in the app's Task shape; `JmapTasksAdapter` maps the -07 wire shape at the client boundary; inbound rounds upsert changed tasks and skip pending outbox rows    | one syncing tab (`useInboundSyncSeat`, lock `wgw-inbound-sync/tasks/<account>`); the others repaint on `notifyTasksBootstrapUpdated`                               | [`tasks-schema.ts`](../src/lib/offline/tasks/tasks-schema.ts), [`tasks-offline-store.ts`](../src/lib/offline/tasks/tasks-offline-store.ts), [`tasks-inbound-sync.ts`](../src/lib/offline/tasks/tasks-inbound-sync.ts), [`tasks-outbox-flush.ts`](../src/lib/offline/tasks/tasks-outbox-flush.ts), [`tasks-hybrid-operations.ts`](../src/lib/offline/tasks/tasks-hybrid-operations.ts), [`tasks.ts`](../src/lib/api/wgw/tasks.ts), `lib/jmap-client/tasks/`                                                                                                                                             |

**Contacts** is the original reference for patch-merge coalescing and field-level conflict merge. Address book metadata sync uses `GET /contacts/addressbooks/changes` (IndexedDB token in `contacts-offline-store`) and complements per-book card deltas via `GET /contacts/cards/changes`. **Notes** uses Calendar-shaped inbound (`POST /jmap` `Note/changes` → `Note/get`; REST `/changes` only as reconnect / mock-tier fallback) into Dexie. **Tasks** reads and writes over `POST /jmap` with JMAP Tasks (draft-ietf-jmap-tasks-07, #3170). The snapshot is one request for up to 500 tasks (`TaskList/get` + `Task/query` + a back-referenced `Task/get`), then later pages are packed into as few requests as `maxCallsInRequest` allows. A changes round is one request (`TaskList/changes` + `Task/changes` + back-referenced gets) and brings only changed tasks; `cannotCalculateChanges` falls back to the snapshot. The outbox flush sends the first queued write of each task in one batched `Task/set`, up to the first queued list write, and settles each row on its own result. The queued etag goes as `wgw:ifMatch`, and a `wgw:etagMismatch` opens the conflict dialog. Dexie rows and queued payloads keep the app's shape, so payloads queued before the switch are translated when sent. Import, live text and the members picker stay on REST. **Docs** uses collab-first offline persistence with Yjs + y-indexeddb for editable text files. **Drive** keeps one recursive file tree that Docs home reads too ([One file tree](#one-file-tree-for-drive-and-docs)), plus size-gated content sync and manual pin for large files; device settings in Settings → Offline apply to Drive and Docs content sync.

## Notes VJOURNAL + Dexie

CalDAV **VJOURNAL** is the document of record. **Dexie is the only UI working set.**
Live inbound is vendor `Note/*` / `Notebook/*` on `POST /jmap` (`urn:wgw:jmap:notes`).
REST `/notes/*/changes` is reconnect / manual refresh / mock-tier fallback only.
The workspace must not remount from a full live GET.

| Concern                                                | Path                         | Storage                                 | Transport                                         | Conflict model                                           |
| ------------------------------------------------------ | ---------------------------- | --------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| **Working set** (title, tags, body, starred, notebook) | Dexie `notes_notes`          | Full note row including DESCRIPTION     | `POST /jmap` `Note/changes` → `Note/get`          | Skip pending outbox ids; optional `stateMismatch` dialog |
| **Collab session** (live mesh while a room is open)    | TipTap + Yjs, room = **UID** | `y-indexeddb` crash buffer keyed by UID | Persist = `PATCH /notes/items/{uid}` + `If-Match` | CRDT merge in-room; reconnect 412 → conflict dialog      |
| **Metadata outbox** (offline title/tags/star/notebook) | Dexie outbox                 | Metadata only (no body bytes required)  | REST `PATCH` / create / star                      | Last-writer-wins with an optional `stateMismatch` dialog |

There is **no** `PUT /files/collaboration` and **no** `users/…/.notes/…` path for
notes. [`note-text-editor-body.tsx`](../src/note-detail-view/src/note-text-editor-body.tsx)
mounts `NoteCollabBody`; the room is the VJOURNAL UID from
[`note-collab-path.ts`](../src/notes-core/src/note-collab-path.ts)
(`buildNoteCollabUrls`).

**Metadata path modules.** [`wgwNoteMetadataFromNote`](../src/lib/api/wgw/notes.ts)
builds the metadata request; [`notes-hybrid-operations.ts`](../src/lib/offline/notes/notes-hybrid-operations.ts)
queues/flushes it and [`notes-outbox-flush.ts`](../src/lib/offline/notes/notes-outbox-flush.ts)
drains the outbox against `PATCH /notes/items/{uid}`.

### Contract nuance: the metadata PATCH must OMIT the `body` key

`PATCH /notes/items/{uid}` treats `body` as **optional**, but because Laravel's
`ConvertEmptyStringsToNull` middleware normalizes `""`/`null` to a _present_
value, the API only **preserves** the VJOURNAL `DESCRIPTION` in `calendarobjects` when the `body` key is
**absent entirely**. A request with `body: ""` or `body: null` is treated as
"clear the body" and would wipe text written through the collab path.

Therefore the metadata builders deliberately construct the request object
**without a `body` property** (not `body: undefined`, which would still appear as
`null` after JSON round-trips for some shapes). This is enforced by tests in
[`notes.test.ts`](../src/lib/api/wgw/notes.ts) and
[`notes-outbox-flush.test.ts`](../src/lib/offline/notes/notes-outbox-flush.ts)
(`expect(request).not.toHaveProperty("body")`). The full-body request
([`wgwNoteUpsertFromNote`](../src/lib/api/wgw/notes.ts)) is used **only** for the
`POST /notes/items` create / 404-create fallback, where seeding an (empty) body
once is correct.

### State decision: `updatedAt` is edit-invariant

The Notes API derives a note's `updatedAt` from VJOURNAL `LAST-MODIFIED`, then
`DTSTAMP`. `mergeIntoIcs()` touches neither property, on a body patch and on a
metadata patch. `toIcs()` sets `DTSTAMP` once at create. `updatedAt` changes
only when an external CalDAV client writes the journal. A
`PATCH /notes/items/{uid}` does not bump it, so the metadata outbox
`ifInState` does not go stale from a WGW edit.

`contentUpdatedAt` is a legacy frontend field
([`notes-vjournal.ts`](../src/lib/api/wgw/notes-vjournal.ts),
[`types.ts`](../src/lib/api/wgw/types.ts)). The VJOURNAL API never populates
it. There is no `contentUpdatedAt` in `packages/api`, and
`openapi/schemas/notes/note.json` sets `additionalProperties: false` without
that field. Display falls back to `updatedAt`.

This closes a false-conflict seam: the offline metadata flush uses the note's
`updatedAt`-at-enqueue as its `ifInState` guard and raises a `stateMismatch`
when the server looks newer. A WGW edit leaves `updatedAt` where it was, so
the sequence _edit body → later flush a queued metadata change_ does not look
"server newer". Notes no longer shows a
choice screen for that. The only prompt is an outside write
([Decision 6](../../../docs/architecture/notes.md)). A
`stateMismatch` reflects a genuine metadata divergence (an outside write). (Consequence: body edits no longer re-sort the note list by
modified time; body freshness is surfaced by the collab pending-sync dot,
[`use-docs-collab-pending-sync.ts`](../src/docs-core/src/collab/use-docs-collab-pending-sync.ts),
not by `updatedAt`.) Notes that lack `LAST-MODIFIED` and `DTSTAMP` fall back to
`calendarobjects.lastmodified` (`NoteJournalConverter::fromObject`). Sabre
bumps that column on every write, so for those notes `updatedAt` is body-edit
sensitive and the false-conflict seam returns. In practice those notes are
almost unreachable because `toIcs()` always sets `DTSTAMP` and an external
VJOURNAL has one per RFC. There is no file mtime and no frontmatter
marker on the VJOURNAL store.

### History

VJOURNAL + Dexie inbound **supersedes the body-offline portion of #225**
([Notes whole-entity offline](https://github.com/WeGotWorkspace/wegotworkspace/issues/225)),
which originally pushed body, title, tags, and starred through a single
debounced upsert + outbox + binary conflict dialog. #225 still correctly
describes the **metadata** Dexie domain; only body editing moved to a Yjs
collab session keyed by the VJOURNAL `UID`. See the alignment epic [#234](https://github.com/WeGotWorkspace/wegotworkspace/issues/234),
the body collab stack [#230](https://github.com/WeGotWorkspace/wegotworkspace/issues/230),
the editor/mutation wiring [#237](https://github.com/WeGotWorkspace/wegotworkspace/issues/237),
and the metadata outbox + slim conflict handling [#238](https://github.com/WeGotWorkspace/wegotworkspace/issues/238).
Do **not** reopen #225 — it is correctly closed and superseded here.

## One file tree for Drive and Docs

Drive and Docs home read one local copy of the person's files: the Dexie table `drive_entries`, a recursive tree of home, the team drives, Trash and the roots shared with the person (#2063). Every view of both apps is a query on that table, so a view opens with its rows at once, online or offline, and a folder never opened before is available offline after the first sync.

**First sync.** [`syncDriveTree`](../src/lib/offline/drive/drive-tree-sync.ts) walks the server's file index in `node_id` order. One request holds up to 16 `FileNode/query` + `FileNode/get` pairs of 500 nodes, each query chained to the last id of the one before (`#idAfter`), so 20,000 nodes take 3 requests. The first request starts with the state the walk is pinned to (`asOfState`); after the last page, one `FileNode/changes` from that state catches up with writes during the walk, and only then are paths resolved, offline blobs moved and stale rows pruned. The walk runs in one tab at a time (Web Lock), waits for the background-sync pacer, and resumes from its stored cursor after a reload. Its staging table and pre-pass path map keep a half-finished walk from forking a node onto two paths. On a server without the keyset capability (`https://wegotworkspace.org/jmap/filenode-tree`) it falls back to the per-folder crawl in [`drive-metadata-sync.ts`](../src/lib/offline/drive/drive-metadata-sync.ts).

**After the first sync.** Opening the app, reconnecting and changing offline settings send `FileNode/changes` only. The change applier in [`drive-inbound-sync.ts`](../src/lib/offline/drive/drive-inbound-sync.ts) resolves each batch into one map from original path to final path, then moves rows, offline blobs, availability rows, page setups, stars, path-keyed collaboration databases and open Docs editors by that map in two phases (read everything, then write), so nested renames and swaps keep each file's own data. `cannotCalculateChanges` (a long pause, a grant change, joining or leaving a team) runs the walk again.

**Rows.** A row is keyed by its path and carries the `FileNode` id, an indexed `area` (`home | group | share | trash`) and `ext`, and the share flags of `FileNode/get` (`hasShares`, `hasPublicShare`, `hasTeamShare`), which the shared badge reads, offline too. Nodes under a dot folder other than `.Trash` (`.notes`, `.attachments`) are never stored.

**Views.** [`useFileTreeView`](../src/lib/files/tree-view/use-file-tree-view.ts) answers folder, all, recent, starred, shared, trash and path-prefix views from the indexes and reads again on the Drive cache-changed topic (every tab), a star change or a connectivity flip. Its `status` is `first-sync` until the first pass on this device ends, `not-available` offline for a view the device has not synced, and `ready` otherwise; a ready view with no rows is known to be empty. Docs home is a configuration of the Drive workspace ([`docs-home-config.ts`](../src/docs-core/src/docs-home-config.ts)): the same views narrowed by `DOCS_HOME_ENTRY_FILTER`. Content search stays a server call.

**Proof.** `drive-tree-sync.test.ts`, `drive-inbound-sync.test.ts`, `use-file-tree-view.test.tsx` and `docs-home-binding.test.tsx` hold the invariants of [the plan](../../../.agents/specs/2063-one-file-tree/plan.md). The browser e2e [`drive-offline-tree.spec.ts`](../e2e/drive-offline-tree.spec.ts) runs on the production build (`playwright.pwa.config.mjs`). The request counts of a cold start on a 20,000-node tree, before and after, are in [`docs/realtime-capacity.md`](../../../docs/realtime-capacity.md).

## Domain contract adapters

`OfflineDomainStore` and `OfflineDomainOperations` in [`core/types.ts`](../src/lib/offline/core/types.ts) are **TypeScript contracts**, not runtime validators. Wire your domain with thin adapters that `satisfies` the contract so drift is caught at compile time:

```ts
export const notesOfflineDomainStore = {
  readBootstrap: readNotesBootstrapFromCache,
  writeBootstrap: writeNotesBootstrapToCache,
  upsertEntity: upsertNoteInCache,
  removeEntity: removeNoteFromCache,
  readSyncToken,
  writeSyncToken,
} satisfies OfflineDomainStore<NotesBootstrap, Note>;

export const notesHybridDomainOperations: OfflineDomainOperations<NotesAPIOperations> =
  createHybridNotesOperations;
```

Every offline domain has one: [`notes`](../src/lib/offline/notes/notes-domain-contract.ts), [`tasks`](../src/lib/offline/tasks/tasks-domain-contract.ts), [`contacts`](../src/lib/offline/contacts/contacts-domain-contract.ts), [`calendars`](../src/lib/offline/calendars/calendars-domain-contract.ts), [`meet-chat`](../src/lib/offline/meet-chat/meet-chat-domain-contract.ts), [`drive`](../src/lib/offline/drive/drive-domain-contract.ts) and [`docs`](../src/lib/offline/docs/docs-domain-contract.ts). Docs binds Drive's store and Drive's operations: a Docs file is a Drive `drive_entries` row, and Docs writes go through `createHybridDriveOperations` with Docs-only hooks ([`docs-file-operations.ts`](../src/lib/offline/docs/docs-file-operations.ts)). Moving Drive and Docs inbound onto the shared inbound engine is still open; their inbound is the tree sync below. A domain that keeps one token for the account (Tasks, Drive) ignores the token scope; Meet chat keeps one scope per channel, plus one for the channel list. Domain-specific helpers (outbox coalescing wrappers, token scopes, etc.) stay on your `*-offline-store.ts` module.

## Steps to add offline to a new app

### 1. Register your Dexie tables + version

Create a schema module that registers your tables as a side effect at import time, **before** the database opens. First add your domain to `OFFLINE_DOMAIN_VERSION_RANGES`, then register only version numbers inside that block. Add new indexes later by appending a higher version with an `upgrade()` callback — never edit a shipped version in place.

References: [`contacts/contacts-schema.ts`](../src/lib/offline/contacts/contacts-schema.ts) (tables at `CONTACTS_OFFLINE_VERSION.tables`, additive `updatedAt` index at `CONTACTS_OFFLINE_VERSION.updatedAtIndex`), [`notes/notes-schema.ts`](../src/lib/offline/notes/notes-schema.ts).

```ts
import { registerOfflineDomainTables } from "@/lib/offline/core/offline-db";
// 1. Claim { notes: { min: 10, max: 19 } } in offline-version-allocation.ts first.

const NOTES_OFFLINE_VERSION = { tables: 10, updatedAtIndex: 11 } as const;

registerOfflineDomainTables({
  domain: "notes",
  versions: [
    { version: NOTES_OFFLINE_VERSION.tables, stores: { notes_notes: "id, notebookId" } },
    // Additive index later: bump the version and backfill in upgrade().
    {
      version: NOTES_OFFLINE_VERSION.updatedAtIndex,
      stores: { notes_notes: "id, notebookId, updatedAt" },
      upgrade: async (tx) => {
        await tx
          .table("notes_notes")
          .toCollection()
          .modify((row) => {
            row.updatedAt ??= Date.now();
          });
      },
    },
  ],
});
```

> The registry merges each version's `stores` delta onto the running schema and composes the cumulative Dexie versions, so you only declare what changes. Import this module from your store and any other module that touches the DB so registration always runs first.

### 2. Implement the domain store

Wrap the core DB with your read/write helpers — bootstrap read/write, entity upsert/remove, sync tokens — and reuse the generic outbox helpers for queued mutations. Model after [`contacts-offline-store.ts`](../src/lib/offline/contacts/contacts-offline-store.ts) or [`notes-offline-store.ts`](../src/lib/offline/notes/notes-offline-store.ts). Export a contract adapter (step above) that `satisfies` `OfflineDomainStore<TBootstrap, TEntity>`.

### 3. Implement the outbox flush

Drain queued mutations against the live API, mark `stateMismatch` rows for the conflict channel, record transient failures via `markOutboxError`, and return the result. Model after [`contacts-outbox-flush.ts`](../src/lib/offline/contacts/contacts-outbox-flush.ts) or [`notes-outbox-flush.ts`](../src/lib/offline/notes/notes-outbox-flush.ts).

### 4. Implement hybrid operations + the sync runner

Expose the operations the UI calls. When offline (or on a network error), queue to the outbox and update the cache optimistically; when online, hit the live API and `flush()` the per-account runner.

**Per-account sync runner.** Keep one module-level [`ConnectivitySyncRunnerRegistry`](../src/lib/offline/core/connectivity-sync-runner.ts) and call `getOrCreate(username, flushTask)` so concurrent reconnects or UI triggers never overlap flushes for the same account:

```ts
const syncRunnerRegistry = new ConnectivitySyncRunnerRegistry<OutboxFlushResult>();

function runnerFor(username: string): ConnectivitySyncRunner<OutboxFlushResult> {
  return syncRunnerRegistry.getOrCreate(username, async () => flushNotesOutbox(username));
}
```

`ConnectivitySyncRunner` itself serializes a single flush; the registry holds one runner per username. Model after [`contacts-hybrid-operations.ts`](../src/lib/offline/contacts/contacts-hybrid-operations.ts) or [`notes-hybrid-operations.ts`](../src/lib/offline/notes/notes-hybrid-operations.ts) and wire the factory through `OfflineDomainOperations<TOperations>` in your domain contract adapter.

**Cross-tab sync (Dexie domains).** After flush, reconnect, or conflict resolve, notify other tabs so they re-read the cache. Notes uses [`notifyNotesBootstrapUpdated`](../src/lib/offline/notes/notes-bootstrap-sync.ts).

### 5. Wire the UI

- **Bootstrap:** call [`useHybridBootstrap`](../src/lib/offline/core/use-hybrid-bootstrap.ts) with `load` (live) + `readCache` (offline). See [`use-notes-api.ts`](../src/notes-core/src/use-notes-api.ts) and [`use-docs-api.ts`](../src/docs-core/src/use-docs-api.ts).
- **Reconnect flush:** use [`useOnReconnect`](../src/hooks/use-connectivity.ts) to flush and re-read the cache; bump a `syncRevision` counter so pending/failed hooks refresh (Notes and Docs pattern).
- **Sync toast:** show a "Changes synced" toast when reconnect flush completes via [`use-offline-sync-toast.tsx`](../src/hooks/use-offline-sync-toast.tsx) (`useOfflineSyncToast` / `useOfflinePendingToast`). Notes: [`notes-app.tsx`](../src/notes-core/src/notes-app.tsx); Docs collab pending: [`docs-app.tsx`](../src/docs-core/src/docs-app.tsx).
- **Conflicts:** create one `createSyncConflictChannel<string>()` instance; report from flush/save, set the listener from your screen, and resolve in a modal. Docs collab save failures after CRDT re-merge attempt use [`docs-sync-conflicts.ts`](../src/lib/offline/docs/docs-sync-conflicts.ts) and [`docs-conflict-dialog.tsx`](../src/docs-core/src/collab/docs-conflict-dialog.tsx) (Keep mine / Use server).
- **Pending badge:** poll your "pending" selector and render a dot in `--color-sync-pending` (blue; amber stays reserved for offline and warnings). Docs home shows these badges on drive rows only while body auto-sync or collab/outbox flush is pending — not a green "available offline" dot when synced (`drive-browser` optional props).
- **Retry callout:** Docs collab wires [`useDocsCollabFailedSync`](../src/docs-core/src/collab/use-docs-collab-failed-sync.ts) in [`docs-collab-workspace.tsx`](../src/docs-core/src/collab/docs-collab-workspace.tsx) with `saveNow` retry.
- **Body auto-sync:** Docs runs progressive home-list hydration (`docs-body-sync.ts`) and uses Dexie `docs_availability` (v21) as the auto-sync index.

### 6. Mount nothing extra for the shell indicator

The sidebar account footer ([`WorkspaceUserFooter`](../src/workspace-shell/src/workspace-app-layout.tsx)) reads `useConnectivity()` and shows a green presence pip on the user avatar while online; while offline the pip turns amber and the username line reads _Offline_ — no per-app wiring needed. There is deliberately no other offline indicator.

## Outbox coalescing

When the user edits the same entity several times while offline, queue **one** outbox row instead of many. The core helper [`enqueueCoalescedOutboxUpdate`](../src/lib/offline/core/outbox-coalescing.ts) finds an existing pending `update` row for the same domain + entity, merges patches via your `mergePatches` callback, and preserves the original `ifInState`. If no row exists, it enqueues a new mutation.

Wrap it in a domain-specific function on your offline store. Contacts example — [`enqueueCoalescedContactUpdate`](../src/lib/offline/contacts/contacts-offline-store.ts) passes `coalesceContactPatches` as `mergePatches` and domain payload builders.

## Patch merge (optimistic cache vs outbox)

Domains with partial updates need **two** merge functions:

1. **`apply*Patch`** — merge a patch into the cached entity for the optimistic UI. `null` in sparse maps means "delete this key" (resolved view).
2. **`coalesce*Patches`** — merge two pending patches for the outbox. `null` entries are **kept** so the flush payload still tells the server to delete the id.

Contacts implements this pattern in [`contacts/contacts-patch-merge.ts`](../src/lib/offline/contacts/contacts-patch-merge.ts): `applyContactPatch` for cache updates, `coalesceContactPatches` for `enqueueCoalescedOutboxUpdate`. Notes follows the same shape for note fields.

## Testing multi-domain isolation

Core tests prove that contacts, notes, and docs share one Dexie database without table or outbox collisions:

- **Notes fixture:** [`__tests__/fixtures/notes-offline-fixture.ts`](../src/lib/offline/__tests__/fixtures/notes-offline-fixture.ts) — re-exports the production [`notes/notes-schema.ts`](../src/lib/offline/notes/notes-schema.ts) types and version constants (no duplicate registration).
- **Multi-domain test:** [`core/__tests__/offline-db-multi-domain.test.ts`](../src/lib/offline/core/__tests__/offline-db-multi-domain.test.ts) — opens a DB with core + contacts + notes tables and asserts isolated writes and composed upgrades.

Import fixtures and production schema modules only from tests — not from app runtime.

## Account session

Persist the username per domain so the cache can be found while offline:

```ts
import {
  rememberOfflineUsername,
  resolveOfflineUsername,
} from "@/lib/offline/core/offline-account";

rememberOfflineUsername("notes", username);
const username = resolveOfflineUsername("notes", session?.user.username);
```

Contacts keeps a thin wrapper ([`offline-session.ts`](../src/lib/offline/core/offline-session.ts)) for back-compat; new apps can call the core helpers directly.

## Where user content lives

A change to what sign-out clears, or to where offline content is stored, starts from this list. The Dexie account database is one of the stores. Note and document bodies live in their own y-indexeddb databases, and an unsaved collab body is not an outbox row.

| Store             | Holds                                                                                                                                                          | Name                                                                                                                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account database  | Domain tables, `meta`, and the `outbox`                                                                                                                        | `wgw-offline-*` ([`offline-db.ts`](../src/lib/offline/core/offline-db.ts))                                                                                                                                                                                                                       |
| Collab room       | Note and document bodies. Text that has not reached the server is `pendingServerSave` in the y-indexeddb `custom` store                                        | `<room>:v2`, plus the pre-v2 names `<room>` and `/<room>` ([`docsCollabIndexedDbKey`](../src/lib/collab/docs-collab-persistence.ts), [`docsCollabLegacyIndexedDbKeys`](../src/lib/collab/docs-collab-persistence.ts), [`PENDING_SERVER_SAVE_KEY`](../src/lib/collab/pending-server-save-key.ts)) |
| Offline settings  | Remembered usernames and device content settings (the old key `wgw.offline.deviceContentSettings` stays for one release)                                       | `localStorage` keys `wgw.offline.*`                                                                                                                                                                                                                                                              |
| Storage policy    | Device profile, per-app mode and budgets. Device configuration, not synced data; a sign-out the user starts removes it, a session that ends by itself keeps it | `localStorage` key `wgw.device.storagePolicy` ([`storage-policy.ts`](../src/lib/offline/core/storage-policy.ts))                                                                                                                                                                                 |
| Memory twin       | What an app in mode `off` holds: rows, outbox and collab rooms live only in this tab                                                                           | no IndexedDB name ([`memory-offline-data.ts`](../src/lib/offline/core/memory-offline-data.ts), [`collab-room-backend.ts`](../src/lib/collab/collab-room-backend.ts))                                                                                                                             |
| Push subscription | The browser `PushSubscription` and its server row                                                                                                              | one per browser profile; none on a shared device profile                                                                                                                                                                                                                                         |

`wgw.ui.*` is interface preference. The Docs outbox records file operations (`create`, `rename`, `trash`, `star`). A collab edit still waiting on the server is only the `pendingServerSave` flag in the room database.

### Member sign-out

On a shared device profile the sign-out screen uses the same device-wide counts as the wipe (every domain, listed collab rooms, and the in-memory data of this tab and of other open tabs, counted over the `wgw-memory-wipe` topic). The dialog always appears; Cancel changes nothing. The wipe clears the in-memory data of every tab. The rest of this section describes the own-profile flow.

[`wgwLogout`](../src/lib/api/wgw/http.ts) clears the stores above on a user-initiated member sign-out. [`/logout`](../src/wegotworkspace/src/wegotworkspace-logout.tsx) counts outbox rows plus collab rooms that still hold `pendingServerSave` on the databases the wipe will delete, and asks before discarding them. The total is device-wide when `indexedDB.databases()` can list every account. When that count cannot be read, the dialog still appears. [`countDiscardedUnsyncedChanges`](../src/lib/offline/core/offline-wipe.ts) opens a collab database only when that listing already contains it, because opening a missing name creates one.

The same sign-out deletes the server push row, then unsubscribes in the browser. When the delete fails, for example offline, the browser still unsubscribes; the server prunes the row once the push service rejects that endpoint. A failed step is recorded on the session debug ring and the rest of sign-out continues.

A guest-share sign-out revokes the guest token and leaves the member's databases, collab rooms, and push subscription in place. Refresh failure and refresh expiry clear the session and leave the offline stores and the push subscription in place. The browser records which account last posted its push subscription (`wgw.push.subscriber`, kept by the wipe). When a different account signs in next, [`ensurePushPermissionAndSubscribe`](../src/notifications-core/src/ensure-push-subscription.ts) unsubscribes that subscription and subscribes again, so the new account gets its own endpoint. After that replacement the old endpoint is dead, and the server prunes the previous account's row once the push service rejects it. A subscription with no record is posted as-is: re-subscribing outside a user gesture can fail in Safari and leave the browser without push. If a previous account's row already points at that endpoint, it stays live and keeps delivering that account's pushes to this browser until the subscription changes or that account signs out.

When `indexedDB.databases()` is missing or rejects, the wipe reaches only accounts whose usernames are still in `wgw.offline.*.username`. Collab rooms then come from the notes and docs tables in those databases, so a `:v2` room with no row there survives. On that path the count still opens the derived room names. `deleteDatabase` of a name that does not exist does nothing, so the wipe passes the full derived list.

## Storage policy

Every write of synced user data to the device goes through one policy ([architecture note](../../../docs/architecture/storage-policy.md)). `storagePolicy(app)` is the only read path. It answers `full`, `lean` or `off` per app and per device. The setting lives in `localStorage` under `wgw.device.` so it is readable before the first Dexie open. A session that ends by itself keeps it; a sign-out the user starts removes it.

- **Governing app.** Every registered offline domain has exactly one governing app in `appForOfflineDomain` (`drive`, `docs`, `notes`, `tasks`, `contacts`, `calendars` → `calendar`, `meet-chat` → `chat`, `threads` → `chat`, `team-labels` → `drive`, `versions` → `docs`). A domain with no governing app fails the contract test.
- **Backend per mode.** `offlineDbForAccount(accountKey, domain)` and `openCollabPersistence(app, name, doc)` pick the backend. `full` and `lean` use IndexedDB and y-indexeddb; `off` uses an in-memory twin behind the same interfaces, so call sites never branch on the mode. A failed write while offline in `off` is "not saved until online" (`useUnsavedInMemory(app)`), never a silent drop.
- **Lowering a mode** wipes that app (`wipeOfflineDomain`) after the user saw the exact counts from `countDomainWipe` (outbox rows, pending collab bodies and, for Drive, queued uploads). **Raising** copies each tab's memory into the durable backend first (`changeStorageMode`); if a copy fails the mode stays.
- **Device profile.** `own` keeps today's behavior and sign-out prompt. `shared` defaults every app to `off`, creates no push subscription (an existing one is dropped and a `shared-device` flag in the push-scope store keeps the service worker from re-subscribing), persists no collab room, and always asks before signing out, showing the device-wide counts (`useSharedSignOutPlan()`). A device with no answer (`profile` null) depends on how it got there. A device that was never asked behaves as before: every app `full`. A fresh sign-in marks the answer pending (`markDeviceAnswerPending`), and until it is given every app is `off`; the device is asked at every fresh sign-in (`useDeviceProfileQuestion()`). After a sign-out the user starts, which removes the answer, `sharedDeviceSignedOut` treats the missing profile like `shared`, so an open tab cannot write account data back.
- **Contract.** [`offline-storage-gate.test.ts`](../src/lib/offline/core/offline-storage-gate.test.ts) runs every registered domain and every app in `off` against spies on IndexedDB and `localStorage`, checks that a shared sign-out leaves nothing behind, and pins the modules allowed to open a durable store. Adding a store of synced data means going through the gate, or adding the module to that allowlist with a reason.

## Definition of "ready to ship"

A new offline app is ready when it:

1. Claims a block in `OFFLINE_DOMAIN_VERSION_RANGES` and registers tables via `registerOfflineDomainTables` (enforced at registration — out-of-range or duplicate versions throw).
2. Implements store / flush / hybrid operations following the closest reference domain (Contacts for patch-merge entities, Notes for entity-list bootstrap, Docs for file-path content).
3. Uses `satisfies OfflineDomainStore` / `OfflineDomainOperations` adapters for compile-time contract checks (not runtime-enforced).
4. Reuses core connectivity, hybrid bootstrap, `ConnectivitySyncRunnerRegistry`, outbox coalescing, the conflict channel, and the shell offline indicator — with **no cross-domain coupling**.
5. Adds any new store of user content to [Where user content lives](#where-user-content-lives), including the member sign-out wipe. A body that lives outside the Dexie account database has to be named there or sign-out will leave it behind.
6. Names its governing app in `appForOfflineDomain` and opens its database with `offlineDbForAccount(accountKey, domain)`, so the [storage policy](#storage-policy) can keep its data off the device.

**Examples:** Notes (app #2) ships with bootstrap sync, reconnect UX, hook tests, and live e2e. Docs (app #3) ships editable text offline via Yjs + y-indexeddb with reconnect flush and pending-sync indicators in the collab workspace.

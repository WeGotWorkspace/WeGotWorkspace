# FileNode node-identity design (JMAP filenode, #439)

> **Issue:** [#439](https://github.com/WeGotWorkspace/wegotworkspace/issues/439) · **Epic:** [#435](https://github.com/WeGotWorkspace/wegotworkspace/issues/435) · **Spec folder:** `.agents/specs/archive/2026/450-jmap-envelope-filenode/`
> **External spec:** draft-ietf-jmap-filenode-14 (pinned) · **Depends on:** real blobs (#438, merged)
>
> Design gate for the files envelope build (chunk F). The build Task derives its acceptance criteria from this document.

## Problem

draft-ietf-jmap-filenode-14 requires **stable node ids** with mutable `name`/`parentId`, and a `FileNode/changes` method. The drive has neither: every surface is **path-addressed** (REST `DriveService` items are `{type, path, name, size, time}`; WebDAV nodes are `FlysystemNode` wrappers around storage keys; the DAV ETag is `sha1(key:mtime:size)` — it changes on rename), and Flysystem has no changelog. The only UUIDs in the drive domain identify **share records** (`drive_shares.id`), not nodes.

Verified starting facts (2026-08-13):

- **REST writes** all funnel through `DriveService` (`createItem`, `handleUpload`, `renameItem`, `deleteItems`); there is no REST copy endpoint.
- **WebDAV writes** happen in `FlysystemNode::setName()` (MOVE), `FlysystemFile::put()/patch()/delete()`, `FlysystemDirectory::createFile()/createDirectory()/delete()/moveInto()`. The node methods have **zero hooks**, but the server registers after-method plugins — `SearchIndexPlugin` (`afterMethod:{PUT,PATCH,MKCOL,DELETE,MOVE,COPY}`) is the precedent to copy.
- **Drift already exists** between the path-keyed stores: REST rename rewrites `drive_shares.path` (`DriveShareService::rewritePathPrefix`) but not stars; WebDAV MOVE updates **only** the search index (shares and stars go stale); deletes clean neither; leftover on-disk `.notes` trees (personal and group) are migration source and are **not** the Notes store (Decision 4), and collab `.yjs` sidecars write the same tree outside `DriveService`; `FlysystemFile::patch()` bypasses `put()` with a raw `fopen`.
- **Backfill precedent:** `SearchIndexerService::reindexAll()` walks `allDirectories()` + `allFiles()` on `wgw_files`.
- **Rights resolution exists:** `DriveShareAuthorizer::resolvePathContext` (owner/group → full; else deepest member grant; else guest session) → `DriveShareAccess::rightsFor()`.

## Decision 1 — index table, global change sequence, tombstones

New table **`jmap_file_nodes`** (wgw connection), maintained alongside the disk:

| Column | Type | Notes |
|--------|------|-------|
| `id` | PK auto | internal |
| `node_id` | string(64), unique | **stable FileNode id**, `fn-` + UUID, minted once per node, survives rename/move |
| `storage_key` | string(1024), unique among live rows | current path (`users/...` / `groups/...`) |
| `parent_node_id` | string(64) nullable, index | tree link by **id**, not path (rename of an ancestor touches only that ancestor's row) |
| `name` | string(255) | current basename |
| `is_dir` | bool | draft `nodeType` file/directory (no symlinks — decision 6) |
| `size_bytes` | bigint nullable | files only |
| `content_sha256` | char(64) nullable | files only; updated on content writes (bytes are in hand at write time) |
| `created_at` / `modified_at` | timestamps | draft `created` / `modified` |
| `change_seq` | bigint, index | **global monotonic sequence**, bumped on every mutation of the row |
| `deleted_at` | timestamp nullable | **tombstone** — destroyed nodes keep their row (with bumped `change_seq`) so `/changes` can report them |

Sequence source: a single-row counter table (`jmap_file_node_seq`) incremented in the same transaction as the row write — portable across SQLite/MySQL, totally ordered.

**State string** = `<token>.<scopeHash>`: the counter value at read time, encrypted for the user (#2584; a plain `<seq>` up to `jmap_file_node_meta.plain_cursor_max` is still accepted), and a 128-bit hash of the account's sorted account roots (own tree plus member Teams) followed by the sorted `(grant id, access)` pairs of its live, visible member grants (`FileNodeSyncState`, #1926, #2063). Every FileNode method returns this form, including `FileNode/set` `oldState`/`newState`/`ifInState` and `FileNode/query` `queryState`. A `sinceState` whose `scopeHash` differs from the current one (a Team join or leave, or a grant added, revoked, hidden or changed), a grant-only state from before #2063, or a legacy all-digit state → `cannotCalculateChanges`, because roots and grants never appear in the sequence. `FileNode/changes(sinceState)` = rows with `change_seq > since`, **filtered to the account's visible set** (decision 5), split into created (`created after since`), updated, destroyed (tombstones). A node that moved out of the visible set is destroyed for that account too: every move records the key each re-keyed node left (`jmap_file_node_departures`), and a node whose key at `since` was visible and whose key now is not lands in `destroyed` (#2036, RFC 8620 §5.2). The reverse is an arrival (#2063): a live node created at or before `since` whose key at `since` was out of sight, or under a dot folder such as `.notes` (not a list path), and whose key now is a visible list path lands in `updated`. A move records every re-keyed descendant, so a folder dragged into a Team drive or out of `.notes` reaches the caller with its whole subtree. Tombstones are pruned after a retention window (default 30 days); a `sinceState` older than the pruning horizon → `cannotCalculateChanges` (client refetches — same honesty as the other domains).

Ancestor renames do **not** bump descendants (`parent_node_id` links by id), so a folder rename that stays in sight is exactly one `updated` entry — the id-stability test from the spec folder. Only a move into sight (above) also lists the descendants.

## Decision 2 — maintenance hooks: shared service invoked from both write paths

A new **`FileNodeIndexService`** owns all index mutations (`recordCreate`, `recordContentWrite`, `recordMove`, `recordDelete` — each bumping `change_seq`), invoked from:

1. **REST:** `DriveService` mutation methods (`createItem`, `renameItem`, `deleteItems`), next to the existing search-sync calls. (`handleUpload` was removed in #1518.)
2. **WebDAV:** a new **`FileNodeIndexPlugin`** modeled 1:1 on `SearchIndexPlugin` (`afterMethod:{PUT,PATCH,MKCOL,DELETE,MOVE,COPY}`). MOVE knows source + destination paths at the HTTP layer, so the plugin **re-keys the index subtree while keeping every `node_id`** — this is where rename-stability comes from on the DAV path.

Rejected alternative — wrapping the Flysystem adapter: it would catch collab writes we deliberately do **not** index (decision 4; product Notes are CalDAV VJOURNAL and do not write this tree), misses `FlysystemFile::patch()` (raw `fopen`, bypasses `put()`), and loses MOVE semantics (adapter sees delete+create on some drivers). The two-call-site approach matches how search indexing already works and reuses its best-effort pattern (`BestEffortSearchIndexSync`): index failures log (`file_node_index_sync_failed`) and never fail the user's write.

## Decision 3 — drift is expected; reconcile, don't pretend

Out-of-band writes (direct disk access, admin operations, the `patch()` fopen path, crashed half-updates) will desynchronize any index. Mitigations, in order:

1. **Lazy self-heal:** `FileNode/get`/`query` listings compare the index against the disk for the directories they touch; missing rows are minted (new ids), stale rows tombstoned — same best-effort posture as search.
2. **Full backfill/reconcile command:** `wgw:jmap:filenodes-reindex` walks the tree (the `reindexAll()` pattern), keyed by `storage_key`: existing keys keep their `node_id`, new keys are minted, vanished keys are tombstoned. Doubles as the initial backfill (hash computation for `content_sha256` happens here; expensive but one-time and resumable — hash lazily on first read if the walk is interrupted).
   A keyset `FileNode/query` page (below) never reconciles: every write through the app already updates the index, so the walk is one SQL query of ids. Drift from writes past the app heals when that folder is listed (a `parentId` query) or with the reindex command — run it after a restore or a migration. The unfiltered non-keyset query reads the index alone as well (the spec's query-cost constraint). The remaining tree reconcile, `FileNode/get` without ids, loads the visible tree in one query and lists each folder on disk; a folder costs SQL only when its listing differs from the index.
3. **Documented limitation:** an out-of-band rename is indistinguishable from delete+create → the node id changes. Every remote-FS protocol on top of a plain filesystem shares this; it goes in the deviations section of the envelope docs.

The plugin work also surfaces two **pre-existing** drive bugs this design does not fix but the build should file issues for: WebDAV MOVE leaves `drive_shares.path` and stars stale (REST rename already rewrites shares).

### Paging the whole tree (#2063)

The WGW extension `https://wegotworkspace.org/jmap/filenode-tree` (listed in `using`) lets a client copy the account's whole visible tree in a few chained requests ([2063-one-file-tree](../../../../.agents/specs/2063-one-file-tree/plan.md), chunk S1):

- `FileNode/query` takes two top-level arguments next to `position`, `limit` and `depth`. `idAfter` is a `node_id` keyset: ids greater than it, in ascending `node_id` order (`sort` empty or `[{property: "id"}]`, no filter, no position). `asOfState` keeps only nodes created at or before that state's sequence; its grant hash is not checked, because the client's `FileNode/changes` catch-up from that state notices a grant change. The scope is the unfiltered one (home, member Teams, live member-grant share roots), without the archived Project tree, all in SQL, so a page is short only at the end. `total` is returned only with `calculateTotal: true`.
- Because both arguments are top-level, `#idAfter` references `/ids/{limit-1}` of the previous query and `#asOfState` the `/state` of a `FileNode/get` with `ids: []` at the start of the request. With `maxCallsInRequest` 32 the first request holds that state get plus 15 query+get pairs, later requests 16 pairs.
- `FileNode/get` returns `path`, the node's virtual path (`/` plus the storage key, the inverse of `StoragePaths::virtualToStorageKey`). A share root keeps its owner's `parentId` and path, so two share roots with the same name stay apart.
- `fileNodeQuerySortOptions` includes `id`; without the extension an `id` sort orders the usual candidate set in PHP.
- Within one JMAP request every FileNode call reuses the account's roots, member grants and change sequence from the first call (`JmapRequestContext::remember`). Any call that is not a `/get`, `/query`, `/changes` or `/queryChanges`, and every sequence bump, makes later calls read them again. A first request of state get plus 15 pairs costs about 40 SQL queries instead of 191.

## Decision 4 — surface scope: what is a FileNode

Indexed and exposed: the account's personal tree (`users/{username}/…`) and member group trees (`groups/{slug}/…`), **excluding**:

- collab sidecars (`.{name}.yjs`) and other dot-file internals — Drive browse and FileNode still agree that these are not listing entries.

**Exceptions** (indexed as FileNodes; Drive browse still hides them):

- the product trash directory `.Trash` (and its children). Drive “Move to Trash” is a FileNode create/move into that folder;
- leftover on-disk `.notes` trees (personal and group) and `.archive` **only** when it lives under `.notes` may still be indexed as FileNodes during/after migration. They are **not** the Notes store. Drive children listings still omit `.notes` via `DriveService::isHiddenNotesPath`. Other `.archive` directories stay hidden.
- **Notes left Drive:** FileNode no longer projects a `note` object. Notes are CalDAV VJOURNAL (`REST /notes/*` + vendor `urn:wgw:jmap:notes` on `POST /jmap`). See [notes.md](../../../../docs/architecture/notes.md). There is no FileNode query/get/set under `.notes` and no Drive star for notes. Shared with me (JMAP `FileShare`, #3223) always leaves note paths out; the old `includeNotes` flag is gone.

## Decision 5 — rights, visibility, and shared nodes

- **`myRights`** is derived at read time by resolving the node's current path through the existing `DriveShareAuthorizer` / `DriveShareAccess::rightsFor()` and mapping onto the draft's 8-boolean `FilesRights` (`mayRead`, `mayWrite` split per draft-14 into `mayAddChildren`/`mayRename`/`mayDelete`/`mayModifyContent`, `mayShare`, `mayReadItems` analogs). No new rights storage; inheritance is the authorizer's deepest-grant-wins walk, which matches the draft's ancestor-derived model. `mayShare` follows the authorizer (owners can share children; drive roots cannot) so the REST share dialog can show; `shareWith` writes stay off the envelope.
- **Phase-1 visible set = own tree + member group trees.** Shared-with-me subtrees (`drive_shares` grants) are **deferred**: the draft's discoverability rules (a grant appearing = a flood of `created` in `/changes`, derived-rights change propagation) interact with the per-account filtering of a global change sequence, and drive shares today are path-rooted rather than node-rooted. Revisit after the core envelope lands; `shareWith` writes stay out of scope entirely (roadmap non-goal).
- **`shareFlags` (WGW extension `https://wegotworkspace.org/jmap/filenode-share-flags`, #2063).** With that URN in `using` (session capability `{}`, members only), `FileNode/get` returns `shareFlags { hasShares, hasPublicShare, hasTeamShare }`: the caller's own live shares on the node, the same answer as the Drive listing badges (`DriveShareIndicators`), read in one batch lookup per call and skipped when `properties` leaves `shareFlags` out. A guest gets `null`. Every share create, update, revoke, accepted invite, removed grant and share path rewrite after a move bumps the node's `change_seq` (`DriveShareChangeRecorder`; the rewrite bumps again because `recordMove` runs before the share row follows), so `FileNode/changes` lists the node in `updated` and the client refetches the flags.
- **`isStarred` (WGW extension `https://wegotworkspace.org/jmap/filenode-stars`, #3222).** With that URN in `using` (session and account capability `{}`, members only), `FileNode/get` returns `isStarred`, the caller's own star, read in one batch lookup per call and skipped when `properties` leaves it out; a guest gets `false`. `FileNode/set` takes `isStarred` (a boolean) as an update: starring needs read access, a root cannot be starred (`forbidden`), and a node the caller cannot see answers `notFound`. Each change bumps the node's `change_seq`, so `FileNode/changes` lists it and the state moves. `FileNode/query` takes the filter condition `isStarred`; without a structural condition (`parentId`, `ancestorId`, `isTopLevel`) `isStarred: true` starts from the caller's starred rows, so it does not scan the tree. Stars stay in `drive_starred_items` by virtual path (`DriveStarService`) and follow moves as before. The app uses it instead of REST `files/star` and `files/starred`. Those routes stay, deprecated, for the `wegot` CLI: it sends only each method's own capability in `using`, so it cannot send this extension yet. A REST star bumps the FileNode state as well.
- **Drive context (WGW capability `https://wegotworkspace.org/jmap/drive-context`, #3222).** The JMAP Session carries the signed-in user's Drive context in `accountCapabilities[accountId]`: `{ name, role, roots }` (`DriveUserContext`; `role` is `admin` or `user`). The session-level object holds only `roots`. It replaces the REST `files/context`, so the web app reads the context from the Session it already fetched.

## Decision 6 — nodeType, blobs, and content

- **No symlink nodes.** The virtual tree has no symlink concept; `nodeType` is `file`/`directory` only. Creating a `symlink` node → `invalidProperties`.
- **File content blobIds are node-derived, not blob-store copies:** `fnb-{node_id}-{sha256-prefix}` served by the existing `/jmap/download` endpoint via a third resolver that streams from disk through the index. Copying drive content into `jmap_blobs` would double storage for no gain. The blobId value changes when content changes — allowed by draft-14 (blobId is mutable; the server updates `size` with it).
- **`FileNode/set` create/content-update consumes an uploaded `jb-…` blob** — after the write the node's blobId is the `fnb-…` derived one. Since #1500 the bytes are attached by streaming: a move for the last reference to the blob in the request, otherwise a streamed copy (split across calls when larger than one step). Nodes hold no references to `jb-` blobs; the reference checkers that exist cover part claims of open assemblies and attaches still copying a blob. See [jmap-blob-assembly.md](jmap-blob-assembly.md).
- **`content_sha256` is the true sha256 of the bytes** (#1500): every write path passes it, DAV COPY carries it across, and files discovered on disk are hashed in the walk or marked hash-pending with a provisional `fnb-` id until a budgeted hash job stores the true hash.
- **`webWriteUrlTemplate`: `null`** (clients use `FileNode/set` + upload), per the roadmap non-goal.

## Consequences for the build Task (chunk F acceptance criteria inputs)

1. Migration `jmap_file_nodes` + sequence table; `WgwSchemaMigrator::CURRENT_SCHEMA_VERSION` bump.
2. `FileNodeIndexService` + `DriveService` call sites + `FileNodeIndexPlugin` (DAV); best-effort logging.
3. `wgw:jmap:filenodes-reindex` backfill/reconcile command.
4. Envelope methods `FileNode/get|changes|set|copy|query` (+ `queryChanges` → `cannotCalculateChanges`) behind `urn:ietf:params:jmap:filenode` with a `FilesCapabilityProvider` (gate: `files_enabled`); `onExists` (null/`replace`/`rename`/`newest`), `onDestroyRemoveChildren`, `alreadyExists` + `existingId` per draft-14.
5. Download resolver for `fnb-…` ids.
6. Tests: rename/move id-stability (one `updated`, same id); WebDAV-side write visible in `/changes`; tombstone pruning → `cannotCalculateChanges`; `.notes` (and `.archive` under it) indexed while Drive browse still hides `.notes`; sidecar / other-dot exclusion; `onExists` matrix; group-tree visibility; lifecycle contract test per the spec folder.
7. Docs: envelope dispatch rows, deviations (out-of-band rename changes ids; shared-with-me deferred; no symlinks), draft revision pinned.

## Changes in pages

`FileNode/changes` honours `maxChanges`. Without it the answer is everything at once, as the web apps ask for it. With it, an answer that stops early has `hasMoreChanges: true` and a `newState` of the form `<token>.<scopeHash>.<nodeId>`: every change up to that node, within that sequence, was delivered. A client treats it as any other state. The node is in the state because one folder copy or move writes all its nodes under one sequence, which can be more than a page.

- Each page answers for the state it starts from: a node is compared as it is now with how it was at that state. Walking the pages ends in the server's tree, also when files change in between.
- A node created and edited later can be `created` in one page and `updated` in a later one, and an id the client never had can be `destroyed`. Both are harmless to a client that stores what `FileNode/get` returns.
- The feed reads only rows under the caller's roots. With 100,000 changes on the server of which 100 were the caller's, an answer took 10 ms and 0.4 MB instead of 527 ms and 188 MB (SQLite, one laptop, the feed alone). The database still walks the index of recent changes; it no longer loads them.

## Open questions (explicitly deferred, not blockers)

- Shared-with-me exposure (decision 5) — needs node-rooted shares or a share→node join; candidate follow-up epic item.
- WebDAV MOVE share/star drift (pre-existing) — file as separate bugs during the build.
- `caseInsensitiveNames`: the backing filesystems are case-sensitive in production (Linux); advertise `false` and support `compareCaseInsensitively` per-request as draft-14 allows.

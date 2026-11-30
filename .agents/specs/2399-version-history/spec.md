Source: #2399 (body-hash: 3efea617)
Goal: WeGotWorkspace/Product#160 (also WeGotWorkspace/Product#45)

# Version history for text files in Drive, Docs and Sheets

## Goal

Every non-binary text file in Drive, Docs and Sheets included, keeps earlier versions. The server records them at the point where file content is written, as reverse line deltas with keyframes. The browser restores an old version into a live Doc or Sheet as one minimal-edit Yjs transaction, so offline peers keep their edits. The same restore replaces today's rebuild when a file is replaced from outside. While offline, the browser makes its own checkpoints and uploads them on sync, and it keeps recent history of offline files locally. Spikes: `spike/version-history-store` (`docs/spikes/version-history-store.md`) and `spike/version-history-restore` (`docs/spikes/version-history-restore.md`).

## Non-goals

- Binary files (images, video, PDF, Office files).
- Restoring deleted files (trash covers that).
- Opening more formats in Docs.
- Per-keystroke history; the editor's undo covers that.
- Comments and suggestions in old versions.
- Row ids stored with Sheets versions (spike recommendation 3). They would bring lost offline typing in Sheets restores from 9 % of fuzz runs to 1 in 5,000. Follow-up after v1; the version record keeps room for it (see Data model).
- Visual design. The UI behaviour and acceptance criteria are here. Layout and look are the UI slice, reviewed with the product lead in Storybook.

## Affected packages

- packages/api: version store, recording at every content write, thinning, REST endpoints, OpenAPI.
- packages/apps: identity restore, outside-write replacement, offline checkpoints and history cache, shared history panel.

## Terms

- **Version:** one recorded state of a file's text, identified by `versionId`.
- **Head:** the newest version of a file. It is *open* while saves still update it in place, and *sealed* after that.
- **Keyframe:** a version stored as full content. Every other version is a **delta**: a line edit script that turns the next newer version back into this one.
- **Named version:** a version with a user-given name. It is never thinned.

## Behaviour

### Which files

- A file is versioned when its content is valid UTF-8, has no NUL byte in the first 8 KiB, and its extension or MIME type is text. The Docs collab allowlist (`packages/apps/src/lib/files/docs-collab-text-files.ts:4`) is a subset.
- Files above 8 MiB (`MAX_DIFF_BYTES`) are versioned as keyframes only.
- A file that stops being text (for example, a binary upload over a `.txt`) keeps its history. New binary content is not recorded.

### Recording

- A version is recorded on every content write, from every write path. The server compares the new content's sha256 with the head. If they are equal, nothing is recorded.
- **Rolling head.** While the head is open, a write replaces the head's content and adds the writer to its authors. The head is sealed when either:
  - 60 s have passed since it opened (`HEAD_WINDOW_S`), or
  - 60 s have passed since its last write (`HEAD_IDLE_S`). This is checked lazily, on the next write or read.

  The next write after sealing opens a new head.
- **Forced seal** (the current head is sealed and a new version starts), in these cases:
  - Before an outside overwrite. An outside overwrite is any write that is not a collab save, so: WebDAV, JMAP FileNode/set, MCP tools, replace on exists.
  - Before a restore.
  - When a user saves a named version.
- **First write of a file with no history (genesis).** Before the content is replaced, the old bytes are stored as the first version, with author unknown. This needs the bytes before the write, so every write path calls a pre-write hook (see Constraints).
- **Restore labels.** A collab save that carries `X-Wgw-Restored-From: <versionId>`, or a server-side restore, becomes its own version labelled `restored_from`. It is never coalesced with neighbouring writes.
- **Authors:** the principal of each write. Genesis and writes with no principal are recorded as `null` and shown as "Unknown".

### Thinning

This runs when a head is sealed, for that file only. There is no cron.

- Keep every version from the last 24 h.
- Between 24 h and 7 days, keep the last version of each hour.
- Older than 7 days, keep the last version of each day.
- These are always kept:
  - named versions,
  - versions labelled `before_overwrite`, `before_restore` or `restored_from`,
  - the genesis version.
- When a version is thinned away, its delta is folded into its older neighbour, so the chain stays valid.

### Storage

- Reverse deltas. The head is always a keyframe; each older version is a delta back from the next newer one. A keyframe is also written when the bytes of the deltas since the last keyframe exceed 50 % of the newest full size (deflated). It is written by size, not by count.
- **Diff:** our own linear-space Myers line diff over interned line ids. It trims the common prefix and suffix first. It stops at an edit cap (`DIFF_EDIT_CAP` = 4000) or a time budget (`DIFF_BUDGET_MS` = 2000) and then stores a keyframe. Port it from the store spike (`LineDiff`).
- **Edit script format:** runs of keep n / delete n / insert lines, deflated.
- **Integrity:**
  - Each version stores the sha256 of its full content.
  - A delta is applied once and checked against that hash before it is stored.
  - A read that rebuilds a version also checks the hash. On a mismatch it fails with `version_corrupt`; it never returns wrong text.
- **Location:** blobs live on the `wgw_data` disk under `versions/<nodeId>/`, never on the Drive files disk, so they never appear in Drive or WebDAV. History follows the FileNode id, so moves and renames keep it. A tombstoned node keeps its history until the trash is emptied, which hard-deletes the node and its versions.

### Data model

Table `wgw_file_versions`:

| column | type | note |
|---|---|---|
| `id` | bigint PK | |
| `version_id` | char(26) unique | public id (ULID) |
| `node_id` | string, index | `jmap_file_nodes.node_id` |
| `parent_version_id` | nullable | the version this one was made from |
| `merge_parent_version_id` | nullable | the second parent when offline checkpoints rejoin |
| `kind` | `keyframe` \| `delta` | |
| `blob_key` | string | on `wgw_data` |
| `content_sha256` | char(64) | of the full content |
| `size_bytes` | int | full content size |
| `stored_bytes` | int | blob size |
| `opened_at`, `sealed_at` | timestamps | `sealed_at` null = open head |
| `authors` | json | list of principals, `null` for unknown |
| `name` | nullable string(200) | named version |
| `label` | nullable enum | `genesis`, `before_overwrite`, `before_restore`, `restored_from`, `offline` |
| `restored_from_version_id` | nullable | |
| `client_time` | nullable timestamp | time an offline checkpoint was made |
| `meta` | nullable json | reserved (row ids later) |

### API

All REST, under the existing `files/*` group, with the same auth as `files/collaboration`. Every route checks read access to the node first (`DriveShareAuthorizer::assertMayRead`). Writing routes also check edit access (`assertMayEditContent`). Versions of a node the caller cannot read return 404.

| Method and path | Does |
|---|---|
| `GET files/versions?nodeId=…&before=…&limit=…` | Lists versions, newest first. Each item: `versionId`, `parentVersionIds`, `sealedAt`, `openedAt`, `clientTime`, `authors` (display names), `name`, `label`, `sizeBytes`. Paged by `before`. |
| `GET files/versions/{versionId}/content` | The full text, `text/plain; charset=utf-8`, with `ETag` = content sha256. |
| `POST files/versions` `{nodeId, name}` | Seals the head under that name. Returns the version. |
| `PATCH files/versions/{versionId}` `{name: string\|null}` | Renames the version, or clears its name. |
| `POST files/versions/{versionId}/restore` | Server-side restore, only for files that are **not** collab-editable. It seals the head as `before_restore`, writes the old content through the normal write path, and records it as `restored_from`. Returns 409 `restore_in_browser` for collab-editable files. |
| `POST files/versions/checkpoints` `{nodeId, baseVersionId, checkpoints:[{clientTime, name?, sha256, script}]}` | Uploads offline checkpoints in order. Each `script` is a forward line edit script from the previous checkpoint (the first one from `baseVersionId`). The server applies each one, checks the sha256, and stores them as `offline` versions on a branch from the base. The next sealed head gets `merge_parent_version_id`. Rejects a checkpoint whose hash fails, with `checkpoint_mismatch` (all-or-nothing per request). |

Collab PUT (`PUT files/collaboration`) accepts the optional header `X-Wgw-Restored-From: <versionId>`.

Diffs are computed in the browser from two contents, with `diff` (jsdiff, BSD-3-Clause). There is no diff endpoint.

**Traffic budget:** the list and content routes run only when the history panel is open. Checkpoint upload runs once per sync. Nothing polls.

### Restore in the browser (collab-editable files)

- The restorer's browser fetches the version content, parses it with the file's codec into a scratch Y.Doc, and applies one minimal-edit transaction to the live Y.Doc with origin `version-restore`:
  - **Docs and text:** Myers over blocks, best-overlap alignment of same-type blocks, a word-level text diff, and marks as formats.
  - **Sheets:** columns by ref; rows by content, then shared cells, then moves; minimal order edits.

  Port this from the restore spike.
- The transaction also writes the root map `collab-restore`: `{versionId, by, at}`.
- Then the normal save runs, with `X-Wgw-Restored-From`.
- **Undo:** one undo step for the restorer. Docs passes `trackedOrigins` including `version-restore` to the Collaboration extension. Sheets runs the restore under the per-user UndoManager's local origin.
- **Epochs (#2446):** the restorer must be on the current epoch. On `409 epoch_changed` it re-reads the document and recomputes. A restore never runs together with a compaction.
- **Outside writes (#1349):** `replaceDocumentWithExternalText` uses the same function: an outside write is "restore to this text". The salted rebuild stays only for a stored state that no client can read (`reseedOverUnreadableState`).

### Offline

- **Checkpoints.** While the browser has unsynced edits to a file, it keeps local checkpoints with the same rolling-head rules (60 s window, 60 s idle) and named versions. They are stored in Dexie table `version_checkpoints`, with fields: account, nodeId, baseVersionId, seq, clientTime, name, sha256, script.
- **Upload.** When the document's pending save succeeds, the browser uploads its checkpoints, then deletes them locally. If the upload fails, they stay and are retried with the next sync. A file with no `baseVersionId` (created offline) uploads after its first save, based on its genesis version.
- **History cache.** For files that are available offline (`drive_availability` / `docs_availability`), the browser caches the version list and the content of versions from the last 30 days (`HISTORY_CACHE_DAYS`) in Dexie table `version_cache`, filled when the panel opens or when the file syncs. Offline, the panel shows these cached versions and the local checkpoints, and marks older versions "Available when online".
- **Restoring offline** works for collab-editable files. It is an ordinary edit, and the restored-from header goes with the next save. For other text files, restore is online only.

### UI behaviour (look and layout: UI slice, reviewed with the product lead)

- One shared history panel in `src/lib`. Drive, Docs and Sheets each declare an entry point; nothing in it is per app. It uses the shared `SidebarPanel` (`packages/apps/src/sidebar-panel/src/sidebar-panel.tsx:59`).
- **The list:**
  - Grouped by editing session (consecutive versions less than 30 min apart), showing who and when; expanding a group shows its versions.
  - A filter for named versions only.
  - Labels: "Restored from …", "Before overwrite", "Made offline".
- **Selecting a version:**
  - shows its content, read-only;
  - can show a diff against now or against the previous version (text: inline line and word diff; Sheets: changed cells).
- **Actions:**
  - "Restore this version". Docs and Sheets: no confirm, the toast offers Undo. Other text files: a confirm, because the restore writes the file.
  - "Name this version" and "Save version" (needs edit rights).
  - "Copy text".
- **Notices:**
  - Active peers see a quiet toast: "<name> restored the version of <date>".
  - A peer who receives `collab-restore` after being offline sees, once: "Restored to the version of <date> by <name> while you were offline", with a link to history.
- **Offline:** cached and local versions work as above; the others show "Available when online".

## Technical constraints

- **Write paths.** Every write path below must record. Each one already ends in `FileNodeIndexService::recordContentWrite` (`packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`), but that call runs *after* the bytes are replaced and has no actor. So:
  - `recordContentWrite` gets a required `?WriteActor $actor` argument, plus the write kind (`collab` | `outside`). Every caller must change, which makes a missed path a static-analysis error and not a silent miss.
  - The version recorder runs inside it.
  - For genesis, every path calls `recordBeforeContentWrite` (`:515`) before the bytes change. The recorder copies the old bytes there only if the node has no history yet.

  The paths:

  | Path | Write | Today |
  |---|---|---|
  | WebDAV PUT (existing and new file) | `FlysystemFile::put` (`packages/api/app/Dav/Storage/FlysystemFile.php:17`), `FlysystemDirectory::createFile` (`FlysystemDirectory.php:23`) | after: `FileNodeIndexPlugin::afterWriteMethod` (`packages/api/app/Dav/Server/FileNodeIndexPlugin.php:150`); before: `beforeWriteContent` / `beforeCreateFile` (`:57-58`) |
  | JMAP FileNode/set with a blob | `FileNodeSetService::writeContent` (`packages/api/app/Services/Jmap/FileNodes/FileNodeSetService.php:519`) | before: `recordBeforeContentWrite` (`:517`) |
  | JMAP note Markdown | `FileNodeSetService.php:543` | to verify |
  | Replace on exists | `FileNodeSetService.php:682,688` | to verify |
  | Collab PUT | `DocCollabDocumentService::put`, markdown write (`packages/api/app/Services/Collab/DocCollabDocumentService.php:173`), index at `:182` | no pre-write hook |
  | MCP Drive and Docs write tools | `DriveService::writeText` (`packages/api/app/Services/Drive/DriveService.php:354`) | no pre-write hook |

- **Actor per path:**
  - REST/collab: `CollabActorResolver::requirePrincipal`.
  - JMAP: `principalFor($username)` (`FileNodeSetService.php:111`).
  - DAV: `DavCurrentUsername::of($server)`.
  - MCP: the `$principal` argument (`DriveService.php:333`).
- **Not content writes:** uploads land on the data disk and reach Drive only through FileNode/set. WebDAV COPY is index-only (`recordCopy`); the copy starts with no history, and its first write makes a genesis version. JMAP copy is refused.
- **Moves, renames, trash** keep `node_id` (`FileNodeIndexService::moveNode`, `:428-431`; trash is a move, `FileNodeRelocator.php:58-68`). History needs no move hook.
- **Hard delete** of a node (`FileNodeSetService.php:204-210`, and emptying trash) deletes its versions and blobs in the same bookkeeping step (`DrivePathBookkeeping::afterDelete`, `packages/api/app/Services/Drive/DrivePathBookkeeping.php:74`).
- **Locking:** recording runs under the per-file lock the write already holds (the collab PUT takes a cache lock). Other paths take `versions:<nodeId>` for the head update.
- **Shared hosting:** no git, no PECL, no shell. The diff stays inside `memory_limit` 128M up to 8 MiB (spike: 64 MB peak at 8.2 MB). The time budget keeps one diff under 2 s.
- **Licences:** the PHP side is our own code. The client adds `diff` (jsdiff, BSD-3-Clause), which goes into `THIRD_PARTY_NOTICES.md` and must pass `pnpm run check:licenses`.
- **Backups:** the `wgw_data` disk must be in the admin backup ZIP so that history is backed up. To verify in chunk A.

## Edge cases

- **Two writers in one minute:** one head, both authors.
- **A byte-identical rewrite:** no version (hash equal).
- **An outside overwrite during an open collab head:** the head is sealed first (`before_overwrite`), then the overwrite is its own version.
- **An offline checkpoint based on a thinned version:** the server keeps the base it can still rebuild (thinning never removes a version that has a pending branch child within 30 days). If the base is gone, the upload gets `base_missing` and the browser rebases its checkpoints on the current head. Their scripts are recomputed from their stored content.
- **A file that grows past 8 MiB:** keyframes from then on; older deltas stay valid.
- **Restore of a version whose text the codec cannot round-trip:** the restore applies what the codec parsed. The resulting version records its own content, which may differ from the source (spike: 7 % of Docs round-trips differ in whitespace).
- **A user who loses read access:** the history is gone for them too (404).
- **Two people restoring at once:** both transactions merge, and both prior states stay in history.

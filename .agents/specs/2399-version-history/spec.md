Source: #2399 (body-hash: fa16fa93)
Goal: WeGotWorkspace/Product#160 (also WeGotWorkspace/Product#45)

# Version history for text files in Drive, Docs and Sheets

## Goal

Every non-binary text file in Drive, Docs and Sheets included, keeps its earlier versions.

- **Recording:** the server records versions where file content is written. This covers save swaps and replace-on-exists, which keep the file's history.
- **Storage:** reverse line deltas with keyframes.
- **Restore:** one minimal-edit Yjs transaction. In an open editor the browser applies it; anywhere else the server writes the old text, and the next client applies it through the same function the outside-write path uses. Either way offline peers keep their edits.
- **Offline:** the browser makes its own checkpoints and uploads them on sync, and it keeps recent history of offline files locally.

Spikes: `spike/version-history-store` (`docs/spikes/version-history-store.md`) and `spike/version-history-restore` (`docs/spikes/version-history-restore.md`).

## Non-goals

- Binary files (images, video, PDF, Office files).
- Restoring deleted files (trash covers that).
- Opening more formats in Docs.
- Per-keystroke history; the editor's undo covers that.
- Comments and suggestions in old versions.
- Row ids stored with Sheets versions (spike recommendation 3). They would bring lost offline typing in Sheets restores from 9 % of fuzz runs to 1 in 5,000. This is a follow-up after v1; `meta` keeps room for it.
- Visual design. UI behaviour and acceptance criteria are here; layout and look are the UI slice, reviewed with the product lead in Storybook.

## Affected packages

- packages/api: version store, recording on every content write, deferred seal and thinning, REST endpoints, OpenAPI.
- packages/apps: shared line diff (TS port), identity restore, outside-write replacement, offline checkpoints and history cache, shared history panel.

## Terms

- **Version:** one recorded state of a file's text, identified by `versionId`.
- **Head:** the newest version of a file. It is *open* while writes still update it, and *sealed* after that.
- **Open head:** has no blob of its own. Its content is the current Drive file.
- **Keyframe:** a version stored as full content.
- **Delta:** a version stored as a line edit script that turns the next newer version back into this one.
- **Named version:** a version with a user-given name. It is never thinned.
- **Document identity:** the history owner. This is the FileNode id, carried over to the surviving node by a save swap and by replace-on-exists (see Recording).

## Behaviour

### Which files

- A file is versioned when all of these hold:
  - its content is valid UTF-8,
  - it has no NUL byte (checked over the whole file, in the same pass as the UTF-8 check),
  - its extension or MIME type is text.
- On the server, the collab-editable subset is `CollabDocFormats` (`packages/api/app/Services/Drive/CollabDocFormats.php`). The client mirror is `packages/apps/src/lib/files/docs-collab-text-files.ts:4`.
- Files above 8 MiB (`MAX_DIFF_BYTES`) are versioned as keyframes only.
- A file that stops being text (for example a binary upload over a `.txt`) keeps its history. Its new binary content is not recorded.

### Who sees history

History holds text that was later removed (passwords, redacted passages). So:

- Listing and reading versions require **edit access** (`DriveShareAuthorizer::assertMayEditContent`), not read access, **and** a principal that is not a guest.
- `assertMayEditContent` lets a guest with edit rights through (`effectiveRights`), so a new `assertMaySeeHistory` adds the role check (`role === 'guest'` → deny, as at `packages/api/app/Services/Drive/DriveShareAuthorizer.php:181`).
- Viewers and all guest sessions (`liveGuestSession`), edit guests included, see no history; the routes return 404 for them. Edit guests can still save, and their writes are recorded.
- Decided by the product lead on 2026-11-30.

### Recording

**When a write is recorded**
- Every content write from every write path (table under Technical constraints) is recorded. The server compares the new content's sha256 with the head; if they are equal, nothing is recorded.

**Rolling head**
- While the head is open, a write only updates the head row (`last_write_at`, authors). There is no blob and no diff, because the open head's content is the Drive file itself.
- The head is sealed when either:
  - 60 s have passed since it opened (`HEAD_WINDOW_S`), or
  - 60 s have passed since its last write (`HEAD_IDLE_S`).

  Every seal check runs in the **pre-write hook**, before the bytes change, because the open head's content is the file itself. A read never seals; the open head is listed as "Current".
- **Drift check.** In the pre-write hook, the head's `content_sha256` is compared with the FileNode index (`jmap_file_nodes.content_sha256`), which every write path keeps true. The file's bytes are hashed only when its size or mtime differs from what the head row observed at its last write (`observed_size`, `observed_mtime`; the index has no file mtime, and its `updated_at` is a row time). If the content drifted, the current bytes are stored first as a version labelled `after_gap`.
- The drift check sees changes the index knows of, and changes on disk that alter size or mtime. A same-size, same-mtime edit on disk outside WGW is not seen. That is accepted, because the index has the same blind spot.
- **Sealing** happens in the pre-write hook. It copies the head's content to the data disk as a keyframe. After the response (deferred), the previous keyframe is turned into a delta against it, and thinning runs.
- So at most two keyframes per file exist between a seal and its deferred step. The delta chain is never invalid, because a delta is only ever made against a sealed, immutable keyframe.

**Forced seal**
A forced seal happens synchronously, before the new content lands:
- before an outside overwrite (any write that is not a collab save): WebDAV PUT, JMAP FileNode/set, MCP tools, replace on exists, and save swap;
- before a restore;
- when a user saves a named version.

It copies the current bytes to the data disk (a copy, no diff) and labels the version `before_overwrite` or `before_restore` when that applies.

**Genesis**
- If the file has no history yet, the forced-seal step stores the old bytes as the first version (author unknown, label `genesis`). Every write path therefore calls a pre-write hook.

**Save swap** (`FileNodeIndexPlugin::isSaveSwap`, `packages/api/app/Dav/Server/FileNodeIndexPlugin.php:175`)

A WebDAV MOVE to or from a temporary name (`~…`, `….tmp`, `.~lock.…`, `…~`, `.#…`). Editors use two patterns:

1. **Over the top:**
   1. PUT `tmp`
   2. MOVE `tmp` → `doc`, which overwrites.
2. **Away and back:**
   1. PUT `tmp`
   2. MOVE `doc` → `doc~`
   3. MOVE `tmp` → `doc`
   4. DELETE `doc~`

Rules:
- **MOVE of a document to a temp name** (`doc` → `doc~`): an ordinary move. The history stays with the node (now at `doc~`). The server also writes a **swap ledger** row `{path: doc, documentId, at}` to table `wgw_file_version_swaps`, valid for 10 minutes.
- **MOVE of a temp file onto a path** (`tmp` → `doc`), in either pattern:
  1. The document for that path is the node that is overwritten, if there is one. Otherwise it is a ledger row for that path that is younger than 10 minutes.
  2. In the pre-write hook, that document's head gets a forced seal (`before_overwrite`). For "away and back", its content is the file at `doc~`, where the node now lives.
  3. After the move, the document's versions are re-pointed to the node that now lives at `doc` (`VersionStore::adopt(fromDocumentId, toNodeId)`). The new content is recorded, and the ledger row is used up.
  4. The temp file's own versions, if any, are dropped.
- **The later DELETE of `doc~`** deletes no history: its versions were adopted away.
- **A DAV MOVE with overwrite:** today `moveNode` does not look for an existing row at the destination key, so the overwritten node seems to stay live next to the moved one (`packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:428`). This is an existing bug. Chunk A1 fixes it: `adopt` runs first, then the overwritten row is tombstoned in the same step. A test covers it, including that `FileNode/changes` now reports the overwritten id as destroyed.
- **A `doc` → `doc~` with no swap back within 10 minutes** stays an ordinary rename. The history lives at `doc~`, like any rename. Expired ledger rows are removed on the next ledger write.

**Replace on exists** (`FileNodeSetService::replaceSibling`, `packages/api/app/Services/Jmap/FileNodes/FileNodeSetService.php:671`)
- This destroys the existing node and creates a new one.
- The existing node's history is adopted by the new node in the same step that keeps the Docs state (`replaceKeepingDocsState`, `:682`, `:688`) **before** the hard delete runs.
- It is recorded as an outside overwrite.

**Restore labels**
- A restore is saved at once, not debounced, with `X-Wgw-Restored-From: <versionId>`.
- The server checks that `versionId` belongs to the same document identity. A wrong id gets 422 `version_not_in_file`.
- The server seals before and after, so the `restored_from` version holds exactly the restore result plus anything merged in that same save.
- An offline restore is its own checkpoint, labelled `restored_from`. It does not ride on a later save.

**Authors**
- Each version records **saved by**: the principal of each write.
- A collab save may also send `X-Wgw-Editors: <principal ids>`. The saving browser collects the Yjs client ids of the structs in the updates it applied since its last save, and maps them to users through awareness. Clients without awareness (offline peers) stay unknown.
- The server keeps only ids that have edit access, and stores them as **edited by**.
- `edited_by` is a display hint that the client supplies; an editor could attribute edits to others. `saved_by` is the only trusted value (audit, accounting).
- The UI shows "Edited by" when known, and "Saved by" otherwise.
- Genesis and writes with no principal have no author and show as "Unknown".

**Failure policy**
- Recording never fails a write. The recorder runs inside a try/catch at every call site, as the index update does today.
- On a failure it logs `file_version_record_failed` (node id, error) and sets `gap_after` on the last good version.
- The next recorded version gets label `after_gap`. The UI shows "Some changes between <time> and <time> were not recorded".
- A missing pre-write genesis copy also counts as a gap.

### Thinning

- Thinning runs in the deferred step after a seal, for that file only. There is no cron.
- **Time used:** `effective_time` = `client_time` when present, clamped between the base version's time and the upload time; otherwise `sealed_at`.
- **Rules by `effective_time`:**
  - keep every version from the last 24 h;
  - between 24 h and 7 days, keep the last version of each hour;
  - older than 7 days, keep the last version of each day.
- **Always kept:**
  - named versions;
  - versions labelled `genesis`, `before_overwrite`, `before_restore`, `restored_from`, `after_gap`;
  - every batch tip of an offline upload, until the merge save for that upload has arrived (`pending_merge`); after that, only the last checkpoint (the one the merge points to). A seal by someone else between two batches can therefore never thin away the base of the next batch. A tip whose merge save never arrives (device gone, cache wiped) is kept for 30 days and then becomes an ordinary `offline` version; a later upload gets `base_missing`.
- **Folding:** when a version is thinned away, its delta is folded into its older neighbour, so the chain stays valid.
- **Bounds:** one deferred step folds at most 50 versions (`THIN_BATCH`), and continues on the next seal.
- A file that is never written again is never thinned. A day of heavy editing then stays at up to 60 versions per hour. This is accepted for v1, and chunk Q's storage accounting must count it.

### Storage

- **Storage order is insertion order.** Each sealed version has a per-document `seq` that only grows. The storage chain runs by `seq`, apart from display order (`effective_time`) and from the parent graph.
- **An open head has no `seq`.** It gets the next `seq` when it is sealed.
- A checkpoint upload first seals the open head (pre-write rules), then gives its checkpoints the next `seq` values. The sealed version with the highest `seq` is therefore always the newest keyframe, and a branch never breaks the chain.
- **Reverse deltas.** The sealed version with the highest `seq` is a keyframe. Each older version is a delta back from the next higher `seq`, and is made only in the deferred step. Folding a thinned version joins it with its next-lower `seq` neighbour.
- **Extra keyframes:** a keyframe is also kept when the deflated bytes of the deltas since the last keyframe exceed 50 % of the newest full size (deflated).
- **Diff:** a linear-space Myers line diff over interned line ids, with common prefix and suffix trimmed. It has an edit cap (`DIFF_EDIT_CAP` = 4000) and a time budget (`DIFF_BUDGET_MS` = 2000); above either, a keyframe is stored. It is ported from the store spike (`LineDiff`). The browser uses a TS port of the same algorithm (see Edit script format).
- **Integrity:**
  - Each version stores the sha256 of its full content.
  - A delta is applied once and checked against that hash before it is stored.
  - A read that rebuilds a version checks the hash. On a mismatch it returns `version_corrupt` and never wrong text.
- **Location:**
  - Blobs live on the `wgw_data` disk under `versions/<documentId>/`, never on the Drive files disk.
  - History follows the document identity, so moves and renames keep it.
  - A tombstoned node keeps its history until the trash is emptied.
  - A hard delete that is **not** adopted (see Recording) deletes the versions and blobs.

### Edit script format (wire and storage, shared by PHP and TS)

**Lines**
- Content is bytes. It is split after every `\n` (LF), and each line keeps its terminator.
- `\r` is part of the line, so CRLF files round-trip exactly.
- A final segment without `\n` is a line without a terminator.
- An empty file has zero lines.

**Script**
- JSON: `{"v":1,"ops":[…]}`. Each op is one of:
  - `["k",n]` keeps n lines;
  - `["d",n]` deletes n lines;
  - `["i",["line\n",…]]` inserts lines, terminators included.
- Applying the ops in order to the base lines must consume every base line.

**Storage and wire encoding**
- Storage: the JSON is UTF-8 and raw-deflated (zlib level 6).
- Wire: plain JSON inside the request body.

**Implementations**
- The client diff is `packages/apps/src/lib/versions/line-diff.ts`, a port of the PHP `LineDiff` with the same cap and budget.
- Display diffs in the panel use the restore's Myers diff (`lib/versions/restore-myers.ts`), never the script diff.

**Conformance**
- A shared set of vectors, `packages/api/tests/Fixtures/versions/line-diff-vectors.json` (base, target, script, sha256), is run by PHPUnit and by Vitest.
- It covers: CRLF, no trailing newline, empty file, Unicode, a whole-file replace, and cap overflow.

### Data model

Table `wgw_file_versions`:

| column | type | note |
|---|---|---|
| `id` | bigint PK | |
| `version_id` | char(26) unique | public id (ULID) |
| `document_id` | string, index | FileNode `node_id` of the current owner; rewritten by `adopt` |
| `parent_version_id` | nullable | the version this one was made from |
| `merge_parent_version_id` | nullable | the offline branch tip this version merged |
| `seq` | nullable int | per-document insertion order, set at seal (null while open); unique with `document_id`; the storage chain |
| `kind` | `open` \| `keyframe` \| `delta` | `open` = head, no blob |
| `blob_key` | nullable string | on `wgw_data` |
| `content_sha256` | char(64) | of the full content |
| `size_bytes` | int | full content size |
| `stored_bytes` | int | blob size |
| `opened_at`, `last_write_at`, `sealed_at` | timestamps | |
| `client_time` | nullable timestamp | offline checkpoint time |
| `saved_by`, `edited_by` | json | principal ids |
| `name` | nullable string(200) | |
| `label` | nullable enum | `genesis`, `before_overwrite`, `before_restore`, `restored_from`, `offline`, `after_gap` |
| `restored_from_version_id` | nullable | |
| `gap_after` | bool | |
| `pending_merge` | bool | batch tip of an offline upload whose merge save has not arrived; not thinned for 30 days (`PENDING_MERGE_DAYS` = `HISTORY_CACHE_DAYS`), then an ordinary `offline` version |
| `observed_size`, `observed_mtime` | nullable | file size and mtime seen at the head's last write; input to the drift check |
| `client_checkpoint_id` | nullable char(26) | unique with `document_id`; idempotency |
| `meta` | nullable json | reserved (row ids later) |

Table `wgw_file_version_swaps`: `path_key`, `document_id`, `created_at`. This is the save swap ledger: rows live for 10 minutes and are used up when a swap comes back.

**Blobs never move.** `blob_key` is the source of truth. After an `adopt`, older blobs stay under the old `versions/<documentId>/` prefix, and new blobs go under the new id. Hard delete and folding remove blobs by `blob_key`.

### Locking

- One lock per document identity: `versions:<documentId>`. Every path takes it through the shared scoped `VersionLocks::with()` (`packages/api/app/Services/Versions/VersionLocks.php`), never through `Cache::lock` directly. Besides the recorder, the services under `packages/api/app/Services/Versions/` that touch versions outside a content write take it there themselves: `CollabVersionSave`, `VersionCheckpoints`, `VersionHistory`, `VersionMaintenance`, `VersionMoves` (decided 2026-12-02; routing them through the recorder adds nothing). The rules below (reentrancy, lock order, synchronous work only) apply to all of them.
- **Reentrant within one lock scope.** `Cache::lock` is not reentrant, so the recorder keeps a set of held ids that belongs to the lock scope (`VersionLocks::with($documentIds, fn)`), not to the request.
  - Taking an id the current scope already holds is a no-op.
  - When the outermost `with` returns, it releases the cache locks and removes its ids in a `finally`, so the set is empty again.
  - A server-side restore holds the lock across its `before_restore` seal and the write, and the write's pre-write hook then takes it without waiting.
- **The deferred step** is queued only after the outermost scope has exited. It opens its own scope and takes the cache lock again, so it never runs unlocked next to a new write.
- **Long-lived workers** (Octane, queue workers): `VersionLocks` is a scoped binding, reset per request or job. A test asserts the set is empty at the start of the deferred step.
- **Several ids** (for `adopt`) are taken in sorted order of `document_id`.
- **Lock order** is fixed: a path that already holds the collab document lock (`DocCollabDocumentService`, `packages/api/app/Services/Collab/DocCollabDocumentService.php:281`) takes the version lock inside it. No path takes the version lock first and the document lock second.
- **Under the lock**, only synchronous work runs: the head row update and the forced-seal copy. The deferred step (delta, thinning) takes the version lock again on its own, after the response.

### Request cost

- In the request: a hash compare, a row update and, on a forced seal, one file copy. There is no diff.
- After the response (`dispatchAfterResponse`): at most one delta (≤ `DIFF_BUDGET_MS`) and up to `THIN_BATCH` folds, each with its own time check. If the deferred step stops early, the next seal finishes it.
- `dispatchAfterResponse` **runs** on shared hosting. The response only returns early under PHP-FPM (`fastcgi_finish_request`). Under CGI or mod_php the client waits for the deferred step; the time budget bounds that wait. Admin → Health shows the SAPI so admins can tell.

### API

All routes are REST under the `files/*` group, with the same auth as `files/collaboration`.

> **Update (#3225):** these routes moved to JMAP under `urn:wgw:jmap:versions`. The list is `FileVersion/query` (filter `nodeId`, paged by `position`/`limit` with `total`) plus `FileVersion/get`; content is a blob download (`/jmap/download/{accountId}/{blobId}/{name}`, `blobId` from the record); naming and renaming are `FileVersion/set` (create `{nodeId, name}`, update `{name}`); restore is `FileVersion/restore` `{id}`; checkpoints are `FileVersion/importCheckpoints`. Access rules, limits and error codes are unchanged; errors carry the old HTTP `status` and `code`. The table below is the original REST design.

- Every route requires edit access to the document (see Who sees history).
- Versions of a document the caller cannot edit return 404.

| Method and path | Does |
|---|---|
| `GET files/versions?nodeId=…&before=…&limit=…` | Lists versions, newest by `effective_time` first. Each item: `versionId`, `parentVersionIds`, `effectiveTime`, `sealedAt`, `clientTime`, `savedBy`, `editedBy` (display names), `name`, `label`, `sizeBytes`, `gapAfter`. The open head is listed as "Current". Paged by `before`, an opaque cursor on (`effective_time`, `version_id`), because ULID order is not `effective_time` order. |
| `GET files/versions/{versionId}/content` | The full text, as `text/plain; charset=utf-8`, with `ETag` = the content sha256. |
| `POST files/versions` `{nodeId, name}` | Seals the head under that name and returns the version. |
| `PATCH files/versions/{versionId}` `{name: string\|null}` | Renames the version, or clears the name. |
| `POST files/versions/{versionId}/restore` | Server-side restore, for every text file. It seals the head as `before_restore` and writes the old content through the normal outside-write path. For collab files, the next client applies that write through the identity restore (`replaceDocumentWithExternalText`), so offline peers keep their edits. The version is recorded as `restored_from`. Used by the Drive panel when no editor is open, by MCP tools and by the API. |
| `POST files/versions/checkpoints` `{nodeId, baseVersionId, baseSha256, mergedInto?, checkpoints:[{checkpointId, clientTime, name?, restoredFrom?, sha256, script \| blobId}]}` | Uploads offline checkpoints, in order (see Offline). A checkpoint id already stored for the node returns that version unchanged, so retries are safe. A base that no longer exists returns 409 `base_missing`; a base whose content hash is not `baseSha256` returns 409 `base_changed`; both carry the current sealed head id. A hash mismatch on a checkpoint rejects the whole request with 422 `checkpoint_mismatch`. `mergedInto` sets the merge link on an earlier save (see Offline). Returns the stored version ids. Limits below. |

**Checkpoint upload limits** (enforced by the server; the client's batch size is not a limit)
- **Body cap before parsing:** `CHECKPOINT_MAX_BODY_BYTES` = 2 MiB. A middleware rejects a larger `Content-Length`, or a body without one that passes the cap while read, with 413, before any JSON is parsed. The SAPI still buffers up to `post_max_size` (32M), as for `CspReportBodyLimit` (`packages/api/routes/api.php:100`); the cap keeps the parse and apply cost bounded.
- **Count:** at most `CHECKPOINT_MAX_PER_REQUEST` = 200 checkpoints per request; more is 422 `too_many_checkpoints`.
- **`blobId`:** resolved only through `JmapBlobService::find($username, $blobId)` (`packages/api/app/Services/Jmap/Blobs/JmapBlobService.php:182`), so a blob of another account is not found (422 `checkpoint_blob_invalid`). Its stored size is checked against `MAX_DIFF_BYTES` before it is read; the content must be valid UTF-8 without NUL bytes.
- **Applied result:** applying a script stops as soon as the output passes `MAX_DIFF_BYTES`; the request fails with 422 `checkpoint_too_large`.
- **Rate limit:** limiter `wgw-versions-write`, keyed by principal (not IP), on `POST files/versions/checkpoints` (30 per minute), and on `POST files/versions`, `PATCH files/versions/{id}` and `POST files/versions/{id}/restore` together (30 per minute). Over the limit is 429. History does not count toward storage yet (chunk Q), so this limit is what keeps one editor from filling `wgw_data`.

**Collab GET and PUT** (`GET` / `PUT files/collaboration`) return the document's current version: `versionId` (the open head, or the newest sealed version when no head is open) and `contentSha256` (the hash of the stored text, Markdown or `.ycsv`, that was just read or written; for a `?format=yjs` read, the text the sidecar was saved against). PUT returns them in its JSON body. GET answers with raw bytes, 204 or 304, so it returns them as headers `X-Wgw-Version-Id` and `X-Wgw-Content-Sha256`, on 200 and 304. The browser keeps the pair as the base for offline checkpoints (see Offline).

**Collab PUT** accepts these optional headers:
- `X-Wgw-Restored-From`
- `X-Wgw-Editors`
- `X-Wgw-Merges-Checkpoint: <versionId>`: set on the first save after a checkpoint upload.
  1. In the pre-write hook, the open head is sealed, so the merge version never holds someone else's still-open edits.
  2. The save is recorded as its own version, with `merge_parent_version_id`, and sealed at once.
  3. If the save is byte-identical to the head that was just sealed (another online peer already saved the merged state), the merge link goes on that head. The link is never dropped.

**Diffs** for display are computed in the browser from two contents, with the restore's Myers diff (`lib/versions/restore-myers.ts`). There is no diff endpoint and no diff dependency.

**Traffic budget:** list and content run only while the panel is open, and the checkpoint upload once per sync. Nothing polls.

### Restore in an open editor

- The browser fetches the version content and parses it with the file's codec into a scratch Y.Doc.
- It applies one minimal-edit transaction to the live Y.Doc, with origin `version-restore`:
  - **Docs and text:** Myers over blocks, best-overlap alignment of same-type blocks, a word-level text diff, and marks as formats.
  - **Sheets:** columns by ref; rows by content, then shared cells, then moves; minimal order edits.

  Both are ported from the restore spike.
- The transaction also appends `{versionId, by, at}` to the root `Y.Array` `collab-restores`. It keeps the last 10.
- Then the browser saves at once, with `X-Wgw-Restored-From`.
- **Undo:** one undo step for the restorer.
  - Docs passes `trackedOrigins` including `version-restore` to the Collaboration extension.
  - Sheets: the per-user UndoManager tracks `version-restore` next to its local origin, so the restore is one undo step for the restorer and leaves other people's stacks alone.
- **Epochs (#2446):** the restorer must be on the current epoch. On `409 epoch_changed` it re-reads and recomputes. A restore never runs together with a compaction.
- **Outside writes (#1349):** `replaceDocumentWithExternalText` uses the same function. The salted rebuild stays only for a stored state that no client can read (`reseedOverUnreadableState`).
- **No editor open:** the panel uses the server-side restore. There is no undo step; the `before_restore` version is one click away.

### Offline

**Checkpoints**
- While the browser has unsynced edits to a file, it keeps local checkpoints, with the same rolling-head rules (60 s window, 60 s idle) and named versions.
- They are stored in Dexie table `version_checkpoints`: account, nodeId, baseVersionId, checkpointId (ULID), seq, clientTime, name, restoredFrom, sha256, script (forward, from the previous checkpoint).
- The base content is stored once per offline run, in `version_checkpoint_bases`. Any checkpoint's content is the base plus its scripts replayed, so there is no full copy per checkpoint.

**Base**
- When the browser goes offline with a file, the base is the `versionId` and `contentSha256` from its last collab GET or PUT response, and the base text in `version_checkpoint_bases` is the stored text of that response: the bytes it read, or the bytes it sent with the PUT. After a `?format=yjs` read the browser has no such bytes and stores its codec's text of the Y.Doc instead. `baseSha256` is always the hash of the browser's own stored base text, so any difference from the server's version (in-place head edits, a codec round trip) ends in `base_changed` and a rebase, never in a stuck upload. Edits merged into the Y.Doc after it (remote or local, not yet saved) are part of the first checkpoint's script, not of the base.
- If that version was the open head, other peers may still change it in place while this browser is offline. The upload seals it first; its content hash then no longer matches `baseSha256`, and the server returns `base_changed` (see Rebase).

**Upload order**
1. The browser uploads its checkpoints (`POST files/versions/checkpoints`) in batches of at most 1 MiB JSON (`CHECKPOINT_BATCH_BYTES`), below the server cap.
   - The first batch sends the stored base (`baseVersionId`, `baseSha256`). Each later batch's base is the last version returned by the batch before it, with that checkpoint's `sha256`.
   - A checkpoint whose script alone is over the limit is sent as `blobId` instead of `script`: the full text goes through the existing chunked upload (`jmap/upload`), and the server reads the blob.
   - The server applies each checkpoint, checks the hash, and stores the checkpoints as `offline` versions on a branch from the base.
2. The browser sends its pending collab save with `X-Wgw-Merges-Checkpoint: <last uploaded versionId>`.
3. The browser deletes its local checkpoints once the upload and the merge link have both succeeded.

**The save never waits on the upload**
- A failed checkpoint upload never holds back the collab save: the offline Yjs edits are saved on reconnect as always, without the `X-Wgw-Merges-Checkpoint` header. The browser keeps the `versionId` from that PUT response.
- The upload is retried with the next sync. When it succeeds after the save, it sends `mergedInto: <that versionId>`. The server sets the merge link on that version (it must belong to the same document and have no merge link yet; otherwise the link is skipped and logged). The link is never dropped silently.
- Checkpoint ids make every retry safe.

**Rebase (`base_missing`, `base_changed`)**
- `base_missing`: the base was thinned or adopted away. `base_changed`: the base's content differs from `baseSha256`. Both return the current sealed head id.
- The browser fetches that version's content, replays its checkpoints from the stored base, diffs the first one against that content, and retries once. If that fails too, the checkpoints wait for the next sync.
- A file created offline uploads after its first save, based on its genesis version.

**History cache**
- For files that are available offline (`drive_availability` / `docs_availability`), the browser caches in Dexie table `version_cache`:
  - the version list;
  - the content of versions from the last 30 days (`HISTORY_CACHE_DAYS`).
- The cache is filled when the panel opens and when the file syncs.
- While offline, the panel shows the cached versions and the local checkpoints, and marks older versions "Available when online".

**Restoring offline** works for collab-editable files, as a `restored_from` checkpoint. For other text files, restore is online only.

### UI behaviour (look and layout: UI slice, reviewed with the product lead)

The designer's screens are mockups. The build reuses existing components and patterns; where a mockup differs from an existing component in spacing, colour or detail, the existing component wins.

**Entry points**
- Docs and Sheets editor: a clock icon button, last in the header actions (after the edit mode and the ⋮ Share menu), tooltip "Version history". It shows a pressed state while the panel is open.
- Not yet in the All Docs, Sheets home or Drive lists: an entry from a list is still open (product lead, 2026-12-15). The server API serves any text file already.
- Only people who can edit the file see the entry. Viewers and guests do not.

**Panel** (one component in `src/version-history/`, on `SidebarPanel`)
- Header: "Version history" and close.
- Filter: a segmented control "All | Named only". Default "All"; the last choice is remembered per device.
- List, newest first:
  - "Current" (the open head), with a "Name version" action.
  - "On this device" with "N versions not sent yet", only when this device holds local checkpoints.
  - Groups per local day and part of the day, under the suite's sticky list heading: "Yesterday · Late afternoon". Parts: Late night (0–6), Early morning (6–9), Morning (9–12), Early afternoon (12–15), Late afternoon (15–18), Evening (18–21), Late evening (21–24). Rows are times and authors, plus "Unknown" when a version has no author.
  - Named versions sit in time order with a tag icon and medium weight. No amber: amber means comments and focus.
  - Labels as plain muted text on the row: "Restored from <date>", "Made offline", "Before overwrite".
  - Gap note as plain muted text between groups: "Some changes between <time> and <time> were not recorded".
  - "Load older" at the bottom.
- Row menu of a named version: Rename, Remove name, Copy text.
- Selected row: the shared selection style.

**Viewing a version (editor)**
- Clicking a row replaces the document with that version, read-only. Clicking "Current" or closing the panel returns to the live document.
- One shared bar (the suite `FormatBar`) takes the format bar's place and height in Docs and Sheets alike (the page does not move): "Compare with" and a segmented "Now | Previous" (default Now; disabled on the oldest version); a menu with "Copy text" and "Name version"; and "Restore".
- Body per file type:
  - Docs: the read-only Markdown body from `text-editor-core`, with the word diff inline.
  - Sheets: the live sheet's own frame, read-only (chrome, formula bar, grid, footer), with changed cells and rows marked, a summary such as "3 cells changed · 1 row removed" in the footer, and a marker on sheets that changed.
  - Other text files: plain text with line numbers and a line diff.
- Diff colours: red with strikethrough for the older side, green for the newer side. With "Now" red is this version and green is now; with "Previous" red is the version before and green is this version.
- Below 1160 px (phones included) the panel is the suite drawer, like Calendar invitations. Opening a version steps the drawer aside: the version fills the editor area with a back arrow to the list, "Restore this version" at the bottom, and Copy text and Name version in the menu.

**Restore**
- Restore asks first in the suite's confirm dialog ("Restore <date> as current?", "You can go back to the previous version in history.", Cancel and Restore); then a toast "Restored" with Undo. Undo steps back the restore only: after another edit it does nothing and says "You edited after the restore, so Undo is off. The version before it is in history." The same text as now gives "This is already the current version".

**Offline**
- The existing connectivity indicator shows offline; the panel adds no label of its own.
- Versions whose content is on the device show and open as usual. Others are dimmed with "Available when online" and cannot be opened.
- Restore works offline for collab-editable files (toast "Saved as soon as you're back online"); for other text files Restore is disabled with "Restoring .<ext> files needs a connection".
- "Name version" works offline (it becomes a named checkpoint). Rename and Remove name need a connection.

**Notices** (the existing toasts, one at a time)
- Someone else restores while the file is open: "<name> restored the version of <date>", with View.
- Restores while this device was offline, once on reconnect: "While you were offline, <name> restored <date>", or "While you were offline, the file was restored <n> times", with View.

**Not in v1:** a storage meter, history of deleted files, comments or suggestions in old versions, a keystroke timeline, deleting versions.

## Technical constraints

**Write paths**

Every content write path must record. Each one ends in `FileNodeIndexService::recordContentWrite` (`packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`) or in `recordCreate` (`:218`, which calls `recordContentWrite` for an existing key). Both run after the bytes are replaced and take no actor. So:
- `recordContentWrite` and `recordCreate` get required arguments `?WriteActor $actor` and `WriteKind $kind` (`collab` | `outside` | `create` | `binary`). Every caller must change, so a missed path is a static-analysis error and not a silent miss.
- The version recorder runs inside these calls (after the write) and in a pre-write hook (before the write). Today `recordBeforeContentWrite` (`:515`) also sets the Docs outside-write marker (`recordBeforeExternalWrite`). The version pre-write hook is a separate method, `recordBeforeVersionedWrite`, which `recordBeforeContentWrite` calls; the collab PUT and MCP paths call only `recordBeforeVersionedWrite`. Neither sets the outside-write marker today (`DriveService.php:354`), and versioning must not change that.

| Path | Write | Pre-write hook | After |
|---|---|---|---|
| WebDAV PUT, existing and new file | `FlysystemFile::put` (`packages/api/app/Dav/Storage/FlysystemFile.php:17`), `FlysystemDirectory::createFile` (`FlysystemDirectory.php:23`) | `beforeWriteContent` / `beforeCreateFile` (`FileNodeIndexPlugin.php:57-58`) | `afterWriteMethod` (`:150`) |
| WebDAV MOVE save swap | `afterMove(..., $saveSwap)` (`packages/api/app/Services/Drive/DrivePathBookkeeping.php:44`, `:55`) | MOVE to a temp name: write a ledger row. MOVE from a temp name: forced seal of the document found by the overwritten node or the ledger | adopt + record (see Recording) |
| JMAP FileNode/set create | `FileNodeSetService.php:300` | new | `recordCreate` |
| JMAP FileNode/set with a blob | `FileNodeSetService::writeContent` (`FileNodeSetService.php:519`) | `recordBeforeContentWrite` (`:517`) | `:469` |
| JMAP note Markdown | `FileNodeSetService.php:543` | to be added in chunk A1 | `recordContentWrite` |
| Replace on exists | `replaceSibling` (`FileNodeSetService.php:671`, `:682`, `:688`) | forced seal of the existing node | adopt before `destroyNode`, then record |
| Collab PUT | `DocCollabDocumentService::put` (`DocCollabDocumentService.php:173`) | `recordBeforeVersionedWrite`, under the document lock | `:182` |
| MCP Drive and Docs write tools | `DriveService::writeText` (`packages/api/app/Services/Drive/DriveService.php:354`) | `recordBeforeVersionedWrite` | `:355` |
| Doc attachment images | `DocAttachmentsService::storeImageForDoc` (`packages/api/app/Services/Drive/DocAttachmentsService.php:57`) | none (binary) | kind `binary`: actor recorded, no version |

**Actor per path**
- REST/collab: `CollabActorResolver::requirePrincipal`.
- JMAP: `principalFor($username)` (`FileNodeSetService.php:111`).
- DAV: `DavCurrentUsername::of($server)`.
- MCP: the `$principal` argument (`DriveService.php:333`).
- Doc attachments: the document's writer.

**Not content writes**
- Uploads land on the data disk and reach Drive only through FileNode/set.
- WebDAV COPY is index-only (`recordCopy`); the copy starts with no history, and its first write creates the genesis version.
- JMAP copy is refused.

**Moves, renames, trash**
- These keep `node_id` (`FileNodeIndexService::moveNode`, `:428-431`; trash is a move, `FileNodeRelocator.php:58-68`). Only save swap and replace need `adopt`.

**Hard delete**
- A hard delete that is not adopted removes versions and blobs in the same bookkeeping step (`DrivePathBookkeeping::afterDelete`, `DrivePathBookkeeping.php:74`).

**Shared hosting**
- No git, no PECL, no shell.
- The diff stays inside `memory_limit` 128M up to 8 MiB (spike: 64 MB peak at 8.2 MB).
- The deferred step bounds work per request.

**Licences**
- The PHP side is our own code.
- The client adds no diff library: display diffs use our own Myers diff.

**Backups**
- The `wgw_data` disk must be in the admin backup ZIP. To verify in chunk A1.

## Edge cases

- **Two writers in one minute:** one head; both are in `saved_by` (and in `edited_by` when sent).
- **A byte-identical rewrite:** no version.
- **An outside overwrite during an open collab head:** the head gets a forced seal (`before_overwrite`), then the overwrite is its own version.
- **A save swap by an editor that never writes in place:** every save keeps the same history (adopt).
- **An offline checkpoint whose base was thinned:** `base_missing`, then recompute from the stored contents against the current head.
- **A checkpoint upload whose response is lost:** the retry returns the same versions (`client_checkpoint_id`).
- **A file that grows past 8 MiB:** keyframes from then on; older deltas stay valid.
- **A version whose text the codec cannot round-trip:** the restore applies what the codec parsed. The resulting version records its own content, which may differ from the source (spike: 7 % of Docs round-trips differ in whitespace).
- **A user who loses edit access:** the history is gone for them too (404).
- **Two people restoring at once:** both transactions merge; both earlier states stay in history.
- **A recording failure:** the write succeeds and history shows a gap.
- **A real rename to a temp-like name** (`doc` → `doc~`), followed within 10 minutes by an unrelated new file moved onto `doc` from a temp name: the new file inherits the old history through the ledger. This is rare and accepted.
- **A file replaced by a guest (or anyone) through replace-on-exists:** the old node goes to the owner's trash, but its history was adopted by the new node. Restoring the old file from the trash gives it back without history; its versions live on the replacing file.
- **A change outside WGW (directly on disk):** the next write's drift check stores the disk content as `after_gap` first.

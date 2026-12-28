Source: #2446 (body-hash: 47e332f4)
Goal: WeGotWorkspace/Product#153

# Incremental collab saves and epoch compaction for Docs and Sheets

Technical translation of Epic #2446. The design comes from spike 10 (`prototypes/ycsv/docs/spike-10-yjs-growth.md` on `spike/yjs-growth`). The trigger is decision 18 (2026-11-27): compaction runs only on open or close, by the browser that is alone in the document. Chunks and proof live in [plan.md](./plan.md). Owners and paths are in [tasks.md](./tasks.md).

## Goal

Today every collab save sends the whole text and the whole Yjs state. That state grows with every edit and never shrinks, and the server refuses it past a hard cap. This Epic replaces that save model with four parts:

1. **Update log.** Each save appends the Yjs v2 update made since the last acknowledged save to a per-document log. The server stores the bytes as they come and never parses Yjs.
2. **Fold.** A browser that loaded the base and the log saves their merge as the new base, in the same epoch. Nothing is lost and nobody has to rebase.
3. **Epoch compaction.** Past a size threshold, the lone browser rebuilds the document from the stored base plus log (its content, with its ids) into fresh Yjs items under a new epoch id. The server archives the old epoch's final state under that epoch's id.
4. **Rebase.** A peer that is still on an old epoch merges its unsynced edits into the archived state. It then rebuilds the new base locally and replays the difference as ordinary operations: by Yjs item identity for Docs and text fields, by row and column id for Sheets.

The hard caps (`MAX_YJS_BYTES` and friends) become a small per-request cap, a soft per-document threshold that triggers compaction, and a hard stored-base cap per shape.

## Non-goals

- Subdocuments or chunked storage for very large sheets.
- A version history UI on top of epoch archives (WeGotWorkspace/Product#45). Version history (#2399) keeps its own store.
- Moving resolved comment threads out of the document (spike 10 § 5.1). Threads stay in the doc and survive compaction.
- A different save cadence. Saves keep today's debounce (2 s, at most 3 s). Saving less often is a separate traffic decision.
- Any visible UI. If a slice turns out to need a visible change (a new message, a dialog), that part waits for the product lead.
- Server-side Yjs. The server stays Yjs-blind (core value; PHP has no maintained Yjs).

## Affected packages

- `packages/api`: collab document service, a new update-log store, text-fields state store (Notes, Tasks), routes, OpenAPI, migrations, maintenance.
- `packages/apps`: shared collab lib (`src/lib/collab`), Docs collab engine (`src/text-editor-core/docs-collab`), the Sheets shape (`src/sheets-core/src/collab`), the text-fields shape, relay frames, the offline layer, e2e traffic harness.
- `.agents/specs`, `docs/` (API docs for the new routes).

## Technical constraints

### Storage

- **The base stays where it is.** The base is the Yjs sidecar `.{name}.yjs` on the files disk for Docs and Sheets, and the state row for text fields. Old clients keep reading it, renames move it (`CollabSidecarMover`), and listings hide it.
- **The log and the archive live on the `wgw_data` disk, keyed by the file node id.** Version blobs set the precedent (`versions/<documentId>/`). A rename or trash keeps the node, so the log follows without bookkeeping. Paths are `collab/<nodeId>/log/<epoch>/<seq>.u` for log entries and `collab/<nodeId>/archive/<epoch>.a` for archives. Text-fields documents follow their state rows: a Note has one row per calendar object, so its id is `tf-notes-<calendarObjectId>`; a Task has one row per (calendar object, VTODO uid), because a native client can put a second VTODO in the same file (`TaskTextFields::findState`), so its id is `tf-tasks-<calendarObjectId>-<first 32 hex of sha256 of the UTF-8 bytes of vtodo_uid>`. Blobs use the same id: `collab/<id>/…`. A Task moved to another list gets a new calendar object, so its id changes: the state row is dropped (#2208), and its log and archives go with it by cascade, so the next join seeds from the VTODO text. A Note moved to another notebook keeps its calendar object, so its id, state and log stay.
- **The order lives in a table.** `collab_update_log` has the columns `document_id` (`varchar(64)`: a node id `fn-…` or a text-fields id as above, which the uid hash keeps within 64 characters), `epoch` (`varchar(20)`), `seq`, `bytes`, `blob_key`, `created_at`. Its unique key is (`document_id`, `epoch`, `seq`). A row in `collab_epochs` holds, per document, the current epoch, its parent, the base etag, and `compacted_bytes`: the v1 length of the rebuilt state at the last compaction, as the compactor reports it in the Compact header (the server cannot compute it; it never parses or gunzips Yjs). The Sheets threshold reads it. `seq` increases inside an epoch and starts at 1. A fold does not reset it: after a fold through `foldsThrough`, `lastSeq` stays at the highest seq ever appended in that epoch and the next append takes `lastSeq + 1`, so the document tag and the link triple never repeat a value. Only a compaction starts the new epoch at 0. Appends take the existing document lock (`DocCollabDocumentService::documentLockKey` for files, `CollabTextState::locked` for Notes and Tasks), so sequence numbers have no gaps.
- **Document identity.** If the index has not seen the file yet, the server indexes it before the first append. A save without a resolvable node falls back to today's full-state path (`e0` only).
- **Copies.** When a DAV COPY (single file or directory; JMAP `FileNode/copy` refuses today) leaves a copied base sidecar at the destination, the server copies the log rows, log blobs, archives and `collab_epochs` row onto the destination node id. It copies them as opaque bytes, right after the index records the copy (`FileNodeIndexService::recordCopy`). It also copies the source's sidecar-link row to the destination (including `content_etag`, `epoch` and `log_seq`), so a flagged source stays flagged at the destination. When no sidecar was copied, it copies nothing, because log entries without their base cannot be applied. The destination then opens from its text, as today.
- **Opaque bytes.** The server stores update bytes, base bytes and archive bytes as sent. A body may be gzipped (magic bytes, as `collab-sidecar-gzip.ts` already detects). The server never decompresses it.
- **Encodings.** The base is always a Yjs **v1** update, which today's loaders read with `Y.applyUpdate`. It is gzipped only where the shape gzips today (`compressSidecar`, Sheets) while the document is in `e0`, and may be gzipped for every shape after it leaves `e0`, where old clients are refused anyway. Log entries and archived entries are **v2** updates. The new load gunzips each gzipped part (base or entry, detected by magic bytes) first, then applies the base with `Y.applyUpdate` and each entry with `Y.applyUpdateV2`. A fold re-encodes the merged state as v1. An old client that is still allowed to load (an `e0` document with an empty log) therefore always gets bytes it can apply.

### Wire format

The collab endpoints already use one framed binary body (`FramedPayload`): a JSON header with lengths, then the parts. The new requests reuse it. No JSON `number[]` bodies: spike 10 § 3.2 measured +133 MiB of PHP memory for a 5 MiB state sent that way.

The new client marks itself with the request header `X-Wgw-Collab-Epoch: <epoch id>`. A request without it is an old client and gets today's behaviour (see Migration).

### API (route family `files/collaboration`, plus the text-fields equivalents)

All routes keep today's auth, room policy, `node` check (`assertOpenedFileIsStillHere`) and outside-write check (#1349). They follow the conventions decided in #3085: If-Match on writes, `428` for a missing required precondition, `412` for a stale one, and RFC 9457 problem details with `code` through the shared error renderer (#3142). The code also stays in `error` for the shared client. New operations declare their precondition headers in OpenAPI.

| Operation | Request | Success | Refusals |
|---|---|---|---|
| **Load** `GET files/collaboration?path=…&format=yjs_log` | `X-Wgw-Collab-Epoch` (any known id, or `e0`); `If-None-Match` | `200` framed: header `{epoch, parent, baseEtag, lastSeq, contentTag, compactedBytes, mode, entries:[len…]}` (`mode` is `fold` in phase 1 and `append` in phase 2, see Migration), then the base bytes, then each log entry. `ETag` = document tag `"<baseEtag>.<epoch>.<lastSeq>"`. `304` when unchanged, except while the document is flagged as written outside: then it answers `200` with `X-Wgw-External-Write: 1`, as today's load does (an outside text write does not change the document tag, so a `304` would hide the flag). | as today |
| **Append** `POST files/collaboration/updates?path=…&node=…` | framed: header `{epoch, yjsLen, textLen?, textMatch?}`, one update, optional text. `textMatch` is required with text (see Text write). `X-Wgw-Collab-Epoch`. The update itself takes no If-Match: appends commute. | `201` `{epoch, seq, etag, textWritten, contentTag}` (`etag` = new document tag; `versionId` / `contentSha256` when text was written) | `409 epoch_changed` (extension members `epoch`, `archived: bool`), `413 collab_update_too_large`, `413 collab_log_full`, `409 external_write` (see below), `404 not_found` |
| **Fold** `PUT files/collaboration?path=…&node=…` | framed: header `{epoch, foldsThrough, yjsLen, textLen?, textMatch?}`, the merged base, optional text. `foldsThrough` is the last seq included in the merged base; later entries are kept. `If-Match` is required and names the `baseEtag` from the load header, not the response `ETag` (the document tag): appends made after the read must not fail a fold. | `200` `{epoch, lastSeq, etag}`. Replaces the base and drops log entries `≤ foldsThrough` in that epoch. Entries after it stay. | `412` (someone else folded), `428`, `409 epoch_changed`, `409 external_write`, `413 collab_base_too_large` |
| **Compact** same `PUT` | header adds `compactFrom: <old epoch>` and `compactedBytes: <v1 length of the rebuilt base>`, which the server stores in `collab_epochs.compacted_bytes`, and names the new `epoch`; `foldsThrough` must be the old epoch's `lastSeq`; `If-Match: <baseEtag>` (as for a fold) is required. | `200` `{epoch, lastSeq: 0, etag}`. The old base and its remaining entries move to the archive under the old epoch id. `collab_epochs` moves to the new epoch. | `412` (base changed, or entries after `foldsThrough` exist), `409 epoch_changed` (`compactFrom` is not current), `409 external_write`, `413 collab_base_too_large`, `428` |
| **Archive** `GET files/collaboration/archive?path=…&epoch=<id>` | | `200` framed, same layout as Load: the archived base plus the entries that remained up to `foldsThrough` (after earlier folds they do not start at seq 1). Same auth and room policy as Load. | `410 epoch_archive_gone` |

- **Epoch id.** `"e" + first 16 hex of sha256(parent + "|" + base64(Y.encodeSnapshotV2(Y.snapshot(source))))`, where `source` is the Y.Doc built from exactly the old base plus its remaining entries up to `foldsThrough`: the state the archive will hold (see Compaction source). The genesis id is `e0`. This deviates from spike 10 on purpose: the spike hashed the state vector alone, but a snapshot holds the state vector *and* the delete set. Two compactions that differ only in deletions then get different ids. The spike's fuzz found exactly that class of bug in rebase.
- **Rebuild client id.** `hash32(s)` = the first 4 bytes of `sha256(s)` read as a big-endian unsigned integer, for `s = "epoch|<shape id>|<epoch id>"`.
- **The epoch is also in the doc.** The root map `collab-epoch` holds `{id, parent}`. An IndexedDB copy knows its epoch before it talks to the server.
- **Text write.** The canonical text file is written only when the append or fold carries `textLen`. The client sends the text on its own debounce (at most every 30 s while typing, and on hide, close and fold), inside a save it already makes, so this adds no request. Outside readers (WebDAV, version history, search) may lag the log by up to that interval. Today the lag is 2–3 s.
  - **Text precondition.** Text does not commute, so it carries `textMatch`: the content tag (`sha256` of the text) this client last saw, from load, from its own last text write, or from a refusal. If the stored text has changed since, the server still stores the update but skips the text, and answers `textWritten: false` with the current `contentTag`. A delayed or retried append can therefore never put older text over newer text. Two peers' text can still differ in whether the newest relay update is in it. The next text write settles that, and the Yjs log stays the source of truth.
  - **Link to the Yjs state (#1349).** The sidecar-link row (`DocYjsStateStore`) keeps `sidecar_etag` as today (sha1 of the base bytes) and gains two nullable columns, `epoch` and `log_seq`. A null pair means `e0` and seq 0, so every existing row keeps its meaning with no migration step. The row links the text to the triple (base sha1, epoch, last seq), and `isExternalWrite`, `recordBeforeExternalWrite` and `savedContentHash` (the version headers) all compare that triple instead of the base sha1 alone.
    - A collab write that writes text (append, fold, compaction, old-client PUT) sets `content_etag` to that text's hash and the triple to the state after the write.
    - A collab write without text always moves the triple forward (a yjs-only fold sets `sidecar_etag` to the sha1 of its new base and keeps `lastSeq`) and leaves `content_etag` alone, the same rule as today's yjs-only save (`recordSidecar`).
    - The row written just before an outside write when none exists yet (`recordBeforeExternalWrite`) records the current base sha1, epoch and last seq, not only the sha1. A document that so far had only yjs-only saves therefore still gets flagged.

    The app's own text is therefore never flagged as an outside write. A real outside write stays flagged across later acknowledged yjs-only writes, because the triple still matches while the text hash does not.
  - **Outside-write refusal.** While the document is flagged, every collab write (append, fold, compaction, with or without text) answers `409 external_write` unless the client acknowledges the outside text with `X-Wgw-External-Write`, exactly as every collab PUT does today (`assertNoUnseenExternalWrite`). A client therefore never folds or appends over outside text it has not seen. It first takes today's identity restore, then saves with the acknowledgement.
- **Per-request cap.** `256 KiB` for the Yjs update part of an append after gzip, checked on the received part length before anything is written. The text part of a request has its own cap, the text cap below. A larger update (paste, import) is split client-side and appended as several entries. Today's `splitYjsUpdate` is v1 (`Y.decodeUpdate`, `UpdateEncoderV1`), so chunk B adds a v2 split (`Y.decodeUpdateV2`, `UpdateEncoderV2`) whose every piece `Y.applyUpdateV2` accepts. The pieces are appended in order on the same save tick.
- **Log ceiling.** When the log total passes `max(8 MiB, 4 × base)`, an append gets `413 collab_log_full` and the client must fold first. Folding is always possible for a client that holds the doc. This bounds the server, never the user's edits: the edits stay in the client and in IndexedDB.
- **Hard stored-base caps** (bytes as stored, see Encodings): Docs 8 MiB, Sheets 16 MiB, text fields 2 MiB. They replace `MAX_YJS_BYTES` (5 MiB) and `MAX_SHEET_YJS_BYTES` (8 MiB). The text caps stay as they are (Docs 2 MiB, Sheets 8 MiB).
- **Retention.** An archive is deleted only when it is both outside the newest 3 archives of its document *and* older than 30 days. A fourth compaction inside 30 days therefore keeps all four archives until the oldest turns 30 days old. Expired archives go in the existing nightly maintenance. Purging a node purges its log and archives on the same hook that purges version blobs. Deleting a Note or Task, or a VTODO's state row, drops that document's log and archives in the same transaction, so a later row with the same id cannot load leftover entries.
- **Who may compact.** Any user with edit access (spike 10 § 5.4).

### Text-fields documents (Notes, Tasks)

The protocol is storage-agnostic, so the same log service backs `CollabTextState`. Its append, fold, compact and archive endpoints are added next to the existing state GET and PATCH. The Notes JSON `number[]` PATCH body moves to the framed binary body. Text fields keep their own text write (the calendar object), which only a fold or a debounced append carries. Their outside-write link follows the same rule as Docs: a write that carries text refreshes `object_etag` and `content_etag` from the object it wrote; a write without text (a yjs-only append or fold) never refreshes them from the object as it is now, so an outside change to the object stays flagged. A flagged text-fields document answers `409 external_write` to every unacknowledged collab write, with or without text, as for Docs.

### Client

- **Save queue.** The queue collects `updateV2` events whose origin is not the server load or a rebase replay. That covers local edits, relay updates and IndexedDB-only edits. On each save tick it sends `mergeUpdatesV2` of what was collected since the last acknowledged append. It never sends `encodeStateAsUpdate(doc, sv)`, which carries the whole delete set. The debounce stays unchanged (`SAVE_DELAY_MS`, `SAVE_MAX_WAIT_MS`). Unacknowledged updates persist in IndexedDB beside the doc. After a reload with unknown pending state, the client sends a state-vector diff against the loaded base and log, once, encoded with `Y.encodeStateAsUpdateV2` (today's `diffForStateVector` is v1). While the load header says `mode: fold` (phase 1), every save tick sends a fold of the whole doc instead of an append.
- **Fold.** A fold changes no Yjs items and touches no undo stack, so any client may fold, alone or not. A client folds when the log holds more than 200 entries or more bytes than the base. The fold rides on a save it makes anyway. On close, the fold is the last save (editor unmount or route leave, not a hidden tab). When a fold gets `412` (another fold, or an old client's full save, replaced the base), the client keeps its pending updates, reloads, and saves them again: as a fold in phase 1, as an append in phase 2. Its edits never depend on the relay alone.
- **Compaction source.** Before it compacts, the client appends every pending update and waits for the acknowledgement. It then reloads (`format=yjs_log`) and builds the source doc from exactly the base plus the entries the server returned, with nothing local merged in. The epoch id and the rebuild both come from that source, so they match what the archive will hold. Any local update that arrives meanwhile goes into the new epoch through the rebase path, as for any other peer.
- **Compaction trigger (decision 18).** The client checks at open, after load and before the editor takes input, and at close. It compacts only when it is alone and the loaded state is past the shape's soft threshold:
  - Docs: state above 4× text and above 256 KiB, or above 1 MiB.
  - Sheets: v1 above 2× the size at the last compaction (`compactedBytes` in the load header: the v1 length of the rebuilt state, which the compactor sends with the compaction, so the comparison is v1 with v1 and not v1 with the gzipped stored size), or above 2 MiB at `e0`.
  - Text fields: above 256 KiB.

  A compaction at open costs one extra request, and only past the threshold.
- **Per shape through the registry (#2431).** `CollabDocumentShape` gets an optional `epochs` capability with three functions. `capture(doc)` returns the content with its ids (not to be confused with `Y.snapshot`). `rebuild(target, content)` writes it with the deterministic client id `hash32("epoch|<shape>|<epoch>")`. `replay(base, merged, archived)` replays the edits. A shape without `epochs` folds but never compacts.
- **After an epoch switch,** every client does three things: it drops the undo stack, replaces the IndexedDB copy, and drops awareness state from the old doc.
- **Relay and HTTP fallback.** Frames carry the epoch id as an extra field that old clients ignore. Frame updates stay Yjs v1, so old and new peers share an `e0` room. A receiver drops a foreign-epoch frame in `applyGuardedRemoteUpdate`, before anything reaches the doc. A peer on an old epoch that receives a newer-epoch frame starts a rebase.
- **Outside write (#1349) and version restore (#2399).** Both stay as they are, in the current epoch, in both phases. Today's outside-write path is already the identity restore (`replaceDocumentWithExternalText`): one minimal-edit update that every client computes the same, which saves like any other update. The salted reseed over an unreadable state stays as it is. Spike 10 proposed an epoch switch for outside writes because, when it ran, the path was a salted seed. The identity restore removed that need, and a switch from text could not match a rebase from the archived Yjs state anyway.

### Rebase

When a save gets `409 epoch_changed`, or a load or frame shows a newer epoch, the client fetches the archive of its own epoch. Then:

1. **Check for unseen edits.** Look at the state vector *and* the delete set. If neither has anything the archive lacks, load the new epoch and stop.
2. **Verify the archive.** Recompute the epoch id from the archived state with the exact Epoch id formula above. If it does not equal the new epoch's id, refuse and take the conflict path. Because the id covers the state vector and the delete set, this checks the whole base the compactor rebuilt from, not just one client id.
3. **Merge and rebuild.** Merge the local doc into the archived state (`merged`). Rebuild the new epoch's base locally from `capture(archived)`, and check that its client id appears in the server's new base state vector.
4. **Replay.** Replay `merged − archived` as ordinary operations on that base, with a placeholder client id for determinism. Send only what the replay added, as an append.

When several compactions happened, rebase chains through each archive (`catchUp`). When an archive is gone (`410`), the client falls back to today's conflict path: download the local copy or pick a version.

Replay per shape:

- **Sheets.** By row and column id, in this order: column deletes, inserts and renames, column moves, row deletes, row moves, row inserts, cell diffs.
- **Docs.** By Yjs item identity. Blocks match by element item id and characters by character item id. Formatting and block attributes are synced. The comments map is diffed by canonical JSON. Spike 10 did not verify the real y-prosemirror shape with nested nodes (lists, tables, images) or split, join and block-type changes. This Epic must.
- **Text fields.** `Y.Text` by character identity, the same code as Docs text.

### Migration (`e0`)

- **No migration step.** Every existing sidecar or state row is the base of epoch `e0` with an empty log.
- **Phase 1** (the release that ships the API and the client): no document leaves `e0`, and the log stays empty. The server answers loads with `mode: fold` and refuses appends and compactions (`409 epochs_disabled`). New clients use the new load and save through folds only: every save is a full base with If-Match on the base etag, as today's full save, with text under `textMatch`. Old clients keep loading the base (`format=yjs`) and saving full state, and they always find a current base, because no client ever leaves edits in a log. Old and new clients therefore load and save every `e0` document side by side, and nobody gets `client_outdated`. Relay frames stay Yjs v1; the epoch field that chunk C adds is ignored by old clients and always `e0` in phase 1. Phase 1 adds no requests. It proves the new load, fold, text and link paths against old clients before anything depends on them.
- **Phase 2** (the next release): the setting turns appends and compaction on (`mode: append`). For a document with a non-empty log or past `e0`, an old-style GET or full-state PUT gets `409 client_outdated` and nothing merges. The byte savings start here. A new client sends no frames of a non-`e0` doc to a peer without the `yjs-epoch` capability (roster caps, as `yjs-http` does today). An old client therefore never merges two epochs.

### Traffic

- Appends replace full-state saves one for one, on the same debounce. The text rides inside those saves.
- Folds ride on a save the client makes anyway. Only a compaction at open adds a request, and only past the threshold.
- `packages/apps/e2e/traffic-budget.spec.ts` gains a Docs typing case and a Sheets editing case. Requests per minute must not rise against `BUDGET` or against the same case on `main`. The report also records bytes sent per minute, which should drop sharply for a grown document.

## Edge cases

- **Two lone clients compact at once** (two devices, both alone a moment apart). The second gets `412` from If-Match, reloads and rebases. Deterministic rebuild ids mean even a lost race produces the same epoch bytes.
- **Offline for days across one or more compactions.** The peer gets `409 epoch_changed` and rebases chained through the archives. If the oldest needed archive is gone, it gets `410` and takes the conflict path.
- **A peer that only deleted.** The delete-set check catches it. Without that check, deleted text comes back.
- **A stale tab wakes up on an old epoch.** Its IndexedDB copy names its epoch in `collab-epoch`. It compares that with the server before merging and rebases.
- **An append arrives while a compaction is running.** The document lock orders them. If the append lands first, the compaction gets `412` (entries after `foldsThrough`). If the compaction lands first, the append gets `409 epoch_changed`.
- **A large paste.** It splits into several entries of at most 256 KiB, appended in order. A failure mid-way leaves a prefix stored. The client retries the rest, and duplicate entries are harmless.
- **The log is full** (`413 collab_log_full`). The client folds, then appends.
- **A directory copy** carries the base sidecar (an ordinary file in the tree). The server copies the log, archives, epoch row and sidecar-link row onto the new node (see Copies), so the copy loads exactly what the source held. A single-file copy carries no sidecar and opens from its text, as today. The source is never affected.
- **Rename, move and trash** keep the node, so the log and archives follow.
- **A new file taking over a document's path.** The base sidecar and link row are keyed by path; the log by node id. The three paths that exist today are covered as they work:
  - **DAV MOVE or COPY onto a document that has a sidecar** is refused with `403` (`WebdavWriteGuardPlugin`, `CollabSidecarDavTest::test_move_onto_a_document_with_a_sidecar_is_forbidden`). That guard stays, so this path never meets a log.
  - **Save swap, away and back** (`doc` → `doc~`, temp → `doc`, then `doc~` deleted or kept as a backup). The first MOVE keeps the node, so the base sidecar, link row and log travel to `doc~` with it. When the temp file lands on `doc`, the server adopts them through the save-swap ledger (`VersionMoves`, as version history does) onto the node that ends at `doc`: the base sidecar and link row move back to `doc`'s path, and the log rows, blobs, archives and epoch row move to the new node id. `doc~`, deleted or kept, then holds neither base nor log. When the second MOVE lands after the ledger row expired (`VersionLimits::SWAP_LEDGER_TTL_S`), nothing is adopted and the base and log stay with `doc~`, as version history does today. The editor's file has replaced the text at `doc` anyway, so nothing is lost beyond today's behaviour. `VersionMoves` adopts only version history; chunk A adds the step that moves the sidecar and link row back to `doc` beside it.
  - **Every JMAP same-file replace** (`replaceKeepingDocsState`, #1517: `onExists=replace`, and `onExists=newest` when the incoming file is newer, by the owner or a grantee). The old node is either hard-deleted (owner) or moved to the owner's trash with its id (grantee, `trashIfGrantee`). The log rows, blobs, archives and epoch row of the replaced node are held before the destroy, the way version history is held (`VersionRecorder::holdForReplace`), and put onto the node that is live at the path after the new bytes land. For an owner hard delete they are moved, because the old node is gone. For a grantee trash they are *copied*: the trashed node keeps its sidecar today (it travels to the trash with the node), so it keeps its log, archives and epoch row too, and restoring it from the trash loads the same state it had. The held link row keeps its `epoch` and `log_seq` with `sidecar_etag` and `content_etag`, and the restore writes all four back.

  A log is only ever moved onto a node that has a base sidecar at its path after the step, the same rule as for copies: log entries are never carried without their base. In both cases that adopt, the triple then matches the log at the path. The replacing text is an outside write against a complete Yjs state, and the client takes today's identity restore.
- **A purged document.** Its log and archives go with the version blobs.
- **Hard base cap reached even after compaction** (a huge sheet). The fold or compaction gets `413 collab_base_too_large`, and appends keep working until `collab_log_full`. The user sees today's "too large" behaviour. Subdocuments are out of scope.
- **The undo stack** is cleared only at an epoch switch. Under decision 18 that happens at open, before any input, or at close.
- **A read-only peer** never appends, folds or compacts. It rebases its view only (nothing to replay).
- **A guest or Project collaborator with edit access** may compact like any editor.

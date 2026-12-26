Source: #2446 (body-hash: 235478a4)
Goal: WeGotWorkspace/Product#153

# Incremental collab saves and epoch compaction for Docs and Sheets

Technical translation of Epic #2446. The design comes from spike 10 (`prototypes/ycsv/docs/spike-10-yjs-growth.md` on `spike/yjs-growth`). The trigger is decision 18 (2026-11-27): compaction runs only on open or close, by the browser that is alone in the document. Chunks and proof live in [plan.md](./plan.md). Owners and paths are in [tasks.md](./tasks.md).

## Goal

Today every collab save sends the whole text and the whole Yjs state. That state grows with every edit and never shrinks, and the server refuses it past a hard cap. This Epic replaces that save model with four parts:

1. **Update log.** Each save appends the Yjs v2 update made since the last acknowledged save to a per-document log. The server stores the bytes as they come and never parses Yjs.
2. **Fold.** A browser that loaded the base and the log saves their merge as the new base, in the same epoch. Nothing is lost and nobody has to rebase.
3. **Epoch compaction.** Past a size threshold, the lone browser rebuilds the document from its content into fresh Yjs items under a new epoch id. The server archives the old epoch's final state under that epoch's id.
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
- **The log and the archive live on the `wgw_data` disk, keyed by the file node id.** Version blobs set the precedent (`versions/<documentId>/`). A rename or trash keeps the node, so the log follows without bookkeeping. Paths are `collab/<nodeId>/log/<epoch>/<seq>.u` for log entries and `collab/<nodeId>/archive/<epoch>.a` for archives. Text-fields documents use `collab/tf-<app>-<objectId>/…`.
- **The order lives in a table.** `collab_update_log` has the columns `document_id`, `epoch`, `seq`, `bytes`, `blob_key`, `created_at`. Its unique key is (`document_id`, `epoch`, `seq`). A row in `collab_epochs` holds the current epoch, its parent, and the base etag per document. `seq` increases inside an epoch and starts at 1. Appends take the existing document lock (`DocCollabDocumentService::documentLockKey`), so sequence numbers have no gaps.
- **Document identity.** If the index has not seen the file yet, the server indexes it before the first append. A save without a resolvable node falls back to today's full-state path (`e0` only).
- **Opaque bytes.** The server stores update bytes, base bytes and archive bytes as sent. A body may be gzipped (magic bytes, as `collab-sidecar-gzip.ts` already detects). The server never decompresses it.

### Wire format

The collab endpoints already use one framed binary body (`FramedPayload`): a JSON header with lengths, then the parts. The new requests reuse it. No JSON `number[]` bodies: spike 10 § 3.2 measured +133 MiB of PHP memory for a 5 MiB state sent that way.

The new client marks itself with the request header `X-Wgw-Collab-Epoch: <epoch id>`. A request without it is an old client and gets today's behaviour (see Migration).

### API (route family `files/collaboration`, plus the text-fields equivalents)

All routes keep today's auth, room policy, `node` check (`assertOpenedFileIsStillHere`) and outside-write check (#1349). They follow the conventions decided in #3085: If-Match on writes, `428` for a missing required precondition, `412` for a stale one, and RFC 9457 problem details with `code` through the shared error renderer (#3142). The code also stays in `error` for the shared client. New operations declare their precondition headers in OpenAPI.

| Operation | Request | Success | Refusals |
|---|---|---|---|
| **Load** `GET files/collaboration?path=…&format=yjs-log` | `X-Wgw-Collab-Epoch` (any known id, or `e0`); `If-None-Match` | `200` framed: header `{epoch, parent, baseEtag, lastSeq, entries:[len…]}`, then the base bytes, then each log entry. `ETag` = document tag `"<baseEtag>.<epoch>.<lastSeq>"`. `304` when unchanged. | as today |
| **Append** `POST files/collaboration/updates?path=…&node=…` | framed: header `{epoch, yjsLen, textLen?}`, one update, optional text. `X-Wgw-Collab-Epoch`. No If-Match: appends commute. | `201` `{epoch, seq, etag}` (`etag` = new document tag; `versionId` / `contentSha256` when text was written) | `409 epoch_changed` (extension members `epoch`, `archived: bool`), `413 collab_update_too_large`, `413 collab_log_full`, `409 external_write`, `404 not_found` |
| **Fold** `PUT files/collaboration?path=…&node=…` | framed: header `{epoch, foldsThrough, yjsLen, textLen?}`, the merged base, optional text. `If-Match: <baseEtag>` is required. | `200` `{epoch, lastSeq, etag}`. Replaces the base and drops log entries `≤ foldsThrough` in that epoch. Entries after it stay. | `412` (someone else folded), `428`, `409 epoch_changed`, `413 collab_base_too_large` |
| **Compact** same `PUT` | header adds `compactFrom: <old epoch>` and names the new `epoch`; `foldsThrough` must be the old epoch's `lastSeq`; `If-Match: <baseEtag>` is required. | `200` `{epoch, lastSeq: 0, etag}`. The old base and its remaining entries move to the archive under the old epoch id. `collab_epochs` moves to the new epoch. | `412` (base changed, or entries after `foldsThrough` exist), `409 epoch_changed` (`compactFrom` is not current), `428` |
| **Archive** `GET files/collaboration/archive?path=…&epoch=<id>` | | `200` framed, same layout as Load: the archived base plus its trailing entries | `410 epoch_archive_gone` |

- **Epoch id.** `"e" + first 16 hex of sha256(parent + "|" + base64(encodeSnapshotV2(snapshot(doc))))`. The genesis id is `e0`. This deviates from spike 10 on purpose: the spike hashed the state vector alone, but a snapshot holds the state vector *and* the delete set. Two compactions that differ only in deletions then get different ids. The spike's fuzz found exactly that class of bug in rebase.
- **The epoch is also in the doc.** The root map `collab-epoch` holds `{id, parent}`. An IndexedDB copy knows its epoch before it talks to the server.
- **Text write.** The canonical text file is written only when the append or fold carries `textLen`. The client sends the text on its own debounce (at most every 30 s while typing, and on hide, close and fold), inside a save it already makes, so this adds no request. Outside readers (WebDAV, version history, search) may lag the log by up to that interval. Today the lag is 2–3 s.
- **Per-request cap.** `256 KiB` per appended update after gzip. A larger update (paste, import) is split client-side with `splitYjsUpdate` and appended as several entries, in order, on the same save tick.
- **Log ceiling.** When the log total passes `max(8 MiB, 4 × base)`, an append gets `413 collab_log_full` and the client must fold first. Folding is always possible for a client that holds the doc. This bounds the server, never the user's edits: the edits stay in the client and in IndexedDB.
- **Hard stored-base caps** (gzipped v2, as stored): Docs 8 MiB, Sheets 16 MiB, text fields 2 MiB. They replace `MAX_YJS_BYTES` (5 MiB) and `MAX_SHEET_YJS_BYTES` (8 MiB). The text caps stay as they are (Docs 2 MiB, Sheets 8 MiB).
- **Retention.** The server keeps the last 3 archived epochs per document, each for at least 30 days. Expired archives go in the existing nightly maintenance. Purging a node purges its log and archives on the same hook that purges version blobs.
- **Who may compact.** Any user with edit access (spike 10 § 5.4).

### Text-fields documents (Notes, Tasks)

The protocol is storage-agnostic, so the same log service backs `CollabTextState`. Its append, fold, compact and archive endpoints are added next to the existing state GET and PATCH. The Notes JSON `number[]` PATCH body moves to the framed binary body. Text fields keep their own text write (the calendar object), which only a fold or a debounced append carries.

### Client

- **Save queue.** The queue collects `updateV2` events whose origin is not the server load or a rebase replay. That covers local edits, relay updates and IndexedDB-only edits. On each save tick it sends `mergeUpdatesV2` of what was collected since the last acknowledged append. It never sends `encodeStateAsUpdate(doc, sv)`, which carries the whole delete set. The debounce stays unchanged (`SAVE_DELAY_MS`, `SAVE_MAX_WAIT_MS`). Unacknowledged updates persist in IndexedDB beside the doc. After a reload with unknown pending state, the client sends a state-vector diff against the loaded base and log, once.
- **Fold.** A lone client (no other peer in the room roster) folds when the log holds more than 200 entries or more bytes than the base. The fold rides on its first save after open. On close, the fold is the last save (editor unmount or route leave, not a hidden tab). A fold never touches undo: the Yjs items stay the same.
- **Compaction trigger (decision 18).** The client checks at open, after load and before the editor takes input, and at close. It compacts only when it is alone and the loaded state is past the shape's soft threshold:
  - Docs: state above 4× text and above 256 KiB, or above 1 MiB.
  - Sheets: v1 above 2× the size at the last compaction (or above 2 MiB at `e0`).
  - Text fields: above 256 KiB.

  A compaction at open costs one extra request, and only past the threshold.
- **Per shape through the registry (#2431).** `CollabDocumentShape` gets an optional `epochs` capability with three functions. `snapshot(doc)` returns the content with its ids. `rebuild(target, content)` writes it with the deterministic client id `hash32("epoch|<shape>|<epoch>")`. `replay(base, merged, archived)` replays the edits. A shape without `epochs` folds but never compacts.
- **After an epoch switch,** every client does three things: it drops the undo stack, replaces the IndexedDB copy, and drops awareness state from the old doc.
- **Relay and HTTP fallback.** Frames carry the epoch id. A receiver drops a foreign-epoch frame in `applyGuardedRemoteUpdate`, before anything reaches the doc. A peer on an old epoch that receives a newer-epoch frame starts a rebase.
- **Outside write (#1349).** The rebuild from outside text becomes an epoch switch (a new epoch id, parent = current) instead of a salted seed written into the same doc. Old replicas then rebase instead of merging duplicate seeds. Version restore (#2399, `shape.restore`) stays in place in the current epoch.

### Rebase

When a save gets `409 epoch_changed`, or a load or frame shows a newer epoch, the client fetches the archive of its own epoch. Then:

1. **Check for unseen edits.** Look at the state vector *and* the delete set. If neither has anything the archive lacks, load the new epoch and stop.
2. **Merge.** Otherwise merge the local doc into the archived final state (`merged`) and snapshot it.
3. **Rebuild.** Rebuild the new epoch's base locally. Guard: the base's client id must appear in the server's new base state vector. If it does not, refuse and take the conflict path.
4. **Replay.** Replay `merged − archived` as ordinary operations on that base, with a placeholder client id for determinism. Send only what the replay added, as an append.

When several compactions happened, rebase chains through each archive (`catchUp`). When an archive is gone (`410`), the client falls back to today's conflict path: download the local copy or pick a version.

Replay per shape:

- **Sheets.** By row and column id, in this order: column deletes, inserts and renames, column moves, row deletes, row moves, row inserts, cell diffs.
- **Docs.** By Yjs item identity. Blocks match by element item id and characters by character item id. Formatting and block attributes are synced. The comments map is diffed by canonical JSON. Spike 10 did not verify the real y-prosemirror shape with nested nodes (lists, tables, images) or split, join and block-type changes. This Epic must.
- **Text fields.** `Y.Text` by character identity, the same code as Docs text.

### Migration (`e0`)

- **No migration step.** Every existing sidecar or state row is the base of epoch `e0` with an empty log.
- **Phase 1** (the release that ships the API and the client): no document leaves `e0`. A server setting keeps compaction refused (`409 epochs_disabled`). New clients append and fold. Old clients keep loading the base (`format=yjs`) and saving full state with If-Match on the base etag. An old full-state save replaces the base and *keeps* the log: log entries are idempotent over any base, so no edit is lost. Until a new client folds or writes text again, an old client's text write can miss edits that sit only in the log. That window is accepted for phase 1 only. Relay frames between old and new clients stay Yjs v1 without an epoch, which works because both sides are `e0`.
- **Phase 2** (the next release): the setting turns compaction on. For a document past `e0`, an old-style GET or full-state PUT gets `409 client_outdated` and nothing merges. A new client sends no frames of a non-`e0` doc to a peer without the `yjs-epoch` capability (roster caps, as `yjs-http` does today). An old client therefore never merges two epochs.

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
- **A directory copy** carries the base sidecar (an ordinary file in the tree) but not the log, which follows the node id. DAV COPY copies no node bookkeeping (`FileNodeIndexPlugin`). The copy's text may lag the log by up to the text debounce. Its base then does not match its text, so the outside-write path rebuilds it into a new epoch. The source is never affected.
- **Rename, move and trash** keep the node, so the log and archives follow. A MOVE over an existing file, or a save swap, is an outside write for collab: the replacing node starts at its own `e0`, and the client rebuilds from text.
- **A purged document.** Its log and archives go with the version blobs.
- **Hard base cap reached even after compaction** (a huge sheet). The fold or compaction gets `413 collab_base_too_large`, and appends keep working until `collab_log_full`. The user sees today's "too large" behaviour. Subdocuments are out of scope.
- **The undo stack** is cleared only at an epoch switch. Under decision 18 that happens at open, before any input, or at close.
- **A read-only peer** never appends, folds or compacts. It rebases its view only (nothing to replay).
- **A guest or Project collaborator with edit access** may compact like any editor.

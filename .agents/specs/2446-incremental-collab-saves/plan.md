# Incremental collab saves and epoch compaction for Docs and Sheets

Derived from [spec.md](./spec.md). Four slices, built one after another: API first.

## Goal

Replace the whole-state collab save with an append-only Yjs v2 update log that the server stores without parsing. Any browser folds the log into a new base past a fold threshold. The lone browser compacts it into a new epoch past a soft threshold, at open or close (decision 18). Peers on an old epoch rebase by identity. Old and new clients share a room during rollout. The hard caps become a per-request cap, a soft threshold, and a hard stored-base cap. See [spec.md](./spec.md).

## Budget

- **Draws from:** the traffic budget (#2284, `BUDGET` in the e2e traffic meter) and the shared-hosting Goal (WeGotWorkspace/Product#153). It adds no request per minute: appends replace full saves one for one, text and folds ride inside them, and only a compaction at open costs one request, past the threshold.
- **Displaces:** the full-state collab save, the 5 MiB / 8 MiB Yjs hard caps, and the Notes JSON `number[]` state body.
- **Server cost per save:** one row insert and one small blob write under the existing document lock. No Yjs, no merge, no decompression.

## Non-goals

See [spec.md](./spec.md) § Non-goals. In particular: no subdocuments, no version UI on archives, no change to save cadence, no server-side Yjs, and no visible UI.

## What exists

- The Docs Yjs hard cap is 5 MiB. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:37`
- Sheets already have an 8 MiB Yjs cap and an 8 MiB text cap (the issue's "2 MiB" applies to Docs text only). `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:46`
- The collab PUT writes the whole sidecar, then the text, under one document lock. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:166`
- A Yjs write over an existing sidecar needs If-Match or If-None-Match, else `428`. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:437`
- The document lock key is public and is shared with version restore. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:348`
- A save names the opened node, and it is refused with 404 after a rename elsewhere. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:296`
- Collab bodies are one framed binary payload (a JSON header with lengths, then the parts). `path: packages/api/app/Services/Collab/FramedPayload.php:58`
- The browser sends `Y.encodeStateAsUpdate(ydoc)` (the whole v1 state) on every save. `path: packages/apps/src/lib/collab/docs-collab-server-io.ts:216`
- Saves fire 2 s after the last edit, and at most 3 s after the first. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`
- The shape registry from #2431, with `seed`, `restore` and `compressSidecar`. `path: packages/apps/src/lib/collab/collab-document-shape.ts:12`
- Sheets register their shape. `path: packages/apps/src/sheets-core/src/collab/register.ts:44`
- The gzip magic-byte detection for sidecars. `path: packages/apps/src/lib/collab/collab-sidecar-gzip.ts:11`
- A Yjs update splitter already exists for the HTTP fallback. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-http-wire.ts:112`
- Remote updates pass one guard before reaching the doc. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.ts:68`
- Collab peers announce caps (`yjs-http`, …), which the HTTP fallback filters on. `path: packages/apps/src/lib/rtc/signaling/create-client.ts:43`
- The outside-write path is already an identity restore (minimal edits, same on every client), so it needs no epoch switch. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:77`
- Renames and trash move the sidecar beside the document. `path: packages/api/app/Services/Collab/CollabSidecarMover.php:30`
- A move keeps the node id, so history keyed by node needs no bookkeeping. `path: packages/api/app/Services/Versions/VersionMoves.php:20`
- Version blobs live on the data disk under `versions/<documentId>/`. `path: packages/api/app/Services/Versions/VersionBlobs.php:33`
- A hard delete forgets a node's versions and blobs in one place. `path: packages/api/app/Services/Versions/VersionRecorder.php:122`
- DAV COPY copies no node bookkeeping (versions, threads). `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:27`
- The index records a copy in one place, which the log copy hooks into. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:327`
- The outside-write check compares the text with the sidecar bytes it was linked to. `path: packages/api/app/Services/Collab/DocYjsStateStore.php:130`
- Text-fields state (Notes, Tasks) has its own store, size check and etag. `path: packages/api/app/Services/Collab/CollabTextState.php:208`
- Tasks cap the text-fields state at 256 KiB, and Notes have no cap. `path: packages/api/app/Services/Tasks/TaskTextFields.php:20`
- The traffic budget the harness enforces. `path: packages/apps/e2e/helpers/traffic-meter.ts:236`
- API conventions: preconditions and problem details (#3085). `path: .agents/skills/api/rest-design.md:96`
- Spike 10 report, prototype and fuzz.
  > `git log -1 --format='%h %s' origin/spike/yjs-growth` → `3a8f265ab feat(ycsv): spike 10 — Yjs growth curves, epoch compaction with rebase, fuzz and report`

## Considered

- **Keep full-state saves and raise the caps.** Rejected: a year-old doc already sends ~2.2 MiB per save, and a big sheet's live state passes any sane cap (spike 10 § 1.2, § 3.1).
- **`encodeStateAsUpdate(doc, serverSV)` as the delta.** Rejected: it carries the whole delete set, 2.6–6.1 KiB per save and growing, against ~160 bytes from `update` events (spike 10 § 3.1).
- **Yjs-native compaction (`gc`, `mergeUpdates`, snapshots).** Rejected: none of them drop tombstones safely for offline peers (spike 10 § 2.1).
- **Rebuild from text (today's outside-write path) as compaction.** Rejected: it loses comment threads, suggestions and row and column ids (spike 10 § 2.2).
- **Content-diff replay for Docs rebase.** Rejected: 909 of 1,000 fuzz runs lost or duplicated text. Identity replay had 0.
- **Server-side compaction.** Rejected: the server would need Yjs.
- **Epoch id from the state vector alone (spike 10).** Replaced by a hash of the snapshot (state vector plus delete set), so deletion-only differences get distinct ids.
- **Log as sibling files on the files disk.** Rejected: names derived from the document collide with other documents' sidecars under the `.{name}.yjs` rule (`CollabSidecarPaths::isSidecarName`), and directory listings would grow. A table plus blobs on the data disk keyed by node id follows the version-history precedent (`VersionBlobs`).
- **Append only local-origin updates.** Rejected: an edit relayed from a peer that closes before its save would reach the server only at the next fold. Appending every non-server update is idempotent. The duplicates cost bytes, and the next fold removes them.
- **Write text only on fold.** Rejected: a document that never reaches the fold threshold would never update its text file. A content-tag precondition on the text part (`textMatch`) makes a text-carrying append safe instead.
- **Keep the sidecar-link row tied to the base bytes.** Rejected: an append that writes text leaves the base unchanged, so the app's own text would read as an outside write. The row links the text to the triple (base sha1, epoch, last seq) instead.
- **Fold only when alone.** Rejected after review: a fold changes no items and no undo, and a mixed phase 1 room needs the base kept current for old peers.
- **Phase 1 with appends and old clients side by side.** Rejected after review: while a new client holds an unfolded log, an old client either loads a stale base or must be refused. Phase 1 saves through folds only, so old clients are never refused, and the byte savings start in phase 2.
- **An epoch switch for outside writes (spike 10 § 2.5).** Rejected: the outside-write path is now an identity restore, which saves as ordinary edits. A switch rebuilt from text could not match a peer's rebase from the archived Yjs state.
- **Refuse old clients from day one.** Rejected: the release that ships this would break every cached PWA build. Phase 1 keeps old clients working in `e0`, and phase 2 refuses them only on documents with a non-empty log or past `e0`.

## Affected packages

- packages/api
- packages/apps
- docs (API docs for the new routes)

## Dependencies

1. Chunk A (API) lands first. Phase 1 is safe on its own: no client uses the new routes yet, and old full-state saves behave as today.
2. Chunk B (client save queue, fold, compaction code) needs A. It ships phase 1: the server answers `mode: fold`, so every save is a fold and old clients see no difference.
3. Chunk C (rebase, fuzz, relay epochs) needs B.
4. Chunk D (phase 2: appends and compaction on, `client_outdated`, cap gating) needs B and C in a published release first, so cached old clients have turned over.

## Open decisions

None — every choice is made. Spike 10 § 5 left four product decisions open. They are taken as the spike proposed and recorded in the spec: keep resolved threads in the doc; clear undo at an epoch switch, which by decision 18 happens only at open or close; archives go only when outside the newest 3 and older than 30 days; any editor may compact.

## Invariants

- An old client's load and full-state PUT on an `e0` document with an empty log work as today, with v1 bytes it can apply. In phase 2, the same load or PUT on a document with a non-empty log or past `e0` answers `409 client_outdated`. A wrong change shows an old client a stale base, or lets it replace a base while edits sit only in the log. Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php` assertion `test_markdown_and_yjs_sidecar_round_trip`, extended in chunk A with an old-client save in phase 1 and, with the setting on, an append followed by an old-style GET and PUT that both answer `409 client_outdated`.
- A Yjs write without a precondition over an existing base answers `428`. A wrong change lets a save blind-overwrite another browser's fold. Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEtagTest.php`.
- An outside write is still detected and refused without the acknowledgement header. A wrong change merges stale state over outside text. Proof: `path: packages/api/tests/Feature/Collab/DocsCollabExternalWriteTest.php` assertion `test_markdown_changed_outside_sets_the_header_and_leaves_the_sidecar`.
- A rename, move, trash or directory move keeps the base and the log together. A wrong change splits a document from its history. Proof: `path: packages/api/tests/Feature/Collab/CollabSidecarLifecycleTest.php` assertion `test_rest_directory_move_carries_the_nested_sidecar`, extended in chunk A to load base plus log after the move.
- The same text seeded by two clients gives byte-identical items. The deterministic epoch rebuild relies on the same property. Proof: `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-seed-determinism.test.ts` assertion `produces byte-identical updates for identical markdown`.
- A remote update a sender may not write never reaches the doc, and with chunk C neither does a foreign-epoch frame. Proof: `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.test.ts`.
- Requests per minute for an open, typing Docs tab do not rise. Proof: `cmd: cd packages/apps && pnpm exec playwright test --config playwright.traffic.config.mjs -g Docs` (the harness, `e2e/traffic-budget.spec.ts`, runs outside CI; the PR posts its report).
- An existing sidecar-link row (written before this Epic) still flags an outside write with no collab save in between. A wrong change silently drops the #1349 protection on every existing document. Proof: `path: packages/api/tests/Feature/Collab/DocsCollabExternalWriteTest.php` assertion `test_markdown_changed_outside_sets_the_header_and_leaves_the_sidecar`, run unchanged against the new columns.
- A collab write that carries text is never read back as an outside write, and a real outside write still is. A wrong change rebuilds from text and drops newer log entries. Proof: `path: packages/api/tests/Feature/Collab/DocsCollabExternalWriteTest.php` assertion `test_a_collab_save_records_which_markdown_the_sidecar_belongs_to`, extended in chunk A with an append that carries text followed by a load that sets no `X-Wgw-External-Write`.
- A save swap (away and back) and a JMAP replace keep the log with the base that ends at the document path, and a DAV MOVE onto a document with a sidecar stays refused. A wrong change loads a base without its entries, drops up to 30 s of edits, and stops flagging the replacing text. Proof: `path: packages/api/tests/Feature/Collab/DocsCollabExternalWriteTest.php`, with chunk A cases `test_replacing_the_file_keeps_the_log_and_flags_the_text` (owner JMAP replace), `test_a_grantee_replace_keeps_the_log_and_flags_the_text` (grantee replace, old node trashed; restoring the trashed file still loads its log edits) and `test_save_swap_away_and_back_keeps_the_log_and_flags_the_text`; the DAV guard stays proven by `CollabSidecarDavTest::test_move_onto_a_document_with_a_sidecar_is_forbidden`.
- A directory copy of a document with a log loads at the destination exactly what the source held. A wrong change loads a stale base and the next text write drops edits. Proof: `path: packages/api/tests/Feature/Collab/CollabSidecarLifecycleTest.php`, with a chunk A case `test_directory_copy_carries_the_log_to_the_new_node`.
- After chunk A, main works without chunk B: browsers still save full state and nothing changes for them. Proof: `cmd: cd packages/api && composer done-gate`.
- After chunk B, main works without chunk C: the server answers `mode: fold` and refuses appends and compactions, so every document stays in `e0` with an empty log and no rebase is ever needed. Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php`, with a chunk A case that an append and a compaction answer `409 epochs_disabled` while the setting is off.
- After chunk C, main works without chunk D: phase 1 rules still hold for old clients. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/text-editor-core/docs-collab`.

## Chunks

### Chunk A: API update log, epochs, archive, caps

- **id:** `chunk-a-api-log`
- **Skill:** api
- **Inputs:** the collab PUT and its precondition rules — `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:166`; the framed body — `path: packages/api/app/Services/Collab/FramedPayload.php:58`; the text-fields store — `path: packages/api/app/Services/Collab/CollabTextState.php:220`; the data-disk precedent — `path: packages/api/app/Services/Versions/VersionBlobs.php:33`; hard-delete hook — `path: packages/api/app/Services/Versions/VersionRecorder.php:122`
- **Done when:**
  - The tables `collab_update_log` and `collab_epochs`, and a `CollabUpdateLog` service that both the files store and the text-fields store use, exist.
  - Load (`format=yjs-log`), append (`POST …/updates`), fold and compact (`PUT` with `foldsThrough` / `compactFrom`, If-Match required) and archive (`GET …/archive`) work for `files/collaboration` and for the Notes and Tasks state routes, as in the spec's API table.
  - `409 epoch_changed` (with `epoch` and `archived`), `409 epochs_disabled`, `409 client_outdated` (phase 2 only, see the spec's Migration), `410 epoch_archive_gone`, `412`, `428`, `413 collab_update_too_large`, `413 collab_log_full` and `413 collab_base_too_large` are problem details with `code`.
  - The per-request cap is 256 KiB. The hard base caps are Docs 8 MiB, Sheets 16 MiB and text fields 2 MiB, and they replace `MAX_YJS_BYTES`, `MAX_SHEET_YJS_BYTES` and the Tasks state cap.
  - Retention follows the spec's rule (an archive goes only when it is outside the newest 3 *and* older than 30 days), in nightly maintenance. Purging a node purges its log and archives.
  - The Notes state body moves to the framed binary body. The JSON `number[]` body is still accepted for one release, marked deprecated.
  - Phase 1 (`mode: fold`, appends and compactions refused with `409 epochs_disabled`): old-client loads and full-state PUTs work exactly as today. With the setting on (phase 2), an old GET or PUT on a document with a non-empty log or past `e0` answers `409 client_outdated`.
  - Text parts carry `textMatch`. A stale one skips the text, keeps the update, and answers `textWritten: false` with the current `contentTag`.
  - The sidecar-link row gains nullable `epoch` and `log_seq` (null = `e0`, 0). Every text-writing collab save links the text to (base sha1, epoch, last seq); a write without text always advances that triple. `isExternalWrite`, `recordBeforeExternalWrite` and `savedContentHash` compare the triple. `recordBeforeExternalWrite` records the triple too. Tests: collab save with text, outside text write, then an append and a phase 1 fold without the acknowledgement both answer `409 external_write` and the stored text is unchanged; load with `If-None-Match` of the document tag answers `200` with `X-Wgw-External-Write` set; a sidecar with no row, a yjs-only append, an outside text write, load: still set. The same for a Notes or Tasks document: save with text, outside object write, an unacknowledged yjs-only append answers `409 external_write`, load: still flagged.
  - A save swap (away and back) adopts the base sidecar, link row, log, archives and epoch row through the save-swap ledger onto the node that ends at the path; every JMAP same-file replace (`onExists=replace` or `newest`) holds the log, archives and epoch row across the destroy and puts them onto the node live at the path: moved for an owner hard delete, copied for a grantee trash so the trashed node keeps its own, with the link row keeping `epoch` and `log_seq`. A log only moves onto a node with a base at its path. Deleting a Note, Task or VTODO state row drops its log and archives.
  - The Compact header carries `compactedBytes`, stored in `collab_epochs.compacted_bytes`.
  - Text-fields log ids follow the state rows: Notes by calendar object, Tasks by (calendar object, VTODO uid hash). Test: two VTODOs in one file, an append on each, load: each log holds only its own entries.
  - A COPY that copies a base sidecar also copies the log, archives, epoch row and link row onto the destination node.
  - The base is stored as v1 (gzip only where the shape gzips today, while in `e0`); entries are v2. The 256 KiB cap is checked on the received body before any write, and the new framed parsers go through the security checklist (a durable cap, a limit before the write, a bypass test). Archive reads use the same auth and room policy as Load.
  - The phase setting (`collab.epochs`, off) exists.
  - OpenAPI declares every new operation, header and error. The done gate passes.
- **Verify with:** `cd packages/api && composer done-gate`; feature tests per route and refusal, including interleavings: append during compaction, two folds racing, old PUT between appends, move and trash then load.
- **Parallel with:** none

### Chunk B: client save queue, fold, compaction per shape

- **id:** `chunk-b-client-log`
- **Skill:** workspace
- **Inputs:** today's save path — `path: packages/apps/src/lib/collab/docs-collab-server-io.ts:206`; the save debounce — `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`; the shape registry — `path: packages/apps/src/lib/collab/collab-document-shape.ts:12`; the splitter — `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-http-wire.ts:112`; peer caps — `path: packages/apps/src/lib/rtc/signaling/create-client.ts:43`
- **Done when:**
  - Saves send `mergeUpdatesV2` of the non-server `updateV2` events since the last acknowledged append, gzipped when supported, on the existing debounce.
  - Pending updates survive a reload in IndexedDB. A one-time state-vector diff covers unknown pending state.
  - Text rides on saves at most every 30 s, and on hide, close and fold.
  - Load uses `format=yjs-log` and applies base plus entries.
  - In `mode: fold` (phase 1) every save is a fold. In `mode: append`, any client folds past the fold threshold, riding on a save, and folds on close. A `412` on a fold keeps the pending updates and saves them again after a reload.
  - Text parts carry `textMatch`, and a `textWritten: false` answer updates the client's content tag.
  - The shape registry has the `epochs` capability (`capture`, `rebuild`, `replay`) for Docs, Sheets and text fields. Compaction at open and close first appends and acknowledges everything pending, reloads, and rebuilds from exactly the server's base plus entries. It uses the deterministic epoch id (`Y.snapshot` hash of that source) and rebuild client id, and is refused by the server while the setting is off.
  - Large updates split at 256 KiB with a v2 split, and the one-time reload diff uses `encodeStateAsUpdateV2`. Tests: a v2 update over 256 KiB splits into pieces `applyUpdateV2` accepts; the reload diff is a v2 update. `collab_log_full` leads to a fold, then the append.
  - The legacy full-state path stays behind a test flag for the mixed-room test.
  - A phase 1 mixed-room e2e passes: (1) the new browser opens and types, then the legacy browser opens the same document and shows all the text; (2) both edit, then both reload. No lost or duplicated text, and the text file holds both users' edits.
  - The traffic harness has a Docs typing case and a Sheets editing case, with requests per minute not above `BUDGET` or `main`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/collab src/text-editor-core/docs-collab src/sheets-core/src/collab`; `cd packages/apps && pnpm exec playwright test --config playwright.traffic.config.mjs` (report in the PR); own e2e in a cold browser, with a second tab, an offline peer and a large paste.
- **Parallel with:** none

### Chunk C: rebase per shape, fuzz in CI, epoch on the wire

- **id:** `chunk-c-rebase`
- **Skill:** workspace
- **Inputs:** the spike's `epoch.ts`, `replaySheet` and `replayDocs`, and the fuzz — spike 10 prototype on `origin/spike/yjs-growth` (commit `3a8f265ab`); the update guard — `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-update-guard.ts:68`; the outside-write rebuild — `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:77`
- **Done when:**
  - Rebase follows the spec: the state-vector *and* delete-set check, verifying the new epoch id from the archived state (refuse on mismatch), merge into the archive, local rebuild with the client-id check, replay of `merged − archived`, a chained catch-up, and `410` falling back to the conflict path.
  - Replay works per shape: Sheets by row and column id; Docs by identity on the real y-prosemirror shape, including nested lists, tables, images, split, join and block-type changes; text fields by `Y.Text` identity.
  - Relay and HTTP-fallback frames carry the epoch. Foreign-epoch frames are dropped in the guard. A newer-epoch frame starts a rebase.
  - After a switch, the client drops undo, replaces IndexedDB and drops awareness.
  - Outside writes keep today's identity restore in the current epoch. A test covers an outside write in an epoch past `e0`.
  - The spike 10 fuzz runs in CI for Docs (real shape), Sheets and text fields: 4 peers, one long offline, compaction at random points, 150 seeds per shape in CI and `FUZZ_RUNS=1000` documented. It reports 0 lost and 0 duplicated edits.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/text-editor-core/docs-collab src/sheets-core/src/collab`; `FUZZ_RUNS=1000` run once locally with the result in the PR; own e2e with the server setting on in a local stack: an offline peer edits, another browser compacts, the peer reconnects and rebases.
- **Parallel with:** none

### Chunk D: migration phase 2

- **id:** `chunk-d-phase-two`
- **Skill:** api
- **Inputs:** the phase setting and the `client_outdated` path from chunk A; the peer caps — `path: packages/apps/src/lib/rtc/signaling/create-client.ts:43`
- **Done when:**
  - This lands in a release after the one that shipped B and C.
  - The setting defaults to on.
  - An old-style GET or full-state PUT on a document with a non-empty log or past `e0` answers `409 client_outdated`, and nothing merges. A test folds until the log is empty on an `e0` document and checks that the old `format=yjs` GET returns v1 bytes `Y.applyUpdate` accepts.
  - New clients announce the `yjs-epoch` cap and send no frames of a non-`e0` doc to peers without it.
  - The legacy save path and the test flag are removed from the client.
  - The deprecated Notes JSON body is removed.
  - A mixed-room e2e passes: a legacy browser and a new browser on a compacted document, and the legacy browser never merges two epochs.
  - Release notes name the change.
- **Verify with:** `cd packages/api && composer done-gate`; `pnpm --dir packages/apps exec vitest run src/text-editor-core/docs-collab`; mixed-room e2e.
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI first, then failing feature tests per route and refusal, then the implementation, then `composer done-gate`.
- [ ] Client: Vitest on the pure lib (queue, fold, epoch id, rebuild, replay) before the orchestrator hooks (see `workspace/collab-hooks.md`).
- [ ] Fuzz in CI for three shapes, 0 problems.
- [ ] Traffic harness: requests per minute not above `BUDGET` or `main`; bytes per minute reported.
- [ ] Own e2e per chunk in a cold browser, with a second tab, an offline peer, a reload mid-save and a large paste.

## Doc updates (only if user wants)

- `packages/api/docs/files/` gets a section on the collab log routes.

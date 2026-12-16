# Version history for text files in Drive, Docs and Sheets

## Goal

Record a version of every text file at each content write, save swaps and replace-on-exists included, with:
- a rolling one-minute head,
- named versions,
- deferred delta-making and thinning.

Store versions as reverse line deltas on the data disk, and expose them over REST to editors. Restore old versions with the minimal-edit Yjs function, in the browser or through the server's outside-write path. Make checkpoints while offline and cache recent history. Show it all in one shared history panel. See [spec.md](./spec.md).

## Budget

- **Draws from:** the Drive and Docs offline Goals, and the traffic budget (#2284). It adds no polling: the list and content routes run only while the panel is open, and checkpoints upload once per sync.
- **Displaces:** the salted rebuild for outside writes (#1349).
- **Server cost per write in the request:** a hash compare, a row update, and a file copy on a forced seal. Diffs and thinning run after the response.

## Non-goals

See [spec.md](./spec.md) § Non-goals. In particular: no row ids with Sheets versions in v1, no binary files, and no visual design decided here.

## What exists

- Every Drive content write ends in `FileNodeIndexService::recordContentWrite`, called "the chokepoint for content writes". `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:253`
- `recordContentWrite` takes only a key and a hash, with no actor. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`
- `createNode` calls `recordContentWrite` for a key that already exists. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:218`
- A pre-write hook exists for outside writes to Docs. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:515`
- DAV registers pre-write and post-write listeners. `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:54`
- The DAV post-write listener records content writes. `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:150`
- DAV detects a save swap and passes it to the move bookkeeping. `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:139`
- A save swap move goes through `recordMoveWithSidecar` and skips the share and thread rewrites. `path: packages/api/app/Services/Drive/DrivePathBookkeeping.php:44`
- JMAP FileNode/set calls the pre-write hook before it places the bytes. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeSetService.php:517`
- Replace on exists destroys the existing node and keeps only the Docs state. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeSetService.php:671`
- The collab PUT takes a document lock, writes the sidecar, then the markdown, then indexes. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:281`
- MCP writes go through `DriveService::writeText`: put, then index. `path: packages/api/app/Services/Drive/DriveService.php:354`
- Doc attachment images are written by `storeImageForDoc`. `path: packages/api/app/Services/Drive/DocAttachmentsService.php:57`
- The server-side list of collab formats. `path: packages/api/app/Services/Drive/CollabDocFormats.php:1`
- Read and edit access checks. `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:31`
- Guest sessions exist. `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:337`
- Collab PUT behaviour is covered by feature tests. `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php:200` (`test_markdown_save_updates_the_file_node_index`)
- Content hashes per write path are covered. `path: packages/api/tests/Feature/Jmap/FileNodeContentHashTest.php:109` (`test_dav_put_stores_the_hash_computed_while_streaming`)
- A move keeps the node id and rewrites only key and name. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:428`
- Deletes go through one bookkeeping service. `path: packages/api/app/Services/Drive/DrivePathBookkeeping.php:74`
- The data disk exists apart from the files disk. `path: packages/api/config/filesystems.php:19`
- The outside-write rebuild is `replaceDocumentWithExternalText`. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:76`
- The outside-write rebuild has tests. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.test.tsx:13`
- The browser saves 2 s after the last edit, and at most 3 s after the first. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`
- The offline Dexie database, and the Drive and Docs availability stores. `path: packages/apps/src/lib/offline/core/offline-db.ts:66`, `path: packages/apps/src/lib/offline/drive/drive-schema.ts:113`, `path: packages/apps/src/lib/offline/docs/docs-schema.ts:44`
- The shared right-hand panel. `path: packages/apps/src/sidebar-panel/src/sidebar-panel.tsx:59`
- Sheets and `.ycsv` are on main, with a codec registration. `path: packages/apps/src/sheets-core/src/provide-collab-content-codec.ts:13`
- Spikes: store and diff code in `spikes/version-history-store/` on `spike/version-history-store`; restore code and fuzz in `packages/apps/src/spikes/version-history-restore/` on `spike/version-history-restore`.
  > `git log -1 --format='%h %s' origin/spike/version-history-store` → `7d177a6f5 docs(drive): version history store spike — capped linear-space line diff, reverse deltas, benchmarks`
  > `git log -1 --format='%h %s' origin/spike/version-history-restore` → `a24fa1603 feat(versions): spike — restore an old text version into a live Doc/Sheet as ordinary edits (#2399)`

## Considered

- **Git as the version store.** Rejected: deltas exist only after packing with the git binary, and no PHP library writes packs safely (store spike).
- **`sebastian/diff`, `ergebnis/differ`, `php-forge/diff`, diff-match-patch.** Rejected: none of them can stop early (store spike).
- **jsdiff for offline checkpoint scripts.** Rejected: its line splitting and output must match the PHP applier byte for byte. A TS port of our `LineDiff` with shared conformance vectors avoids `checkpoint_mismatch` from format drift. Display uses our own Myers diff too (`lib/versions/restore-myers.ts`), so no diff dependency is added.
- **The Yjs update log from #2446 as history.** Rejected: only browsers can read it, and it misses outside writes.
- **The outside-write rebuild for restore.** Rejected: it loses offline typing in ~91 % of runs (restore spike).
- **Restore only in the browser** (409 for collab files on the server). Rejected after review: outside writes now use the identity restore, so a server-side restore is just as safe for offline peers, and it also serves MCP and the API.
- **An open head stored as a keyframe on every save.** Rejected after review: it made the delta below it invalid on every save, or forced a diff under the lock every 2–3 s.
- **Chosen:**
  - our own capped Myers diff, in PHP and a TS port;
  - reverse deltas made only against sealed keyframes, after the response;
  - recording inside the existing `recordContentWrite` / `recordCreate` chokepoint, with a required actor and kind;
  - `adopt` for save swaps and replace-on-exists.

## Affected packages

- packages/api
- packages/apps
- docs (spec only)

## Dependencies

1. This spec is approved and merged.
2. Chunk 0 (shared contract) lands first. It is small and has no behaviour.
3. Then A1→A2 (one session, in order), B, C and D run in parallel: four sessions, within the RAM budget. B, C and D use mocks of the chunk 0 contract until A2 lands.
4. Chunk V runs after A1, A2, B and C land. D merges after the product lead approves the UI.

## Open decisions

- [ ] Chunk Q: whether history counts toward the per-tenant storage, and any limit beyond thinning. Until then history does not count. Only chunk Q waits on it.

## Invariants

- **Collab saves still write the markdown and sidecar and update the index.** A wrong change in `recordContentWrite` would break saving Docs. Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php` assertion `test_markdown_save_updates_the_file_node_index`.
- **A yjs-only save does not touch the index, and so records no version.** Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php` assertion `test_a_yjs_only_save_does_not_touch_the_file_node_index`.
- **Content hashes stay true per write path.** Proof: `path: packages/api/tests/Feature/Jmap/FileNodeContentHashTest.php` assertions `test_dav_put_stores_the_hash_computed_while_streaming`, `test_a_byte_identical_rewrite_keeps_the_blob_id`.
- **Every content write path records, with an actor, and a recording failure never fails the write.** A missed path silently has no history. Proof: `cmd: composer --working-dir=packages/api run phpstan`, because the actor and kind are required arguments. A1 adds `FileVersionRecordingTest`, one case per row of the spec's write-path table including save swap and replace-on-exists, plus a case where the recorder throws and the write still succeeds.
- **A save swap (both patterns) and a replace-on-exists keep the document's history.** Proof: `cmd: composer --working-dir=packages/api exec phpunit -- --filter FileVersionRecordingTest` (A1 adds it; it asserts the same history plus the new version after "tmp over doc", after "doc→doc~, tmp→doc, DELETE doc~", and after FileNode/set `onExists: replace`).
- **The deferred step never runs without the lock.** Proof: `cmd: composer --working-dir=packages/api exec phpunit -- --filter VersionLocksTest` (A1 adds it; it asserts the held set is empty when the deferred step starts, and that a write during the deferred step waits).
- **No head content is lost to a write.** Every seal and the drift check run before the bytes change. Proof: `cmd: composer --working-dir=packages/api exec phpunit -- --filter FileVersionRecordingTest` (cases: a write after 60 s idle keeps the previous state as a version; a disk change outside WGW becomes `after_gap`).
- **The delta chain is valid after any sequence of saves, seals and thinning.** Proof: `cmd: composer --working-dir=packages/api exec phpunit -- --filter FileVersionStoreFuzzTest` (A1 adds it; seeded, with offline branches inserted between main-line saves; it rebuilds every version and compares hashes).
- **PHP and TS scripts are interchangeable.** Proof: `cmd: composer --working-dir=packages/api exec phpunit -- --filter LineDiffVectorsTest` and `cmd: pnpm --dir packages/apps exec vitest run src/lib/versions/line-diff.vectors.test.ts` (chunk 0 vectors).
- **An outside write over a readable state no longer drops offline edits, and an unreadable state still reseeds.** Proof: `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.test.tsx` assertion "reseeds from the text without applying a stored state no client can read (#2208)", plus B's ported fuzz.
- **After A1 alone, main works with no client changes:** versions are recorded, nothing is exposed, and saves are as fast as before. Proof: `cmd: pnpm test:api-done-gate`.
- **After B alone, an outside write keeps offline edits, with no panel.** Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/versions src/text-editor-core/docs-collab`.

## Chunks

### Chunk 0: shared contract
- **Skill:** api, workspace
- **Inputs:** spec.md § API, § Edit script format, § Data model.
- **Done when:**
  - The OpenAPI paths and schemas for the `files/versions` routes and the new collab PUT headers are in `packages/api/openapi/openapi.json`, with the routes stubbed to 501.
  - `packages/apps/src/lib/versions/types.ts` exists, generated from or matching the OpenAPI.
  - `packages/api/tests/Fixtures/versions/line-diff-vectors.json` holds the conformance vectors.
- **Verify with:** `pnpm check:api-types`; `node tools/check-plan-structure.mjs`.
- **Parallel with:** none (it goes first).

### Chunk A1: version store and recording (server)
- **Skill:** api
- **Inputs:**
  - The chokepoint, `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`.
  - The write-path table in spec.md.
  - `LineDiff` and the store from `spike/version-history-store`.
  - The data disk, `path: packages/api/config/filesystems.php:19`.
- **Done when:**
  - Migration `wgw_file_versions`.
  - `LineDiff` and the applier, passing the vectors.
  - The recorder:
    - rolling head without blobs;
    - forced seals;
    - genesis through pre-write hooks on every row of the table;
    - every seal check and the drift check in the pre-write hook;
    - save swap in both patterns (swap ledger `wgw_file_version_swaps`) and replace with `adopt`;
    - the per-document `seq` storage chain;
    - one lock per document, reentrant within a lock scope (emptied on exit, scoped binding for long-lived workers), several ids in sorted order; the deferred step takes its own lock;
    - `seq` set at seal, and the open head sealed before a checkpoint upload;
    - the drift check against the index hash, hashing bytes only on a size or mtime change against the head row's `observed_size` / `observed_mtime`. Fill both on every version (also at seal and genesis). With no open head, the first write after a seal reads them from the newest sealed version. Flysystem `lastModified` has whole seconds, so an outside change in the same second with the same size falls in the blind spot the spec accepts;
    - `pending_merge` expiry after 30 days;
    - the DAV MOVE overwrite fix (adopt, then tombstone the overwritten row), with a test that `FileNode/changes` reports the overwritten id as destroyed;
    - the failure policy, with gap marking;
    - the pre-write hook as its own method, `recordBeforeVersionedWrite`, with a test that a collab PUT and an MCP write do not set the Docs outside-write marker;
    - the collab GET and PUT responses return `versionId` and `contentSha256`.
  - The deferred step (`dispatchAfterResponse`): deltas and bounded thinning.
  - A hard delete removes versions.
  - It is checked whether `wgw_data` is in the backup ZIP; if not, it is added.
- **Verify with:**
  - `pnpm test:api-done-gate`;
  - `FileVersionRecordingTest`, `FileVersionStoreFuzzTest`, `LineDiffVectorsTest`;
  - a benchmark script under `packages/api/scripts/` that reports request time with and without recording on a collab save of an 8 MiB sheet under `memory_limit=128M`.
- **Parallel with:** B, C, D.

### Chunk A2: REST, checkpoints and server restore
- **Skill:** api, security
- **Inputs:** A1; spec.md § API, § Who sees history, § Offline.
- **Done when:**
  - The routes replace the chunk 0 stubs, with the edit-access check (only editors see history; decided 2026-11-30).
  - Checkpoint upload: idempotent, all-or-nothing per batch, `base_missing`, `base_changed` (`baseSha256`), `mergedInto` for a save that went first, `blobId` for large checkpoints; batch tips kept (`pending_merge`) until the merge link is set.
  - Checkpoint limits from spec.md § API: body cap before parsing (`CHECKPOINT_MAX_BODY_BYTES`), `CHECKPOINT_MAX_PER_REQUEST`, `blobId` through `JmapBlobService::find` with a size cap before reading and a UTF-8 check, a cap on the applied output, and the per-principal limiter `wgw-versions-write`.
  - `assertMaySeeHistory`: edit access and not a guest.
  - Collab PUT headers: `X-Wgw-Restored-From` (checked against the document), `X-Wgw-Editors` (filtered to editors), `X-Wgw-Merges-Checkpoint`.
  - Server-side restore for every text file.
  - Named versions.
- **Verify with:** `pnpm test:api-done-gate`, plus feature tests:
  - a viewer and a guest get 404;
  - a wrong-document `versionId` gets 422;
  - an upload retry returns the same versions;
  - the merge link lands on the right version when another person saves in between, and on the head when the merge save is byte-identical;
  - an edit guest gets 404;
  - a server restore does not deadlock on its own lock;
  - bypass tests: an oversized body gets 413 before parsing, 201 checkpoints get 422, a `blobId` of another account and an oversized `blobId` get 422, a script whose output passes `MAX_DIFF_BYTES` gets 422, the 31st request in a minute gets 429;
  - a base changed in place while the browser was offline gets `base_changed`, and the rebased retry stores the checkpoints;
  - `mergedInto` sets the link on a save that went before the upload.
- **Parallel with:** B, C, D, after A1 (same session).

### Chunk B: identity restore and outside writes (client)
- **Skill:** workspace
- **Inputs:**
  - The restore code from `spike/version-history-restore`.
  - `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:76`.
  - The Sheets codec, `path: packages/apps/src/sheets-core/src/provide-collab-content-codec.ts:13`.
  - `types.ts` from chunk 0.
- **Done when:**
  - `src/lib/versions/restore-*`:
    - the Docs, Sheets and text minimal-edit transaction;
    - the `collab-restores` array (last 10);
    - the undo wiring;
    - the epoch guard;
    - an immediate save with `X-Wgw-Restored-From`.
  - `replaceDocumentWithExternalText` uses the function for readable states.
  - `X-Wgw-Editors` is collected from update origins and awareness.
  - The offline notice hook lists every new restore.
  - Pure lib and orchestrator are split per `.agents/skills/workspace/collab-hooks.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/versions src/text-editor-core/docs-collab`. The spike fuzz runs in CI at 1,000 runs per shape, with these thresholds: identity ≥ 99 % on defined runs, 0 diverged replicas, 0 duplicated text in Sheets and text.
- **Parallel with:** A1/A2, C, D.

### Chunk C: offline checkpoints and history cache (client)
- **Skill:** workspace
- **Inputs:**
  - `path: packages/apps/src/lib/offline/core/offline-db.ts:66`.
  - `path: packages/apps/src/lib/offline/drive/drive-schema.ts:113`.
  - `path: packages/apps/src/lib/offline/docs/docs-schema.ts:44`.
  - The save queue, `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`.
  - `types.ts` and the vectors from chunk 0.
- **Done when:**
  - `src/lib/versions/line-diff.ts` (the TS port) passes the vectors.
  - Dexie tables `version_checkpoints` (scripts only), `version_checkpoint_bases` and `version_cache`.
  - Checkpoints follow the rolling-head rules; an offline restore is its own checkpoint.
  - The base is the `versionId`, `contentSha256` and exact bytes of the last collab GET or PUT response.
  - Upload order: checkpoints, then the save with `X-Wgw-Merges-Checkpoint`, then delete locally. A failed upload never holds back the save; a later upload sends `mergedInto`. Rebase on `base_missing` and `base_changed`.
  - The 30-day cache for offline files.
  - A `useFileVersions(nodeId)` data hook for chunk D.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/versions src/lib/offline`, and a browser e2e: edit offline for over 2 minutes, reconnect, and the history shows the offline versions with their times (production build on :4190, per the offline test notes). A second e2e: go offline while another tab keeps saving into the open head, reconnect, and the checkpoints upload after a rebase.
- **Parallel with:** A1/A2, B, D.

### Chunk D: shared history panel (UI, reviewed with the product lead)
- **Skill:** apps-ui, storybook
- **Inputs:**
  - `SidebarPanel`, `path: packages/apps/src/sidebar-panel/src/sidebar-panel.tsx:59`.
  - spec.md § UI behaviour.
  - `types.ts` from chunk 0; `useFileVersions` mocked until chunk C lands.
- **Done when:**
  - `src/version-history/` (a primitive: shared UI may not live in `lib`) contains:
    - the panel: grouped list, "Edited by"/"Saved by", named filter, labels, gap note;
    - the read-only preview;
    - the line and word diff, on `lib/versions/restore-myers.ts` (no new dependency);
    - the actions: restore (in an editor or on the server), name, save version, copy;
    - the toasts and the offline notice.
  - The Markdown body with the word diff is in `text-editor-core/src/version-history/`; the Sheets grid and cell diff in `sheets-core/src/version-diff/`. Each app hands its body to the shared view.
  - Entry points are declared by Drive, Docs and Sheets.
  - Mock-tier Storybook stories cover every state: empty, long, offline, named-only, gap, corrupt version, restoring.
- **Verify with:** the Storybook review with the product lead; `pnpm --dir packages/apps exec vitest run src/version-history src/sheets-core/src/version-diff`.
- **Parallel with:** A1/A2, B, C. It merges only after the product lead approves the UI.

### Chunk Q: storage accounting
- **Skill:** api
- **Inputs:** the open decision above; spec.md § Thinning (files never written again are never thinned).
- **Done when:** the decision is made and implemented.
- **Verify with:** the check that the decision sets.
- **Parallel with:** none; it is blocked on the open decision.

### Chunk V: cross-chunk verify
- **Skill:** testing
- **Inputs:** 0, A1, A2, B and C merged; D on its branch.
- **Done when:**
  - a verifier subagent (`.agents/skills/developer/multitask-verifier.md`) returns `PASS` or `PASS_WITH_NITS`;
  - these e2e runs pass in a cold browser:
    - two peers, one of them offline: restore, reconnect, and the offline edits survive and show in history;
    - a WebDAV save swap keeps the history, in both patterns ("tmp over doc" and "doc→doc~, tmp→doc, DELETE doc~").
- **Verify with:** the verifier report and the e2e specs under `packages/apps/e2e/`.
- **Parallel with:** none.

## Test plan

- [ ] Contract: OpenAPI and vectors first (chunk 0).
- [ ] API: failing feature tests first, for recording per write path, save swap, replace, failure policy, access (editor, viewer, guest), thinning, idempotent checkpoints and the merge link. Then implement, then `composer done-gate`.
- [ ] Store fuzz (PHPUnit, seeded): random write, seal and thin sequences; rebuild every version; hashes match; corrupted blobs fail loudly.
- [ ] Restore fuzz (Vitest, seeded, 1,000 runs per shape in CI).
- [ ] UI: mock-tier Storybook, then Vitest for the grouping and diff logic, then a `play` test for restore and Undo.
- [ ] E2E: offline checkpoints; restore with an offline peer; an outside write (WebDAV PUT) with an offline peer; a save swap.

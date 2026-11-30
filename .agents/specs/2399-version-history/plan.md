# Version history for text files in Drive, Docs and Sheets

## Goal

Record a version of every text file at each content write, with a rolling one-minute head, named versions and thinning. Store versions as reverse line deltas on the data disk. Expose them over REST. Restore old versions into live Docs and Sheets as minimal Yjs edits, and use the same function for outside writes. Make checkpoints while offline and cache recent history. Show it all in one shared history panel. See [spec.md](./spec.md).

## Budget

Draws from the Drive and Docs offline Goals and from the traffic budget (#2284). It adds no polling: list and content requests run only while the panel is open, and checkpoints upload once per sync. It displaces the salted rebuild for outside writes (#1349). Server cost per write: one diff, under 160 ms for realistic edits up to 8 MiB (spike).

## Non-goals

See [spec.md](./spec.md) § Non-goals. In particular: no row ids with Sheets versions in v1, no binary files, and no visual design decided here.

## What exists

- Every Drive content write ends in `FileNodeIndexService::recordContentWrite`, called "the chokepoint for content writes". `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:253`
- `recordContentWrite` takes only a key and a hash, no actor. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`
- A pre-write hook exists for outside writes to Docs. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:515`
- DAV registers pre-write and post-write listeners. `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:54`
- The DAV post-write listener records content writes. `path: packages/api/app/Dav/Server/FileNodeIndexPlugin.php:150`
- JMAP FileNode/set calls the pre-write hook before it places the bytes. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeSetService.php:517`
- The collab PUT writes the sidecar, then the markdown, then indexes, with no pre-write hook. `path: packages/api/app/Services/Collab/DocCollabDocumentService.php:168`
- MCP writes go through `DriveService::writeText`: put, then index. `path: packages/api/app/Services/Drive/DriveService.php:354`
- Collab PUT behaviour is covered by feature tests. `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php:200` (`test_markdown_save_updates_the_file_node_index`)
- Content hashes per write path are covered. `path: packages/api/tests/Feature/Jmap/FileNodeContentHashTest.php:109` (`test_dav_put_stores_the_hash_computed_while_streaming`)
- A move keeps the node id and rewrites only key and name. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:428`
- Deletes go through one bookkeeping service. `path: packages/api/app/Services/Drive/DrivePathBookkeeping.php:74`
- Read and edit access checks. `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:31`
- The data disk exists apart from the files disk. `path: packages/api/config/filesystems.php:19`
- The outside-write rebuild is `replaceDocumentWithExternalText`. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:76`
- The outside-write rebuild has tests. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.test.tsx:13`
- The browser saves 2 s after the last edit, at most 3 s after the first. `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`
- Offline Dexie database and Drive and Docs availability stores. `path: packages/apps/src/lib/offline/core/offline-db.ts:66`, `path: packages/apps/src/lib/offline/drive/drive-schema.ts:113`, `path: packages/apps/src/lib/offline/docs/docs-schema.ts:44`
- The shared right-hand panel. `path: packages/apps/src/sidebar-panel/src/sidebar-panel.tsx:59`
- Sheets and `.ycsv` are on main, with a codec registration. `path: packages/apps/src/sheets-core/src/provide-collab-content-codec.ts:13`
- Spikes: store and diff code in `spikes/version-history-store/` on `spike/version-history-store`; restore code and fuzz in `packages/apps/src/spikes/version-history-restore/` on `spike/version-history-restore`.
  > `git log -1 --format='%h %s' origin/spike/version-history-store` → `7d177a6f5 docs(drive): version history store spike — capped linear-space line diff, reverse deltas, benchmarks`
  > `git log -1 --format='%h %s' origin/spike/version-history-restore` → `a24fa1603 feat(versions): spike — restore an old text version into a live Doc/Sheet as ordinary edits (#2399)`

## Considered

Considered:
- **Git as the version store.** Rejected: deltas exist only after packing with the git binary, which shared hosting lacks, and no PHP library writes packs safely (store spike).
- **`sebastian/diff`, `ergebnis/differ`, `php-forge/diff`, diff-match-patch.** Rejected: none can stop early, and all time out or run out of memory on a sorted sheet (store spike).
- **The Yjs update log from #2446 as history.** Rejected: only browsers can read it, and it misses outside writes.
- **Today's outside-write rebuild for restore** (`replaceDocumentWithExternalText`). Rejected: it loses offline typing in ~91 % of runs (restore spike). The identity restore replaces it.
- **Chosen:** our own capped Myers diff, reverse deltas, recording inside the existing `recordContentWrite` chokepoint.

## Affected packages

- packages/api
- packages/apps
- docs (spec only)

## Dependencies

1. This spec is approved and merged.
2. Chunks A, B, C and D run in parallel. They meet at the API contract in spec.md § API. B, C and D use mocks until A lands.
3. Chunk V runs after A, B and C land; D merges after the product lead approves the UI.

## Open decisions

- [ ] Chunk Q: whether history counts toward the per-tenant storage, and any limit beyond thinning. This is the product lead's call; until then history does not count. Only chunk Q waits on it.

## Invariants

- **Collab saves still write the markdown and sidecar and update the index.** A wrong change in `recordContentWrite` would break saving Docs. Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php` assertion `test_markdown_save_updates_the_file_node_index`.
- **A yjs-only save does not touch the index, and so records no version.** Proof: `path: packages/api/tests/Feature/Collab/CollabDocumentEndpointsTest.php` assertion `test_a_yjs_only_save_does_not_touch_the_file_node_index`.
- **Content hashes stay true per write path.** Recording must not change the hash or the blob id. Proof: `path: packages/api/tests/Feature/Jmap/FileNodeContentHashTest.php` assertions `test_dav_put_stores_the_hash_computed_while_streaming`, `test_a_byte_identical_rewrite_keeps_the_blob_id`.
- **Every content write path records, with an actor.** A missed path silently has no history. Proof: `cmd: composer --working-dir=packages/api run phpstan`. `recordContentWrite` takes a required actor, and a new feature test per path in chunk A (`FileVersionRecordingTest`) asserts a version per path.
- **An outside write over a readable state no longer drops offline edits, and an unreadable state still reseeds.** Proof: `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.test.tsx` assertion "reseeds from the text without applying a stored state no client can read (#2208)", plus the ported fuzz in chunk B.
- **After chunk A alone, main works with no client changes:** versions are recorded and the endpoints answer, with no UI. Proof: `cmd: pnpm test:api-done-gate`.
- **After chunk B alone, an outside write and a restore keep offline edits, with no panel.** Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/versions`.

## Chunks

### Chunk A: server version store and API
- **Skill:** api
- **Inputs:**
  - The chokepoint, `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:260`.
  - The write paths in spec.md § Technical constraints.
  - `LineDiff` and the store from `spike/version-history-store`.
  - The data disk, `path: packages/api/config/filesystems.php:19`.
- **Done when:**
  - Migration `wgw_file_versions`.
  - `LineDiff` (capped, linear-space) and the applier, with the spike fuzz as a PHPUnit test.
  - The version recorder: rolling head, forced seals, genesis through pre-write hooks on every path in the table (collab PUT and `DriveService::writeText` get one), and authors.
  - Thinning on seal.
  - Hard delete removes versions.
  - The REST routes and OpenAPI from spec.md § API, including checkpoint upload and server-side restore for files that are not collab-editable.
  - `X-Wgw-Restored-From` on collab PUT.
  - It is checked whether `wgw_data` is in the backup ZIP; if it is not, it is added.
- **Verify with:** `pnpm test:api-done-gate`; `FileVersionRecordingTest` (one case per write path); `FileVersionStoreFuzzTest`; a benchmark script under `packages/api/scripts/` reporting time and peak memory at 8 MiB under `memory_limit=128M`.
- **Parallel with:** B, C, D.

### Chunk B: identity restore and outside writes (client)
- **Skill:** workspace
- **Inputs:**
  - The restore code from `spike/version-history-restore` (`packages/apps/src/spikes/version-history-restore/`).
  - `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts:76`.
  - The Sheets codec, `path: packages/apps/src/sheets-core/src/provide-collab-content-codec.ts:13`.
- **Done when:**
  - `src/lib/versions/restore-*`: Docs, Sheets and text minimal-edit transaction (origin `version-restore`), the `collab-restore` root map, undo wiring (Docs `trackedOrigins`, the Sheets local origin), epoch guard.
  - `replaceDocumentWithExternalText` uses it for readable states.
  - The save sends `X-Wgw-Restored-From`.
  - The one-time offline notice hook.
  - Pure lib and orchestrator are split per `.agents/skills/workspace/collab-hooks.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/versions src/text-editor-core/docs-collab`. The spike fuzz runs in CI at a reduced run count (1,000 per shape). Acceptance thresholds come from the spike: identity ≥ 99 % on defined runs, 0 diverged replicas, 0 duplicated text in Sheets and text.
- **Parallel with:** A, C, D.

### Chunk C: offline checkpoints and history cache (client)
- **Skill:** workspace
- **Inputs:**
  - `path: packages/apps/src/lib/offline/core/offline-db.ts:66`.
  - `path: packages/apps/src/lib/offline/drive/drive-schema.ts:113`.
  - `path: packages/apps/src/lib/offline/docs/docs-schema.ts:44`.
  - The save queue, `path: packages/apps/src/text-editor-core/docs-collab/docs-collab-save-queue.ts:1`.
- **Done when:**
  - Dexie tables `version_checkpoints` and `version_cache`.
  - Checkpoints follow the rolling-head rules while edits are unsynced.
  - Upload after the pending save succeeds, retry on failure, rebase on `base_missing`.
  - The history cache for offline-available files (30 days).
  - A `useFileVersions(nodeId)` data hook that merges server, cache and local checkpoints, for chunk D.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/versions src/lib/offline`, and a browser e2e: edit offline for over 2 minutes, reconnect, and the history shows the offline versions with their real times (production build on :4190, per the offline test notes).
- **Parallel with:** A, B, D.

### Chunk D: shared history panel (UI, reviewed with the product lead)
- **Skill:** apps-ui, storybook
- **Inputs:**
  - `SidebarPanel`, `path: packages/apps/src/sidebar-panel/src/sidebar-panel.tsx:59`.
  - spec.md § UI behaviour.
  - The `useFileVersions` contract from chunk C (mocked until then).
- **Done when:**
  - `src/lib/version-history/`: the panel (grouped list, named filter, labels), the read-only preview, the text diff (jsdiff) and the Sheets cell diff, the actions (restore, name, save version, copy) and the toasts.
  - Entry points declared by Drive, Docs and Sheets.
  - Mock-tier Storybook stories for every state: empty, long, offline, named-only, corrupt version, restoring.
  - `diff` is added to `THIRD_PARTY_NOTICES.md`.
- **Verify with:** Storybook review with the product lead; `pnpm run check:licenses`; `pnpm --dir packages/apps exec vitest run src/lib/version-history`.
- **Parallel with:** A, B, C. It merges only after the product lead approves the UI.

### Chunk Q: storage accounting
- **Skill:** api
- **Inputs:** the open decision above.
- **Done when:** the decision is made and implemented.
- **Verify with:** set by the decision.
- **Parallel with:** none. Blocked on the open decision.

### Chunk V: cross-chunk verify
- **Skill:** testing
- **Inputs:** A, B, C merged; D on its branch.
- **Done when:** a verifier subagent (`.agents/skills/developer/multitask-verifier.md`) gives `PASS` or `PASS_WITH_NITS`, and an e2e passes in a cold browser with two peers, one offline: restore while the other is offline, reconnect, and the offline edits survive and show in history.
- **Verify with:** the verifier report and the e2e spec under `packages/apps/e2e/`.
- **Parallel with:** none.

## Test plan

- [ ] API: OpenAPI → failing feature tests (recording per write path, endpoints, access, thinning, corruption) → implement → `composer done-gate`.
- [ ] Store fuzz (PHPUnit, seeded): random edit chains, rebuild every version, hashes match; corrupted blobs fail loudly.
- [ ] Restore fuzz (Vitest, seeded, 1,000 runs per shape in CI).
- [ ] UI: mock-tier Storybook → Vitest for grouping and diff logic → a `play` test for restore + Undo.
- [ ] E2E: offline checkpoints; restore with an offline peer; outside write (WebDAV PUT) with an offline peer.

# Engineering tasks — Incremental collab saves and epoch compaction

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

Build strictly in this order, one at a time. Each chunk is one Task under #2446: `chunk-a-api-log` #3165, `chunk-b-client-log` #3166, `chunk-c-rebase` #3167, `chunk-d-phase-two` #3168.

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-api-log` | builder | api | `packages/api/app/Services/Collab/` (new `CollabUpdateLog`, `DocCollabDocumentService.php`, `CollabTextState.php`), `packages/api/app/Http/Controllers/Api/V1/Files/FilesController.php`, Notes and Tasks state controllers, `packages/api/database/migrations/wgw/`, `packages/api/routes/api.php`, `packages/api/openapi/openapi.json`, `packages/api/tests/Feature/Collab/` | `cd packages/api && composer done-gate` |
| `chunk-b-client-log` | builder | workspace | `packages/apps/src/lib/collab/` (`docs-collab-server-io.ts`, `collab-document-shape.ts`, new log and fold modules), `packages/apps/src/text-editor-core/docs-collab/` (save queue, attempt, body), `packages/apps/src/sheets-core/src/collab/shape.ts`, the text-fields shape, `packages/apps/e2e/traffic-budget.spec.ts` | `pnpm --dir packages/apps exec vitest run src/lib/collab src/text-editor-core/docs-collab src/sheets-core/src/collab` |
| `chunk-c-rebase` | builder | workspace | new `packages/apps/src/lib/collab/epoch/` (rebase, replay per shape), `docs-collab-update-guard.ts`, `docs-collab-http-wire.ts`, relay frames in `packages/apps/src/lib/rtc/session/`, `docs-collab-external-write.ts`, fuzz tests beside them | `pnpm --dir packages/apps exec vitest run src/lib/collab src/text-editor-core/docs-collab src/sheets-core/src/collab` |
| `chunk-d-phase-two` | builder | api | `packages/api/app/Services/Collab/`, `packages/apps/src/lib/rtc/signaling/create-client.ts`, legacy save path in `docs-collab-server-io.ts`, release notes | `cd packages/api && composer done-gate` |

## Notes

- Chunk `id` values match the `plan.md` chunk ids.
- Landing: every chunk is non-UI. It merges after review-loop approval, green CI and the builder's own e2e (cold browser, second tab, offline peer). The merge is pinned to the tested head. If a chunk turns out to change anything visible, that part waits for the product lead.
- Chunk D lands only in a release after the one that shipped B and C.
- On scope change: update the issue first, then re-sync spec, plan and tasks, and the `Source:` body-hash in `spec.md`.

# Engineering tasks — Version history for text files in Drive, Docs and Sheets

**Not** a copy of the GitHub issue checklist. This file tracks which agent or chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-server-store` | builder (session 1) | api | `packages/api/app/Services/Versions/`, `packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php`, `packages/api/database/migrations/wgw/`, `packages/api/routes/api.php`, `packages/api/openapi/openapi.json` | `pnpm test:api-done-gate` |
| `chunk-b-identity-restore` | builder (session 2) | workspace | `packages/apps/src/lib/versions/restore-*`, `packages/apps/src/text-editor-core/docs-collab/docs-collab-external-write.ts` | `pnpm --dir packages/apps exec vitest run src/lib/versions src/text-editor-core/docs-collab` |
| `chunk-c-offline-checkpoints` | builder (session 3) | workspace | `packages/apps/src/lib/versions/offline-*`, `packages/apps/src/lib/offline/` | `pnpm --dir packages/apps exec vitest run src/lib/versions src/lib/offline` |
| `chunk-d-history-panel` | builder (session 4) | apps-ui, storybook | `packages/apps/src/lib/version-history/`, app entry points in Drive, Docs and Sheets | `pnpm --dir packages/apps exec vitest run src/lib/version-history` + Storybook review |
| `chunk-q-storage-accounting` | — (blocked) | api | set by the decision | set by the decision |
| `chunk-v-verify` | verifier | testing | `packages/apps/e2e/` | verifier report + e2e |

## Notes

- Chunk `id` values match the `plan.md` chunk ids.
- B and C both add files under `src/lib/versions/`. Prefixes keep them apart: `restore-*` belongs to B, `offline-*` to C. The shared `types.ts` is created by C first, and B imports it.
- On a scope change: update #2399 first, then re-sync spec, plan and tasks and the `Source:` body-hash.

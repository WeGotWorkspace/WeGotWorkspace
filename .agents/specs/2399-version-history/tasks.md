# Engineering tasks — Version history for text files in Drive, Docs and Sheets

**Not** a copy of the GitHub issue checklist. This file tracks which agent or chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-0-contract` | builder (before the others) | api, workspace | `packages/api/openapi/openapi.json`, `packages/apps/src/lib/versions/types.ts`, `packages/api/tests/Fixtures/versions/line-diff-vectors.json` | `pnpm check:api-types` |
| `chunk-a1-store-recording` | builder (session 1) | api | `packages/api/app/Services/Versions/`, `packages/api/app/Services/Jmap/FileNodes/`, `packages/api/app/Dav/Server/FileNodeIndexPlugin.php`, `packages/api/app/Services/Drive/DrivePathBookkeeping.php`, `packages/api/database/migrations/wgw/` | `pnpm test:api-done-gate` |
| `chunk-a2-rest-checkpoints` | builder (session 1, after A1) | api, security | `packages/api/app/Http/Controllers/`, `packages/api/routes/api.php`, `packages/api/app/Services/Versions/` | `pnpm test:api-done-gate` |
| `chunk-b-identity-restore` | builder (session 2) | workspace | `packages/apps/src/lib/versions/restore-*`, `packages/apps/src/text-editor-core/docs-collab/` | `pnpm --dir packages/apps exec vitest run src/lib/versions src/text-editor-core/docs-collab` |
| `chunk-c-offline-checkpoints` | builder (session 3) | workspace | `packages/apps/src/lib/versions/offline-*`, `packages/apps/src/lib/versions/line-diff.ts`, `packages/apps/src/lib/offline/` | `pnpm --dir packages/apps exec vitest run src/lib/versions src/lib/offline` |
| `chunk-d-history-panel` | builder (session 4) | apps-ui, storybook | `packages/apps/src/lib/version-history/`, entry points in Drive, Docs and Sheets | `pnpm --dir packages/apps exec vitest run src/lib/version-history` + Storybook review |
| `chunk-q-storage-accounting` | — (blocked) | api | set by the decision | set by the decision |
| `chunk-v-verify` | verifier | testing | `packages/apps/e2e/` | verifier report + e2e |

## Notes

- Chunk `id` values match the `plan.md` chunk ids.
- B and C both add files under `src/lib/versions/`. The prefixes keep them apart: `restore-*` belongs to B, `offline-*` and `line-diff.ts` to C. `types.ts` comes from chunk 0 and is shared read-only.
- A1 and A2 both touch `packages/api/app/Services/Versions/`, so they run in one session, in order.
- On a scope change: update #2399 first, then re-sync spec, plan and tasks and the `Source:` body-hash.

# Engineering tasks — Suite search on the device

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

No chunk starts before Mail search Tasks #3319 and #3320 have landed, and no chunk starts while a decision it depends on in plan.md, Open decisions, is open. Each chunk gets its own Task before it starts.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `suite-search-server-scan` | builder | api, security, testing | `packages/api/app/Services/Search/`, `packages/api/app/Mcp/Tools/*SearchTool.php`, `packages/api/openapi/openapi.json`, `packages/apps/src/docs-core/src/use-docs-home-server-rows.ts` | `cd packages/api && php scripts/done-gate.php` and `pnpm test:apps-done-gate` |
| `suite-search-docs` | builder | workspace, api, testing | the engine from #3320, `packages/apps/src/lib/offline/docs/`, `packages/apps/src/docs-core/src/use-docs-home-rows.ts`, `packages/apps/src/docs-core/src/use-docs-home-server-rows.ts`, `packages/api/app/Services/Search/SearchIndexerService.php` | `pnpm test:apps-done-gate` and `cd packages/api && php scripts/done-gate.php` |
| `suite-search-sheets` | builder | workspace, testing | `packages/apps/src/lib/offline/drive/`, `packages/apps/src/sheets-core/src/`, `packages/apps/src/lib/files/file-home-kind.ts` | `pnpm test:apps-done-gate` |
| `suite-search-drive` | builder | workspace, testing | `packages/apps/src/lib/offline/drive/`, `packages/apps/src/drive-core/src/use-drive-shell.tsx`, `packages/apps/src/lib/api/wgw/drive-jmap-stars.ts` | `pnpm test:apps-done-gate` |
| `suite-search-notes` | builder | workspace, testing | `packages/apps/src/lib/offline/notes/`, `packages/apps/src/notes-core/src/notes-note-utils.ts` | `pnpm test:apps-done-gate` |
| `suite-search-tasks` | builder | workspace, testing | `packages/apps/src/lib/offline/tasks/`, `packages/apps/src/tasks-core/src/tasks-task-utils.ts` | `pnpm test:apps-done-gate` |
| `suite-search-server-no-text` | builder | api, security, testing | `packages/api/app/Services/Search/`, `packages/api/database/migrations/wgw/`, `packages/api/openapi/openapi.json`, `packages/apps/src/admin-core/src/admin-search-pane.tsx` | `cd packages/api && php scripts/done-gate.php` and `pnpm test:apps-done-gate` |
| `suite-search-office-text` | builder | workspace, testing | the search worker, `packages/apps/src/lib/offline/drive/` | `pnpm test:apps-done-gate` and `node tools/bundle-size-ratchet.mjs check` |
| `suite-search-verify` | verifier (read-only) | testing | all of the above | verifier report per `.agents/skills/developer/multitask-verifier.md` |

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- The chunks run in order, one app at a time; none runs in parallel with another. `suite-search-server-scan` lands before any app's text leaves the server.
- `suite-search-office-text` runs only if decision B picks B2 or B3.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.

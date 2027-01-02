# Engineering tasks — Docs page engine

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which chunk implements which technical piece.

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `engine-core` | builder | workspace, testing | `packages/apps/src/text-editor-core/src/text-editor-page-flow.ts`, `text-editor-page-measure.ts`, `text-editor-page-engine.ts`, `tools/perf/page-engine/` | `pnpm --dir packages/apps exec vitest run src/text-editor-core/src/text-editor-page-` and `DATA=1 node tools/perf/page-engine/compare.mjs` |
| `engine-render` | builder | workspace, apps-ui | `text-editor-page-engine-render.ts`, `text-editor.css` and `docs-workspace.css` (page ends), `docs-core/src/use-docs-page-count.ts`, `e2e/docs-page-engine.spec.ts` | `pnpm --dir packages/apps exec playwright test e2e/docs-page-engine.spec.ts` and `node tools/perf/page-engine/compare.mjs` |
| `engine-tables` | builder | workspace | `text-editor-page-engine-render.ts` (row margin, table padding), `text-editor-page-columns.ts`, `text-editor-page-rows.ts` | compare on the shapes document |
| `engine-print` | builder | workspace, testing | `text-editor-print.ts`, `text-editor-page-engine-render.ts` (`stripPageEngineDrawing`), `text-editor.css` (print) | `pnpm --dir packages/apps exec playwright test e2e/docs-print.spec.ts` |
| `engine-switch` | builder, Wouter reviews | workspace | `text-editor-pagination.ts`, `packages/apps/package.json`, `package.json`, `docker/install/Dockerfile`, `tools/perf/page-engine/reference/` | `pnpm run ci:local`, full e2e, compare, bench table |

All chunks land in one PR as small commits. `pnpm run ci:local` before every push; the PR body carries the bench table (open and typing p50/p95 at 1x/4x/6x, 100/500/1,000 pages, A4 and None) and the block-on-page diff.

## Notes

- Chunk `id` values match `plan.md` chunk IDs.
- On scope change: update #3308 first, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.

# Engineering tasks — Sheets

**Not** a copy of the GitHub issue `- [ ]` acceptance checklists. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

`sheets-core` below means `packages/apps/src/sheets-core/src/`.

## Chunks

| id | issue | owner / agent | skill | key paths | verify command |
|----|-------|---------------|-------|-----------|----------------|
| `chunk-a-collab-lift` | #2431 | builder | workspace | `packages/apps/src/lib/collab/`, `packages/apps/src/text-editor-core/docs-collab/` | `pnpm --dir packages/apps exec vitest run src/lib/collab src/text-editor-core/docs-collab` |
| `chunk-b-file-registry` | #2445 | builder | api | registry source at repo root, `packages/apps/src/lib/files/docs-collab-text-files.ts`, `packages/api/app/Services/Drive/CollabDocFormats.php`, `packages/api/app/Services/Collab/DocCollabDocumentService.php` | `composer --working-dir packages/api done-gate` |
| `chunk-c-ycsv-spec` | #2432 | builder | document | `docs/architecture/ycsv-spec.md`, `sheets-core/file/fixtures/` | `pnpm run check:agent-docs` |
| `chunk-d-file` | #2433 | builder | workspace | `sheets-core/file/` | `pnpm --dir packages/apps exec vitest run src/sheets-core/src/file` |
| `chunk-e-model` | #2434 | builder | workspace | `sheets-core/model/` | `pnpm --dir packages/apps exec vitest run src/sheets-core/src/model` |
| `chunk-f-formula` | #2435 | builder | workspace | `sheets-core/formula/` | `pnpm --dir packages/apps exec vitest run src/sheets-core/src/formula` |
| `chunk-g-engine` | #2436 | builder | workspace | `sheets-core/engine/`, `packages/apps/scripts/` (measure harness) | `pnpm --dir packages/apps run measure:sheets` |
| `chunk-h-collab-shape` | #2437 | builder | workspace | `sheets-core/collab/`, `packages/apps/e2e/sheets-collab.spec.ts` | `pnpm --dir packages/apps exec playwright test e2e/sheets-collab.spec.ts` |
| `chunk-i-grid-core` | #2438 | builder | apps-ui | `sheets-core/grid/` (window, focus, selection, editor, formula bar, tabs) | `pnpm --dir packages/apps exec playwright test e2e/sheets-a11y.spec.ts` |
| `chunk-j-grid-ops` | #2439 | builder | apps-ui | `sheets-core/grid/` (fill, clipboard, context menu), `packages/apps/e2e/sheets-grid-ops.spec.ts` | `pnpm --dir packages/apps exec playwright test e2e/sheets-grid-ops.spec.ts` |
| `chunk-k-grid-presence-a11y` | #2440 | builder | apps-ui | `sheets-core/grid/usePeers*`, `useAnnouncer*`, `useRemoteDigest*`; shared digest in `packages/apps/src/lib/` | `pnpm --dir packages/apps exec playwright test e2e/sheets-a11y.spec.ts` |
| `chunk-l-grid-touch` | #2441 | builder | apps-ui | `sheets-core/grid/useTouch*`, `packages/apps/e2e/sheets-touch.spec.ts` | `pnpm --dir packages/apps exec playwright test e2e/sheets-touch.spec.ts` |
| `chunk-n-import` | XLSX (exceljs) and ODS/Numbers (SheetJS CE) import in a worker, import report, Sheets home entry, spike 11 fixtures as tests | flagging mismatched cells in the grid; local-first import (`2388-import-queue`) |
| `chunk-o-export` | XLSX (exceljs, worker) and CSV export in the ⋮ menu, injection escaping, LibreOffice round-trip test | Drive download menu entries |
| `chunk-m-app-shell` | #2442 | builder | workspace | Sheets `*App` / `*Workspace`, Drive routing and "New → Sheet", `packages/apps/e2e/sheets-app.spec.ts` | `pnpm test:apps-done-gate` |
| `chunk-n-import` | #2443 | builder | workspace | `sheets-core/interop/import/`, import dialog wiring | `pnpm --dir packages/apps exec vitest run src/sheets-core/src/interop` |
| `chunk-o-export` | #2444 | builder | workspace | `sheets-core/interop/export/`, download menus | `pnpm --dir packages/apps exec vitest run src/sheets-core/src/interop` |
| `chunk-v-verify` | — | verifier | testing | read-only | [multitask-verifier](../../skills/developer/multitask-verifier.md) report + [done-checklist](../../skills/developer/done-checklist.md) |

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- Waves: A + B + C → D + F → E → G + H → I → J + K + L → M; N + O run alongside the grid wave once D, E and F are on main.
- Chunks A and B agree on shape ids first: `markdown`, `text-fields`, `ycsv`.
- Chunks I, J, K and L all touch `sheets-core/grid/`: I lands first and fixes the hook seams; J, K and L each own their own hooks and do not edit another chunk's hook files.
- `chunk-l-grid-touch` builds variant B (decision 5): range handles, header-menu moves, fill via callout/menu; no hold-drag on headers in v1.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.

## Branch `claude/sheets-wiring-8ada21` (not merged)

What this branch builds early, per chunk; the chunk stays open for the rest (see [plan.md](./plan.md#built-ahead-of-the-waves-branch-claudesheets-wiring-8ada21-2026-11-29)).

| id | covered here | still open in the chunk |
|----|--------------|-------------------------|
| `chunk-a-collab-lift` | shape registry + gzip sidecar in `src/lib/collab`; engine asks the shape | moving the engine out of `text-editor-core`; text-fields and markdown as registered shapes |
| `chunk-b-file-registry` | 8 MiB / 8 MiB caps for `.ycsv` / `.csv`; `ycsv` room extension; BOM kept for spreadsheet paths; `CollabDocFormats` knows `.ycsv`/`.csv` (share rights, threads); `ycsv` on the client collab list; Drive opens `.ycsv`/`.csv` in Sheets; `.ycsv` served as `text/csv` | shared registry + drift check |
| `chunk-d-file` | quote-aware split, header detection, CSV dialect, plain-CSV mode | `sheets-core/file/` home, conformance corpus |
| `chunk-g-engine` | worker default, StrictMode-safe lifetime | `measure:sheets`, production-build numbers |
| `chunk-h-collab-shape` | `ycsv` shape registered, `SheetsCollabWorkspace` with presence and outside writes | `e2e/sheets-collab.spec.ts` |
| `chunk-m-app-shell` | `/sheets`, rail, PWA, Sheets home on the Docs home (`SHEETS_HOME_KIND`), create/open/rename, `.csv` → `.ycsv` question, Back to sheets home, Drive "New spreadsheet" and routing, app icons on files, Share | `e2e/sheets-app.spec.ts` |
| beyond the chunks | comments on cells (Docs threads + panel, cell anchor in the collab doc); offline (Drive's offline download, offline open/edit, background save as YCSV) | a chunk or issue for each, if Wouter keeps them |

Verify this branch: `pnpm --dir packages/apps exec vitest run --project unit --project jsdom src/lib/collab src/text-editor-core/docs-collab src/docs-core src/lib/files src/sheets-core`, `pnpm --dir packages/apps exec vitest run --project storybook src/sheets-core src/docs-core`, `pnpm --dir packages/apps run check:storybook-coverage`, `php artisan test --filter 'CollabDocumentEndpointsTest|FrontRoutingTest|SpaShell|PushScope'` in `packages/api`.


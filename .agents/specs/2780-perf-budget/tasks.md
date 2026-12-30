# Engineering tasks — Performance budget for the web apps

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)  
Baseline: [baseline.md](./baseline.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | issue | owner / agent | skill | key paths | verify command |
|----|-------|---------------|-------|-----------|----------------|
| `chunk-bundle` | #2781 | builder | testing | `tools/bundle-size-ratchet.mjs`, `tools/bundle-size-baseline.json`, `.github/workflows/ci.yml` (`build` job), `.github/CODEOWNERS` | `pnpm run build && pnpm run check:bundle-size && tools/node-test.sh tools/bundle-size-ratchet.test.mjs` |
| `chunk-harness` | #3276 | builder | testing | `tools/perf/seed.mjs`, `tools/perf/serve-gzip.mjs`, `tools/perf/lighthouse-run.mjs`, `tools/perf/ready-run.mjs`, `tools/perf/pages.mjs`, `tools/perf/run.sh` | `PERF_RUNS=3 PERF_PAGES=login,home pnpm run perf` |
| `chunk-lighthouse` | #3276 | builder | testing | `.github/workflows/perf-budget.yml`, `tools/perf/budget.mjs`, `tools/perf/budget-rules.mjs`, `tools/perf/lighthouse-baseline.json`, `tools/perf/ready-baseline.json` | `tools/node-test.sh tools/perf/budget-rules.test.mjs tools/perf/budget.test.mjs` + a `run-perf` run |
| `chunk-idle` | #2783 | builder | testing | `tools/perf/idle-trace.mjs`, `tools/perf/trace-summary.mjs`, `tools/perf/idle-ratchet.mjs`, `tools/perf/idle-baseline.json` | `tools/node-test.sh tools/perf/trace-summary.test.mjs tools/perf/idle-ratchet.test.mjs` + `workflow_dispatch` run |
| `chunk-gate` | #3276, #2783 | builder | testing | `tools/perf/*-baseline.json`, `.agents/POLICY.md` | `node tools/perf/budget.mjs check <nightly results> --gate && node tools/perf/idle-ratchet.mjs check` |

## Hot spots (each its own Task; re-measure with the harness, lower the baselines in the same PR once the ratchets exist)

| issue | hot spot | key paths |
|-------|----------|-----------|
| #2787 | Chat: one read-only editor per message | `packages/apps/src/chat-ui/src/chat-message.tsx` |
| #2788 | Entry chunk on every page | `packages/apps/src/main.tsx`, `packages/apps/vite.config.ts` |
| #2789 | Drive busy during the first offline sync (spinners, IndexedDB re-opens) | `packages/apps/src/drive-core/src/use-drive-offline-availability.ts`, `packages/apps/src/drive-core/src/drive-offline-pin-button.tsx` |
| #2791 | Calendar: Tailwind base per web component | `packages/apps/src/lib/calendar-elements/**` |
| #2792 | Calendar: Temporal and cached-row parsing | `packages/apps/src/lib/calendar-engine/`, `packages/apps/src/lib/offline/core/mirror-cache.ts` |
| #2793 | Text editor loaded on open in Sheets, Chat, meeting page | `packages/apps/src/sheets-core/src/comments/`, `packages/apps/src/chat-ui/` |
| #2784 | Layout shift on Contacts, meeting page, Home | `packages/apps/src/contacts-core/`, `packages/apps/src/wegotworkspace/src/dashboard/` |
| #2794 | Compression and caching in the shipped `.htaccess` | `apps/wegotworkspace/.htaccess`, `packages/api/app/Support/WebRootDeny.php` (its managed block is rewritten on upgrade) |

## Notes

- Chunk `id` values match `plan.md` chunk IDs and multitask handoff names.
- On scope change: update the **issue first**, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.
- The scratch scripts that produced [baseline.md](./baseline.md) are described there; `chunk-harness` turns them into `tools/perf/`.

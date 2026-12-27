# Engineering tasks — Tasks app speaks JMAP

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-task-wire-shape` | builder | api | `packages/api/app/Services/Tasks/JmapTaskMapper.php` (new), `packages/api/app/Services/Tasks/Conversion/*`, `packages/api/tests/Unit/Tasks/*` | `pnpm test:api-done-gate` |
| `chunk-b-tasklist-methods` | builder | api | `packages/api/app/Services/Jmap/Methods/TaskList*Method.php`, `TaskNotification*Method.php`, `TaskListRightsMapper.php`, `packages/api/app/Services/Jmap/Capabilities/TasksCapabilityProvider.php`, `JmapCapabilities.php`, `JmapMethodDispatcher.php`, `Push/Sources/TasksPushSource.php`, `packages/api/tests/Feature/Jmap/JmapTaskList*Test.php` | `pnpm test:api-done-gate` |
| `chunk-c-task-methods` | builder | api | `packages/api/app/Services/Jmap/Methods/Task*Method.php`, task state service + migration, `packages/api/tests/Feature/Jmap/JmapTask*Test.php` | `pnpm test:api-done-gate` |
| `chunk-d-apps-data-layer` | builder | workspace | `packages/apps/src/lib/jmap-client/tasks/*` (new), `packages/apps/src/lib/jmap-client/core/{JmapClient,types}.ts`, `packages/apps/src/lib/offline/tasks/*`, `packages/apps/src/lib/api/wgw/tasks.ts`, `packages/apps/src/tasks-core/src/*` (unchanged: the adapter keeps the app model) | `pnpm test:apps-done-gate` + tasks Playwright specs |
| `chunk-e-apps-consumers` | builder | workspace | `packages/apps/src/wegotworkspace/src/dashboard/*`, `packages/apps/src/calendar-core/src/use-calendar-task-due-overlay.ts`, `packages/apps/src/lib/app-picker-collections.ts`, `packages/apps/e2e/helpers/*` | `pnpm test:apps-done-gate` |
| `chunk-f-rest-gone` | builder | api | `packages/api/routes/api.php`, `packages/api/app/Http/Controllers/Api/V1/Tasks/*`, `packages/api/openapi/openapi.json`, `packages/api/tests/Feature/Tasks/*` | `pnpm test:api-done-gate` |
| `chunk-g-docs` | builder | document | `docs/architecture/{tasks,jmap-push,jscalendar-conformance}.md`, `packages/apps/docs/offline-platform.md`, `packages/api/docs/tasks/jmap-tasks-summary.md` | `pnpm run check:agent-docs` |
| `chunk-v-verify` | verifier | testing | read-only | `pnpm test:api-done-gate && pnpm test:apps-done-gate` |

## Notes

- Chunk `id` values match `plan.md` chunk IDs.
- A and B can run in parallel worktrees. C, D, E run in sequence. F and G run after E is on main.
- On scope change: update #3170 first, then re-sync spec/plan/tasks and the `Source:` body-hash.

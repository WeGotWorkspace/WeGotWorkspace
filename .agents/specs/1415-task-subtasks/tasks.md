# Engineering tasks — Subtasks in Tasks

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-api-related-to` | builder | api | `packages/api/app/Services/Tasks/Conversion/`, `packages/api/app/Http/Requests/Api/V1/Task*Request.php`, `packages/api/app/Mcp/Tools/TaskWriteTool.php`, `packages/api/openapi/openapi.json` | `cd packages/api && php artisan test --filter TaskRelatedTo` |
| `chunk-b-apps-subtasks` | builder | workspace | `packages/apps/src/lib/models/task-subtasks.ts`, `packages/apps/src/tasks-core/src/tasks-subtasks-section.tsx`, `tasks-detail-view.tsx`, `tasks-list-row.tsx`, `use-tasks-controller.tsx` | `pnpm --dir packages/apps exec vitest run src/lib/models/task-subtasks.test.ts src/tasks-core` |
| `chunk-c-e2e` | builder | testing | real app on own ports | screenshots |

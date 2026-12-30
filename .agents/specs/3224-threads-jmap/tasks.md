# Engineering tasks — Comments and threads over JMAP

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id               | owner / agent | skill     | key paths                                                                                                 | verify command                                                   |
| ---------------- | ------------- | --------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `chunk-a-server` | builder       | api       | `packages/api/app/Services/Threads/Jmap/`, `packages/api/app/Services/Jmap/Methods/ThreadEntry*`          | `vendor/bin/phpunit tests/Feature/Jmap/JmapThreadEntryTest.php`  |
| `chunk-b-web`    | builder       | workspace | `packages/apps/src/lib/api/wgw/threads.ts`, `packages/apps/src/docs-core/src/collab/docs-threads-live.ts` | `pnpm --dir packages/apps exec vitest run src/lib src/docs-core` |
| `chunk-c-tests`  | builder       | testing   | `packages/api/tests/Support/Threads/ThreadsJmapClient.php`, `packages/api/routes/api.php`                 | `composer --working-dir packages/api done-gate`                  |
| `chunk-d-e2e`    | builder       | testing   | `packages/apps/e2e/`, `tools/team-sim/`                                                                   | e2e typecheck                                                    |

## Notes

- Chunk `id` values match `plan.md`.

# Engineering tasks — Tags on tasks

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id                   | owner / agent | skill     | key paths                                                                                          | verify command                                                                   |
| -------------------- | ------------- | --------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `chunk-a-tag-writes` | builder       | workspace | `packages/apps/src/tasks-core/src/use-tasks-tags.tsx`, `tasks-detail-view.tsx`                     | `pnpm --dir packages/apps exec vitest run src/tasks-core`                        |
| `chunk-b-tag-view`   | builder       | workspace | `use-tasks-shell.tsx`, `tasks-route-search.ts`, `tasks-workspace.tsx`, `wegotworkspace-routes.tsx` | `pnpm --dir packages/apps exec vitest run src/tasks-core src/wegotworkspace`     |
| `chunk-c-tag-rename` | builder       | workspace | `packages/apps/src/tag/src/tag-rename-dialog.tsx`, `notes-rename-tag-dialog.tsx`                   | `pnpm --dir packages/apps exec vitest run src/tag src/notes-core src/tasks-core` |

## Notes

- Chunk `id` values match `plan.md`.
- On scope change: update #2935 first, then re-sync these files and the body-hash.

# Engineering tasks — Attach Drive files to a Meet chat message

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id                | owner / agent | skill                         | key paths                                                                                                                                                                     | verify command                                                                                      |
| ----------------- | ------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `api-chat-files`  | builder       | api, security                 | `packages/api/app/Services/Chat/`, `packages/api/app/Http/Controllers/Api/V1/Chat/`, `packages/api/openapi/openapi.json`, `packages/api/tests/Feature/Chat/ChatFilesTest.php` | `cd packages/api && composer test -- --filter 'Chat\|DriveShare'`                                   |
| `apps-chat-files` | builder       | apps-ui, workspace, storybook | `packages/apps/src/chat-ui/`, `packages/apps/src/meet-core/`, `packages/apps/src/drive-core/src/drive-image-picker-dialog.tsx`, `packages/apps/src/lib/api/wgw/meet-chat.ts`  | `pnpm --dir packages/apps exec vitest run src/chat-ui src/meet-core src/drive-core src/lib/api/wgw` |
| `e2e`             | parent        | testing                       | local stack                                                                                                                                                                   | manual browser run with screenshots                                                                 |

## Notes

- Chunk `id` values match `plan.md` chunk IDs.
- On scope change: update the **issue first**, then re-sync spec, plan and tasks and the `Source:` body-hash in spec.md.

# Engineering tasks — Rich previews for outside links in Meet chat

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which agent or chunk builds which technical piece, for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-link-preview-api` | builder | api, security | `packages/api/app/Support/Net/SsrfSafeHttpFetcher.php`, `packages/api/app/Services/LinkPreviews/`, `packages/api/openapi/openapi.json`, `packages/api/database/migrations/`, `packages/api/app/Http/RateLimiting/WgwApiRateLimiters.php` | `pnpm test:api-done-gate` |
| `chunk-b-message-previews` | builder | api | `packages/api/app/Services/Chat/ChatMessageRepository.php`, `packages/api/app/Services/Chat/Conversion/ChatMessageJournalConverter.php`, `packages/api/tests/Feature/Chat/` | `pnpm test:api-done-gate` |
| `chunk-c-composer-previews` | builder | apps-ui, storybook | `packages/apps/src/chat-ui/src/`, `packages/apps/src/lib/api/wgw/meet-chat.ts`, `packages/apps/src/lib/models/chat-types.ts`, `packages/apps/src/lib/offline/meet-chat/` | `pnpm test:apps-done-gate` |
| `chunk-v-verify` | verifier | testing | all of the above | the done-checklist plus a two-tab browser e2e |

## Notes

- Chunk `id` values match the chunk ids in `plan.md`.
- B and C start only after A is merged, because A owns the OpenAPI contract.
- C is visible UI, so it waits for Wouter's review before merge.
- On scope change: update #2492 first, then re-sync these files and the body-hash.

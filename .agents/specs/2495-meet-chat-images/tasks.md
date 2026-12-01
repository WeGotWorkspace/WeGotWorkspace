# Engineering tasks: Send images with a caption in Meet chat

Source spec: [spec.md](./spec.md)
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `api-chat-images` | builder | api, security | `packages/api/app/Services/Chat/`, `packages/api/app/Services/Drive/ChatAttachment*`, `packages/api/app/Services/Drive/DriveShareAuthorizer.php`, `packages/api/openapi/` | `cd packages/api && composer test -- --filter 'Chat\|DocAttachments\|DriveShare'` |
| `apps-chat-images` | builder | apps-ui, workspace | `packages/apps/src/chat-ui/`, `packages/apps/src/meet-core/`, `packages/apps/src/lib/models/chat-types.ts`, `packages/apps/src/lib/api/wgw/meet-chat.ts`, `packages/apps/src/lib/offline/meet-chat/` | `pnpm --dir packages/apps exec vitest run src/chat-ui src/meet-core src/lib/offline/meet-chat` |
| `e2e` | builder | testing | local stack | manual browser run + screenshots |

## Notes

- The OpenAPI contract is written first, before A and B start.
- On scope change: update #2495 first, then re-sync the files here and the body-hash.

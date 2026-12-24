# Send images with a caption in Meet chat

Derived from [spec.md](./spec.md).

## Goal

Meet chat messages carry uploaded images. The message text is their caption. Read access comes from the channel. See spec.md.

## Budget

Draws from the Meet chat budget (Goal WeGotWorkspace/Product#165). It displaces nothing. #1625 (Drive attachments) reuses the `attachments` field later.

## Non-goals

See spec.md. In short: no Drive picker, no non-image files, no guest images, no attachment edits.

## What exists

- Hidden `.attachments` tree, its browse/search/DAV guards, and a server store helper. `path: packages/api/app/Services/Drive/DocAttachmentsService.php:56`
- Attachment rights inherited from the Doc, the pattern for the new chat rule. `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:398`
- Channel access check. `path: packages/api/app/Services/Chat/ChatChannelRepository.php:342`
- VJOURNAL message mapping. `path: packages/api/app/Services/Chat/Conversion/ChatMessageJournalConverter.php:11`
- Authenticated image bytes by node id. `path: packages/apps/src/text-editor-core/src/text-editor-image-content.ts:6`
- Composer sends `{ body, mentions }`. `path: packages/apps/src/chat-ui/src/chat-composer.tsx:85`

## Considered

- **Uploader's own Drive, via the Docs client upload (`uploadHiddenAttachmentImage`):** rejected. DM peers and channel sharees have no read path there (product lead, 2026-11-30).
- **Client JMAP FileNode/set into the channel folder:** rejected. The uploader often lacks write rights on the owner prefix, and a server endpoint can sniff content.
- **A Markdown image (`drive:` link) in the body:** rejected.
  - The renderer would show it, but there would be no server-side check that the node belongs to the channel.
  - Notification snippets would leak the syntax.
  - #1625 needs a structured field anyway.
- **Caption per image:** rejected. The message text is the caption (product lead, 2026-11-30).
- **Guests see images:** rejected. Guests get a placeholder line (product lead, 2026-11-30).

## Affected packages

- packages/api
- packages/apps

## Dependencies

1. Contract (OpenAPI `ChatAttachment`, `ChatMessage.attachments`, `ChatMessageCreate.attachments`, upload path). This lands first in the branch.
2. Chunks A and B in parallel against that contract.
3. Chunk C: browser e2e against the local stack.

## Open decisions

None. Every choice is made.

## Invariants

- A chat image is readable only by channel readers. Proof: `path: packages/api/tests/Feature/Chat/ChatImagesTest.php` (outsider and removed-sharee cases).
- Messages without attachments are unchanged on the wire, apart from `attachments: []`. Proof: `cmd: cd packages/api && vendor/bin/phpunit tests/Feature/Chat`
- Doc attachment inheritance is unchanged. Proof: `path: packages/api/tests/Feature/Docs/DocAttachmentsTest.php`.

## Chunks

### Chunk A: api-chat-images

- **Skill:** api, security
- **Inputs:** spec.md §Storage, §Upload endpoint, §Message model, §Read access, §Cleanup, §Notifications
- **Done when:**
  - Upload endpoint, ATTACH round trip, access rule, cleanup and snippet are all built.
  - Feature tests cover every access case.
  - `composer test -- --filter Chat` is green.
- **Verify with:** `cd packages/api && composer test -- --filter 'Chat|DocAttachments|DriveShare'`
- **Parallel with:** B

### Chunk B: apps-chat-images

- **Skill:** apps-ui, workspace, storybook
- **Inputs:** spec.md §Client
- **Done when:**
  - Composer attach, paste and drop work.
  - The image grid and viewer render.
  - Wire mapping, outbox and guest echo carry attachments.
  - Mock operations and Storybook stories exist for uploading, sent and unavailable.
  - Vitest is green.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/chat-ui src/meet-core src/lib/offline/meet-chat src/lib/api/wgw`
- **Parallel with:** A

### Chunk C: e2e

- **Skill:** testing
- **Done when:** in a real browser on the local stack, these all work:
  - Owner sends 2 images with a caption.
  - DM peer sees them.
  - An outsider gets 404 on `/files/content`.
  - Deleting the message removes the files.
  - A guest sees "Photo".
- **Verify with:** manual browser run, with screenshots in the PR.

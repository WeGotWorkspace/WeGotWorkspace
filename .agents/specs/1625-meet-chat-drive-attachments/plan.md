# Attach Drive files to a Meet chat message

Derived from [spec.md](./spec.md).

## Goal

Meet chat messages can reference Drive files. Missing access is asked once, at send time: for the Team in Team channels, per person elsewhere. See spec.md.

## Budget

Draws from the Meet chat budget (Goal WeGotWorkspace/Product#98). It displaces nothing. It reuses the `files` shape that #2495 left room for in its non-goals.

## Non-goals

See spec.md. In short: no device uploads here, no records, no "Shared with me", no guests, no folders, no thumbnails.

## What exists

- A Docs or Sheets link names the file by its FileNode id, and `isFileNodeId` checks the id. `path: packages/apps/src/lib/files/docs-route-search.ts:1`
- Outside links already show an icon and a title inline, drawn by a ProseMirror plugin keyed on the link's URL. `path: packages/apps/src/chat-ui/src/chat-link-preview-inline.ts:1`
- Chat images are stored as `ATTACH;...:drive:{nodeId}` lines inside the channel's hidden folder, and only those are resolved on create. `path: packages/api/app/Services/Chat/ChatAttachmentFolders.php:86`
- The message read shape already has `attachments` and `previews`, and tombstones empty them. `path: packages/api/app/Services/Chat/Conversion/ChatMessageJournalConverter.php:164`
- The create request has `attachments[]` and no field for a Drive file reference. `path: packages/api/app/Http/Requests/Api/V1/ChatMessageCreateRequest.php:23`
- Channel roster with `visibleGrantsOnly`. `path: packages/api/app/Services/Chat/ChatChannelRepository.php:661`
- Drive grants are rows on a path-keyed share, written by `mergeShareWith`. The share notice is sent inside the create transaction. `path: packages/api/app/Services/Drive/DriveShareService.php:170`
- Only owners and Team members reach a path and can share it. Grant-only access has `mayShare=false`. `path: packages/api/app/Services/Drive/DriveShareOwnerReach.php:40`, `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:290`
- A user grant requires a shared Team. `path: packages/api/app/Services/Drive/DriveShareGrantWriter.php:102`
- Team drives are listed by `fetchDriveGroupRoots`. `path: packages/apps/src/drive-core/src/drive-group-roots.ts:118`
- The Drive picker is image-oriented, with `accept="image/*"` on its upload input. `path: packages/apps/src/drive-core/src/drive-image-picker-dialog.tsx:102`
- Today a Drive pick in chat is downloaded and re-uploaded into the channel folder. `path: packages/apps/src/meet-core/src/meet-chat-image-picker.tsx:62`
- Guests receive channel messages as plain text echo, and room guests cannot read images. `path: packages/apps/src/meet-core/src/meet-channel-chat-echo.ts:65`
- The source issue is the open Task #1625 under Goal Product#98. [WeGotWorkspace/WeGotWorkspace#1625](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/1625)

## Considered

- **Resolve a pasted file link on the server, like an outside link preview:** rejected. The server never fetches its own host (`LinkPreviewOwnHosts`), and the node id in the link already goes through the access check.
- **Read Drive path links as well:** deferred. A path has no stable file id without another lookup, and Drive links open folders. Version 1 reads id links only.
- **Copy the file into the channel folder (the #2495 approach for images):** rejected for Drive files. A copy bypasses the file's access rules and duplicates storage (product lead, 2026-12-01).
- **Only link, no access dialog:** rejected. Readers outside the file's access would see a dead card in most Team-to-personal cases.
- **Per-person grants in Team channels:** rejected on 2026-12-01 after review. One row per Team member does not scale and misses later members. Team channels grant to the Team; DMs and personal channels stay per person.
- **Scope the picker to the channel's own Team drive and drop the dialog:** considered and rejected the same day. People attach files from their personal Drive in Team channels, and the dialog covers that.
- **Grant through the Drive share dialog before sending (client-side, two requests):** rejected. A failed send would leave grants behind and the client would need rights logic that only the server has.
- **A new share row per send:** rejected. The sender's existing member share on the path is reused, so one file does not collect a share per message.
- **Add the references to `attachments`:** rejected. `attachments` entries must live inside the channel folder (`ChatAttachmentFolders::resolve`), and mixing kinds would loosen that check.
- **Show Drive images inline as references:** deferred. Version 1 shows a card; device uploads and paste keep the inline grid.

## Affected packages

- packages/api
- packages/apps

## Dependencies

1. Contract: OpenAPI `ChatFileRef`, `ChatMessage.files`, `ChatMessageCreate.files`, `POST /chat/channels/{channelId}/file-access`. Lands first in the branch.
2. Chunks A and B in parallel against that contract.
3. Chunk C: browser e2e on the local stack.

## Open decisions

- [ ] Records in chat (tasks, notes, contacts) need a Goal before any Epic or Task exists, so no chunk covers them yet. Chunk R, later: file the Goal, then spec it. Chunks A, B and C do not depend on it.

## Invariants

- An `unavailable` file ref carries no name, type or size, and looks the same for a deleted file and a reader without access. Proof: `path: packages/api/tests/Feature/Chat/ChatFilesTest.php` (both cases, assertion on the exact response keys).
- Grants and message are written together or not at all, and a failed message write sends no Drive share notice. Proof: `path: packages/api/tests/Feature/Chat/ChatFilesTest.php` (failing message write leaves no share row and no notice).
- Resending the same message ULID, also two racing sends, creates one message and no extra share row. Proof: `path: packages/api/tests/Feature/Chat/ChatFilesTest.php` (replay and race cases).
- Attaching the same file again reuses the sender's share, never lowers an active `edit` to `view` (a revoked `edit` does not come back), never reuses a share with an expiry or password, and notifies only new grantees. A Team grant from chat sends no Drive notice. Proof: `path: packages/api/tests/Feature/Chat/ChatFilesTest.php` (one share row after five sends, edit stays edit, expiring share not reused, notice recipients).
- A caller without share rights cannot grant, learns no names, and a hidden or missing node is in `notFound` with no name, looking like a missing one. Proof: `path: packages/api/tests/Feature/Chat/ChatFilesTest.php`.
- Messages without files are unchanged on the wire apart from `files: []`. Proof: `cmd: cd packages/api && vendor/bin/phpunit tests/Feature/Chat`
- Chat image upload, paste and the hidden-folder access rule are unchanged. Proof: `path: packages/api/tests/Feature/Chat/ChatImagesTest.php`.
- After chunk A, main still works without chunk B: the new field is optional on create and an empty array on read. Proof: `cmd: cd packages/api && vendor/bin/phpunit tests/Feature/Chat`

## Chunks

### Chunk A: api-chat-files

- **Skill:** api, security
- **Inputs:** spec.md §Message model, §Access check endpoint, §Grants on create, §Notifications
- **Done when:**
  - Team grants (`groupSlug`) and per-person grants both work, and the check answers `team` in Team channels.
  - The `X-WGW-KIND=ref` storage, the read-time `ChatFileRef` states, the access check endpoint, grants-on-create in one transaction, and the notification snippet are built.
  - Feature tests cover: all-open, missing access with grants, a Team grant, view and edit, caller without share rights (`everyoneCanOpen` true and false; owner plus grant-only sender in a DM gives true, no dialog, and create without grants stores the message; Team channel with `team.missing` true is refused, with it false the chip is added), hidden node in `notFound`, a Team-drive file the other member belongs to (no grant row needed), a hidden grant, a chat `view` that leaves an existing `full` or `comment` grant alone, revoked or expired or trashed or dormant Team grant, a grant on an ancestor folder, a roster member Drive would refuse (skipped), a JMAP `ChatMessage/get` read with per-reader `unavailable`, chat push after commit, deleted node, non-grantable person, tombstone, replay and race, share reuse (expiring share not reused, active `edit` kept, revoked `edit` not restored), notice after commit, no Drive notice for a Team grant, notices only to new grantees.
  - OpenAPI is updated and the contract tests pass.
- **Verify with:** `cd packages/api && composer test -- --filter 'Chat|DriveShare'`, then `php scripts/done-gate.php`
- **Parallel with:** B

### Chunk B: apps-chat-files

- **Skill:** apps-ui, workspace, storybook
- **Inputs:** spec.md §Client
- **Done when:**
  - The "Attach file" action opens the generalised picker on own and Team drives, starting in the right place.
  - The file chip joins the tray at once on pick or paste. The access dialog (one Team choice in Team channels, one combined people list elsewhere, for all files in the question) shows at Send only, after a fresh access check (in a Team channel it still opens when `team.missing` is true and `missing` is empty or absent; a refused or `notFound` chip refuses the whole Send and no dialog opens; a `notFound` chip is removed with the neutral message, a file refused at pick never joins the tray), with "Share and send" and a Cancel that keeps text and chips.
  - File tray chips, file cards and states render. Wire mapping and guest echo carry files.
  - The image button is device-only.
  - A pasted file link (`/docs?id=fn-…` or `/sheets?id=fn-…` on this instance) becomes a file chip through the access check, shows the file icon and name inline with an underline once sent, and falls back to plain link text when the reader has no access. Drive path links and links to other hosts stay plain.
  - The composer refuses Send when offline with chips and writes no outbox row. The guest echo leads with the file line, carries the count, and drops pasted file links from the caption (a message that is only a pasted Docs link shows the guest only "File"). A paste with several id links attaches them up to the cap of 10, and offline the pasted link stays plain text. Mock operations and one story per state (open, unavailable, composer tray, access dialog) exist.
  - Vitest is green.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/chat-ui src/meet-core src/drive-core src/lib/api/wgw`
- **Parallel with:** A

### Chunk C: e2e

- **Skill:** testing
- **Done when:** in a real browser on the local stack, with screenshots in the PR:
  - Team channel: attach a Team-drive file everyone can open, with no question.
  - Attach a personal file in a Team channel: the chip appears at once with no dialog. On Send the dialog shows one Team row, and a member who joins later can open it. In a DM the dialog lists the missing person, view and edit apply, the message sends, and readers open the file.
  - A reader without access sees a neutral card and no name. A file deleted afterwards shows unavailable.
  - A sender with grant-only access is refused for a file someone cannot open.
  - Pasting a Docs link to a file attaches it like a picked file, and the sent message shows the inline link and the card. A reader without access sees a plain link and a neutral card.
  - A guest in an ad hoc call sees only "File", also when the message body is a pasted Docs link. In-call member chat shows the same cards. A second account opens the card right after the dialog grants access. The attach action is disabled while offline.
- **Verify with:** manual browser run.

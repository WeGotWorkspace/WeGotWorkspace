Source: #2495 (body-hash: 2ef68516)
Goal: WeGotWorkspace/Product#165

# Send images with a caption in Meet chat

## Goal

A Meet chat message can carry up to ten images uploaded from the sender's device. The message body is the caption and may be empty when images are present. The server stores the images in a hidden folder owned by the channel and lets every reader of the channel read them. Nobody else can. Guests in an ad-hoc call see a text placeholder instead.

## Non-goals

- Attaching existing Drive files (#1625). The `attachments` field is shaped so #1625 can reuse it later.
- Non-image files, resizing, cropping, per-image captions.
- Images for room guests (no `wgw.auth` principal).
- Changing attachments on edit. Edits stay body-only.

## Affected packages

- packages/api: upload endpoint, VJOURNAL `ATTACH`, access rule, cleanup, notify snippet, OpenAPI.
- packages/apps: composer attach/paste/drop, message image grid and viewer, wire mapping, offline outbox, guest echo, Storybook.

## Technical constraints

### Storage

- Folder: `{prefix}/.attachments/{channelId}/{nodeId}.{ext}`.
  - `prefix` is the channel collection owner: `users/{owner}` for personal channels and DMs (the DM opener owns the collection), `groups/{slug}` for Team channels.
  - Channel ids already start with `chat-` or `dm-`, so they never clash with Doc folders (`fn-<32hex>`).
- New `ChatAttachmentPaths` parses `^(users|groups)/[^/]+/\.attachments/((?:chat|dm)-[A-Za-z0-9-]+)(?:/.*)?$`.
- Writes go through a server service (`ChatAttachmentsService`) because the uploader may not have Drive write access to the owner prefix (a DM peer, a channel sharee). It mirrors `DocAttachmentsService::storeImageForDoc`: write a temp key, index it, then rename to `{nodeId}.{ext}`.
- The hidden-tree rules for `.attachments` already apply: hidden from browse and search, and DAV writes are refused.
- Client writes into a `chat-`/`dm-` folder through FileNode/set are refused, so only the upload endpoint can add files there.

### Upload endpoint

- Two steps, reusing the existing upload path:
  1. The client uploads the bytes with the existing JMAP blob upload (`POST /jmap/upload/{accountId}`). That route already enforces `maxSizeUpload`, streams to storage and reports progress through XHR.
  2. The client calls `POST /chat/channels/{channelId}/images` with JSON `ChatImageCreate { blobId, name }`.
- The server copies the caller's own blob into the channel folder.
- Checks:
  - `requireChannel` plus `assertCollectionWritable`.
  - The blob belongs to the caller's JMAP account. An unknown or foreign blob is a 400.
  - Server-side content sniff (`finfo`) of the blob bytes must give one of `image/png`, `image/jpeg`, `image/gif`, `image/webp`. SVG is refused because it is script-capable.
- Response `201`, schema `ChatAttachment`: `{ nodeId, name, type, size }`.
  - `name` is the client file name with path separators and control characters stripped, capped at 255 bytes. The default is `image.{ext}`.
  - `type` is the sniffed media type.
- Rate limit: the existing chat route throttle.

### Message model

- `ChatMessageCreate.attachments?: [{ nodeId }]`, `maxItems: 10`. Duplicate ids collapse to one.
- `body` loses `minLength: 1`. The server requires a non-empty trimmed body or at least one attachment.
- Every `nodeId` must be a live, non-directory FileNode directly inside **this** channel's attachment folder. Otherwise the request fails with `400 invalidProperties ["attachments"]`.
- Stored per attachment as `ATTACH;FMTTYPE={type};X-WGW-FILENAME={name};X-WGW-SIZE={size}:drive:{nodeId}` (RFC 5545 URI value).
- `ChatMessage.attachments: ChatAttachment[]` is always present (`[]` when none) on REST list, create and JMAP `ChatMessage/get`.
- Tombstones return `attachments: []`.
- `ChatMessagePatch` ignores attachments; edits keep the stored `ATTACH` lines.

### Read access

- `DriveShareAuthorizer::resolvePathContext` gets a second inherit rule after `inheritAttachmentContext`.
- The rule applies when the path parses as a chat attachment path and the prefix equals the channel collection owner prefix.
- Rights are view-only (`DriveShareAccess::VIEW`, `mayShare=false`) when the caller passes `ChatChannelRepository::findAccessibleChannel(username, channelId)`. Otherwise it returns null and falls through to deny.
- Team members already have full path access to `groups/{slug}/…`. That is unchanged and accepted: they can read the Team channel anyway.

### Cleanup

- Message delete (tombstone): delete that message's attachment FileNodes, best effort, and log on failure.
- Channel delete: delete the channel folder, best effort.

### Notifications

- `ChatMessagePostedNotify` builds the snippet from the trimmed body.
- When that is empty and there are attachments, the snippet is "sent a photo" or "sent {n} photos".

### Client

- `ChatMessage.attachments` in `lib/models/chat-types.ts` (always an array).
- `MeetChatOperations.uploadImage(channelId, file, { signal, onProgress })` returns `ChatAttachment`.
- `sendMessage` gets an `attachments` option.
- Upload runs at pick time. Send carries node ids.
- Adding images reuses Docs: the image button and the `/` menu's Image item open the shared Drive image picker (`drive-core` `DriveImagePickerDialog`, the dialog Docs inserts images with). It uploads from the computer, or picks an image already in Drive; a Drive pick is read and uploaded into the channel folder like any other file, so the message never points at the original. Paste and drop still work. Without a Drive (mock tier), the button opens the computer's file chooser.
- The offline outbox payload gains `attachments?`. Upload needs the network, so the attach button is disabled offline.
- Rendering:
  - Authenticated fetch through the existing `fetchDocsImageContentByNodeId` gives a blob URL. Blob URLs are revoked on unmount.
  - Grid layout: 1 image full width (max height capped), 2–4 images in 2 columns, more than 4 shows 4 with a "+N" tile.
  - Hover shows a zoom cursor, a slight dim and a zoom badge. Click opens a full-screen lightbox: the picture alone over the backdrop (no frame, no filename), Close in the corner, "x of n" and prev/next for several images; Esc or a click beside the picture closes it.
- Guest echo: `meetRoomChatBody` appends a localized "Photo" / "{n} photos" line when attachments are present.

## Edge cases

- The upload succeeds but the message is never sent: the file stays orphaned in the channel folder. Accepted for v1 (it is only visible to channel readers). A GC sweep can be a later chore.
- A user removed from a channel loses image access at once (the check is live, not cached).
- A DM collection owner leaves the instance: the folder goes with the owner's principal, the same as the DM itself.
- Moving a Team channel between Teams is not supported today, so no relocate.
- The same `nodeId` cannot be attached in another channel (folder check).
- A body with only whitespace and no attachments gives a 400 (unchanged behavior).

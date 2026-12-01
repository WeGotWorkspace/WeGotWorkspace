Source: #1625 (body-hash: 619a9090)
Goal: WeGotWorkspace/Product#98

# Attach Drive files to a Meet chat message

## Goal

A Meet chat message can reference up to ten Drive files the sender may read. A reference points at the file's FileNode id and is never a copy. When some conversation members cannot open a file yet, the composer asks per person whether they get view or edit access, and the server applies those grants and posts the message in one request. Each reader sees the attachment as open, no access, or unavailable, computed live at read time.

## Non-goals

- Uploading from the device. #2495 already stores uploads in the channel's hidden folder. This spec does not change that path.
- Picking from "Shared with me". It is not in the file browser yet.
- Folders. The picker selects files only.
- Records (tasks, notes, contacts, events). They need their own Goal, see plan.md Open decisions.
- Granting access to people who join the channel later, and revoking access when a message is deleted. Both go through the Drive share dialog.
- Showing attachments to room guests.
- Thumbnails or inline previews of referenced files. Version 1 shows a file card.

## Affected packages

- packages/api: message model, access check endpoint, grant-on-create, read-time state, notification snippet, OpenAPI.
- packages/apps: attach action and picker scope, send-time access dialog, file cards, wire mapping, guest echo, Storybook.

## Technical constraints

### Decisions this spec encodes (product lead, 2026-12-01)

- A reference, never a copy. A copy would give the content to people the file's access rules exclude.
- The picker shows the caller's own Drive and the Team drives they belong to. It opens on the Team drive in a Team channel and on the personal Drive in a DM or personal channel.
- Missing access is asked at send time: view or edit per person, with a "same for everyone" option. Cancel sends nothing and changes nothing.
- A file the sender may not share cannot be attached when someone in the conversation could not open it.
- Everyone in a conversation is a colleague from a shared Team. The only outsiders are room guests.

### Message model

- `ChatMessageCreate.files?: [{ nodeId, grants?: [{ username, access }] }]`.
  - `access` is `view` or `edit`.
  - Items in `attachments` (images) plus `files` together are at most 10. Duplicate node ids collapse.
  - `body` may be empty when `attachments` or `files` is present.
- Storage: one `ATTACH;X-WGW-KIND=ref;FMTTYPE={type};X-WGW-FILENAME={name};X-WGW-SIZE={size}:drive:{nodeId}` line per reference. `type`, `name` and `size` are a snapshot used only for notification snippets and logs.
  - `ChatMessageJournalConverter` splits `ATTACH` lines by `X-WGW-KIND`. A line without the parameter is an uploaded image, as today. `ChatAttachmentFolders::resolve` only sees those.
- Read: `ChatMessage.files: ChatFileRef[]`, always present, `[]` on tombstones.
  - `ChatFileRef` is `{ nodeId, state: "open" | "noAccess" | "unavailable", name?, type?, size? }`.
  - `name`, `type` and `size` are present only when `state` is `open` and are read live from the node, so a rename shows up.
  - `noAccess` carries no name, type or size.
  - `unavailable` means the node is gone or in the trash.
  - State is computed per reader on every read. Nodes are resolved in one batch per page and cached per request.
- `ChatMessagePatch` ignores files. Edits keep the stored lines.

### Access check endpoint

- `POST /chat/channels/{channelId}/file-access` with `{ nodeIds: [] }`, at most 10.
- Requires a writable channel (`requireChannel`, `assertCollectionWritable`).
- Per node the caller must have `mayView`. A node the caller cannot see is reported with a 404-equivalent error indistinguishable from a missing one.
- Response per node: `{ nodeId, name, type, size, canGrant, missing: [{ username, displayName, grantable }] }`.
  - `missing` lists roster members (without the caller) who cannot read the node. The roster is `ChatChannelRepository::rosterUsernames` with `visibleGrantsOnly`.
  - `canGrant` is true when the caller reaches the path as owner or Team member (`DriveShareOwnerReach::principalReachesPath`). A caller whose access comes from a grant has `mayShare=false` and cannot grant.
  - `grantable` is false when Drive would refuse the grant, for example no shared Team. A non-grantable person never blocks sending. They see the neutral state.
- No writes.

### Grants on create

- `POST /chat/channels/{channelId}/messages` with `files[].grants` runs in one transaction, in this order:
  1. Validate every node: caller `mayView`, live, not a directory. Otherwise `400 invalidProperties ["files"]`.
  2. Validate every grant: the person is on the roster, the caller reaches the path, `access` is `view` or `edit`. A violation is `403 cannot_share` and nothing is written.
  3. Apply the grants through the existing share writer, as a `member` share owned by the caller (`DriveShareService::create` with `shareWith`, `DriveShareGrantWriter::mergeShareWith`). Drive's own rules still apply, including the Team-sharing requirement for user grants.
  4. Write the message.
- If any step fails, no grant and no message are stored.
- Drive's share notifier (`DriveShareNotifier::notifySharees`) runs as for any share. The grantee gets the normal Drive notice besides the chat message. This is accepted for version 1.
- Without grants in the request, the server still checks that the caller may view each node. It never reads roster access on create. A file attached with missing access and no grants is allowed. It shows `noAccess` to those readers. The composer prevents that case, but the API stays lenient.

### Notifications

- `ChatMessagePostedNotify` builds the snippet from the body. When the body is empty and there are only files, the snippet is "shared a file" or "shared {n} files". With images and files it uses the existing photo wording plus the file count.

### Client

- Composer: a new "Attach file" action opens the shared Drive file picker, scoped to own and Team drives. `DriveImagePickerDialog` wraps `DriveMoveToDialog` in file-select mode and loads Team drives itself. It is image-oriented in labels and in its upload input (`accept="image/*"`). It is generalised, or a thin file variant is added, so it lists every file type and drops the upload button.
- The existing image button becomes device-only (file chooser, paste, drop). The Drive tab is removed from it. Drive picking goes through "Attach file".
- Start folder: `groups/{slug}` for a Team channel (the channel's `groupSlug`), the personal Drive otherwise (`fetchDriveGroupRoots` lists Team roots).
- After the picker, the client calls the access check. If every node has an empty `missing` list, the file chip joins the composer tray. Otherwise a dialog lists the people per file with a view/edit select and a "same for everyone" control. A node with `canGrant=false` and a non-empty `missing` is refused with a message, and the chip is not added.
- The chosen grants are held in composer state. Send posts them in `files[].grants`.
- The offline outbox does not carry files. The attach action is disabled offline with an explanation, like images.
- Rendering: `chat-message-files.tsx` shows a file card per `ChatFileRef` (type icon, name, size). Click opens the file through the Drive route resolved by node id (`GET files/node`, and `/docs?id=` for Docs formats). `noAccess` and `unavailable` render a neutral "Not available" card with no name.
- Guest echo: `meet-channel-chat-echo.ts` appends a localized "File" / "{n} files" line when files are present. No name, no link.

## Edge cases

- Access changes later: removing someone from a Team makes their card `noAccess` at once, because the state is computed on read.
- A person joins the channel later: they see `noAccess` until someone shares the file again.
- Another user already shared the same file: the sender's new share is a separate row. Several shares per path already exist in Drive (`DriveShareService::create` always inserts a row).
- The file moves or is renamed: the reference uses the node id and keeps working.
- The file moves to a place the readers cannot reach: it shows `noAccess` for them.
- Many files in one message: the access check and the dialog handle up to 10 in one round trip.
- Deleting a message does not revoke the grants. The Drive share dialog does.
- A sender with edit rights only through a grant cannot attach a file that someone in the channel cannot open. A file everyone can already open still attaches.

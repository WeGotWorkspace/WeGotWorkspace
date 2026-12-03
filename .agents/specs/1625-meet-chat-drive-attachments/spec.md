Source: #1625 (body-hash: 9b828003)
Goal: WeGotWorkspace/Product#98

# Attach Drive files to a Meet chat message

## Goal

A Meet chat message can reference up to ten Drive files the sender may read. A reference points at the file's FileNode id and is never a copy. When some conversation members cannot open a file yet, the composer asks which access they get: view or edit for the whole Team in a Team channel, per person elsewhere, and the server applies those grants and posts the message in one request. Each reader sees the attachment as open or unavailable, computed live at read time.

## Non-goals

- Uploading from the device. #2495 already stores uploads in the channel's hidden folder. This spec does not change that path.
- Picking from "Shared with me". It is not in the file browser yet.
- Folders. The picker selects files only.
- Records (tasks, notes, contacts, events). They need their own Goal, see plan.md Open decisions.
- Granting access to people who join a DM or personal channel later, and revoking access when a message is deleted. Both go through the Drive share dialog. Team channels are covered by the Team grant.
- Showing attachments to room guests.
- Thumbnails or inline previews of referenced files. Version 1 shows a file card.

## Affected packages

- packages/api: message model, access check endpoint, grant-on-create, read-time state, notification snippet, OpenAPI.
- packages/apps: attach action and picker scope, send-time access dialog, file cards, wire mapping, guest echo, Storybook.

## Technical constraints

### Decisions this spec encodes (product lead, 2026-12-01)

- A reference, never a copy. A copy would give the content to people the file's access rules exclude.
- The picker shows the caller's own Drive and the Team drives they belong to. It opens on the Team drive in a Team channel and on the personal Drive in a DM or personal channel.
- Missing access is asked at send time. In a Team channel it is one choice for the Team (view or edit), which also covers people who join later. In a DM or personal channel it is per person (view or edit). Cancel sends nothing and changes nothing.
- A file the sender may not share cannot be sent when someone in the conversation could not open it. It is refused with a clear message when this is already known at pick time (it never joins the tray), and refused again at Send if the state changed since.
- Everyone in a conversation is a colleague from a shared Team. The only outsiders are room guests.

### Message model

- `ChatMessageCreate.files?: [{ nodeId, grants?: [{ username?, groupSlug?, access }] }]`. A grant names exactly one of `username` or `groupSlug`.
  - `access` is `view` or `edit`.
  - Items in `attachments` (images) plus `files` together are at most 10. Duplicate node ids collapse.
  - `body` may be empty when `attachments` or `files` is present.
- Storage: one `ATTACH;X-WGW-KIND=ref;FMTTYPE={type};X-WGW-FILENAME={name};X-WGW-SIZE={size}:drive:{nodeId}` line per reference. `type`, `name` and `size` are a snapshot kept for logs only. They are never used in notification snippets or in what readers see.
  - `ChatMessageJournalConverter` splits `ATTACH` lines by `X-WGW-KIND`. A line without the parameter is an uploaded image, as today. `ChatAttachmentFolders::resolve` only sees those.
- Read: `ChatMessage.files: ChatFileRef[]`, always present, `[]` on tombstones.
  - `ChatFileRef` is `{ nodeId, state: "open" | "unavailable", name?, type?, size? }`.
  - `name`, `type` and `size` are present only when `state` is `open` and are read live from the node, so a rename shows up.
  - `unavailable` carries no name, type or size. It covers a deleted or trashed node and a reader without access alike, so the API never tells a reader who lacks access whether the file still exists.
  - State is computed per reader on every read. Nodes are resolved in one batch per page and cached per request.
- `ChatMessagePatch` ignores files. Edits keep the stored lines.

### Access check endpoint

- `POST /chat/channels/{channelId}/file-access` with `{ nodeIds: [] }`, at most 10.
- Requires a writable channel (`requireChannel`, `assertCollectionWritable`).
- The response is `{ nodes: [...], notFound: [nodeId] }`. A node the caller cannot view, a deleted node and an unknown id all land in `notFound`, with no name and no way to tell them apart. One hidden id never fails the whole request, so a 404 here only means a missing channel.
- Per node in `nodes`: `{ nodeId, name, type, size, canGrant, everyoneCanOpen, team?, missing? }`.
  - `canGrant` is true when the caller reaches the path as owner or Team member (`DriveShareOwnerReach::principalReachesPath`). A caller whose access comes from a grant has `mayShare=false` and cannot grant.
  - `everyoneCanOpen` is always present, names nobody and is the same for every caller. It is true when every current roster member (without the caller) can open the node today, using the "can open" check below. It is computed per member, never from the cheap Team check. Chunk A resolves the members of all nodes in one batch, because this is the expensive part of the check in a large Team channel. It is the only thing about individual members that a sender who cannot grant learns.
  - `team` (Team-owned channels only): `{ groupSlug, name, missing }`. `missing` is false when the path lies under `groups/{slug}` of that Team, or when a Team grant for that slug passes the grant rules below. Otherwise it is true. It names nobody and is always present in a Team-owned channel, also when `canGrant` is false. It is a cheap path and grant check, not a check per member, so a few members with separate personal grants still count as missing. That is intended: the dialog offers the Team grant, which also covers people who join later.
  - `missing` (DMs and personal channels only): roster members (without the caller) who cannot open the node and whom Drive can grant (`grantable`), as `[{ username, displayName }]`. Members Drive would refuse (no shared Team) are left out. If every person who cannot open the node is left out, `missing` is empty, no dialog appears, and those people see `unavailable`.
  - The `missing` list is omitted when `canGrant` is false, so a sender who may not share the file does not learn who else lacks access. `team` stays, because it is one boolean that names nobody.
- Can open. One check serves `everyoneCanOpen` and `missing`. A roster member can open a node when Drive would give them `mayView` (`DriveShareAuthorizer::resolvePathContext`):
  - the path is their own drive (`users/{them}/…`), or a Team drive of a Team they belong to (`groups/{slug}/…`), with no grant row needed; or
  - a grant passes the grant rules below.
  - A file in the other person's own drive, or on a Team drive they belong to, therefore counts as openable without a grant. A direct message with the owner asks nothing.
- Grant rules (used by the can-open check and by `team.missing`). A grant counts only when `DriveShareGrantResolver::candidateFromGrant` would return it, which means all of this holds:
  - the grant is visible to that member (`DriveShareGrantVisibility::isVisible`);
  - the grant status is `active`, the share is not revoked or expired, and the file is not in the product trash (inert, `DriveSharePathScope::isInert`);
  - the share owner still reaches the path (otherwise the grant is dormant, `DriveShareGrantResolver::candidateFromGrant` returns null);
  - the file lies within the share path (a grant on an ancestor folder counts).
- The roster is `ChatChannelRepository::rosterUsernames` with `visibleGrantsOnly`. That filter can drop channel members who still read the message. Those people are never asked about, because Drive could not grant them access either. They see `unavailable`.
- No writes.

### Grants on create

- `POST /chat/channels/{channelId}/messages` with `files[].grants` does a replay check first, then runs the numbered steps.
- Replay check: if the message ULID already exists in the channel, return that message with `created: false` and write nothing. A resent request therefore never creates a share row or a notice.
- Steps:
  1. Validate every node: caller `mayView`, live, not a directory. Otherwise `400 invalidProperties ["files"]`.
  2. Validate every grant. A `username` grant names someone on the roster. A `groupSlug` grant names the channel's own Team and only that Team (Drive also requires the caller to belong to it, `DriveShareGrantWriter`). `access` is `view` or `edit`. In a Team-owned channel `username` grants are refused, because the Team grant covers everyone and per-person rows would bypass the dialog's rule. An invalid `access` value, a grantee who is not on the roster or a refused `username` grant in a Team channel is `400 invalidProperties ["files"]`. A roster member Drive would refuse (no shared Team, `TeamColleagues::sharesTeamIgnoringAdminRole`) is skipped, not an error: the message still sends and that person sees `unavailable`. A caller who may not share the path gets `403 forbidden` "Cannot share this path." (the code Drive already uses, so OpenAPI gains no new error code). Nothing is written.
  3. Open one transaction on the `wgw` connection (messages and shares use the same connection). Apply the grants through the share writer.
     - Reuse the caller's existing `member` share on that path only when it is active, has no expiry date and has no password. Otherwise create a new share (`DriveShareService::createShare`). Attaching the same file five times therefore leaves one share, and new grants never inherit an expiry.
     - Merging never lowers access. `mergeShareWith` overwrites `access` today (`DriveShareGrantWriter.php:121`), so the chat path keeps the higher of the old and new level for an existing grantee, compared with `DriveShareAccess::rank`: a chat `view` leaves an existing `comment`, `edit` or `full` grant in place, and a chat `edit` leaves `full` in place. `upsertGroupGrant` (`DriveShareGrantWriter.php:191`) overwrites access the same way, and a Team channel only writes that group grant, so the same rule applies there. The higher level is kept only when the existing grant is `active`. A grant with any other status (`revoked`, `pending`) takes the new level as is, because `mergeShareWith` sets the status back to `active` and a revoked `edit` must not come back.
  4. Write the message inside a nested transaction (a savepoint). If the insert loses a race on the unique `(calendarid, uid)` key, roll back to the savepoint, look up the winning message, abort the outer transaction so the grants are undone, and return the winner. The savepoint keeps the lookup valid on databases that abort the whole transaction after a failed insert (Postgres). MariaDB and SQLite do not need it.
  5. After commit only, send the Drive share notices. `DriveShareService::createShare` currently calls `DriveShareNotifier::notifySharees` inside its transaction, so the chat path calls `createShare` with a flag that skips its own notice, and chat sends the notices itself after the commit. The default for every other Drive share is unchanged. A failed message write sends no notice.
     - On a reused share, only people added by this request are notified (`notifySharees` with `$onlyUsernames`), not everyone already on the share.
     - A Team grant made from chat sends no Drive notice. `shareeUsernames` expands a Team grant to every member, so a notice would ping the whole Team on top of the chat message they already receive. A per-person grant keeps the normal Drive notice besides the chat message.
- If any step fails, no grant, no message and no notice are stored.
- Without grants in the request, the server still checks that the caller may view each node. It never reads roster access on create. A file attached with missing access and no grants is allowed and shows `unavailable` to those readers. The composer prevents that case, but the API stays lenient.

### Notifications

- `ChatMessageRepository::create` calls `notifyMessageCreate` (push and realtime) right after the insert. Inside the new outer transaction that would fire before the commit, so it moves behind the commit together with the Drive notices (step 5 above). A failed write sends neither.
- The snippet never contains a file name, type or size, because a recipient who cannot open the file would learn them from the notification.
- `ChatMessagePostedNotify` builds the snippet from the body. When the body is empty and there are only files, the snippet is "shared a file" or "shared {n} files". With images and files the snippet is "sent {i} photo(s) and {n} file(s)", for example "sent a photo and 2 files". The photo-only text stays "sent a photo" or "sent {n} photos".

### Client

- Composer: a new "Attach file" action opens the shared Drive file picker, scoped to own and Team drives. `DriveImagePickerDialog` wraps `DriveMoveToDialog` in file-select mode and loads Team drives itself. It is image-oriented in labels and in its upload input (`accept="image/*"`). It is generalised, or a thin file variant is added, so it lists every file type and drops the upload button.
- The existing image button becomes device-only (file chooser, paste, drop). The Drive tab is removed from it. Drive picking goes through "Attach file".
- Start folder: `groups/{slug}` for a Team channel (the channel's `groupSlug`), the personal Drive otherwise (`fetchDriveGroupRoots` lists Team roots).
- Picking or pasting a file adds its chip at once, with no dialog. The client calls the access check only to read the file's name, size and type, and to learn that the id is unknown or hidden. A node in `notFound` gets no chip, with a neutral message. The access question comes when the sender presses Send.
- On Send, the client runs the access check again for every chip, because access may have changed since the file was added. Per node it decides from `canGrant` and the access check:
  - `canGrant` true, in a Team channel: nothing to ask only when `team.missing` is false. An empty or absent `missing` list does not count as nothing missing there, because `team.missing` stays true while today's members can open the file only through personal grants, and the dialog then offers the Team grant for people who join later. `canGrant` true, in a DM or personal channel: nothing to ask when `missing` is empty.
  - `canGrant` true and the opposite (a Team channel with `team.missing` true, or a non-empty `missing` list elsewhere): the dialog asks. It lists every file that needs access in one dialog.
  - `canGrant` false and `everyoneCanOpen` false: the file is refused with a clear message at pick time when already known (no chip), and Send is refused again if this shows up at Send, with the chips staying so the sender can remove the file.
  - `canGrant` false, in a Team channel and `team.missing` true: refused the same way, because personal grants to today's members do not let later members open the file.
  - `canGrant` false, `everyoneCanOpen` true, and (not a Team channel or `team.missing` false): nothing to ask.
  - A chip whose node now comes back in `notFound` (deleted, or access lost since it was picked): Send is refused, that chip is removed with the neutral message, and the text and the other chips stay. Create step 1 would otherwise answer `400 invalidProperties ["files"]`.
  - Refusal wins over the question: if any chip is refused, the whole Send is refused and no dialog opens. Confirming the dialog would otherwise send the refused file without grants, which create allows.
  - If nothing needs asking for any chip, the message is sent without a dialog.
  - The dialog: in a Team channel it shows one "Team X" choice with a view/edit select, for all files in the question. In a DM or personal channel it lists the people once, combined across all files, each with a view/edit select. The confirm button is "Share and send": it sends the message with the chosen grants. Cancel returns to the composer with the text and the chips untouched and sends nothing.
  - The rule that a file the sender may not share cannot be sent when someone cannot open it is enforced in the composer only. Nothing leaks if the API is called directly, because the grant step refuses a caller who may not share (`403 forbidden`) and a file without grants is merely `unavailable` to those readers.
- The chosen grants are held only until the message is sent. Send posts them in `files[].grants`.
- The offline outbox does not carry files. The attach action is disabled offline with an explanation, like images. If the client goes offline after the chips are added, Send is refused with the same explanation, the chips stay in the composer, and no outbox row is written, so a queued message never drops its files.
- Pasted file links: a link to a file on this instance is another way to attach it.
  - Which links: the link's origin is this instance, and the path is `/docs` or `/sheets` with an `?id=` that `isFileNodeId` accepts (`docs-route-search.ts`). Version 1 reads only these id links. A Drive path link (`/drive?path=`), the older `?file=` form and links to other hosts stay plain links, and outside links keep going through the link-preview flow. No server fetch happens: the node id goes through the same access check as a picked file.
  - Composer: pasting such a link calls the access check with that node id. A node in `nodes` joins the tray as a file chip at once, and the access question comes at Send like for a picked file. A node in `notFound` leaves the link as plain text with no card. If the sender cancels the dialog at Send, nothing is sent, and the link and the chip stay in the composer as they were.
  - Several links: one paste can hold several id links. The composer collects every matching id link in the paste, up to the free slots under the cap of 10 files. Links past the cap stay plain text. (`firstPastedOutsideUrl` in `use-chat-composer-link-previews.ts` keeps only the first outside URL today, so file links need their own collection step.)
  - Offline: the access check cannot run, so a pasted file link stays plain text and adds no chip. Chips already in the tray still refuse Send, with no outbox row.
  - Message: the link stays in the body. The sent message carries the file in `files`, the same reference as a picked file, never a second kind. The inline link shows the file icon and the file name, underlined like an outside link (`chat-link-preview-inline.ts` draws the icon and title for outside previews). The card sits under the text.
  - Reader without access, or a file that is gone: the card is the neutral `unavailable` one, and the inline link is plain link text with no name or icon, so the name does not leak through the link.
  - A link whose id does not match any `files` entry of the message is a plain link. The client never trusts a link to show a name.
  - Only a bare URL is safe from leaks through the link. If a pasted link carries its own anchor text (a rich paste with the title), the sender typed or pasted that text, and a reader without access sees it. The system adds no name of its own.
  - The name on the inline link is drawn at render time from `ChatFileRef.name` when `state` is `open`. It is never stored in the body. An `unavailable` ref draws nothing, so the reader sees the raw URL.
- Rendering: `chat-message-files.tsx` shows a file card per `ChatFileRef` (type icon, name, size). Click opens the file through the Drive route resolved by node id (`GET files/node`, and `/docs?id=` for Docs formats). `unavailable` renders a neutral "Not available" card with no name.
- Guest echo: `meetRoomChatBody` in `meet-channel-chat-echo.ts` leads with a localized "File" / "{n} files" line, placed first the way it leads with "Photo", so a file-only message has a non-empty echo body (`parseMeetChannelChatEcho` rejects an empty one). When a message has both, both lines show. No name, no node id, no link. `use-meet-chat-column-props.ts` passes the file count next to `payload.attachments`.
  - The echo also carries the caption, so a pasted file link would reach the guest with its node id. The echo therefore drops links to this instance's `/docs` and `/sheets` whose `id` passes `isFileNodeId`, including a markdown link whose target is one of those URLs, and then appends whatever caption remains. A message whose body is only such links shows the guest only the "File" line. Other caption text stays. A picked file with an empty body is unchanged.

## Edge cases

- Access changes later: removing someone from a Team makes their card `unavailable` at once, because the state is computed on read.
- Two simultaneous sends of different messages with the same file, when no share exists yet, can each create a share. This is accepted: the second send finds the first share on the next attach, and the extra row is harmless.
- A person joins a Team channel later: they get access through the Team grant. A person joins a DM or personal channel later: they see `unavailable` until someone shares the file again.
- A member leaves the Team: they lose the file through the Team grant, as with any Team share.
- A Team grant reaches every Team member, also those who never read the channel. This is accepted: the sender chose to share with the Team.
- A personal channel shared with a Team lists the expanded people in the per-person dialog. A very large list there is accepted in version 1.
- Another user already shared the same file: that share belongs to them. The sender reuses or creates their own member share on the path, and several shares per path already exist in Drive (`DriveShareService::createShare` inserts a row per call).
- The file moves or is renamed: the reference uses the node id and keeps working.
- The file moves to a place the readers cannot reach: it shows `unavailable` for them.
- Many files in one message: the access check and the dialog handle up to 10 in one round trip.
- Deleting a message does not revoke the grants. The Drive share dialog does.
- The sender leaves the Team or loses the path: a share stops working when its owner can no longer reach the path (`DriveShareOwnerReach`), so everyone who got access through the chat loses it and sees `unavailable`. This is accepted and matches every Drive share.
- A sender with edit rights only through a grant cannot attach a file that someone in the channel cannot open. A file everyone can already open still attaches.

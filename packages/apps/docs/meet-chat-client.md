# Meet chat live client (chunk E)

Client-side wiring for persistent Meet chat: the JMAP chat API, Dexie hybrid
`MeetChatOperations`, JMAP inbound, and the mock-vs-live api source + hook.
Mirrors the Notes/Tasks hybrid pattern (`notes-api-source.ts` / `use-notes-api.ts`
/ `notes-hybrid-operations.ts`).

Spec: `.agents/specs/701-meet-chat-backend/spec.md` (Epic #701, Task #704).

## Module map

| Module                                                               | Role                                                                                            |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/lib/api/wgw/meet-chat.ts`                                       | Chat API (JMAP reads and writes; REST only for `dm-people` and `file-access`), wire→app mapping |
| `src/lib/api/wgw/meet-chat-jmap.ts`                                  | Shared JMAP client (`POST /jmap` through `wgwFetch`), `/get` and `/set` helpers                 |
| `src/lib/jmap-client/chat/` + `adapter/JmapChatAdapter.ts`           | Push gating and the fallback poll; in pull mode the round itself is `meet-chat-jmap-pull.ts`    |
| `src/lib/offline/meet-chat/meet-chat-schema.ts`                      | Dexie tables (domain `meet-chat`, version block 60–69)                                          |
| `src/lib/offline/meet-chat/chat-ulid.ts`                             | Client-side ULID generator for message ids                                                      |
| `src/lib/offline/meet-chat/meet-chat-offline-store.ts`               | Dexie cache, sync tokens, backfill markers, outbox enqueue/coalescing                           |
| `src/lib/offline/meet-chat/meet-chat-outbox-flush.ts`                | Outbox replay on reconnect                                                                      |
| `src/lib/offline/meet-chat/meet-chat-jmap-pull.ts`                   | One account cursor; changes round and batched history reads (#3218)                             |
| `src/lib/offline/meet-chat/meet-chat-inbound-sync.ts`                | Open, wake and catch-up entry points (lock, sync gate, opened channel first)                    |
| `src/lib/offline/meet-chat/meet-chat-jmap-inbound.ts`                | Dexie ingest for remote objects (pending-write protection)                                      |
| `src/lib/offline/meet-chat/meet-chat-hybrid-operations.ts`           | `MeetChatOperations` implementation + hybrid bootstrap                                          |
| `src/meet-core/src/meet-chat-api-source.ts` / `use-meet-chat-api.ts` | Mock vs live source (`wgwLiveApiEnabled()`) + workspace hook                                    |

## Dexie schema

Domain `meet-chat`, Dexie version **60** (allocated block 60–69 in
`offline-version-allocation.ts`), on top of the core `{ meta, outbox }` baseline:

- `meet_chat_channels`: `"id"` — rows `{ id, data }`; `data` is the **wire**
  `ChatChannel` JSON (so `dm` collections survive round-trips for chunk G even
  though the `MeetChannel` UI type only models `channel|meeting`).
- `meet_chat_messages`: `"id, channelId, pendingSync, createdAt"` — rows
  `{ id, channelId, data, pendingSync, createdAt }`; `data` is the app
  `ChatMessage` JSON, `createdAt` epoch ms.

Meta keys: `meet-chat:session`, `meet-chat:rtc`,
`meet-chat:state:__jmap_ChatChannel__` and `meet-chat:state:__jmap_ChatMessage__`
(the account cursor: one JMAP state per type for all channels, #3218),
`meet-chat:backfill:{channelId}` (history read done marker),
`meet-chat:history-capped:{channelId}` (lean: only the recent window is cached).
A device with the old per-channel tokens has no account cursor, so its first
open takes a snapshot and reads every channel's history again.

## Outbox replay design

Ops (domain `meet-chat`), replayed oldest-first by `flushMeetChatOutbox`:

- **send** `{ messageId, channelId, body, parentId }` — the client-generated
  ULID is the idempotency key; retries return the existing message. A queued
  edit for the same ULID merges into the queued send (edit-before-create would
  404); a queued delete for a never-synced ULID cancels the send entirely.
- **edit** `{ messageId, body }` — later queued edits replace earlier ones
  (LWW, matching the server SEQUENCE rule).
- **delete** `{ messageId }` — tombstone; 404 on replay counts as success.
- **react** `{ messageId, emoji }` — a queued toggle for the same
  `(messageId, emoji)` cancels out at enqueue time (toggle twice = net zero
  under the server's `(emoji, author)` OR-set semantics), so replay never
  double-toggles.
- **readMarker** `{ channelId, lastReadTs, lastReadUid }` — latest per channel
  wins at enqueue; PUT is naturally LWW.

Channel create/patch/shareWith are **pass-through** (online-only, cache updated
from the response) — matching the spec's Notes-style handling of collection
metadata. Failed rows stay queued with `retries`/`lastError`
(`markOutboxError`); auth errors (401/403) and semantic 4xx throw to the caller
instead of queueing; network errors and 5xx queue.

Inbound never clobbers local writes: rows with `pendingSync` **or** any id
referenced by a queued outbox row are skipped by the ingest functions until the
flush lands.

## Inbound sync

Every read is JMAP (#3218). Opening Meet and a push wake each send **one**
request, whatever the number of channels.

| Action                     | Before (REST, 8 Team channels + default + DM)                                                                                     | Now (JMAP)                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| First visit                | 44 chat reads: `channels/changes`, `GET /chat/channels/{id}` per channel, two `messages/changes` and one history list per channel | 2: a snapshot, then every channel's history window in one request         |
| Open Meet again (reload)   | 24 chat reads: `channels/changes`, then `messages/changes` per channel                                                            | 1: `ChatChannel/changes` + `ChatMessage/changes` + gets by back-reference |
| Receive one message (push) | 1 JMAP round                                                                                                                      | 1 (the same round, now also the one the open uses)                        |

Measured by `e2e/meet-chat-read-requests.spec.ts`; `GET /chat/dm-people` is
counted apart (see below). The first-visit 2 holds up to 100 channels: above
that the snapshot takes one request per page of 100 channels, and the history
windows one request per `maxCallsInRequest / 2` channels. Open and receive stay
1 whatever the number of channels.

- **Account cursor:** `pullMeetChatChanges` resumes from the stored
  `ChatChannel` and `ChatMessage` states: changes for both types plus `/get`
  by back-reference, following `hasMoreChanges` in one request where it can.
  The same request looks up the ids of unconfirmed mesh previews, so a preview
  is confirmed or dropped without a request of its own. A queued local write
  the round had to skip holds the cursor, so the change comes again.
- **Snapshot:** no cursor (first visit, a device from before #3218) or
  `cannotCalculateChanges` → the channel list one page at a time (paging rule
  #3134): `ChatChannel/query { position, limit: 100 }` + `ChatChannel/get` by
  back-reference per request, the first request also carrying
  `ChatMessage/get []` (the state). Each page is stored as it arrives, and
  `onChannels` runs after every page that more pages follow, so the sidebar
  fills from the first page; up to 100 channels it is one request, as before.
  A `queryState` that moves between pages (a channel added, removed or
  renamed) lists again from the first page. A cached channel no page listed is
  gone. The cursor is the first page's state, stored **before** any history is
  read, so a message posted during the history read comes with the next round.
  Every channel's backfill mark is cleared, so its history is read again.
- **History:** `pullChatHistories` reads the channels without a backfill mark
  in batches of `maxCallsInRequest / 2` channels per request: per channel
  `ChatMessage/query { inChannel, position: -window, limit }` (newest first,
  RFC 8620 negative position) and `ChatMessage/get` by back-reference. Lean
  mode keeps the recent window (`recentCount`) for channels nobody opened;
  open channels page their whole history by `maxObjectsInGet`. The channel on
  screen goes first, read again before each batch. Cached ids of a channel
  that the listed window should contain but does not are removed.
- **Live:** `JmapChatAdapter` in pull mode starts from the stored cursor (no
  request of its own) and runs the same `syncMeetChatLiveRound` for a push or
  the fallback poll (every 4 s while push is down).
- **Missing history is retried:** a channel whose history read failed (a 503, a
  dropped connection) has no `meet-chat:backfill:{channelId}` marker, and
  `useMeetChatHistoryCatchUp` pulls it again with a backoff (2 s doubling to
  60 s), at once when a chat push rings and when the person opens a channel.
  It stops once every cached channel has its marker; there is no timed poll.
- **External accounts** (no device database) read the first channel page with
  `ChatMessage/query` + `ChatMessage/get` by reference in one request, further
  channel pages one request each.
- **Pickers:** the event-form channel picker asks `ChatChannel/query
{ filter: { kind: "channel" } }` for one page and the total, and the next page
  from a "More channels" item. The invite link resolves `?room=` with
  `ChatChannel/query { filter: { room }, limit: 1 }`, not the channel list.

What stays REST, on purpose:

- `GET /chat/dm-people` — who the caller may message through a Project: a
  directory read next to scheduling invitees and settings, not synced objects
  with a state.
- `POST /chat/channels/{id}/file-access` — a check before a send (who of the
  channel can open the attached files), an RPC with no object to get or set.

## JMAP contract assumptions (verified against chunk D)

The server-side `urn:wgw:jmap:chat` methods (chunk D, `JmapChatMethodsTest`)
were built against this section; every assumption below holds, with two
server-side clarifications marked **[chunk D]** inline:

1. **Capability + session:** the JMAP session lists `urn:wgw:jmap:chat` in
   `capabilities` and provides a `primaryAccounts["urn:wgw:jmap:chat"]` account
   id (mirrors `NOTES_CAPABILITY`). A session without the capability makes
   `meetChatJmap()` throw; the live hook then does not subscribe.
2. **Method names:** `ChatChannel/get`, `ChatChannel/changes`, `ChatMessage/get`,
   `ChatMessage/changes` — RFC 8620 standard `/get` (`ids: null` = all,
   `ids: []` = state-only envelope) and `/changes` (`sinceState`,
   `created/updated/destroyed`, `newState`, `hasMoreChanges`) argument/response
   shapes. Writes are `ChatChannel/set` and `ChatMessage/set` (see
   [Writes over JMAP](#writes-over-jmap)); chunk D shipped without them and the
   REST writes were used until 2026-12-28.
   `ChatMessage/query` (filter `inChannel`, `position`/`limit`, a negative
   `position` counting from the end) lists message ids without bodies; history
   reads page it with `/get` by back-reference in windows of at most
   `maxObjectsInGet` (#1792), because a get-all above that cap is
   `requestTooLarge`.
3. **Object shapes:** JMAP `ChatChannel` and `ChatMessage` objects use the
   **same field names and value encodings as the REST OpenAPI schemas**
   (`openapi/schemas/chat/` → `ChatChannel`, `ChatMessage`): notably `id`
   (channel uri / message ULID), `channelId`, `authorId`, `authorName`, `body`,
   `createdAt`/`editedAt`/`deletedAt` as UTCDate strings, `parentId`,
   `replyCount`, `reactions[{emoji, authors}]`, `mentions[{id, displayName}]`,
   and channel `kind`/`scope`/`groupSlug`/`shareWith`/`isSharee`/`myRights`/
   `topic`/`guestRoomCode`/`memberCount`/`unreadCount`. The client casts JMAP
   objects to the generated REST types (`use-meet-chat-api.ts`).
4. **Account-wide message state:** `ChatMessage/changes` covers **all channels
   the account can read** (the `JmapAccountStateCodec` fan-out over channel
   collections, exactly like `Note/changes` over notebooks). Consequently:
   - a reaction/edit/tombstone anywhere surfaces as an `updated` message id;
   - a message delete is a **tombstone** (`STATUS:CANCELLED` → `deletedAt`
     set, body empty) and arrives as `updated`, _not_ `destroyed`; `destroyed`
     is reserved for hard removals. **[chunk D]** In practice message-level
     `destroyed` stays empty: a channel purge/unshare is signaled **only** via
     `ChatChannel/changes.destroyed` (the server keeps no per-message
     bookkeeping table) — clients MUST prune that channel's cached messages on
     channel destroy, which this client does
     (`ingestRemoteChatChannelDestroyed`);
   - when a channel is newly shared to the account, its channel id appears in
     `ChatChannel/changes.created` — the client then reads that channel's
     history once for that channel (it does **not** assume the messages
     replay through `ChatMessage/changes.created`). **[chunk D]** The server
     relies on this: a newly visible channel is primed at its current token
     and its pre-share history is deliberately **never** replayed as `created`
     ids, so the history read is mandatory, not defensive.
5. **`hasMoreChanges` is real** (never hardcoded false, unlike Notes): the
   changes round follows it, in the same request where back-references allow.
6. **`cannotCalculateChanges`:** returned as a standard JMAP method-level error
   with `type: "cannotCalculateChanges"` when the change log was pruned → the
   client takes a snapshot and reads every channel's history again.
7. **State tokens are opaque strings**; the client stores one per type for
   the whole account and never inspects them.

## Writes over JMAP

Every chat write the app sends is one JMAP request (`lib/api/wgw/meet-chat-jmap.ts`,
called from the unchanged functions in `meet-chat.ts`). The server runs the REST
FormRequest rules and the same repository calls, so membership, read-only channels,
guests, Project collaborators and Team default channels answer as before.

| Action               | Before (REST)                                                  | Now (JMAP, `POST /jmap`)                                                             |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Send                 | `POST /chat/channels/{id}/messages`                            | `ChatMessage/set` create `{channelId, id, body, …}`                                  |
| Image                | `POST /jmap/upload` + `POST /chat/channels/{id}/images` + send | `POST /jmap/upload` + send with `attachments: [{blobId, name}]`                      |
| Edit                 | `PATCH /chat/messages/{id}`                                    | `ChatMessage/set` update `{body}`                                                    |
| React                | `POST /chat/messages/{id}/reactions`                           | `ChatMessage/set` update `{toggleReaction: "👍"}`                                    |
| Delete               | `DELETE /chat/messages/{id}`                                   | `ChatMessage/set` destroy                                                            |
| Open DM              | `POST /chat/dms`                                               | `ChatChannel/set` create `{kind: "dm", principal}`                                   |
| Create channel       | `POST /chat/channels`                                          | `ChatChannel/set` create                                                             |
| Rename, share, topic | `PATCH /chat/channels/{id}`                                    | `ChatChannel/set` update                                                             |
| Delete channel       | `DELETE /chat/channels/{id}`                                   | `ChatChannel/set` destroy                                                            |
| Read marker          | `PUT /chat/channels/{id}/read-marker`                          | `ChatChannel/set` update `{readMarker: {lastReadTs, lastReadUid, notificationIds?}}` |

The first write of a page also reads `GET /jmap/session` once.

- **Errors:** a SetError becomes a `MeetChatRequestError` whose `status` is what the
  REST route answered for the same refusal (`notFound` 404, `forbidden` 403,
  `invalidProperties` 400, `rateLimit` 429, `serverFail` 500), so the outbox and
  `isMeetChatGone` classify as before. An unreachable server still throws the
  transport error, so the write queues.
- **Images:** the upload is the sender's own blob; the send names it and the server
  stores it in the channel's image folder in the same call. Until the answer names
  the node, the sender's bubble shows the image from the file kept in this tab
  (`lib/chat/pending-chat-images.ts`). A queued send replays its `blobId`; blobs
  expire after `wgw.jmap.blob_ttl_hours` (24 h), so a send queued longer than that
  loses its image (`invalidProperties ["blobId"]`).
- **Reactions** stay a toggle (`toggleReaction`), because the server merges
  concurrent toggles under a row lock and the outbox cancels toggle pairs.
- **State and push:** every message write goes through the calendar backend, so the
  channel token moves exactly as before and `ChatMessage` / `ChatChannel` push rings
  for every member. A read marker moves no token, as before.
- **Budget:** a `/set` with several objects costs one `wgw-api` hit per object, as
  the same writes did as separate REST calls.

The REST writes stay for scripts, team-sim and the k6 load tests, marked deprecated
(`Deprecation` header, `deprecated: true` in OpenAPI).

## REST contract assumptions (chunks B/C)

1. `POST /chat/channels/{id}/messages` with an already-used client ULID is
   **idempotent**: returns the existing message (2xx), not a conflict — this is
   what makes outbox send-replay safe.
2. (REST, kept for scripts) `GET /chat/channels/{id}/messages` without cursors
   returns the **newest** window; `before` pages older history; `since` pages
   newer messages ascending. The app reads history with `ChatMessage/query`
   since #3218.
3. `DELETE /chat/messages/{id}` is an idempotent tombstone; deleting an
   already-deleted message is not an error (or 404, which the client also
   treats as success).
4. Reaction toggle POST returns the **full updated message**.
5. Errors are JSON with an optional `code` field; 404 means the target object
   (or its channel) is gone and local state may be dropped.

## Typing indicators (chunk K)

Typing signals ride the **presence mesh** (`presence-core`, PR #690) —
WebRTC data channels on the member's Team rooms — never the REST/JMAP sync
path. Nothing is persisted; a signal is stale after seconds by
design.

**Transport reality (verified):** `PresenceProvider` mounts **above the
router** (`wegotworkspace-app.tsx`) and joins one principal room per own
Team (`p_groups.{slug}`, #1921; the old `p_workspace` room is refused) for
every authenticated member, merging the rosters by username — eagerly on desktop,
deferred-until-visible on mobile. Typing indicators therefore work **whether
or not an RTC call is up**; they do _not_ require the Meet call stage. They
are absent (silently, no errors) when there is no transport:

- **guest sessions** (`/meet/join`) — guests never join the principal mesh;
- the member's mesh **has not joined yet** (lazy mode with a hidden tab,
  transient join failure) — outbound sends are dropped by the store guard;
- **mock/Storybook trees** — no `PresenceProvider`, hook context is null.

**Known v1 scope limit:** the broadcast goes to every peer in the member's
Team rooms, not just channel members — receivers only _render_ it for the
channel they are viewing, but "someone is typing in channel X" metadata is
technically observable by any Team mate with a modified client. Members who
share no Team with the sender never receive it (#1921). A member-scoped
fan-out would need channel-ACL knowledge inside the mesh.

| Module                                                  | Role                                                                                                                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `presence-core/src/presence-types.ts`                   | `typing` envelope gains optional `channel` + `stop` (v1 envelope, old clients ignore the extra fields)                                                                  |
| `presence-core/src/presence-store.ts`                   | `sendChannelTyping`/`stopChannelTyping`; inbound → `snapshot.channelTyping` (channel id → usernames), **~6s TTL** expiry, self/multi-tab excluded                       |
| `meet-core/src/meet-typing-heartbeat.ts`                | Pure sender throttle: first keystroke broadcasts immediately, then at most one per **~4s**; `stop()` retracts eagerly (send / blur / emptied composer / channel switch) |
| `meet-core/src/use-meet-channel-typing.ts`              | Bridges the presence store to `MeetWorkspace` props; degrades to empty map + no-op sends without a store                                                                |
| `meet-core/src/meet-typing-label.ts` + `meet-labels.ts` | "Alice is typing…" / "A and B are typing…" / "N people are typing…"                                                                                                     |
| `chat-ui/src/chat-composer.tsx`                         | `onTypingChange` (true on non-empty edits; false on send, blur, emptied)                                                                                                |
| `meet-core/src/meet-chat-column.tsx`                    | Fixed-height `meet-workspace__typing` row (aria-live polite) above the composer                                                                                         |

Heartbeat (4s) < receiver TTL (6s), so a continuous typist never flickers;
an abandoned draft fades within ~6s even if the stop envelope is lost.

## Not in chunk E (owned elsewhere)

- `MeetWorkspace` composition, `startCall` RTC wiring, `/meet` route flip —
  shipped as chunk F: `meet-core/src/meet-chat-app.tsx` (`MeetChatApp`),
  `use-meet-chat-call.ts` (controller → stage + call ops),
  `meet-channel-room.ts` (deterministic room id = channel id;
  meeting channels keep `guestRoomCode`),
  `use-meet-channel-call-activity.ts` (`callActive` room-status polling).
- DM rail + unread badges (dm rows are cached but filtered out of
  `MeetUIData.channels`) — chunk G.
- Read-marker UI calls (the outbox op + REST op exist and are tested) — chunk F/G.
- Server JMAP methods — chunk D (verify against this file).

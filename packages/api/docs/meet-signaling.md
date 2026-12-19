# Meet signaling

Meet uses shared room session routes under `/api/v1/rooms/{roomId}/*` and meeting lifecycle under `/api/v1/meetings/rooms` (OpenAPI). Signaling is implemented in Laravel only:

| Component | Role |
|-----------|------|
| `app/Services/Meet/MeetSignalingService.php` | PDO tables `meet_peers` / `meet_messages` via `DB::connection('wgw')` |
| `app/Services/Meet/MeetActorResolver.php` | Guest `sessionKey` and authenticated owner markers |
| `app/Services/Meet/MeetRequestAuth.php` | JWT bearer, `sabre_ui_auth` cookie, HTTP Basic |
| `app/Http/Controllers/Api/V1/Rooms/RoomSessionController.php` | HTTP entry (meet + file collab dispatch) |
| `app/Http/Controllers/Api/V1/Meetings/MeetingsController.php` | Room reserve / status / expiry |
| `app/Services/Meet/MeetReservationService.php` | Reserved rooms (`ownerPrincipal`, `createdBy`, nullable `expiresAt`) |

Meet **UI** is in `packages/apps` (`meet-core`); client RTC channel is `meet`.

## HTTP mapping

| Action | Route |
|--------|-------|
| Join | `POST /rooms/{roomId}/participants` |
| Poll | `GET /rooms/{roomId}/events?peerId=&since=&sig=` |
| Send | `POST /rooms/{roomId}/events` |
| Leave | `DELETE /rooms/{roomId}/participants/{participantId}` |
| Chat | `POST /rooms/{roomId}/messages` |
| RTC config | `GET /rooms/{roomId}/configuration` |
| Reserve room | `POST /meetings/rooms` (`room` + `ownerPrincipal`, optional `expiresAt`) |
| Room status | `GET /meetings/rooms/{roomId}` — guests `{ reserved, active }` for an ad-hoc room code; owner-principal member or `createdBy` get the full body; **404** = unknown. Named channels, DMs, meeting name slugs, and any room that is not an ad-hoc code are **404** for guests. Authenticated callers still see `active` on those rooms. |
| Patch expiry | `PATCH /meetings/rooms/{roomId}` (`expiresAt`; `createdBy` or owner-principal member) |

For meet rooms, `roomId` equals the room code (e.g. `abcd-efgh-jklm`). The code uses the mint alphabet only: `[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}` (no `i`, `o`, `0`, or `1`).

## Acked mailboxes (`since-ack`)

Meet used to delete a message when it was *read*, so a lost poll response dropped the offer, the answer, ICE candidates, chat, or an `admit` for good — a guest in the lobby waited forever (#1086). `since` is now an **acknowledgement**, per peer:

- A peer that advertises the `caps: ["since-ack"]` capability on join polls with `RtcSignalingPollMode::SinceCursor`. On every poll, rows with `id <= since` for that peer are deleted and rows above it are returned with their `id`. A response that never arrives leaves the cursor where it was, so the next poll redelivers the same rows — exactly once each, because the client acks every row it receives, chat and control included, and whether or not it is handling RTC signals.
- A peer **without** the capability keeps `RtcSignalingPollMode::DeleteOnRead` and gets no row ids. That is what stops a cached old client from being handed its whole mailbox on every poll, and it is why a mixed room (one old client, one new) works for both.
- The ack runs before the conditional 204 fast path, so a `{unchanged: true}` poll still shrinks the mailbox.
- Message retention (600 s) and the peer-timeout sweep still prune whatever no cursor ever reaches.

Client side: `createRtcSignalingClient()` advertises `since-ack` for the `meet` channel, and `MeshSignalInbox` owns the cursor. The poll `fetch` carries `AbortSignal.timeout(10_000)` so a hung request cannot wedge the poll loop.

## Certificate fingerprint (`fp`)

Every join (Meet, collab and presence rooms) may carry `fp`: the SHA-256 fingerprint of the one
certificate the browser uses for every connection in that room, as WebRTC writes it in
`a=fingerprint` (`sha-256 AB:CD:…`, 32 bytes). `RtcCertFingerprint::normalize` keeps only that
shape and stores anything else as empty, so the column cannot carry free text. Only the peer's own
join writes it. The roster returns it as `fp` (to guests too: it is a per-join random value, not an
identity) and the roster signature includes it.

The client makes a new certificate per mesh session and never reuses one across rooms. Planned (#2546, variant S in
`.agents/specs/2540-peer-link-signaling/`; no client forwards signals yet): a receiver of a
forwarded offer or answer checks its `a=fingerprint` against the sender's roster `fp`, so a peer
that passes signals on cannot sit in the middle of the media. The capability `fwd` (`RtcPeerCaps::FWD`) marks a peer
that forwards and accepts forwarded signals.

## Channel-linked rooms (chat ACL join policy)

A call in a chat channel uses the deterministic room id = the channel collection id (`chat-{ulid}` / `dm-…`); a meeting channel's stored call room uses its `chat_channel_meta.room_code`. Both resolve to the channel via `MeetChannelJoinPolicy`, and `MeetSignalingService` enforces the policy on join, poll, send, and chat (Epic #701 chunk H, Goal Product#115):

- **Channel member** (owner / sharee / group member — any ACL read access via `ChatChannelRepository`): joins directly, never knocks, and is a host (any member may admit).
- **Internal non-member**: forced onto the knock path. A non-knock join is rejected with `knock_required` (403) unless the peer was previously admitted. Knock on a **meeting invite** (`chat-{slug}` / reserved leftover) may wait in an empty room; other channel rooms and unknown leftovers still return `room_not_active` 404 when nobody is joinable.
- **Guest (no account)**: a guest-role bearer (a public Drive link session) counts as a guest here, never as an account. Refused on named channels, team channels, direct messages, and any room that is not an ad-hoc code from the mint alphabet (including a plain room name with no channel, and a `xxxx-xxxx-xxxx` name that uses `i`, `o`, `0`, or `1`, such as `team-sync-2026`). Join, knock, poll, and chat return `forbidden` (403), so that chat is not readable. An ad-hoc meeting is open on its room code only. A name slug that still points at a meeting is **404** on `GET /meetings/rooms/{id}` for guests. A **reserved** ad-hoc code (ad-hoc Start, before the meeting is saved) rejects a direct guest join with `knock_required` (403). Knock on that code may wait in an empty room. An ad-hoc code with no reservation and no channel still accepts a direct guest join, because there is no host who can admit.
- **Admission** is recorded server-side when a channel *member* sends an `admit` control message through the chat endpoint, and when `createdBy` or an owner-principal member does the same on a reserved code that has no channel yet: the target peer row in `meet_peers` gets `admitted = 1`, so the knocker's non-knock re-join (same peer id + owner marker) passes. The flag dies with the peer row, and every re-knock clears it. Admits from non-members and from signed-in users who cannot manage the reservation still deliver but record nothing. A guest can be admitted on an ad-hoc meeting room code (saved channel or reserved leftover). Guests are not admittable on named channels, team channels, direct messages, or meeting name slugs.
- Authenticated callers still join a room with no channel directly. Guests do not, except an unreserved ad-hoc code.

`MAX_PEERS_PER_ROOM` (4) is unchanged and counts knocking peers too — a channel call fills up host slots and pending knockers alike.

**The lobby is not the call** (#1099). As long as a peer row carries the knock name prefix (`__wgw_knock__:`), the server treats it as waiting, on every room kind:

- `POST /rooms/{roomId}/events` with type `offer`, `answer`, or `ice` from that row is `forbidden` (403). Media negotiation is impossible until the knocker re-joins without the prefix, so a waiting peer can no longer be seen or heard before admission. `bye` still passes.
- `POST /rooms/{roomId}/messages` skips knock rows in its fan-out, so room chat is unreadable while someone waits, channel echoes included. The one exception is the decision that ends the wait: an `admit` or `deny` control message is delivered to the knocker it names. Other control kinds (`end`, `mute`, `media`) stay inside the call.
- A knocker may still *send* chat — that is how the `knock` control message reaches the hosts.

**Same-browser leftovers.** Join accepts an optional `browserId` (32 hex, minted in `localStorage` as `wgw.rtc.browserId`). When present, other peers in the room with that id are evicted immediately — a reload or second tab on the same device replaces the ghost instead of showing two avatars. A second device has its own token and both peers stay. Omitting `browserId` (old clients, tests) keeps the previous behavior.

## Room kinds

`RoomIdCodec` dispatches the shared `/rooms/{roomId}/*` routes on the roomId prefix:

| Prefix | Kind | Service | Auth on join |
|--------|------|---------|--------------|
| *(none)* | `meet` | `MeetSignalingService` | guest `sessionKey` or authenticated |
| `f_` (base64url file path / note UID) | `collab` | `DocCollabSignalingService` | authenticated + document access (`CollabJoinAuthorizer`) |
| `p_` (plain token) | `principal` | `PrincipalSignalingService` | authenticated members only |

Principal rooms (presence/chat/typing over data channels, `principal_peers` / `principal_messages`):

- `p_groups.{slug}` — one room per Team (#1921). It addresses the Sabre group principal `principals/groups/{slug}`; membership is checked via `TeamColleagues::isOwnTeam` on join and again on every configuration, poll, send, relay and leave request.
- `p_projects.{id}` — one room per live Project that has at least one Project collaborator (#2841). Its Team's members and its collaborators may join (`TeamColleagues::projectAudience`), checked on the same requests. A Project without collaborators, or an archived one, answers like an unknown room; members then meet in the Team room. When a collaborator is removed, `ProjectCollaboratorRemoved` drops their peers from the room at once.
- Any other room form is denied, including the old instance-wide `p_workspace` (refused for everyone, admins included). A client joins one room per own Team and merges the rosters by username.
- **Access while connected.** Principal and collab rooms re-run the join check on every request of a peer that is already in the room. A caller who lost access (removed from the group, share revoked) gets 403 `forbidden` on their next request, and all their peers in that room are removed, so the others stop seeing them in the roster. The check runs before the peer lookup, so without access to the room every peer id gets the same answer. `POST /files/rooms` hands out a collab room id only to a caller who passes the same check as the join; anything else is 404.
- Peer identity is the Sabre username: `owner_user = u:{username}` is exposed as `user` in the roster (authoritative); the peer id is `{sanitized-username}-{6 hex}` (random suffix keeps multiple tabs apart).
- Policy: SinceCursor poll with the conditional 204 fast path, 90 s peer timeout, send types `offer`/`answer`/`ice` only.

## Reserved rooms

Calendar and ad-hoc `/meet` Start persist a row via `MeetReservationService` (`meet_reservations`). Architecture lock: [`docs/architecture/meet-reserved-rooms.md`](../../docs/architecture/meet-reserved-rooms.md).

- **POST** is authenticated. `createdBy` is the acting user (`u:{username}`). `ownerPrincipal` must be `u:{username}` or a `groups/{slug}` whose calendar the caller can write (same CalDAV/JMAP ACL as event create — group membership **or** a write share / delegated ACL). Membership-only is not required. Otherwise **403**. Idempotent for a caller who holds the row (the same check as PATCH: `createdBy`, the `u:` owner, or a member of the owner group; a write share on a group calendar is not enough): an existing row keeps `ownerPrincipal` / `createdBy`. A code someone else holds is **403** and their row is unchanged. Omit or `null` `expiresAt` means no inactivity GC; a supplied `expiresAt` must be in the future (**422**). POST and PATCH require the `user` role. GET/PATCH manage rights still use `createdBy` or `GroupMembershipResolver` membership.
- **GET** is guest-reachable for an ad-hoc room code, including a saved meeting's code. Public body is only `{ reserved, active }`. Full body (`ownerPrincipal`, `createdBy`, `expiresAt`) only for an `ownerPrincipal` member or `createdBy`. **404** means not reserved (including sweeper-pruned never-activated rooms), or the caller is a guest and the id is not an ad-hoc code.
- **PATCH** sets `expiresAt` (Remove / detach / discarded scope / reschedule). `createdBy` or owner-principal member only.
- Ad-hoc Start writes `ownerPrincipal = createdBy = acting user` with `expiresAt = start + 30 days`.
- Sweeper deletes **never-activated** rows only when `expiresAt` is non-null and past. `expiresAt = null` is skipped. First joinable peer sets `activated_at`.
- Calendar ICS-write hook calls `MeetReservationService::reserve()` internally (not only the browser). Fail-open: reserve errors log `calendar_meet_link_reserve_failed` and do not fail the calendar write.

## Tests

```bash
cd packages/api && composer test -- --filter Meet
pnpm test:meet-api
```

Coverage includes guest join/poll/leave, `sessionKey` reuse on re-join, and room active probe.

## Release notes

Guest doors are ad-hoc room codes from the mint alphabet only (`abcdefghjklmnpqrstuvwxyz23456789`, shaped `xxxx-xxxx-xxxx`).

- Links that are a plain room name, a channel or meeting name slug (`chat-standup`, `daily-room`), or a code outside that alphabet no longer let a guest join, knock, poll, or chat. That includes links already shared in production or a demo. Workspace members can still open those rooms. There is no migration that reopens a plain-name guest link.
- Meetings stored only as a name slug (`room_code` null) receive a room code on upgrade (`2026_09_23_000420_wgw_backfill_meeting_room_codes`). The collection id stays the slug. Hosts must share the new `/meet/meetings/{code}` link. The old slug URL stays members-only.
- A reserved ad-hoc code requires a server-side knock. The client lobby is not the only check. `createdBy` or an owner-principal member admits the guest.

## History

Migration from main-branch PDO signaling completed on branch `migrate/meet-api`: parity tests, staging validation, then removal of `packages/api/legacy/Voice/` and `WGW_VOICE_SIGNALING`. Schema migration v8 renames legacy `voice_*` tables and settings keys to `meet_*`. REST route revision (`refactor/api-routes`) moved meet HTTP from `/meet/*` to `/meetings/rooms` + `/rooms/{roomId}/*`.

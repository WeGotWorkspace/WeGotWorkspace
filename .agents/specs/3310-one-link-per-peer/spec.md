Source: #3310 (body-hash: 61850bd2)

# One presence link per remote browser

Design only. No product code changes with this folder. Milestone 17 "Traffic budget", Epic #2980.

## Summary

- **What:** Two browsers that share several Teams open one connection per shared Team today. This design gives them one connection, shared by every Team and Project room they have in common.
- **Who notices:** People in several Teams with the same colleagues: their phone holds far fewer connections in a call, and signing in costs fewer server requests.
- **If we wait:** A phone in a 10-person call keeps 39 to 62 connections for 9 people, and the first minute after sign-in stays above a shared host's 60 requests a minute.

## Goal

A browser holds at most **one presence `RTCPeerConnection` per remote browser**, whatever the number of presence rooms (`p_groups.*`, `p_projects.*`) the two share. One room carries the connection (the pair's **home room**). Every other shared room sends its frames over that connection, tagged with its room, and does no signaling of its own. A frame for a room is sent to, and accepted from, a remote browser only when the server's roster of that room lists that browser.

Target numbers, to be proven by measurement (chunk V):

| | Today (measured) | After (expected) |
|---|---|---|
| Connections between two browsers that share 6 Teams | 6 | 1 |
| Connections on a phone in a 10-person call, people share K Teams | 9 × K presence + 9 call | 9 presence + 9 call |
| API requests in minute 1, second browser, 6 shared Teams | 85–99 | about 60 (the "alone in 6 Teams" 55 plus one dial of about 5) |
| Room signaling posts in minute 1, same cell | 12 | 2 |

The "today" column is from #3310's comments and `measure-own-device-2026-12-29.md` (cells B, C1, C6, X). The "after" column is an estimate from those cells: B (alone, 6 Teams) is 55, and one link costs C1 − A = 5.

## Today (confirmed in code)

"One connection per peer per shared room" is correct. The key of a connection is **(channel, room, remote peer id)**, and a remote browser has a different peer id in every room.

1. **Rooms a signed-in browser joins.** One presence room per own Team, read from `UserSettings` (`packages/apps/src/presence-core/src/presence-team-rooms.ts:23`), plus Project rooms (`packages/apps/src/presence-core/src/presence-project-rooms.ts:40`): a collaborator holds every Project room, a member only while a view of that Project is open. Only the leader window of a browser holds them (`packages/apps/src/lib/rtc/README.md:57`). On top of that: one collab room per open document and one Meet room per call.
2. **One mesh per room.** `TeamPresenceSession.addRoom` builds one room session per room (`packages/apps/src/presence-core/src/team-presence-session.ts:199`), the provider makes each a `PresenceRtcSession` (`packages/apps/src/presence-core/src/presence-provider.tsx:200`), and each of those creates its own `RtcPeerMesh` on channel `principal` (`packages/apps/src/presence-core/src/presence-rtc-session.ts:135`). All rooms join at once (`team-presence-session.ts:108`).
3. **One connection per roster peer of that mesh.** Each mesh has its own peer registry, a map from remote peer id to `RTCPeerConnection` (`packages/apps/src/lib/rtc/session/mesh-peer-registry.ts:40`), and its own dialer, the only caller of `new RTCPeerConnection` for meshes (`packages/apps/src/lib/rtc/session/peer-mesh.ts:139`). Every poll dials everyone on that room's roster (`peer-mesh.ts:465`, `packages/apps/src/lib/rtc/session/mesh-room-dial.ts:53`).
4. **The server gives a fresh peer id per room.** `join` makes `{username}-{6 random hex}` on every call (`packages/api/app/Services/Principal/PrincipalSignalingService.php:96` and `:254`). The roster row carries `id`, `name`, `user`, `caps`, `net` and nothing that says "same browser" (`packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:297`, columns at `:327`). The browser id is stored on the row (`HttpSignalingStore.php:140`) and used only to evict a reloaded tab from the same room (`PrincipalSignalingService.php:104`).
5. **The code already knows.** `TeamPrincipalLinks` says "Two users who share several Teams have a data channel in each of those rooms" and picks one of them for Docs reuse and Meet signals (`packages/apps/src/presence-core/src/team-principal-links.ts:18` and `:77`).
6. **Docs collab** makes a mesh per open document (`packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:284`) but skips the dial when a presence link to that user exists (`docs-rtc-session.ts:298`, counted as linked at `:304`): the document rides on the presence data channel in a `collab-reuse` envelope (`presence-rtc-session.ts:111`).
7. **Meet** makes a mesh per call with a media binding (`packages/apps/src/meet-core/src/meet-rtc-session.ts:217`): one media connection per remote person. Its offer, answer and ICE already travel over the presence link (`meet-rtc-session.ts:233`, `peer-mesh.ts:291`).
8. **Other `new RTCPeerConnection` sites** are throwaway probes, not links: `packages/apps/src/lib/rtc/net-probe.ts:115`, `packages/apps/src/lib/rtc/frames/frames-worker-links-client.ts:433`, `packages/apps/src/meet-core/src/meet-stats-caps.ts:181`.

So a pair that shares K presence rooms holds K presence connections. In a call with 9 others who share K Teams that is 9 × K + 9. The clean runs (1 Team) show 9 + 9, the polluted runs (about a dozen Teams) about 100: both fit.

**The issue's open questions, answered:**

- Which meshes own the extra connections? The presence mesh, one per shared Team room. Collab opens none for Team colleagues.
- Are they stale? No: on a clean stack every one connects and stays (`measure-own-device-2026-12-29.md`, cells C6 and X).
- Why 18 on 2026-12-22 and 39–62 on 2026-12-29? The harness users shared more Teams by then. With one Team the count is still 9 + 9 = 18.
- Should a device in a call keep its presence mesh? Yes: Meet signaling, chat and room wakes ride on it. It should hold one link per person, not one per Team.

## Design

### 1. The server says which roster rows are the same browser

- Principal roster rows get a **link key**: `link`, 16 hex characters, `HMAC-SHA256(server secret, owner + "\0" + browser id)`, cut to 64 bits. Only principal rooms (a new policy flag next to `persistBrowserId`, `packages/api/app/Services/Rtc/Signaling/RtcSignalingPolicy.php:41`). A row without a browser id has no `link`.
- The join response also returns the caller's own `link`.
- The raw browser id is never exposed: `deletePeersForBrowser` evicts by room and browser id without an owner filter (`HttpSignalingStore.php:249`), so a colleague who knew it could evict that browser's peer.
- A new capability `room_share` in `RtcPeerCaps::KNOWN` (`packages/api/app/Services/Rtc/Signaling/RtcPeerCaps.php:24`). A browser advertises it at join only when it can share links (it has a browser id and the new code).
- A server kill switch (config value, default on): when off, the server sends no `link`, and every client falls back to one link per room, as today, without a client deploy.

Two roster rows are **the same remote browser** when their `user` and `link` are equal. The server allows one row per browser per room (`PrincipalSignalingService.php:104`), so `(user, link)` names at most one row per room.

### 2. One link per pair, in a home room

Sharing applies to a pair only when both rows carry `link` and `room_share`. Any other pair behaves exactly as today.

- **Who dials.** The browser with the lower `link` is the pair's dialer, in every room. Today the initiator is the lower peer id per room (`peer-mesh.ts:208`), which differs per room and lets both sides dial in different rooms at the same moment. With one dialer per pair there is one view and no race.
- **Where.** The dialer dials only when it holds no connection (in any state) to that browser in any room. It dials in the first shared room it knows: Team rooms before Project rooms, then by name. That room is the pair's **home room**. The other side dials nothing for this pair; the room an accepted offer arrives in is its home room.
- **The home mesh is unchanged.** Signaling, ICE recovery, relay, the offer gate and the roster clock of that one connection stay in the home room's `RtcPeerMesh`.
- **Rider rooms.** In every other shared room the row is a **rider**: not dialed (`shouldConnectToPeer`, `packages/apps/src/lib/rtc/session/peer-mesh-options.ts`, used at `mesh-room-dial.ts:35`), counted as linked elsewhere for the poll cadence (`linkedElsewhere`, `packages/apps/src/lib/rtc/session/poll-cadence.ts:98`), and reported as linked by the room session while the home data channel is open.

### 3. Room frames

A rider room's presence envelope travels on the home link's `presence` data channel, wrapped:

```json
{ "v": 1, "kind": "room-frame", "room": "groups.design", "body": { "…": "the presence envelope, unchanged" } }
```

It sits next to `collab-reuse` and `rtc-signal`, which already share that channel (`presence-rtc-session.ts:111` and `:118`). An old client ignores unknown kinds, and it never gets one: it does not advertise `room_share`.

### 4. Room privacy

The rule: a browser gets a room's traffic only if the server's roster of that room lists it.

- **Sender.** A frame of room R goes to a link only when R's current server roster holds a row with the link's `(user, link)` and `room_share`. `sendToRoom` and `broadcast` already walk the room's own roster (`team-presence-session.ts:133` and `:166`); a rider peer on it maps to the home link.
- **Receiver.** A `room-frame` for R that arrives on a link is accepted only when this tab holds R and R's server roster holds a row with the `(user, link)` of the link it arrived on. That `(user, link)` is read from the home room's server roster, never from the frame (as `linkUser` does today, `presence-rtc-session.ts:167`). The frame's `room` is only a claim. A mismatch is dropped and logged.
- **Leaving a Team.** The server refuses the removed user's next request for that room and removes their rows (`PrincipalSignalingService.php:240`); the push read rechecks at most every 20 s (`packages/api/app/Services/Rtc/Signaling/RtcPushHeartbeat.php:42`). The others' rosters lose the row, and from then on both checks fail for that room. Today the same roster change closes the room's connection (`peer-mesh.ts:466`). So the delay is the same as today.
- **Forging.** `user` comes from the authenticated join, and `link` is an HMAC over the owner, so a colleague cannot make their row carry another account's `(user, link)`.

### 5. Room changes, reconnects

- **Join or leave a rider room:** the join or leave request for that room, and nothing else. No signaling, the link stays.
- **Leave the home room** (or its row disappears): the home mesh closes the connection. If the pair still shares a room, the dialer dials once in the next one. Presence between the two is away for about a second.
- **Link drops:** the home mesh's ladder repairs it (`packages/apps/src/lib/rtc/README.md:65`). Rider rooms report the peer as not linked until it is back, so the bell returns to its regular interval meanwhile (`packages/apps/src/presence-core/src/presence-mesh-links.ts:13`). They do not dial themselves: the network path is the same.
- **Reload, or a new leader window:** new rows with the same `link`; the dialer dials once. Today that is one dial per shared room.

### 6. Docs, Meet, wake

- **Docs collab:** no change, and no Docs file is touched. It keeps riding the pair's presence link through `PrincipalLinkRegistry`. Only the home room has a real data channel, so only the home room registers the link (`presence-rtc-session.ts:275`), and `TeamPrincipalLinks` has one candidate per user's browser.
- **Meet:** no change. A call keeps its own media connection per remote person, and its signaling keeps using the presence link. A device in a call then holds 2 connections per remote person: one presence, one call.
- **Room wakes (`lib/live/wake`):** no change. A wake is sent per room to that room's roster peers through the room session (`team-presence-session.ts:166`), and arrives with its room (`team-presence-session.ts:207`, read by `packages/apps/src/lib/live/wake/wake-relay.ts:39`). The room session hides whether a peer is direct or a rider.

## Non-goals

- Call media on the shared link (variant M of #2540), an SFU, relayed join, or forwarded signaling (#2546, closed for good).
- Any change to Meet media or call code, Docs save code, or `docs-collab-http-sync.ts`.
- WebSockets.
- Sharing a link for pairs that share no presence room (guests, people who only share a document).
- Changing the presence room cap (32), the room list, or the push read rhythm.

## Affected packages

- `packages/api`: roster `link`, own `link` on join, capability `room_share`, kill switch, OpenAPI.
- `packages/apps`: `src/lib/rtc/session/` (pair table, `room-frame` envelope, initiator hook), `src/lib/rtc/types.ts`, `src/presence-core/src/` (room session, composite session, provider), `e2e/`.
- `docs`: `docs/realtime-capacity.md`.

## Technical constraints

- OpenAPI first for the two new fields (`packages/api/openapi/openapi.json`), additive only.
- `peer-mesh.ts` is at its 800-line ceiling: the initiator hook must not add a line.
- `lib/rtc` is shared with Meet. The Meet path must stay byte-identical in behaviour: the hook is off unless the presence session sets it.
- Mixed builds must work: a cached old client and a new one fall back to one link per room.
- No new timer, poll or request. The design only removes dials.

## Edge cases

- **Own second browser:** a different `link`, so one link between the two browsers (the measured C6 cell).
- **No browser id** (storage blocked): no `link`, no `room_share`; that browser dials per room as today.
- **Private window:** its own storage, so its own `link`; treated as another browser.
- **Second window of the same browser:** a follower, holds no mesh; unchanged.
- **A room refused with `room_full`:** this browser is not on that roster, so the room is not shared with anyone.
- **Ghost row** (a browser killed without leaving): one failed dial per ghost instead of one per shared room.
- **Home room is a Project room that the member leaves after its 30 s linger** (`presence-project-rooms.ts:8`): the link closes; redial in another shared room if there is one.
- **Both join a Team that sorts before the home room:** the home room stays where the connection is.

# One presence link per remote browser

Derived from [spec.md](./spec.md). Design only: nothing here is built yet, and nothing is filed on GitHub.

## Goal

Two browsers hold one presence connection, shared by every Team and Project room they have in common, instead of one per shared room. The server marks which roster rows are the same browser; one room per pair (the home room) carries the connection; the other shared rooms send room-tagged frames over it and do no signaling. Call media and Docs collab keep what they have.

## Budget

Draws from the Traffic budget (milestone 17, Epic #2980): it gives back the minute-1 signaling of every shared room after the first (measured: 85–99 requests with 6 shared Teams, against 45 with 1). Displaces nothing: no new request, poll or timer; two small roster fields.

## Non-goals

- Call media on the shared link, an SFU, relayed join or forwarded signaling (#2546 is closed for good).
- Changes to Meet media or call code, Docs save code, `docs-collab-http-sync.ts`.
- WebSockets.
- A seamless move of the link when the home room is left (see Open decisions, Q2).
- One request that joins every presence room (see Open decisions, Q3).

## What exists

- One mesh per presence room, created per room by the composite session. `path: packages/apps/src/presence-core/src/team-presence-session.ts:199` and `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:135`
- Each mesh keeps its own map from remote peer id to connection and creates the connection itself. `path: packages/apps/src/lib/rtc/session/mesh-peer-registry.ts:40` and `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:139`
- The server makes a new random peer id on every join, per room. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:96`
- The roster row has no browser identity; the browser id is on the peer row. `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:297` and `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:140`
- One peer per browser per room: a join evicts the same browser's older peers in that room. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:104`
- That eviction filters on room and browser id only, not on owner. `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:249`
- Roster capabilities exist and unknown ones are dropped. `path: packages/api/app/Services/Rtc/Signaling/RtcPeerCaps.php:24`
- The client sends its capabilities and browser id on join. `path: packages/apps/src/lib/rtc/signaling/http-client.ts:258`; the principal capability list: `path: packages/apps/src/lib/rtc/signaling/create-client.ts:48`
- A mesh can be told not to dial a roster peer, and to count a peer as linked elsewhere for its poll cadence. Docs uses both. `path: packages/apps/src/lib/rtc/session/mesh-room-dial.ts:35`, `path: packages/apps/src/lib/rtc/session/poll-cadence.ts:98`, `path: packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:298`
- The initiator is decided in one place, by peer id. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:208`
- The presence data channel already carries two other envelope kinds, routed before the presence envelope. `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:111`
- A link's account is read from the server roster, never from a frame. `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:167`
- The room session reports "linked" from its own data channel, and its poll cadence reads that. `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:218` and `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:181`
- Room sends and room wakes walk the room's own roster. `path: packages/apps/src/presence-core/src/team-presence-session.ts:166`
- Docs reuse and Meet signals take the links of one room per user, the first by name with an open link. `path: packages/apps/src/presence-core/src/team-principal-links.ts:77`
- A removed member loses the room on the server at their next request, and the push read rechecks at most every 20 s. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:240` and `path: packages/api/app/Services/Rtc/Signaling/RtcPushHeartbeat.php:42`
- A failed presence dial is retried after 10 s in its own room. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:415`
- `peer-mesh.ts` is exactly 800 lines, the ceiling; dial code was moved out of it for that reason. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:800` and `path: packages/apps/src/lib/rtc/session/mesh-room-dial.ts:5`
- Measured on clean stacks: 6 connections and 85–99 requests in minute 1 with 6 shared Teams, 1 and 45 with 1; alone in 6 Teams 55. [#3310, third comment](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3310) and the session note `measure-own-device-2026-12-29.md` (cells A, B, C1, C6, X; not in the repo).
- The traffic meter counts API requests per browser, per minute and per endpoint group. `path: packages/apps/e2e/helpers/traffic-meter.ts:67`

## Options

Every option needs the same first step: the client must know that two roster rows are the same remote browser. Today it cannot (What exists, rows 3 and 4).

### (a) One connection per remote browser, one data channel per room

A new layer under `RtcPeerMesh` owns connections keyed by remote browser. A room adds a data channel `presence:{room}` to the pair's connection; a data channel on a live connection needs no offer or answer.

- **Minute-1 signaling saved:** all of it for rooms 2 to N. The connection itself is still signaled through one room.
- **Privacy:** a room's channel is opened, and accepted, only when that room's server roster lists the remote browser. Clean per-room separation, closed per room.
- **Leave or join one room:** close or open that channel; the link stays, even when the signaling room is left, provided the layer moves signaling to another room.
- **Reconnects:** the ICE ladder, relay, offer gate and roster clock must move out of the per-room mesh into the new layer.
- **Meet and Docs:** could share it later; nothing forces them.
- **Cost:** large. It splits `RtcPeerMesh`, the kernel Meet calls run on, at its 800-line ceiling.

### (b) One home room per pair carries the link; other rooms route over it

The home room's mesh keeps the connection exactly as today. Other shared rooms do not dial and send `room-frame` envelopes over the home link.

- **Minute-1 signaling saved:** the same as (a): rooms 2 to N send no offer, answer or ICE and stay on the idle poll.
- **Privacy:** sender and receiver both check the frame's room against that room's server roster (spec, section 4). The same roster change that closes a room's connection today ends the room's traffic here.
- **Leave or join one room:** free for a rider room. Leaving the home room closes the link, and the pair redials once in another shared room.
- **Reconnects:** unchanged, in the home mesh.
- **Meet and Docs:** unchanged. Docs keeps riding the pair's link; Meet keeps its own media connection.
- **Cost:** medium. Uses hooks that exist (`shouldConnectToPeer`, `linkedElsewhere`) and the envelope pattern already on the channel. One small kernel hook (the initiator).

### (c) Keep per-room links, dial only when a room has something to send

- **Minute-1 signaling saved:** little. Presence broadcasts the user's status to every room at join (`path: packages/apps/src/presence-core/src/team-presence-session.ts:133`), so every room has something to send at once, unless status is first cut down to one room per person, which is option (b).
- **Privacy:** as today.
- **Leave or join:** as today.
- **Reconnects:** as today, per room.
- **Side effect:** a room wake needs an open link before the write. Without one the bell stays on its regular interval (`path: packages/apps/src/presence-core/src/presence-mesh-links.ts:13`), which adds requests, and the first frame of a quiet room waits for a dial.
- **The phone in a call** still ends up with one connection per room that was ever used.

### (d) Signal the extra dials over the first link

Turn on `peerLinks` for the presence mesh (the #2540 piece). Saves the signaling posts of rooms 2 to N, keeps N connections. It does not fix the phone.

## Considered

Considered: the existing **per-user room choice** in `TeamPrincipalLinks` (picks one of the N links for Docs and Meet) — kept, but it only chooses among duplicates and removes none; **option (b), home room plus room frames** — chosen: the same connection count and the same minute-1 saving as (a) for a medium change that leaves the connection lifecycle and Meet's kernel path alone; **option (a), a connection layer with a channel per room** — rejected for now: its only gain over (b) is that leaving the home room keeps the link, and it costs a split of `RtcPeerMesh`; revisit if home-room redials show up in measurements; **option (c), lazy dial** — rejected: presence and wakes need the link before there is something to send, so it saves little and slows the bell; **option (d), signaling over the first link** — rejected as the fix: N connections stay; **a client-only handshake** ("I am peer X in room R", checked against R's roster) instead of a server field — rejected: at sign-in every room would dial before the first link is open, so the duplicates would be made first and closed after; **the same peer id in every room** (derived from the browser id) — rejected: it changes what a peer id means for mailboxes and rejoin, where a separate field changes nothing; **exposing the raw browser id** — rejected: eviction is keyed on it without an owner filter; **keeping the per-room initiator rule and closing duplicates afterwards** — rejected: at sign-in rosters arrive room by room, so both sides would often dial in different rooms; one dialer per pair has one view.

## Recommendation

Build **(b)** with a server-attested link key.

- **Why:** it reaches the target (one connection per pair, room signaling for one room only) with the smallest change to code that calls run on. The connection, its recovery and its relay stay where they are. Rider rooms use two hooks Docs already uses. Old clients and a server kill switch fall back to today.
- **What it does not solve:**
  - A device in a call still holds 2 connections per remote person: one presence, one call media. Reaching 1 means call media on the shared link (variant M of #2540), which is Meet-owned and was rejected before.
  - Minute 1 lands near 60, not clearly under it: 6 joins and about 12 first polls for 6 rooms stay, as for a user alone in 6 Teams (55). Going lower is Q3 or the push-rhythm spike.
  - Pairs without a shared presence room (guests, document-only shares) are unchanged.
  - The sign-in burst of a large Team (one dial per pair) is unchanged.
  - Connections stuck in `new` or `connecting` on stacks with leftover roster rows: the count drops by the number of shared rooms (one failed dial per ghost, not one per room), but the cause is not found here.
  - Leaving the home room costs one redial.

## Affected packages

- packages/api
- packages/apps
- docs

## Dependencies

1. Chunk M (baseline measurement) first, so "before" and "after" come from the same spec.
2. Chunk A (server) and chunk B (pure client lib) are independent of each other.
3. Chunk C (kernel hook and types) after A's field names are fixed.
4. Chunk D (wiring) after A, B and C.
5. Chunk V (measure, e2e, docs) after D.

## Open decisions

- [ ] Q1 (chunk V): In a call, a device keeps 2 connections per other person (one for the call, one for everything else), however many Teams they share. Is that the end state for #3310? Yes: close #3310 on chunk V. No: a separate design with the Meet lead for call media on the shared link.
- [ ] Q2 (chunk D): When someone leaves the Team that happens to carry the link, while still sharing another Team with you, presence between the two reconnects once (about a second). A: accept (recommended). B: build a seamless move (large, option (a)).
- [ ] Q3 (chunk V): If minute 1 with 6 shared Teams still measures 55 or more after the fix, build "join all presence rooms in one request" next (medium, API)? Yes or no. Recommended: decide on the measured number.
- [ ] Q4 (chunk A): Team colleagues' browsers get a fixed, meaningless label per browser of yours (never shown in the UI). Someone technical could tell your laptop from your phone with it. Acceptable? Yes (recommended) or no (then the label changes every day, and links redial once a day).
- [ ] Q5 (filing, blocks no chunk by itself): File the chunks as Tasks under #3310 in milestone 17? Yes or no.

Chunks M, B and C have no open checkbox and can start on Wouter's go.

## Invariants

- A frame of room R never reaches, and is never accepted from, a browser that R's server roster does not list. A wrong change leaks one Team's chat, typing and wakes to a colleague from another Team. Proof: `path: packages/apps/src/lib/rtc/session/shared-room-links.test.ts` assertions `does not send a room frame to a link whose browser is not on that room's roster` and `drops a room frame for a room whose roster does not list the link's browser`, and `path: packages/apps/e2e/presence-team-rooms.spec.ts` assertion `users in different Teams do not see each other's presence`.
- The account and link key of a link come from the server roster, never from a frame. A wrong change lets a colleague claim another account. Proof: `path: packages/apps/src/presence-core/src/presence-rtc-session.test.ts` assertion `reads the room frame's sender from the home roster, not from the frame`.
- A colleague cannot produce another account's link key, and the raw browser id never leaves the server. A wrong change lets a member impersonate or evict a colleague's browser. Proof: `path: packages/api/tests/Feature/Principal/PresenceLinkKeyTest.php` assertions `test_link_key_differs_per_owner_for_the_same_browser_id` and `test_roster_never_contains_the_browser_id`.
- A pair where one side has no `room_share` or no `link` works exactly as today, one link per room. A wrong change cuts presence between an old cached client and a new one. Proof: `path: packages/apps/src/lib/rtc/session/shared-room-links.test.ts` assertion `a row without room_share is dialed in every room`.
- Meet and collab meshes keep their initiator rule. A wrong change makes both sides of a call wait for the other's offer. Proof: `path: packages/apps/src/lib/rtc/session/peer-mesh.test.ts` and `cmd: pnpm --dir packages/apps exec vitest run src/lib/rtc/session src/meet-core/src/meet-rtc-session.test.ts`.
- Docs reuse and Meet signaling still find the pair's link. A wrong change sends every document and call back to PHP signaling. Proof: `path: packages/apps/e2e/meet-peer-signal.spec.ts` and `path: packages/apps/e2e/docs-second-tab-principal-roster.spec.ts`.
- A room wake still reaches every linked member of its room and nobody else. Proof: `path: packages/apps/e2e/room-wake-apps.spec.ts` and `path: packages/apps/e2e/room-wake-relay.spec.ts`.
- After chunk M, main behaves as before (a measuring spec only). Proof: `cmd: pnpm --dir packages/apps exec playwright test -c playwright.traffic.config.mjs e2e/traffic-shared-teams.spec.ts`.
- After chunk A, main works without B, C and D: no client reads `link` or sends `room_share`. Proof: `cmd: composer --working-dir=packages/api done-gate`.
- After chunk B, main works without C and D: the lib has no caller. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/rtc/session/shared-room-links.test.ts`.
- After chunk C, main works without D: the initiator hook is unset everywhere. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/lib/rtc/session src/presence-core`.
- After chunk D, turning the server switch off returns every client to one link per room. Proof: `path: packages/apps/e2e/presence-shared-link.spec.ts` assertion `with the server switch off, two browsers in 2 Teams hold 2 links`.

## Chunks

### Chunk M: baseline measurement

- **id:** `chunk-m-baseline`
- **Size / kind:** small, non-UI
- **Skill:** testing
- **Inputs:** the traffic meter `path: packages/apps/e2e/helpers/traffic-meter.ts:67`; the measured cells in the note `measure-own-device-2026-12-29.md`
- **Done when:** `e2e/traffic-shared-teams.spec.ts` (traffic config) runs two arms, 1 shared Team and 6 shared Teams: a second browser of the same user is opened first, then the measured browser signs in on `/docs` and is counted for 3 minutes with `TrafficMeter`. Each arm reports API requests per minute, room signaling posts in minute 1, and the number of `RTCPeerConnection`s in the measured tab by state (counted with an init script that wraps the constructor). It only reports; it enforces nothing. The numbers on main match #3310 (6 connections; 85–99 in minute 1).
- **Verify with:** `pnpm --dir packages/apps exec playwright test -c playwright.traffic.config.mjs e2e/traffic-shared-teams.spec.ts`
- **Parallel with:** A, B

### Chunk A: link key on presence rosters

- **id:** `chunk-a-link-key`
- **Size / kind:** small, non-UI
- **Skill:** api, security
- **Inputs:** roster entry `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:297`; policy flags `path: packages/api/app/Services/Rtc/Signaling/RtcSignalingPolicy.php:41`; join `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:96`; capabilities `path: packages/api/app/Services/Rtc/Signaling/RtcPeerCaps.php:24`
- **Done when:** OpenAPI describes `link` (16 lowercase hex) on principal roster peers and on the principal join response; principal rosters and joins carry it when the peer row has a browser id, computed as an HMAC over owner and browser id with a server-only key; meet and collab rosters never carry it; `room_share` is a known capability; a config switch (default on) removes `link` from every response; the raw browser id appears in no response.
- **Verify with:** `composer --working-dir=packages/api done-gate` and `packages/api/tests/Feature/Principal/PresenceLinkKeyTest.php`
- **Parallel with:** M, B

### Chunk B: pair table and room frame (pure lib)

- **id:** `chunk-b-pair-table`
- **Size / kind:** medium, non-UI
- **Skill:** workspace
- **Inputs:** envelope pattern `path: packages/apps/src/lib/rtc/session/collab-reuse-envelope.ts:2`; roster descriptor `path: packages/apps/src/lib/rtc/types.ts:58`
- **Done when:** `src/lib/rtc/session/shared-room-links.ts` and `room-frame-envelope.ts` exist with no caller in the app. From the rosters of the held rooms, the own link key, and which room holds a connection to whom, the table answers: is this row sharable (both sides `link` and `room_share`); am I the pair's dialer (lower link key); may I dial this row in this room (dialer, no connection to that browser in any room, first shared room: Team before Project, then by name); is this row a rider, and which room and peer id are its home; which link carries a frame of room R to this row; and, for an inbound frame of room R on a link, which roster row of R it belongs to or none. The envelope parser accepts `v: 1`, `kind: "room-frame"`, a room token and an object body, and rejects everything else.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/shared-room-links.test.ts src/lib/rtc/session/room-frame-envelope.test.ts`
- **Parallel with:** M, A

### Chunk C: kernel hook and types

- **id:** `chunk-c-kernel-hook`
- **Size / kind:** small, non-UI
- **Skill:** workspace, meet (review by the Meet lead: shared kernel)
- **Inputs:** initiator `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:208`; option type `path: packages/apps/src/lib/rtc/session/peer-mesh-options.ts:16`; factory `path: packages/apps/src/lib/rtc/session/create-rtc-session.ts:93`
- **Done when:** `RtcPeerDescriptor` and the join result carry an optional `link`; `initiatorRule` also accepts a function `(remoteId) => boolean | undefined`, where `undefined` means the channel's id rule; no caller passes one yet; `peer-mesh.ts` stays at or under 800 lines; Meet and collab behaviour is unchanged.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session src/meet-core/src/meet-rtc-session.test.ts`
- **Parallel with:** none (after A)

### Chunk D: presence rooms share the link

- **id:** `chunk-d-presence-wiring`
- **Size / kind:** large, non-UI (nothing visible changes)
- **Skill:** workspace
- **Inputs:** room session `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:135`; composite `path: packages/apps/src/presence-core/src/team-presence-session.ts:199`; provider `path: packages/apps/src/presence-core/src/presence-provider.tsx:197`; capability list `path: packages/apps/src/lib/rtc/signaling/create-client.ts:48`
- **Done when:** the composite session owns one pair table for all its rooms; each room session feeds it its roster and connection states and takes from it `shouldConnectToPeer`, `linkedElsewhere` and the initiator function; `isLinked`, `sendTo` and `broadcast` of a room session treat a rider as linked while its home data channel is open and send its envelopes as room frames on the home link; the home session routes inbound room frames, after the receiver check, to the room session they belong to, which emits them as its own envelopes; a home link that opens or closes fires `dc-open` or `roster` in the rider rooms; a rider never holds a room at the fast poll; the principal client advertises `room_share` when it has a browser id and the join returned a `link`; rooms without sharable rows behave as today. Q2 is answered.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/presence-core src/lib/rtc/session` and `pnpm --dir packages/apps exec playwright test e2e/presence-shared-link.spec.ts e2e/presence-team-rooms.spec.ts e2e/presence-second-tab-keeps-mesh.spec.ts e2e/project-collaborator-presence.spec.ts e2e/room-wake-apps.spec.ts e2e/room-wake-relay.spec.ts e2e/meet-peer-signal.spec.ts e2e/docs-second-tab-principal-roster.spec.ts`
- **Parallel with:** none

### Chunk V: measure, verify, document

- **id:** `chunk-v-verify`
- **Size / kind:** small, non-UI
- **Skill:** testing, document
- **Inputs:** chunk M's spec; `docs/realtime-capacity.md`
- **Done when:** chunk M's spec on main with D shows 1 connection per pair in both arms, 2 room signaling posts in minute 1 with 6 shared Teams, and the minute-1 total is written down next to the baseline in `docs/realtime-capacity.md` and in #3310; the spec then asserts "connections to one remote browser = 1" under `WGW_TRAFFIC_ENFORCE=1`; `packages/apps/src/lib/rtc/README.md` describes the home room, riders and room frames; the Meet lead is asked for one recount of the #3023 10-person call with test users that share several Teams (expected 9 presence + 9 call). Q1 and Q3 are answered with those numbers.
- **Verify with:** `WGW_TRAFFIC_ENFORCE=1 pnpm --dir packages/apps exec playwright test -c playwright.traffic.config.mjs e2e/traffic-shared-teams.spec.ts` and `pnpm run check:agent-docs`
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI, then a failing feature test (`PresenceLinkKeyTest`), then the implementation, then `composer done-gate`.
- [ ] Pure lib: Vitest on the pair table and the envelope, including both privacy checks, the dialer rule, the home choice, old-client rows, and a home room that disappears.
- [ ] Sessions: Vitest on `presence-rtc-session` and `team-presence-session` with fake meshes: rider send and receive, events on home open and close, poll cadence of a rider room.
- [ ] e2e `presence-shared-link.spec.ts`: two browsers in 6 shared Teams hold 1 connection; chat and a room wake of a rider Team arrive; leaving a rider Team keeps the link; leaving the home Team redials once and presence returns; a user in only one of the Teams gets nothing of the others; server switch off gives one link per room; an old-client stand-in (no `room_share`) gets one link per room.
- [ ] Like the user: a reload mid-state, a second window (follower), a cold browser on first visit, and Safari through safaridriver for the two-browser case.
- [ ] Measurement: chunk M before, chunk V after, same spec, same machine state.

## Risks

- **A privacy bug leaks across Teams.** Both checks are pure functions with their own tests, plus an e2e with a user in one Team only.
- **Shared kernel.** The initiator hook is in code calls run on. It is unset for Meet and collab, and the Meet lead reviews chunk C.
- **All shared rooms depend on one link.** When it drops, presence for every shared room with that person is away until it is back. Today those links share one network path and tend to fail together anyway. The bell falls back to its regular interval meanwhile.
- **Mixed builds.** A cached old client next to a new one: the capability keeps that pair on today's behaviour. The e2e covers it.
- **File ceiling.** `peer-mesh.ts` cannot grow; chunk C must be line-neutral there.
- **The numbers are estimates** until chunk V. The connection count follows from the design; the minute-1 total depends on how rider rooms poll, which chunk D must hold to the "alone" level.
- **Not part of this work, noted:** `deletePeersForBrowser` has no owner filter. It stays harmless as long as the raw browser id is never exposed; an owner filter would be a small hardening Task of its own.

## Doc updates (only if user wants)

- `docs/realtime-capacity.md`: connections per pair and the minute-1 numbers (chunk V).
- `packages/apps/src/lib/rtc/README.md`: home room, riders, room frames (chunk V).

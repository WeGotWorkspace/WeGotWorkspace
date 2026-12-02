Source: ad-hoc
Goal: WeGotWorkspace/Product#77

# Peer-link signaling: set up a mesh connection over a link that already exists

Proposed Epic, not filed yet: the Epic and Task texts are in [tasks.md](./tasks.md) for the product lead to read first. When the Epic is filed, this folder is renamed to `<epic>-peer-link-signaling/` and the `Source:` line gets the Epic number and body-hash.

Measured on the spike branch `spike/meet-peer-signal` (prototype, not for main). Raw numbers, harness and the full report: the spike note `spike-meet-peer-signal.md` (session notes, not in the repo); the tables that matter are copied below.

## Goal

Today every call link's offer, answer and ICE candidates go through PHP (`POST /rooms/{room}/events`), and both sides poll PHP to receive them. Each person already in a call pays about 5 to 6 requests per newcomer, so a meeting that starts with everyone joining in the same minute crosses the shared-host ban (about 60 requests per minute per IP) from 8 to 10 people.

Team members in a call already hold a **presence data channel** to each other (the Team presence mesh, room `p_<team>`). Docs collab already rides on it instead of dialing (`collab-reuse-envelope.ts`). This work carries the call's offer, answer and ICE over that channel too. PHP keeps what only a server can do: the join, the roster, the room cap, the lobby, relay credentials, chat and host control. A pair with no presence link, or whose answer does not arrive in time, uses PHP exactly as today.

With that, the room cap default goes from 6 to 12.

**Shared by default.** The piece is built once in `src/lib/rtc`, for every mesh, not inside Meet. A mesh only declares that it uses it (one option on `createRtcSession`); Meet is the first mesh that turns it on. See [Shared piece in `src/lib/rtc`](#shared-piece-in-srclibrtc) and [Other suite meshes](#other-suite-meshes).

## Measured numbers

Audio-large harness, own stack (php-fpm on MariaDB), every person a headless browser, audio only, joining 3 s apart. "Join-minute requests" = requests one browser sends in the 60 s after the first join, all endpoints. "Call room" = the call's own `GET/POST /rooms/{room}/events`.

| Run | People | Join-minute requests per browser (median / max) | Call room (median / max) | All audio (median / max) | Relay asks | Signals over link / PHP / fallbacks |
|---|---|---|---|---|---|---|
| today | 6 | 50 / 57 | 30 / 35 | 3.6 s / 4.9 s | 7 | — |
| A + A2 | 6 | 26 / 29 | 8 / 11 | 1.3 s / 1.4 s | 0 | 60 / 0 / 0 |
| today | 10 | 72 / 81 | 46 / 52 | 4.4 s / 6.0 s | 16 | — |
| A + A2 | 10 | pending | | | | |
| today, A + A2 | 12, 15 | pending | | | | |
| today, A + A2, 8 s apart | 15 | pending | | | | |

A three-person smoke run of A alone sent every signal over the link, audio in about 1.2 s.

Where the 50 requests of a member went at 6 people (today, per browser): call room GET 10, push read 10, call room POST 10, chat POST for media state 6, presence GET 5, meeting GET 3, relay 1, participants 1, other 4. A removes the call room POSTs between linked people and most of the call room GETs (the cadence slows when every peer is linked); A2 removes the 6 media-state posts.

The "today" numbers match the earlier spike (51 / 57 at 6). Runs at 10+ with A and all runs at 12 and 15 are still to come: the Mac slept during the series; the void runs are listed in the spike note and are not used here.

## Chosen variants

- **Variant A (build):** offer, answer and ICE between two people who share a live presence link go over that link, end to end, in an `rtc-signal` envelope next to `collab-reuse`. Fallback to PHP per pair.
- **A2, media state on the call channel (build, with A):** today every browser posts its mic/camera state as an HTTP chat message **each time a peer connects** (`onPeerConnected`), which also rings every other member. Instead, send that state to the new peer only, on the call's own data channel (`meet`, id 1). Own join and own toggles still post once over HTTP, so a client without A2 sees the same state.
- **Variant S, a peer forwards signaling for people without a presence link (later, sketched):** for guests, members of another Team, and calls in a follower tab. Needs a server-attested certificate fingerprint on the roster so the forwarding peer cannot sit in the middle. Sketch in [plan.md](./plan.md#considered).
- **Variant M, media on the presence connection (not now):** halves the connection count (28 → 14 at 15 people) but couples two lifecycles that are separate on purpose. Revisit after the real-phone measurements (#2466).

## Non-goals

- A media server (SFU), or any server that relays media.
- Moving the join, the roster, the room cap, the lobby (knock and admit), relay credentials, chat, mute, end or admit off PHP. A data channel never carries a command.
- Signaling for guests and non-Team members over a peer (that is variant S, a separate Task).
- Changing the presence mesh itself (its room, its 32-peer cap, its cadence).
- Changing how Docs collab reuses the presence link.

## Affected packages

- `packages/apps`: `src/lib/rtc/session/` (envelope, link registry, signaling-client wrapper, poll cadence hook, relay wait), `src/presence-core/src/` (route the envelope), `src/meet-core/src/` (sender and receiver rules, media state frame), `e2e/`.
- `packages/api`: only the default room cap (`RtcSettingsService::DEFAULT_MEET_MAX_PEERS`) and its admin copy; no new route, no OpenAPI change for A and A2. Variant S adds a roster field (OpenAPI change) in its own Task.
- `docs/`: `docs/realtime-capacity.md` (join budget per newcomer, new cap), Meet admin help for the cap.

## Shared piece in `src/lib/rtc`

- **Envelope and registry** (`rtc-session/peer-link-signal-envelope.ts`, `principal-link-registry.ts`): parse, size limit, per-link rate limit, fan-out to every link of a user, listeners keyed by `(channel, room)`.
- **Mesh port** on `RtcPeerMesh`: before an offer, answer or ICE send, ask the port; the port sends over a link or says "use HTTP". Inbound frames enter the same handlers an HTTP poll row uses (`mesh-sdp-exchange.ts`), in order per sender. The answer wait, the PHP fallback, the duplicate-offer rule and the poll-cadence hook live here, once.
- **Receiver checks 1 to 3 and 5** (security model) are generic: they only need the mesh's own server roster and the link's server roster. Check 4 (admission) is a hook the app declares: Meet passes its lobby gate; collab passes its roster `access` rule.
- **What an app writes:** `createRtcSession({ …, peerLinks: { admit: (peer) => boolean } })`. Nothing else. No app parses envelopes or runs timers.

## Other suite meshes

All suite meshes go through `createRtcSession` (`lib/rtc/session/create-rtc-session.ts`): Meet (`channel: "meet"`), Docs and Sheets collab (`channel: "collab"`, Sheets uses the Docs collab session), and Team presence (`channel: "principal"`). The `chat` and `slides` channel names exist in the type but no mesh uses them today.

| Mesh | Today | With the shared piece | Saves |
|---|---|---|---|
| **Meet call** | Every pair dials over PHP. | Team pairs signal over the presence link. | About 5 to 6 PHP requests per member per newcomer, measured (above). |
| **Docs / Sheets collab** | Team pairs already **skip the dial**: the document rides on the presence link (`collab-reuse`). A dial over PHP happens only when reuse ends: no ack within 1.5 s, the link drops, or the peer is not linked yet. | That fallback dial signals over the presence link when one is open (for example, a reuse that was refused or timed out while the link is still up). | Small: one dial (about 5 requests per side) per reuse fallback. Most collab pairs already cost nothing. People who share a document but no Team have no link, so this does not help them (variant S would). |
| **Team presence** | Every pair in a Team dials over PHP when the app opens. The earlier spike measured 160 to 308 requests per client in the minute everyone opens the app (6 to 15 people), the largest burst it saw. | A newcomer has no presence link yet, so plain variant A cannot help. With variant S (a linked member forwards), the newcomer dials one member over PHP and the rest through that member. | The biggest win of all, but only with S. Also: a pair that shares two Teams dials a presence link in each Team room today; the second dial could signal over the first link (variant A), saving one dial per shared pair per extra shared Team. |

So: Meet benefits now, presence benefits most once S exists, collab gains a little.

## Wire format: the `rtc-signal` envelope

Sent on the presence data channel (label `presence`), multiplexed like `collab-reuse`. The spike used `kind: "meet-signal"`; the shared piece adds `channel` so every mesh uses one kind:

```json
{ "v": 1, "kind": "rtc-signal", "channel": "meet", "room": "chat-…", "from": "<peer id>", "to": "<peer id>", "type": "offer", "payload": { "type": "offer", "sdp": "…" } }
```

| Field | Rule |
|---|---|
| `v` | Exactly `1`. Other versions are ignored. |
| `kind` | Exactly `"rtc-signal"`. |
| `channel` | The mesh: `meet`, `collab` or `principal`. A receiver hands the frame only to a mesh of that channel. |
| `room` | The mesh's room id. A tab with no mesh in that room ignores the frame. |
| `from` | The sender's peer id in that room. Only a claim: the receiver checks it against its own roster for that room (security model). |
| `to` | The receiver's peer id in that room. Other tabs of the same user drop it. |
| `type` | `offer`, `answer` or `ice`. Anything else is dropped (`bye`, chat and control never travel here). |
| `payload` | Exactly what the PHP route would carry: a session description, or `{candidates:[…]}` for ICE. |

- Size limit: the serialized envelope is at most 32 KB; a larger one is dropped before parsing. A video SDP is a few KB.
- Old clients: `parsePresenceEnvelope` ignores unknown kinds, so a client without this feature drops the frame; the sender then falls back after the answer wait.

## Fallback rules (per pair, per call)

1. **Send over the link only when** the roster row of `to` carries a `user`, and this tab's link registry holds an open presence link to that user. Otherwise send over PHP.
2. **Answer wait.** After an offer leaves over the link, the sender waits 2.5 s (spike value; no fallback fired in any clean run) for the answer. No answer: it resends the offer and every ICE batch it sent so far over PHP, and the pair stays on PHP for the rest of the call.
3. **An offer that arrives over PHP** switches that pair to PHP: the answer and later ICE go over PHP too.
4. **The same offer twice** (link, then PHP after a late answer): the receiver resends the answer it already has and does not renegotiate.
5. **A signal from a `from` that is not on this tab's Meet roster yet** (the sender joined after our last poll) waits up to 6 s; meanwhile this tab polls PHP at most once a second. Still unknown after 6 s: dropped. The sender's answer wait covers it.
6. **Always PHP:** join, leave, `bye`, chat, control (mute, end, admit, knock), relay asks, the room roster.
7. **Poll cadence.** A roster peer whose signaling runs over a link counts as linked for the Meet poll cadence (the existing `linkedElsewhere` hook), so the room does not poll at the dialing cadence while a link carries the dial. It falls back to the dialing cadence as soon as the pair is on PHP.

## Security model

**Who may send what over which link.**

- A presence link is a DTLS-authenticated data channel to one browser tab of one account. Which account it is comes from the server: the presence roster row's `user` (`HttpSignalingStore::rosterEntry`), never from the frame. The presence room admits Team members only and re-checks membership on every poll and send.
- Over that link, user U may send `rtc-signal` frames whose `from` is a peer of U in that room. Nothing else: no `bye`, no chat, no control, no relay.

**What the receiver checks before it applies a frame** (all of them, in this order):

1. `room` is the room of this tab's call; `to` is this tab's own Meet peer id.
2. `from` is on this tab's Meet roster (from PHP). If not, wait and poll (fallback rule 5); never ask the sender.
3. The roster `user` of `from` equals the presence roster `user` of the link the frame arrived on. A mismatch drops every queued frame from that `from`.
4. `from` is not a knocker, and this tab is not itself waiting in the lobby (the same gate as `shouldAcceptMeetOffer`).
5. `type` is `offer`, `answer` or `ice`, and the size limit holds.

**What this does and does not change.**

- A member already in the call can send any offer or ICE through PHP today; the link gives them nothing new. A Team member who is **not** in the call cannot get a `from` onto the Meet roster, so check 3 drops their frames.
- PHP stamps `from` from the authenticated peer row. Over the link, the server's Meet roster plus the server's presence roster do the same job: `from` must be a peer of the same account that owns the link.
- Someone removed from the Team: the presence room refuses their next poll and the link closes within one presence cycle. Until then, check 2 and check 3 still require them to be on the Meet roster, which PHP re-checks (#2525 chunk 8).
- Media stays end to end (DTLS-SRTP): the frame carries the same SDP, with the same certificate fingerprints, that PHP would carry. Nobody between the two browsers sees it.
- Hardening, optional chunk: a server-attested certificate fingerprint on the roster (from variant S). With it, even a compromised presence link of user U cannot impersonate another user's media.
- Rate: a receiver applies at most 100 frames per second per link; beyond that it drops and logs. A dial is about 4 to 8 frames.

## Guests and non-Team members

- A guest has no account, so no presence link. A member of another Team, or a person in a direct-message call who shares no Team with you, has no link to you either. All of those pairs use PHP exactly as today (fallback rule 1).
- Cost: each guest newcomer still costs every member about 5 to 6 PHP requests, and a member pays for each guest who joins in the same minute. One guest in a Team call of 11 costs each member about what one newcomer costs today; three guests in one minute bring a member back to roughly today's join minute for those three.
- Variant S removes that cost later (its own Task, after A).

## Multi-tab

- **Several tabs of one user.** Only the cross-window presence leader holds presence links (`presence-store.ts`, #695). The sender sends a frame to every open link of the receiver's user; only the tab whose Meet peer id is `to` applies it. In practice that is the leader tab.
- **Call in a follower tab.** The follower has no links in its own registry, so it sends over PHP (rule 1). A frame **to** a call in a follower tab reaches the leader, which has no call with that `to`, and drops it; the sender falls back after the answer wait. Chunk D proxies `rtc-signal` frames between the leader and the follower over the existing `wgw.principal.tab` BroadcastChannel, so a follower call uses the link too.
- **Two tabs of one user in the same call** (allowed: two browsers of one user are both live). `to` tells them apart.

## Relay

Today a pair asks for relay credentials when ICE has not connected `RELAY_ASK_MS` (2 s) after the dial (`ice-recovery.ts:8`). In the "today" runs most asks are not network trouble: the pair is still waiting for PHP signaling (7 asks at 6 people, 16 at 10, none needed on loopback). With A + A2 at 6 people every pair connected in about 1.3 s and there were **0** relay asks.

So the first fix for early relay asks is A itself, not a longer wait. Whether a longer wait still helps at 12 to 15 (where some pairs fall back to PHP) is open: the runs `today` and `A + A2` at 15 with `RELAY_ASK_MS` 5 s are pending. Chunk C keeps 2 s unless those runs show relay asks with A at 12 or more people; then it raises the wait to 5 s for pairs that signal over PHP only.

## Room cap

Default 6 today (`RtcSettingsService.php:23`, range 2 to 15). Proposed default after A, A2 and C are on main: **12**, if the harness on main shows no member above 60 requests in the join minute at 12 people joining 3 s apart. At 6 people A + A2 halved the join minute (50 → 26) and cut the call room traffic to a quarter (30 → 8); the 12-person run is still pending, so the number 12 is a proposal until then. The maximum stays 15; 15 is for "conditions are good" (Product#77) and is not the default.

## Later / out of scope

- Variant S (forwarding through a linked peer, for guests, other Teams and the presence bootstrap) and variant M (media on the presence connection): see [plan.md](./plan.md#considered).
- Start a call from a document (Docs/Sheets), reusing the doc's collab links. Only an idea; not designed here.

## Edge cases

- A presence link closes while an offer is in flight: the answer wait falls back to PHP.
- A Team with more than 32 online members: the presence room is full for some, so those pairs use PHP.
- Two users who share several Teams: the link registry already picks one room per user (`team-principal-links.ts`); the envelope rides on that link.
- An ICE restart (network change) sends a new offer: it goes over the link when the link is up, else PHP; the same answer wait applies.
- A browser without the feature (old build) on the other side: frames are ignored, the answer wait falls back. Mixed calls work, slower by one answer wait per pair.
- A late join hint and a link frame race: the receiver waits for its roster (rule 5).

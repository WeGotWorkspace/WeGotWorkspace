Source: #2540 (body-hash: f1b86b71)
Goal: WeGotWorkspace/Product#77

# Peer-link signaling: set up a mesh connection over a link that already exists

Proposed Epic, not filed yet: the Epic and Task texts are in [tasks.md](./tasks.md) for the product lead to read first. When the Epic is filed, this folder is renamed to `<epic>-peer-link-signaling/` and the `Source:` line gets the Epic number and body-hash.

Measured on the spike branch `spike/meet-peer-signal` (prototype, not for main). Raw numbers, harness and the full report: the spike note `spike-meet-peer-signal.md` (session notes, not in the repo); the tables that matter are copied below.

## Goal

Today every call link's offer, answer and ICE candidates go through PHP (`POST /rooms/{room}/events`), and both sides poll PHP to receive them. Each person already in a call pays about 5 to 6 requests per newcomer, so a meeting that starts with everyone joining in the same minute crosses the shared-host ban (about 60 requests per minute per IP) from about 8 people (spike: 81 at 10, 117 at 15 for the worst browser).

Team members in a call already hold a **presence data channel** to each other (the Team presence mesh, room `p_<team>`). Docs collab already rides on it instead of dialing (`collab-reuse-envelope.ts`). This work carries the call's offer, answer and ICE over that channel too. PHP keeps what only a server can do: the join, the roster, the room cap, the lobby, relay credentials, chat and host control. A pair with no presence link, or whose answer does not arrive in time, uses PHP exactly as today.

With that, the room cap default goes from 6 to 12.

**Shared by default.** The piece is built once in `src/lib/rtc`, for every mesh, not inside Meet. A mesh only declares that it uses it (one option on `createRtcSession`); Meet is the first mesh that turns it on. See [Shared piece in `src/lib/rtc`](#shared-piece-in-srclibrtc) and [Other suite meshes](#other-suite-meshes).

## Measured numbers

Audio-large harness, own stack (php-fpm on MariaDB), every person a headless browser on one machine, audio only. "Join-minute requests" = requests one browser sends in the 60 s after its join, all endpoints. "Call room" = the call's own `GET/POST /rooms/{room}/events`. "Today" = main as it is; "A" = signaling over the presence link; "A + A2" = A plus media state on the call data channel.

**People joining 3 s apart**

| People | Version | Join-minute requests per browser (median / max) | Call room (median / max) | All audio (median / max) | Relay asks |
|---|---|---|---|---|---|
| 6 | today | 50 / 57 | 30 / 35 | 3.6 s / 4.9 s | 7 |
| 6 | A | 33 / 37 | 14 / 17 | 1.3 s / 1.3 s | 0 |
| 6 | A + A2 | 26 / 29 | 8 / 11 | 1.3 s / 1.4 s | 0 |
| 10 | today | 72 / 81 | 46 / 52 | 4.4 s / 6.0 s | 16 |
| 10 | A | 45 / 52 | 20 / 25 | 1.3 s / 2.7 s | 1 |
| 10 | A + A2 | 34 / 41 | 10 / 15 | 1.4 s / 2.6 s | 0 |
| 12 | today | 82 / 94 | 54 / 60 | 4.5 s / 5.6 s | 25 |
| 12 | A | 51 / 61 | 24 / 29 | 1.4 s / 2.7 s | 1 |
| 12 | A + A2 | **38 / 48** | 12 / 17 | 1.4 s / 2.9 s | 1 |
| 15 | today | 95 / 117 | 64 / 76 | 4.9 s / 6.3 s | 44 (11 refused, 429) |
| 15 | A | 58 / 70 | 28 / 35 | 1.6 s / 3.3 s | 3 |
| 15 | A + A2 | 42 / 54 | 13 / 20 | 1.6 s / 3.4 s | 2 |

**15 people joining 8 s apart**

| Version | Join-minute requests per browser (median / max) | Call room (median / max) | All audio (median / max) | Relay asks |
|---|---|---|---|---|
| today | 86 / 104 | 58 / 71 | 3.6 s / 4.4 s | 36 |
| A | 57 / 62 | 27 / 32 | 1.8 s / 3.4 s | 5 |
| A + A2 | 35 / 38 | 12 / 13 | 1.6 s / 2.4 s | 0 |

**15 people, 3 s apart, relay wait 5 s instead of 2 s**

| Version | Join-minute requests per browser (median / max) | All audio (median / max) | Relay asks |
|---|---|---|---|
| today | 93 / 112 | 4.7 s / 6.1 s | 0 |
| A + A2 | 42 / 54 | 1.6 s / 3.2 s | 0 |

What the numbers say:

- **Every pair connected in every run** (60 to 420 connections per run, 0 failures, everyone heard everyone). With A, every offer, answer and ICE batch went over the link: 0 sent to PHP, 0 rejected. One pair in the 8 s run fell back to PHP after the answer wait and connected; nothing else fell back.
- **A + A2 stays under the shared-host limit (60 per minute) at 15 people**, with the worst browser at 54. Today the worst browser passes 60 from about 8 people, and at 15 the relay limit starts refusing asks.
- **Audio for everyone in about 1.5 s instead of 4.5 s**, at every size.
- **What is left** per browser at 15 (A + A2): push reads 19 (34 at 8 s apart), call room GET 8, presence GET 8, meeting GET 3, other 4. The push reads are the doorbell, not signaling; they are the next thing to look at, outside this work.
- Per browser at 6 today, for reference: call room GET 10, push read 10, call room POST 10, chat POST for media state 6, presence GET 5, meeting GET 3, relay 1, participants 1, other 4. A removes the call room POSTs and half the GETs; A2 removes 5 of the 6 media-state posts.

Limits of these numbers: one machine, loopback network, audio only, everyone in one Team with an open presence link. Real networks add latency (so more relay asks) and real calls have guests (who stay on PHP). The "today" numbers match the earlier spike (51 / 57 at 6). Two runs were voided because the machine slept; the spike note lists them.

## Chosen variants

- **Variant A (build):** offer, answer and ICE between two people who share a live presence link go over that link, end to end, in an `rtc-signal` envelope next to `collab-reuse`. Fallback to PHP per pair.
- **A2, media state on the call channel (build, with A):** today every browser posts its mic/camera state as an HTTP chat message **each time a peer connects** (`onPeerConnected`), which also rings every other member. Instead, send that state to the new peer only, on the call's own data channel (`meet`, id 1). Own join and own toggles still post once over HTTP, so a client without A2 sees the same state.
- **Variant S, a peer forwards signaling for people without a presence link (later, sketched):** for guests, members of another Team, and calls in a follower tab. Needs a server-attested certificate fingerprint on the roster so the forwarding peer cannot sit in the middle. Sketch in [tasks.md](./tasks.md#later-variant-s-and-variant-m).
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
2. **Answer wait.** After an offer leaves over the link, the sender waits 2.5 s (spike value; across 17 runs one pair fell back, and it connected) for the answer. No answer: it resends the offer and every ICE batch it sent so far over PHP, and the pair stays on PHP for the rest of the call.
3. **An offer that arrives over PHP** switches that pair to PHP: the answer and later ICE go over PHP too.
4. **The same offer twice** (link, then PHP after a late answer): the receiver resends the answer it already has and does not renegotiate.
5. **A signal from a `from` that is not on this tab's Meet roster yet** (the sender joined after our last poll) waits up to 6 s. Waiting frames do not start polls of their own: they pull the next regular roster poll forward, at most once per poll cycle and never faster than once a second. Still unknown after 6 s: dropped. The sender's answer wait covers it. Bounds per link: at most 2 unknown senders and 16 frames wait at once; anything beyond that is dropped and logged. So a Team member who sends frames with made-up `from` ids cannot raise this tab's poll rate above its normal cadence, nor fill its memory.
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
- Unknown senders: at most 2 waiting senders and 16 waiting frames per link, and waiting never adds polls beyond the regular cadence (fallback rule 5).

## Guests and non-Team members

- A guest has no account, so no presence link. A member of another Team, or a person in a direct-message call who shares no Team with you, has no link to you either. All of those pairs use PHP exactly as today (fallback rule 1).
- Cost: each guest newcomer still costs every member about 5 to 6 PHP requests, and a member pays for each guest who joins in the same minute. One guest in a Team call of 11 costs each member about what one newcomer costs today; three guests in one minute bring a member back to roughly today's join minute for those three.
- Variant S removes that cost later (its own Task, after A).

## Multi-tab

- **Several tabs of one user.** Only the cross-window presence leader holds presence links (`presence-store.ts`, #695). The sender sends a frame to every open link of the receiver's user; only the tab whose Meet peer id is `to` applies it. In practice that is the leader tab.
- **Call in a follower tab.** The follower has no links in its own registry, so it sends over PHP (rule 1). A frame **to** a call in a follower tab reaches the leader, which has no call with that `to`, and drops it; the sender falls back after the answer wait. Chunk D proxies `rtc-signal` frames between the leader and the follower over the existing `wgw.principal.tab` BroadcastChannel, so a follower call uses the link too.
- **Security on the follower path.** The leader is not in the call and has no Meet roster, so it does not run the Meet checks. It forwards each frame together with the **server presence username of the link the frame arrived on**: the username `presence-rtc-session.ts` resolves from the presence roster, never a value from the frame. The follower runs receiver checks 1 to 5 against that username, exactly as the leader would for its own call, and drops a frame that arrives without one. The BroadcastChannel only reaches tabs of the same origin and the same signed-in browser profile, so no other account can inject on it.
- **Two tabs of one user in the same call** (allowed: two browsers of one user are both live). `to` tells them apart.

## Relay

Today a pair asks for relay credentials when ICE has not connected `RELAY_ASK_MS` (2 s) after the dial (`ice-recovery.ts:8`). In the "today" runs most asks are not network trouble (the runs are on loopback): the pair is still waiting for PHP signaling. Asks grow with the call: 7 at 6 people, 25 at 12, 44 at 15, where the relay limit (6 per minute per account, `RtcRoomRateLimiters.php:44`) refused 11.

- **A fixes most of it.** With A + A2 the asks drop to 0 to 2 per run at every size.
- **A 5 s wait removes the rest.** At 15 people with a 5 s wait: today 44 → 0, A + A2 2 → 0, and audio for everyone was not slower (A + A2: 1.6 s median in both).
- **The cost of a longer wait** is on real networks: a pair that really needs the relay hears audio up to 3 s later. Pairs on a link answer in about 1.5 s, so the extra wait only hurts them when the network is the problem.

Decision for chunk C: pairs that signal over PHP (guests, other Teams, fallback) wait 5 s before the relay ask, because their slow start is signaling, not the network. Pairs on a link keep 2 s.

## Room cap

Default 6 today (`RtcSettingsService.php:23`, range 2 to 15). Proposed default after A, A2 and C are on main: **12**. In the spike, A + A2 at 12 people joining 3 s apart kept the worst browser at 48 requests in the join minute, and at 15 at 54, both under the 60 limit. The default is 12 and not 15 because guests stay on PHP: each guest who joins costs every member about what a newcomer costs today. The maximum stays 15, for "conditions are good" (Product#77). Chunk E repeats the 12-person measurement on main before it changes the default.

The cap of 12 is justified for joining and audio only. With many cameras on, the limit is a different one: a sender that many people watch uploads one encode per viewer, so its upload and CPU run out first. This work does not change that; see Later / out of scope.

## Later / out of scope

- Variant S (forwarding through a linked peer, for guests, other Teams and the presence bootstrap) and variant M (media on the presence connection): see [tasks.md](./tasks.md#later-variant-s-and-variant-m).
- Start a call from a document (Docs/Sheets), reusing the doc's collab links. Only an idea; not designed here.
- Many cameras on: a relay-tree (cascade) spike runs separately (`spike-meet-cascade`); a "max cameras on" limit and sender CPU back-off are other options. Sender limits on real phones come from #2466. None of these is designed here.

## Edge cases

- A presence link closes while an offer is in flight: the answer wait falls back to PHP.
- A Team with more than 32 online members: the presence room is full for some, so those pairs use PHP.
- Two users who share several Teams: the link registry already picks one room per user (`team-principal-links.ts`); the envelope rides on that link.
- An ICE restart (network change) sends a new offer: it goes over the link when the link is up, else PHP; the same answer wait applies.
- A browser without the feature (old build) on the other side: frames are ignored, the answer wait falls back. Mixed calls work, slower by one answer wait per pair.
- A late join hint and a link frame race: the receiver waits for its roster (rule 5).

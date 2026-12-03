# Engineering tasks — peer-link signaling

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks **which agent/chunk implements which technical piece** for multitask and worktree handoffs.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

`meet-core` below means `packages/apps/src/meet-core/src/`; `presence-core` means `packages/apps/src/presence-core/src/`; `rtc-session` means `packages/apps/src/lib/rtc/session/`.

## Order

1. Task 1 (chunk A) and Task 2 (chunk B) in parallel.
2. Task 3 (chunk C) and Task 4 (chunk D) after Task 1, in parallel.
3. Task 5 (chunk E) after Tasks 1 to 3 are on main.
4. Variant S is a later Task under the same Epic (text below), not part of this order.

## Chunks

| id | task | owner / agent | skill | key paths | verify command |
|----|------|---------------|-------|-----------|----------------|
| `chunk-a-link-signal` | 1 | builder | workspace | `rtc-session/peer-link-signal-envelope.ts` (new), `rtc-session/peer-link-signal.ts` (new), `rtc-session/principal-link-registry.ts`, `rtc-session/peer-mesh.ts`, `rtc-session/peer-mesh-options.ts`, `rtc-session/mesh-sdp-exchange.ts`, `rtc-session/create-rtc-session.ts`, `meet-core/meet-rtc-session.ts`, `presence-core/presence-rtc-session.ts`, `presence-core/team-principal-links.ts`, `packages/apps/e2e/meet-peer-signal.spec.ts` (new) | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/peer-link-signal.test.ts src/lib/rtc/session/peer-link-signal-envelope.test.ts src/lib/rtc/session/principal-link-registry.test.ts src/presence-core/src/presence-rtc-session.test.ts` and `pnpm --dir packages/apps exec playwright test e2e/meet-peer-signal.spec.ts` |
| `chunk-b-media-state-dc` | 2 | builder | workspace | `meet-core/use-meet-call-session.ts`, `meet-core/meet-rtc-session.ts`, `meet-core/use-meet-rtc.ts`, `meet-core/meet-data-chat.ts` | `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-data-chat.test.ts src/meet-core/src/meet-rtc-session.test.ts` |
| `chunk-c-relay-wait` | 3 | builder | workspace | `rtc-session/ice-recovery.ts` | `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/ice-recovery.test.ts src/lib/rtc/session/mesh-relay.flow.test.ts` |
| `chunk-d-follower-proxy` | 4 | builder | workspace | `presence-core/principal-signal-relay.ts` (new), `presence-core/principal-tab-sync.ts`, `presence-core/presence-store.ts`, `rtc-session/principal-link-registry.ts`, `rtc-session/peer-link-signal.ts` | `pnpm --dir packages/apps exec vitest run src/presence-core/src/principal-signal-relay.test.ts` |
| `chunk-e-cap-12` | 5 | builder | api | `packages/api/app/Services/Rtc/RtcSettingsService.php`, admin Meet settings copy, `docs/realtime-capacity.md`, `packages/apps/e2e/meet-join-budget-measure.spec.ts` (new) | `composer --working-dir=packages/api test -- --filter=RtcSettings` |

## Notes

- Chunk `id` values match `plan.md` chunk IDs.
- The spike code on `spike/meet-peer-signal` is a reference, not a base: it wraps the HTTP signaling client to stay under the `peer-mesh.ts` ceiling and has no tests. Chunk A replaces the wrapper with a port.
- On scope change: update the issue first, then re-sync spec/plan/tasks and the `Source:` body-hash in spec.md.

---

## Proposed issue texts (not filed)

For the product lead to read first. After the go, file the Epic under Goal WeGotWorkspace/Product#77, then the Tasks under the Epic, rename this folder to `<epic>-peer-link-signaling/` and set `Source:`.

### Epic: Joining a Meet call costs the server almost nothing per newcomer

```markdown
## Summary

**What:** When people join a call, their browsers set up the call directly with each other over the link they already have, instead of through our server.
**Who notices:** Teams on shared hosting whose meetings start with everyone joining at once; calls connect faster, and calls of up to 12 people stop hitting the host's request limit.
**If we wait:** Calls stay capped at 6 by default on shared hosting, and a meeting where 8 or more people join in the same minute can get the office blocked by the host.

## Parent goal

WeGotWorkspace/Product#77

## Scope

Team members in a call already hold a presence data channel to each other. Offer, answer and ICE between two such people move from PHP to that channel (variant A), in an `rtc-signal` envelope next to `collab-reuse`. The piece lives in `src/lib/rtc` for every mesh; Meet is the first mesh that declares it. The receiver applies a frame only when the server's Meet roster lists the sender under the same account the presence link belongs to. PHP keeps the join, roster, cap, lobby, relay, chat and control. No answer in time: that pair falls back to PHP. Media state goes to a new peer on the call's data channel instead of an HTTP chat post per connection. Then the default room cap goes from 6 to 12.

Measured (spike, audio only, 3 s apart, join-minute requests per member, median / max): 12 people today 82 / 94, with A + A2 38 / 48; 15 people today 95 / 117, with A + A2 42 / 54. Audio for everyone in about 1.5 s instead of 4.5 s. Relay asks at 15: 44 → 2.

Design and security model: `.agents/specs/<epic>-peer-link-signaling/spec.md`.

## Slices

- [ ] Call signaling over the Team presence link, with PHP fallback
- [ ] Media state on the call data channel
- [ ] Relay wait
- [ ] Calls in a second window use the presence link too
- [ ] Default room cap 12, with the join budget documented
- [ ] Later: guests and other Teams via a peer already in the call (variant S)
- [ ] Later: Docs/Sheets collab declares the shared piece for its fallback dial (small)

## Out of scope

A media server; media on the presence connection (variant M, revisit after #2466); any change to the lobby, chat, host control or the presence mesh; starting a call from a document (Docs/Sheets), reusing the doc's collab links (only an idea).

## Done when

At 12 people joining 3 s apart on shared hosting, no member passes 60 requests in the join minute (harness on main), guests still connect as today, and the default cap is 12.
```

### Task 1: Call signaling over the Team presence link

```markdown
## Summary

**What:** Browsers of Team members set up the call with each other over the link they already have, and only use our server when that link is missing or slow.
**Who notices:** Everyone in a Team call: audio starts faster, and the server sees far fewer requests when a meeting starts.
**If we wait:** Every newcomer keeps costing every person in the call about six server requests, which blocks larger calls on shared hosting.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] Offer, answer and ICE between two people with an open presence link travel in a versioned `rtc-signal` envelope (with `channel: "meet"`) on that link (no `POST /rooms/{room}/events` for them).
- [ ] The receiver applies a frame only if: the room and `to` match its call; `from` is on its Meet roster; the roster `user` of `from` equals the presence roster `user` of the link; `from` is not knocking and this tab is admitted; type is offer, answer or ice; the envelope is at most 32 KB.
- [ ] Frames from one sender apply in order (ICE never before its offer).
- [ ] A frame from a sender not yet on the roster waits up to 6 s, then is dropped. Waiting frames pull the next regular roster poll forward (at most once per poll cycle, never faster than once a second) and add no polls of their own. At most 2 unknown senders and 16 frames wait per link; beyond that they are dropped and logged.
- [ ] A receiver applies at most 100 frames per second per link; beyond that it drops and logs.
- [ ] No answer within 2.5 s: offer and ICE are resent over PHP and the pair stays on PHP. An offer received over PHP switches the pair to PHP. A repeated identical offer gets the existing answer, no renegotiation.
- [ ] Pairs without a link (guests, other Teams, follower tab) signal over PHP exactly as today.
- [ ] A peer carried over a link counts as linked for the Meet poll cadence.
- [ ] Bye, chat, control, relay asks and the roster stay on PHP.
- [ ] The piece lives in `src/lib/rtc`; Meet only passes `peerLinks: { admit }` to `createRtcSession` (its lobby gate). No Meet file parses envelopes or runs the fallback timer.
- [ ] Browser test: a three-person Team call connects with zero offer/answer/ICE sends to PHP; a guest in the same call connects over PHP; a link closed mid-dial falls back.

## Non-goals

Guests over a peer (variant S); calls in a follower tab (Task 4).
```

### Task 2: Media state on the call data channel

```markdown
## Summary

**What:** When someone new connects, your browser tells them directly whether your microphone and camera are on, instead of posting that to the server again.
**Who notices:** Nobody sees a difference in the call; the server gets one request per person instead of one per connection.
**If we wait:** Each newcomer keeps costing every person in the call an extra server request, and each of those requests wakes everyone else.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] When a peer's call data channel opens, this tab sends its media state (mic, camera, screen) to that peer only, on that channel.
- [ ] Own join and own toggles still post once over HTTP.
- [ ] The receiver accepts only `media` control from the data channel, for the connection it arrived on; mute, end, admit and knock are ignored there.
- [ ] No HTTP media post per connected peer.

## Non-goals

Moving any host control off HTTP.
```

### Task 3: Relay wait

```markdown
## Summary

**What:** When a call connection is still being set up through our server, wait a little longer before asking for the relay server.
**Who notices:** Admins with a relay server: fewer relay requests and less relay traffic when a meeting starts.
**If we wait:** Busy meetings keep asking for the relay too early, and some calls run through the relay when they do not need to.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] Pairs that signal over PHP (guests, other Teams, fallback) wait 5 s before the relay ask.
- [ ] Pairs on a presence link keep the 2 s wait.
- [ ] Unit tests cover both paths; the 15-person harness run with Tasks 1 to 3 shows no more relay asks than the spike (2) on loopback.

## Non-goals

Changing relay rate limits or the relay policy (which side asks).
```

### Task 4: Calls in a second window use the presence link too

```markdown
## Summary

**What:** A call in a second browser window also sets itself up over the existing link, instead of falling back to the server.
**Who notices:** People who keep Meet in its own window or installed app window next to the main suite.
**If we wait:** Calls in a second window stay as expensive as today and connect a few seconds slower.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] A follower window registers its Meet peer id with the presence leader over the existing `wgw.principal.tab` BroadcastChannel.
- [ ] The leader forwards `rtc-signal` frames for that peer id to the follower, each with the server presence username of the link the frame arrived on (from the presence roster, never from the frame), and sends the follower's frames on its own links.
- [ ] The follower runs the receiver checks against that username and drops a frame that arrives without one. The leader runs no Meet checks.
- [ ] A follower that gets no leader reply within the answer wait uses PHP for that pair.
- [ ] Leader handoff during a call: pairs fall back to PHP, no audio loss on established connections.

## Non-goals

Moving peer connections between windows.
```

### Task 5: Default room cap 12

```markdown
## Summary

**What:** New installs allow 12 people in a call by default instead of 6.
**Who notices:** Teams that run meetings with 7 to 12 people.
**If we wait:** Larger Teams keep hitting the "call is full" message even though their call would work.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] Default `meet_max_peers` is 12; the range stays 2 to 15; an admin's explicit value is kept.
- [ ] Admin help text says what the cap costs on shared hosting, for members and for guests.
- [ ] `docs/realtime-capacity.md` has the join budget per newcomer.
- [ ] A measurement spec (skipped unless `WGW_MEET_MEASURE=1`) shows no member above 60 requests in the join minute at 12 people joining 3 s apart.

## Non-goals

Separate caps for audio-only people or guests.
```

### Later Task (variant S): guests and other Teams via a peer already in the call

```markdown
## Summary

**What:** A guest or someone from another Team sets up the call with most people through a person who is already connected, instead of through our server.
**Who notices:** Calls with guests or people from several Teams; the server sees fewer requests when they join.
**If we wait:** Each guest who joins keeps costing every person in the call about six server requests.

## Parent Epic or Goal

<epic>

## Acceptance criteria

- [ ] The join carries the browser's call certificate fingerprint; the roster returns it (`fp`); OpenAPI updated.
- [ ] Every call connection of a browser uses that one certificate.
- [ ] A newcomer without links dials one sponsor over PHP (deterministic choice), then sends other signals to the sponsor on the call data channel, which forwards them.
- [ ] The receiver drops any forwarded offer or answer whose `a=fingerprint` does not match the roster `fp` of the claimed sender.
- [ ] A sponsor forwards at most a fixed number of signals per second; beyond that the newcomer falls back to PHP.
- [ ] No answer in time: PHP, as in Task 1.

## Non-goals

Relaying media through the sponsor.
```

## Later: variant S and variant M

#### Variant S: a peer in the call forwards signaling (sketch, not built)

Who it is for: a newcomer with no presence link to some members (a guest, a member of another Team, a follower tab).

1. Newcomer N joins over PHP as today (join, roster, cap). N dials **one** sponsor over PHP: the member with the lowest peer id among those already connected to the most others (deterministic, so every client picks the same sponsor without talking).
2. Once N ↔ sponsor is connected, N sends every other offer/answer/ICE to the sponsor on the **call** data channel (label `meet`), in a `fwd` frame `{t:"fwd", v:1, to, type, payload}`. The sponsor forwards it to `to` over its own call data channel (or presence link) as `{t:"fwd", v:1, from: N, to, type, payload}`. Replies come back the same way.
3. PHP cost for N: join + one dial (≈5 requests) instead of one dial per member. Each member's PHP cost for N: one roster poll after the ring (the dial itself is free).

**Why it needs an anchor the middleman cannot forge.** The sponsor sees every SDP it forwards. If it swaps the `a=fingerprint` line it can put itself in the middle of N ↔ M media (DTLS-SRTP is only as good as the fingerprint the other side believes). So the receiver must check the SDP against something the server vouches for:

- **Server-attested certificate fingerprint (preferred).** Each browser generates one `RTCCertificate` per call (`RTCPeerConnection.generateCertificate`) and uses it for every connection in that call. The join request carries the certificate's SHA-256 fingerprint; PHP stores it on the peer row and returns it in the roster (`fp`). The receiver of a forwarded offer or answer checks every `a=fingerprint` in the SDP against the roster `fp` of the claimed sender, and drops the signal on a mismatch. DTLS then proves end to end that the media peer holds the matching private key. The sponsor can still drop or delay signals (falls back to PHP after the answer wait) or tamper with ICE candidates (the connection fails and falls back), but it cannot read or inject media.
- Signed SDP by the server is not possible without a PHP round trip per signal, which is exactly what S removes. A per-join server signature over `(room, peerId, fp)` is the same as the roster entry above, so the roster check is enough.
- The same `fp` check also hardens variant A: a compromised presence link of user U still cannot impersonate another person's media.

What it takes: join + roster field `fp` (API + OpenAPI), one certificate per call in the mesh dialer (`certificates` in the `RTCConfiguration`), a `fwd` frame in `meet-data-channel.ts` with the same 256-byte style limits (SDP needs a larger limit, about 16 KB), sponsor choice, a per-sponsor forward budget (a sponsor forwards at most N signals per second, so a hostile guest cannot use it as an amplifier), and the fallback timer from variant A. Size: medium to large. Value: guests and cross-Team calls stop costing members PHP requests per newcomer.

#### Variant M: media on the existing presence connection (sketch, not built)

Today a Team member in a call holds two peer connections to every other Team member in the call: the presence connection (data channel `presence`) and the call connection (audio, video, data channel `meet`). At 15 people that is 28 connections per browser.

M adds the call's audio and video transceivers (and the `meet` data channel) to the presence connection instead of dialing a second one. Renegotiation runs in-band on the presence data channel (variant A's envelope).

What it would take:

- **Ownership.** The presence connection belongs to the presence session (cross-window leader, Team room); the call lives in one tab. M only works when the call runs in the leader tab, and when caller and callee share the Team room that the link registry picked for them. Every other pair still needs a call connection, so both code paths stay.
- **Lifecycle.** Leaving the call must not drop presence. m-lines cannot be removed, only set `inactive`; the next call reuses them. A presence reconnect (Team change, leader handoff) must not drop the call; today they are independent.
- **Relay.** The call may need TURN (`relay` ask, forced relay for some networks). An ICE restart with TURN on the shared connection also moves presence onto the relay, which costs server bandwidth for data that does not need it.
- **Per-connection video hints (#2461)** apply per `RTCRtpSender`; they keep working, but the sender list now mixes presence and call state.
- **Stats and failure handling.** `ice-recovery.ts`, the relay asks and the link states are per mesh today. M needs one owner for the shared connection's recovery, or two owners that race.

Gain: half the connections at 15 (28 → 14), faster first audio (no new ICE/DTLS handshake), less memory. The presence connections are data-only and cheap in CPU, so the CPU gain is small on desktop. The gain matters most on phones, which #2466 has not measured yet.

Size: large, and it couples two lifecycles that are separate on purpose. **Not recommended now.** Revisit after #2466 if phones show the connection count (not the media) as the limit.


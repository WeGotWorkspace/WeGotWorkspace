Source: #2546 (body-hash: 36088d54)
Goal: WeGotWorkspace/Product#77

# Forwarded signaling: set up links through a peer that is already connected

Variant S of the #2540 design ([2540 spec](../2540-peer-link-signaling/spec.md), "Chosen variants";
sketch in [2540 tasks](../2540-peer-link-signaling/tasks.md#later-variant-s-and-variant-m)),
widened from Meet to every mesh.

## Goal

Every mesh pair that has no Team presence link signals over PHP today: guests and people from
another Team in a call, outside collaborators in a document, and every pair of the Team presence
mesh itself when the app opens. Each such dial costs both sides about 5 requests (offer, answer,
ICE sends and the polls that fetch them). The presence open burst is the largest burst measured:
160 to 308 requests per browser in the minute a whole Team opens the app (6 to 15 people, #2540
spike).

With this work a peer with no open mesh connection dials **one** peer over PHP, its **anchor**,
and sends every other offer, answer and ICE batch through a peer it is already connected to, on
that mesh's own data channel. The forwarding peer is called the **sponsor** of that signal. PHP
keeps the join, the roster, the room cap, the lobby, relay credentials, chat and control.

The piece is built once in `src/lib/rtc` (shared by default). A mesh only declares a **forward
policy**: who it admits as a forwarded sender and whether this tab offers itself as a sponsor.

**Security is the core of the design.** A sponsor sees the SDP it forwards. If it could swap the
`a=fingerprint` line it could sit in the middle of the media (DTLS-SRTP is only as strong as the
fingerprint each side believes). So every browser joins with one certificate per room, the server
stores that certificate's fingerprint on the peer row and returns it on the roster (`fp`), and a
receiver drops any forwarded offer or answer whose `a=fingerprint` does not equal the roster `fp`
of the claimed sender. DTLS then proves end to end that the other side holds the matching private
key. A sponsor can drop or delay a signal (the pair falls back to PHP), but it can never read or
inject media, and a forwarded frame never carries a command.

## Terms

| Term | Meaning |
|---|---|
| Mesh | One `RtcPeerMesh`: Meet (`meet`), Docs/Sheets collab (`collab`), Team presence (`principal`). |
| Mesh channel | The mesh's own data channel on a pair's connection: `meet` (negotiated id 1) for Meet, `collab` for collab, `presence` for presence. |
| Open peer | A roster peer this tab holds an open mesh channel to. |
| Eligible peer | A roster peer whose roster row carries cap `fwd` and a non-empty `fp`. It must also pass the app's `eligible` veto (Forward policy), so a Meet row with the knock prefix is never eligible, even if it carries `fwd` and an `fp`. |
| Anchor of P | The eligible peer, other than P, that wins the anchor choice for P (below). P's first dial in a room is to its anchor. |
| Sponsor | The open peer a signal is sent through. It forwards the signal to the receiver over its own mesh channel. |
| Forwarded pair | A pair whose offer, answer and ICE travel through a sponsor. |

## How it works

1. Newcomer N joins over PHP as today. The join carries N's certificate fingerprint for this room
   (`fp`) and cap `fwd` when the mesh's policy lets this tab forward (see Forward policy).
2. N dials its anchor A over PHP (or over a presence link when variant A applies). For every other
   roster peer M, N holds its outbound signals until the channel to A opens (at most
   `FWD_ANCHOR_WAIT_MS`, 6 s), then sends them through A. If A's channel does not open in time,
   N sends them over PHP as today. The exceptions are the ones the sponsor-choice rules name: a
   pair where either side is the other's anchor, or where either side is not eligible, stays on
   PHP.
3. A member M that dials N (M is the initiator of the pair) sends its offer through anchor(N) when
   M has an open channel to it. The sponsor holds frames for a peer it is still connecting to for at
   most `FWD_HOLD_MS` (2.5 s), then forwards them or answers with a `nack`.
4. The sponsor stamps `from` with the peer id of the channel the frame arrived on (never a value
   from the frame), checks its forward budget, and forwards to `to` over its own channel to `to`.
5. The receiver runs the receiver checks (below), including the fingerprint check on every offer
   and answer, and applies the frame with the same handlers a PHP poll row uses. The reply picks
   its own route with the same sponsor choice (below), so it usually, but not always, goes back
   through the same sponsor.
6. No answer within `FWD_ANSWER_WAIT_MS` (5 s), or a `nack`: the sender resends that offer and its
   ICE over PHP, and the pair stays on PHP for the rest of the session, exactly like the #2541
   fallback.

PHP cost for a newcomer: join, one dial and the roster polls. Each member's PHP cost for a
newcomer: the roster poll after the doorbell; the dial is free.

## Anchor and sponsor choice

**Anchor choice (deterministic).** For peer P in room R, among the eligible peers Q ≠ P on this
tab's roster, the anchor is the Q with the lowest `cyrb53(R + "\n" + P + "\n" + Q)` (rendezvous
hashing with a small 53-bit string hash that every client computes synchronously; ties break on
the lower peer id). Every client computes the same anchor for P from the same roster without
talking. Different newcomers get different anchors, so no single peer carries every newcomer.
The anchor role is not a security property: a peer that picks its id to become someone's anchor
can only drop or delay signals, which the fallback rules already cover.

Rosters can briefly differ (a peer joined between two polls). Then two clients may disagree about
P's anchor; the sender's choice reaches a sponsor with no channel to the receiver, which answers
`nack`, and that pair falls back to PHP at once. Correctness never depends on agreement.

**Sponsor choice for a signal from S to B** (first match wins):

1. The pair S–B itself is connected (ICE connected or completed and the mesh channel open):
   signal as today (presence link or PHP), never through a sponsor. This covers renegotiation on a
   live connection, such as the relay slot offer (#2562), which receiver check 6 would drop.
2. S holds a presence link that variant A may use for B: send over the link (#2541 unchanged).
3. B is S's anchor, or S is B's anchor, or B or S is not eligible: send over PHP. One exception,
   the **rebuild dial**, skips the anchor clause and goes on to rules 4 to 6, so a stalled anchor
   link is rebuilt through a surviving channel too. A rebuild dial is: on the offering side, the
   new offer the #2947 watchdog sends for a pair that is not connected and the ICE for it; on the
   answering side, the answer and ICE sent in reply to an offer that arrived as a `deliver` frame.
   It is never inferred from "the pair is not connected": a first dial is not connected either,
   and its offer arrives over PHP, so its answer stays on PHP. "B or S is not eligible" still
   sends a rebuild dial over PHP, and every other signal of an anchor pair stays on PHP.
4. S has an open channel to anchor(B), and anchor(B) ≠ S: send through anchor(B).
5. S has an open channel to anchor(S), and anchor(S) ≠ B: send through anchor(S).
6. S has open channels to other eligible peers Q ≠ B: send through the Q with the lowest
   `cyrb53(room + "\n" + B + "\n" + Q)` among them (the anchor hash with P = B), so senders that
   share open peers pick the same remaining sponsor for B.
7. S has no open channel at all and anchor(S) is still connecting: hold (step 2 of How it works).
8. Otherwise: PHP.

Step 4 serves members dialing a newcomer (the newcomer's anchor is the one peer it surely
reaches). Step 5 serves the newcomer (its only open channel is its anchor). Step 6 serves a peer
rebuilding links after a stall whose anchors are among the stuck links: any link it kept can carry
the rebuild offers.

## Wire format: the `fwd` frame

Sent as a JSON message with the mesh's own framing (`sendJsonTo`: the mesh channels carry binary
frames with a JSON header, and drop a bare JavaScript string). The receiver takes it off by the
decoded JSON's `t === "fwd"`. One frame kind, three operations, version 1:

```json
{ "t": "fwd", "v": 1, "op": "send",    "to": "<peer id>", "type": "offer", "payload": { "type": "offer", "sdp": "…" } }
{ "t": "fwd", "v": 1, "op": "deliver", "from": "<peer id>", "to": "<peer id>", "type": "offer", "payload": { … } }
{ "t": "fwd", "v": 1, "op": "nack",    "to": "<peer id>", "reason": "budget" }
```

| Field | Rule |
|---|---|
| `t` | Exactly `"fwd"`. |
| `v` | Exactly `1`. Other versions are dropped (a future version gets a new cap). |
| `op` | `send` (sender to sponsor), `deliver` (sponsor to receiver), `nack` (sponsor to sender). |
| `to` | The receiver's peer id in this mesh's room. |
| `from` | Only on `deliver`: the peer id of the channel the sponsor got the `send` on. A `send` that carries `from` is dropped. |
| `type` | `offer`, `answer` or `ice`. Anything else is dropped (`bye`, chat, control, relay never travel here). |
| `payload` | Exactly what the PHP route would carry, link tags (#2947) included. |
| `reason` | Only on `nack`: `budget`, `no-route`, `hold-timeout`, `too-large`. |

- The room is implicit: a mesh channel belongs to one mesh in one room.
- Size limit: a serialized frame is at most 32 KB (`FWD_MAX_BYTES`), the same as the `rtc-signal`
  envelope; a larger one is dropped before parsing. A video SDP is a few KB.
- The shared piece takes `t:"fwd"` frames off the mesh channel before the app's own handler sees
  them (Meet's `onMeetData`, the data binding's `onMessage` for collab and presence), so no app
  parses them.
- A peer advertises cap `fwd` only when it can both forward and receive forwarded frames. A sender
  never sends a `fwd` frame to a peer without that cap, so an older build never sees one.

## Forward budget (sponsor side)

A sponsor forwards at most:

- 20 frames per second over all senders, with bursts up to 40 (`FWD_BUDGET_PER_S`,
  `FWD_BUDGET_BURST`, token bucket);
- 8 frames per second from one sender, bursts up to 16 (`FWD_SENDER_PER_S`, `FWD_SENDER_BURST`);
- 16 held frames per target and 64 held frames in all, each held at most `FWD_HOLD_MS`.

Beyond any limit it drops the frame and sends a `nack` (at most one `nack` per sender and target
per second). The sender then moves that pair to PHP at once. A dial is about 4 to 8 frames, so the
budget lets a sponsor carry about three dials a second while a hostile peer cannot use it as an
amplifier: one `send` produces at most one `deliver`, never more.

## Receiver checks

Before it applies a `deliver`, the receiver checks all of these, in this order. The cheap shape
checks run first, so a malformed frame never enters the roster wait queue:

0. **Shape and rate.** `op` is `deliver`, `type` is `offer`, `answer` or `ice`, and the size limit
   holds. The receiver applies at most 100 `deliver` frames a second per sponsor channel
   (`FWD_RECEIVE_PER_S`, a token bucket counted here, before fingerprint parsing and apply); the
   rest is dropped. The sponsor's forward budget runs in the sponsor's own client, which a hostile
   sponsor does not run, so the receiver needs its own cap.
1. The mesh declared forwarding; the frame arrived on the open mesh channel of a roster peer R
   (the sponsor); `to` is this tab's own peer id.
2. `from` ≠ R and `from` ≠ this tab. `from` is on this tab's roster. If it is not yet, wait for the
   roster with the #2540 rule 5 bounds (6 s, at most 2 unknown senders and 16 frames per sponsor,
   no polls beyond the regular cadence), then drop.
3. The roster row of `from` carries cap `fwd` and an `fp`. Without `fp` nothing forwarded from that
   peer can be checked, so it is dropped.
4. The app admits `from` (the forward policy's `admit`: Meet's lobby gate, collab's roster access
   rule).
5. **Fingerprint check.** On `offer` and `answer`: the SDP holds at least one `a=fingerprint` line,
   and every `a=fingerprint` line (session and media level) is `sha-256` and equals the roster
   `fp` of `from` (hex compared case-insensitively). A mismatch drops the frame, logs
   `fwd-fingerprint-mismatch` with the sponsor's id, and stops using that sponsor for this pair.
6. **No takeover.** A forwarded `offer` is dropped when this tab's link to `from` is connected (ICE
   connected or completed and the mesh channel open). A forwarded `ice` batch applies only to a
   connection to `from` that is not connected and whose link tag matches (#2947). A sponsor
   therefore cannot tear down a working connection with a forged "newer" offer. Trickled ICE
   that arrives after the link connected is dropped too; that is harmless (the pair already has a
   working candidate pair), not a bug.

Frames of one sender apply in order (one chain per `from`, as in #2541).

## Certificate fingerprint (`fp`)

- **Client.** Before the join, the mesh generates one certificate:
  `RTCPeerConnection.generateCertificate({ name: "ECDSA", namedCurve: "P-256" })`. Every
  `RTCPeerConnection` of that mesh session uses it (`certificates: [cert]` in the
  `RTCConfiguration`), so every connection of this browser in this room presents the same
  fingerprint. The fingerprint comes from `cert.getFingerprints()` (`sha-256`); where a browser
  lacks that method, from the `a=fingerprint` line of a throwaway local offer made with the same
  certificate. A rejoin with the same peer id (guest admit rename) keeps the certificate. A new
  join (reload, second tab) makes a new one. Certificates are never stored or reused across rooms,
  so `fp` cannot link one person across rooms.
- **Join.** The join body gains `fp`: `"sha-256 AB:CD:…"` (algorithm, space, 32 colon-separated
  upper-case hex bytes). All three join routes (Meet, collab, presence) accept it.
- **Server.** `RtcCertFingerprint::normalize` accepts only that exact shape (`sha-256`, 32 bytes);
  anything else is stored as empty, never as free text. It is written only by the peer's own join
  (`upsertPeer` facts, like `net` and `caps`); no other route can change it. The roster entry
  carries `fp` when non-empty, and the roster signature includes it.
- **OpenAPI.** `fp` on the shared join request schema (used by all three join routes) and on the
  roster peer schema; cap `fwd` in the caps enum (`RtcPeerCaps::KNOWN`).
- **Variant A hardening.** The #2541 receiver also runs check 5 on link frames when the sender's
  roster row has an `fp`. A frame from a peer without `fp` (older build) is checked as today.

## Forward policy (what a mesh declares)

```ts
createRtcSession({
  …,
  forward: {
    admit: (peerId) => boolean,   // receiver check 4
    advertise?: () => boolean,    // read on every join; default true
    eligible?: (peer) => boolean, // the app's veto on a roster row; default true
  },
});
```

A mesh that declares `forward` advertises cap `fwd` on every join where `advertise()` is true: it
forwards for others and accepts forwarded frames. Meet's `advertise` is false while the join name
is a lobby knocker, so the knock join leaves `fwd` out and the admit rejoin adds it; a knocker's
row is never eligible and never becomes anyone's anchor. The roster is the server's, but a client
can still send `fwd` on a knock join, so two more rules close that: the Meet server drops cap
`fwd` from a join whose name carries the knock prefix (`__wgw_knock__:`), and Meet's `eligible`
excludes a roster row with that prefix (the same rule as `shouldConnectMeetPeer`), in anchor and
in sponsor choice. While this tab does not advertise `fwd` it neither forwards nor accepts `fwd`
frames. Without `forward` the mesh neither advertises `fwd` nor accepts `fwd` frames (and still
sends `fp`, which costs nothing). No app parses frames, runs timers or touches certificates.

| Mesh | `admit` | Who gains |
|---|---|---|
| Meet | the lobby gate (`shouldAcceptMeetOffer`: no knocker as sender) and false while this tab waits in the lobby (`shouldHandleRtcSignals`); `advertise` false while knocking; `eligible` excludes knock-prefixed rows | guests, members of another Team, a call in a follower tab |
| Team presence (`p_<team>`) | every roster peer (the room admits Team members only) | the open-the-app burst: a newcomer dials one member over PHP |
| Docs/Sheets collab (`f_…`) | the peer is on the roster (`isRosteredPeerId`; `accessForPeerId` returns `read` for an unknown id, so it is not the predicate) | guests (#2840) and outside collaborators (#2841), who have no presence link |

Every peer that declares `forward` may sponsor, guests included: the fingerprint check makes the sponsor's identity irrelevant for
media safety, and a guest who drops frames only slows a pair down to PHP.

## Rebuild after a stall

#2947 added connection tags and a rebuild watchdog: a pair that stays stuck gets a new connection
and a new offer. With this work that offer takes the sponsor route (rule 4, 5 or 6) when this tab
still holds an open channel to any eligible peer, and PHP otherwise. That holds for an anchor pair
too: the whole rebuild dial (offer and ICE, and the answer and ICE in reply) skips rule 3's anchor
clause. Rule 6 matters here: the anchors of the stuck peers may be among the stuck links, and the
offer still goes through any link the tab kept. In the 2026-12-18 phone round the iPhone kept 4 of 10 call links while 6 stayed
stuck: those 6 offers would go through the 4 links it kept. Receiver check 6 lets the forwarded offer through, because the receiver's link to
the stalled peer is not connected either. If the receiver still believes the old link is connected
(one-sided stall), the forwarded offer is dropped and the sender's answer wait falls back to PHP,
where the #2947 rules apply as today.

## Security model

| Threat | Why it fails |
|---|---|
| The sponsor swaps `a=fingerprint` to put itself in the middle | Check 5: the fingerprint must equal the server-stored `fp` of `from`. |
| The sponsor keeps the fingerprint but answers itself | DTLS fails: the sponsor lacks the private key behind `fp`. The pair fails and rebuilds or falls back. |
| The sponsor forges `from` | `from` must be on the server roster with an `fp`; any SDP it forges fails check 5 or DTLS. |
| The sponsor injects ICE candidates pointing at itself | It can pass ICE checks (it saw the ICE credentials) but not DTLS. Worst case a failed connection, the same as dropping frames. Check 6 refuses ICE for a connected link. |
| The sponsor injects a "newer" offer to break a working link | Check 6: forwarded offers never replace a connected link. |
| The sponsor replays an old offer or answer | Link tags (#2947): older connections are ignored. |
| A peer registers someone else's `fp` | It gains nothing: receivers compare against the claimed sender's own row, and a duplicate `fp` on the attacker's row only makes its own connections unverifiable. |
| A forwarded frame carries a command (bye, mute, end, admit, relay) | `type` allows offer, answer, ice only; the sponsor and the receiver both drop anything else. |
| A hostile sender floods a sponsor | The forward budget caps output at one `deliver` per accepted `send` and 20 a second in all; the rest gets `nack`. |
| A hostile sponsor floods a receiver | Check 0: the receiver applies at most 100 `deliver` frames a second per sponsor channel (its own token bucket, counted before parsing the SDP), and the waiting bounds of check 2 apply per sponsor channel. |
| A knocker or someone without document access gets an offer applied | Check 4 (the app's admission rule) and the server roster (check 2). |
| Tracking a person across rooms by `fp` | A new certificate per join, never stored. |

What a sponsor does see: the SDP of pairs it forwards (codecs, ICE candidates). It is a peer in the
same room and already connects to both sides directly, so it learns no address it does not already
have. Relay credentials never appear in an SDP.

## Fallback rules (per pair, per session)

1. Route per signal: the sponsor choice above.
2. Answer wait: an offer sent through a sponsor waits `FWD_ANSWER_WAIT_MS` (5 s: the sponsor hold
   of 2.5 s plus the #2541 answer wait of 2.5 s) for its answer. None: resend the offer and its ICE
   over PHP, and the pair stays on PHP.
3. A `nack` for a pair moves it to PHP at once, with the same resend.
4. An offer that arrives over PHP moves the pair to PHP (as #2541).
5. A pair whose receiver check 5 failed stays off that sponsor; the next signal takes the next rule
   or PHP.
6. Always PHP: join, leave, `bye`, chat, control, relay asks, the roster.
7. Poll cadence: a forwarded pair counts as linked for the poll cadence (`linkedElsewhere`), as a
   link-carried pair does today; it returns to the dialing cadence once on PHP.
8. Relay wait (#2543): a forwarded pair uses the short wait after its answer arrived, and the
   answer wait plus the PHP wait while it waits.

## Measurement

Each mesh step is measured before and after with the #2540 join-budget spec
(`e2e/meet-join-budget-measure.spec.ts`) and the #2292 harness (`e2e/live-tier.mjs`), on the own
stack (php-fpm, MariaDB, production build), and the numbers go into `docs/realtime-capacity.md`:

- presence open burst: N fresh Team members open the app 3 s apart; requests per browser in the
  open minute (6 and 12 people);
- a call with guests: 8 members plus 4 guests joining 3 s apart; join minute per browser, offer,
  answer and ICE sent to PHP;
- a guest editing a document with 4 members: join minute per browser;
- reconnect after a stall: the #2947 e2e (`e2e/meet-reconnect-after-stall.spec.ts`), time to all
  links back and PHP signals sent.

## Non-goals

- Relaying media through the sponsor (that is #2629).
- Moving the join, roster, room cap, lobby, relay credentials, chat or control off PHP.
- Changing the presence mesh's room, 32-peer cap or cadence.
- A forwarded frame for any type other than offer, answer, ice.
- Visible UI. Nothing in this work changes what a person sees.

## Affected packages

- `packages/api`: `fp` column on the three peer tables (migration), `RtcCertFingerprint`, the three
  join services, roster entry and signature, cap `fwd`, OpenAPI, feature tests.
- `packages/apps`: `src/lib/rtc/session/` (certificate, `fwd` frame, forwarder, sponsor choice,
  fingerprint check, send port, recovery route), the three meshes' declarations
  (`meet-core`, `presence-core`, `text-editor-core/docs-collab`), `e2e/`.
- `docs/realtime-capacity.md`.

## Edge cases

- **Browser without `generateCertificate`.** No `fp`, no cap `fwd`: every pair of that browser uses
  PHP or a presence link, as today.
- **Mixed builds.** A peer without cap `fwd` is never sent a `fwd` frame and never chosen as anchor.
- **The anchor leaves before N connects to it.** The anchor wait ends at the next roster without it;
  N recomputes its anchor once and dials the new one; held signals go through it or PHP.
- **The sponsor leaves mid-dial.** Its channel closes; the sender's answer wait falls back to PHP.
- **Everyone joins at once (empty room).** The first joiner has no eligible peer and needs none.
  The second dials the first. Later joiners spread over anchors by the hash.
- **Two Teams' presence rooms.** Each presence room is its own mesh with its own anchors.
- **A follower-tab call.** The call mesh lives in the follower tab with its own channels, so
  forwarding works there without the leader (unlike #2544's presence-link proxy).
- **Certificate expiry.** Generated certificates last 30 days; a session longer than that rejoins
  long before.

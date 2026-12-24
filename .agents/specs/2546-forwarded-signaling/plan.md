# Forwarded signaling

Derived from [spec.md](./spec.md). Each chunk is its own PR and lands on its own.

## Goal

Build one shared forwarding piece in `src/lib/rtc` so that a peer without a Team presence link
dials one anchor over PHP and sends the rest of its offer, answer and ICE through a peer it is
already connected to, on the mesh's own data channel. A server-attested certificate fingerprint
(`fp`) on the roster makes it impossible for that peer to read or inject media. Meet, Team
presence and Docs/Sheets collab declare a forward policy, and a rebuild after a stall tries a
remaining connection before PHP.

## Budget

Draws from the shared-host request budget of #2284 (Traffic budget for shared hosting): it gives
back the per-pair PHP dial for guests, other Teams, outside collaborators and the presence open
burst (spec, Goal). Displaces nothing: no new server route and no new poll. It adds one indexed
column read per roster row, one certificate generation per join (a few ms), and data-channel
frames of a few KB per forwarded dial on the sponsor.

## Non-goals

- Media through the sponsor (#2629).
- Any change to the join, roster, cap, lobby, relay credentials, chat or control routes beyond the
  `fp` field.
- Visible UI.

## What exists

- Join-time facts `caps` and `net` are written by `upsertPeer`, the template for `fp`.
  `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:143`
- The roster entry is built in one place for all three meshes.
  `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:297`
- The roster signature hashes `caps` and `net`, so a new roster field must join it.
  `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingMailbox.php:196`
- Each join service passes `caps` and `net` from the body: Meet
  `path: packages/api/app/Services/Meet/MeetSignalingService.php:201`, presence
  `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:101`, collab
  `path: packages/api/app/Services/Collab/DocCollabSignalingService.php:117`.
- Unknown caps are dropped by an allow-list. `path: packages/api/app/Services/Rtc/Signaling/RtcPeerCaps.php:19`
- The peer-table migration that added `caps` and `net` to all three tables.
  `path: packages/api/database/migrations/wgw/2026_10_03_000440_wgw_rtc_signaling_hardening.php:57`
- One OpenAPI join request and one roster peer schema serve all meshes.
  `path: packages/api/openapi/schemas/rtc/rtc-signaling.json:156` and `:25`
- The client sends `caps` in the join body. `path: packages/apps/src/lib/rtc/signaling/http-client.ts:254`
- Every mesh connection is created in one place from `toRtcConfig`, where `certificates` can be
  added. `path: packages/apps/src/lib/rtc/session/mesh-peer-dialer.ts:224`
- Every offer, answer and ICE send goes through one port that already asks the link signal first.
  `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:285`
- The #2541 link signal has the fallback, answer wait, in-order chains and waiting bounds the
  forwarder reuses. `path: packages/apps/src/lib/rtc/session/peer-link-signal.ts:193` and `:268`
- `peer-mesh.ts` is 800 lines, its ceiling, so the forwarder enters as its own class wired in a few lines. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:800`
- Mesh channels: Meet `meet` `path: packages/apps/src/lib/rtc/session/meet-data-channel.ts:8`;
  the data binding's `onmessage` for collab and presence
  `path: packages/apps/src/lib/rtc/session/bindings.ts:71`, labels `collab`
  `path: packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:59` and `presence`
  `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:25`.
- The three meshes are built with `createRtcSession`: Meet
  `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:185`, presence
  `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:135`, collab
  `path: packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:287`.
- Meet's lobby gate for offers. `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:141`
- The poll cadence counts link-carried pairs as linked through one hook.
  `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:274`
- #2947 connection tags and the rebuild watchdog are on main.
  `path: packages/apps/src/lib/rtc/session/link-tag.ts:1` and
  `path: packages/apps/src/lib/rtc/session/mesh-connectivity.ts:44`
- Measurement: the #2540 join-budget spec `path: packages/apps/e2e/meet-join-budget-measure.spec.ts:8`
  and the #2292 harness `path: packages/apps/e2e/live-tier.mjs:290`.

## Considered

Considered: the existing **#2541 link signal** (`peer-link-signal.ts`) as the base — chosen: the
forwarder reuses its send port, answer wait, PHP fallback, chains and waiting bounds, and only adds
a second route; **forwarding on the presence link** instead of the mesh channel — rejected, guests
and outside collaborators have no presence link, which is the point; **lowest peer id as sponsor**
(the #2540 sketch) — rejected, it makes one peer sponsor every newcomer and burns its budget;
rendezvous hashing spreads newcomers and needs no extra state; **"connected to the most others"**
(the sketch) — rejected, no client knows who is connected to whom without new traffic; **a
server-signed SDP** — rejected, it needs a PHP round trip per signal, which is what this removes;
**a per-join server signature over `(room, peer, fp)`** — the roster entry is the same thing, so
the roster check is enough; **SHA-256 for the anchor hash** — rejected, it is async in the browser and the anchor is no
security property; **a per-mesh `sponsor` switch** — dropped, every mesh that forwards also
sponsors; **newcomer always initiates forwarded pairs** — rejected, it needs a
join order every client agrees on, which rosters do not give; the existing initiator rule stays and
the sponsor holds early frames for 2.5 s instead; **one certificate per browser across rooms** —
rejected, it would let a fingerprint follow a person from room to room.

## Affected packages

- packages/api (migration, `fp`, cap `fwd`, OpenAPI)
- packages/apps (`src/lib/rtc` shared piece; Meet, presence and collab declare it)
- docs (`docs/realtime-capacity.md`)

## Dependencies

1. Chunk A (`fp` on join and roster) first: everything else checks against it.
2. Chunk B (shared forwarder) after A is on main.
3. Chunks C (Meet), D (presence) and E (collab) after B. They touch different app folders and
   could run in parallel; they run one after another because each is measured on the one Mac.
4. Chunk F (rebuild through a remaining link) after C, since it is measured with the Meet stall e2e.
5. Each of C to F writes its own numbers into `docs/realtime-capacity.md` in its own PR.

## Open decisions

None — every choice for this work is made in the spec.

## Invariants

- A pair where either side has no `fp` or no cap `fwd` (older build, a browser without
  `generateCertificate`) signals exactly as today. A wrong change leaves guests or old builds
  without audio. Proof: `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-guest-chat.spec.ts e2e/meet-adhoc-two-users.spec.ts`.
- `fp` is written only by the peer's own join and only in the exact `sha-256` shape. A wrong
  change lets a peer plant free text or another peer's fingerprint. Proof:
  `path: packages/api/tests/Feature/Rtc/RtcCertFingerprintTest.php` assertion
  `test_join_stores_only_a_well_formed_fingerprint` and
  `path: packages/api/tests/Unit/Rtc/RtcCertFingerprintTest.php` assertion
  `test_normalize_rejects_other_algorithms_and_lengths`.
- After chunk A, main works without chunk B (the `fp` is stored and returned but nothing reads it
  yet; every connection still dials as today). Proof:
  `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-call-doorbell.spec.ts e2e/meet-mesh-channel-roster.spec.ts`.
- A forwarded offer or answer whose `a=fingerprint` differs from the sender's roster `fp` is never
  applied. A wrong change lets a sponsor sit in the middle of the media. Proof:
  `path: packages/apps/src/lib/rtc/session/forward-fingerprint.test.ts` assertion
  `drops an offer whose fingerprint differs from the roster fp` and
  `path: packages/apps/e2e/forwarded-signal-tamper.spec.ts` assertion
  `a tampered forwarded offer is dropped and the pair connects over PHP`.
- A sponsor forwards one `deliver` per accepted `send` and no more than the budget. A wrong change
  turns a sponsor into an amplifier. Proof: `path: packages/apps/src/lib/rtc/session/forward-budget.test.ts`
  assertion `nacks beyond the per-sender and total budget`.
- A forwarded frame never carries a command. Proof:
  `path: packages/apps/src/lib/rtc/session/forward-frame.test.ts` assertion
  `drops every type other than offer, answer and ice`.
- A forwarded offer never replaces a connected link. Proof:
  `path: packages/apps/src/lib/rtc/session/forward-signal.test.ts` assertion
  `drops a forwarded offer for a connected link`.
- A connected pair never signals through a sponsor (renegotiation and relay slot offers stay on
  the link or PHP). Proof: `path: packages/apps/src/lib/rtc/session/forward-anchor.test.ts`
  assertion `does not route a connected pair through a sponsor`.
- A hostile sponsor cannot flood a receiver: past 100 `deliver` frames a second per sponsor
  channel the rest is dropped before any SDP is parsed. Proof:
  `path: packages/apps/src/lib/rtc/session/forward-signal.test.ts` assertion
  `drops deliver frames beyond the receiver cap before parsing`.
- A knocker in the lobby never advertises `fwd`, so it never becomes an anchor. Proof:
  `path: packages/apps/src/meet-core/src/meet-forward-policy.test.ts` assertion
  `does not advertise fwd while knocking`.
- A roster row named `__wgw_knock__:` is never an anchor or a sponsor, even with cap `fwd` and an
  `fp`, and the Meet server drops `fwd` from a knock join. Proof:
  `path: packages/apps/src/meet-core/src/meet-forward-policy.test.ts` assertion
  `never picks a knock-prefixed row as anchor` and
  `path: packages/api/tests/Feature/Meet/MeetForwardCapTest.php` assertion
  `test_knock_join_drops_the_fwd_cap`.
- A rebuild of the anchor pair goes through another open eligible peer: the offer and its ICE,
  and the answer and ICE in reply. Proof:
  `path: packages/apps/src/lib/rtc/session/forward-anchor.test.ts` assertion
  `sends a rebuild of the anchor pair through another open peer` and
  `path: packages/apps/src/lib/rtc/session/forward-signal.test.ts` assertion
  `answers a forwarded rebuild offer through an open peer`.
- After chunk B, main works without C, D and E (no mesh declares `forward`, so no tab advertises
  cap `fwd` and no frame is sent). Proof:
  `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-peer-signal.spec.ts e2e/docs-collab-invited-guest.spec.ts e2e/presence-team-rooms.spec.ts`.
- A knocker in the lobby never gets a forwarded offer applied. Proof:
  `path: packages/apps/src/meet-core/src/meet-forward-policy.test.ts` assertion
  `does not admit a knocker`.
- A collab peer without document access never gets a forwarded frame applied. Proof:
  `path: packages/apps/src/text-editor-core/docs-collab/docs-forward-policy.test.ts` assertion
  `does not admit a peer the roster gives no access`.
- After chunk F, a rebuild with no remaining connection still goes over PHP. Proof:
  `path: packages/apps/src/lib/rtc/session/ice-recovery.rebuild.test.ts` assertion
  `rebuild without an open channel offers over PHP`.

## Chunks

### Chunk A: certificate fingerprint on join and roster

- **id:** `chunk-a-fp`
- **Skill:** api (server), workspace (client certificate)
- **Inputs:** facts in `upsertPeer` `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:143`;
  roster entry `:297`; roster signature `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingMailbox.php:196`;
  join services (What exists); OpenAPI `path: packages/api/openapi/schemas/rtc/rtc-signaling.json:156`;
  connection config `path: packages/apps/src/lib/rtc/session/mesh-peer-dialer.ts:224`;
  join body `path: packages/apps/src/lib/rtc/signaling/http-client.ts:254`.
- **Done when:** migration adds `fp` (string 104, default `''`) to the Meet, collab and presence peer
  tables; `RtcCertFingerprint::normalize` keeps only `sha-256` plus 32 colon-separated hex bytes
  (upper-cased) and stores anything else as `''`; all three joins store it; the roster entry carries
  `fp` when non-empty and the roster signature includes it; cap `fwd` is in `RtcPeerCaps::KNOWN`
  and the OpenAPI enum; OpenAPI has `fp` on `RtcJoinRequest` and `RtcRosterPeer`; the client mesh
  generates one ECDSA P-256 certificate per join (kept on a same-id rejoin), passes it as
  `certificates` to every connection of that mesh, sends its `sha-256` fingerprint as `fp`
  (`getFingerprints()`, or the throwaway-offer fallback), and sends no `fp` when the browser cannot
  generate one; `RtcPeerDescriptor` gains `fp`. No cap `fwd` is advertised yet.
- **Verify with:** `composer --working-dir=packages/api test -- --filter='RtcCertFingerprint|HttpSignaling|MeetSignaling|PrincipalSignaling|DocCollabSignaling'`,
  `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/mesh-certificate.test.ts src/lib/rtc/session/mesh-peer-dialer.test.ts`,
  and an e2e check that two browsers in one call present the roster `fp` in their remote SDP
  (`e2e/meet-cert-fingerprint.spec.ts`).
- **Parallel with:** none

### Chunk B: shared forwarder in `src/lib/rtc`

- **id:** `chunk-b-forwarder`
- **Skill:** workspace, security
- **Inputs:** send port `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:285`; link signal
  `path: packages/apps/src/lib/rtc/session/peer-link-signal.ts:193`; mesh channels (What exists);
  cadence hook `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:274`.
- **Done when:** `forward-frame.ts` (versioned `fwd` frame, three ops, 32 KB limit, type allow-list),
  `forward-anchor.ts` (rendezvous anchor and the sponsor-choice rules), `forward-budget.ts` (token
  buckets, hold limits, nack rate), `forward-fingerprint.ts` (parse every `a=fingerprint`, compare
  to roster `fp`), and `forward-signal.ts` (sponsor side and receiver side, checks 0 to 6 with the
  receiver cap of 100 `deliver` frames a second per sponsor channel, in-order
  chains, answer wait 5 s, nack and timeout fallback to PHP, newcomer anchor wait 6 s, cadence and
  relay-wait hooks) are in; the sponsor choice skips connected pairs and tries any remaining open
  eligible peer before PHP (rule 6); `t:"fwd"` messages (sent with `sendJsonTo`, matched on the
  decoded JSON) are taken off the Meet channel and the data binding before the app handler;
  `createRtcSession` takes `forward: { admit, advertise?, eligible? }` and advertises cap `fwd`
  only on joins where `advertise()` holds; the #2541 receiver also runs the fingerprint check when
  the sender has `fp`; `peer-mesh.ts` stays at or under 800 lines; no mesh declares `forward` yet.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/forward-frame.test.ts src/lib/rtc/session/forward-anchor.test.ts src/lib/rtc/session/forward-budget.test.ts src/lib/rtc/session/forward-fingerprint.test.ts src/lib/rtc/session/forward-signal.test.ts src/lib/rtc/session/peer-link-signal.test.ts`
- **Parallel with:** none

### Chunk C: Meet declares the policy

- **id:** `chunk-c-meet`
- **Skill:** workspace
- **Inputs:** Meet session `path: packages/apps/src/meet-core/src/meet-rtc-session.ts:185`; lobby
  gate `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:141`.
- **Done when:** Meet passes `forward: { admit, advertise, eligible }` from a
  `meet-forward-policy.ts`; `eligible` excludes knock-prefixed roster rows, and the Meet server
  drops cap `fwd` from a knock join;
  `admit` refuses a knocker as sender (`shouldAcceptMeetOffer`) and everything while this tab waits
  in the lobby (`shouldHandleRtcSignals`); `advertise` is false while the join name is a knocker,
  so the knock join leaves `fwd` out and the admit rejoin adds it; an e2e with members and guests (`e2e/meet-forwarded-signal.spec.ts`)
  shows guest pairs connect with their non-anchor offer, answer and ICE not sent to PHP; the tamper
  e2e (`e2e/forwarded-signal-tamper.spec.ts`) rewrites the fingerprint in a forwarded offer on the
  sponsor and shows the receiver drops it and the pair connects over PHP; a call in a follower tab
  forwards; numbers for "a call with guests" (8 members + 4 guests, 3 s apart, before and after)
  are in `docs/realtime-capacity.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-forward-policy.test.ts`,
  `cd packages/api && php artisan test --filter=MeetForwardCapTest`
  and `pnpm --dir packages/apps exec playwright test e2e/meet-forwarded-signal.spec.ts e2e/forwarded-signal-tamper.spec.ts e2e/meet-guest-chat.spec.ts`
- **Parallel with:** D, E (run one after another for measuring)

### Chunk D: Team presence declares the policy

- **id:** `chunk-d-presence`
- **Skill:** workspace
- **Inputs:** presence session `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:135`.
- **Done when:** presence passes `forward: { admit: () => true }` (the room admits
  Team members only); an e2e where 6 members open the app 3 s apart shows each later member sends
  one dial to PHP and the rest forwarded; the presence open burst (6 and 12 members, before and
  after) is in `docs/realtime-capacity.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/presence-core/src/presence-rtc-session.test.ts`
  and `pnpm --dir packages/apps exec playwright test e2e/presence-forwarded-signal.spec.ts e2e/presence-team-rooms.spec.ts`
- **Parallel with:** C, E

### Chunk E: Docs/Sheets collab declares the policy

- **id:** `chunk-e-collab`
- **Skill:** workspace
- **Inputs:** collab session `path: packages/apps/src/text-editor-core/docs-collab/docs-rtc-session.ts:287`.
- **Done when:** collab passes `forward: { admit: isRosteredPeerId }` from a
  `docs-forward-policy.ts` (not `accessForPeerId`, which returns `read` for an unknown id); an e2e with an invited guest and two members on one document shows the
  guest's second pair forwarded and edits flowing; "a guest editing a document" (before and after)
  is in `docs/realtime-capacity.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/text-editor-core/docs-collab/docs-forward-policy.test.ts`
  and `pnpm --dir packages/apps exec playwright test e2e/docs-collab-forwarded-signal.spec.ts e2e/docs-collab-invited-guest.spec.ts`
- **Parallel with:** C, D

### Chunk F: rebuild after a stall tries a remaining link

- **id:** `chunk-f-rebuild`
- **Skill:** workspace
- **Inputs:** rebuild hook `path: packages/apps/src/lib/rtc/session/mesh-connectivity.ts:44`; link
  tags `path: packages/apps/src/lib/rtc/session/link-tag.ts:1`.
- **Done when:** a rebuild offer takes the sponsor route through any open eligible peer, the
  remaining-link rule 6 included (the stuck peers' anchors may be among the stuck links), also for
  an anchor pair: the whole rebuild dial (the watchdog's offer and its ICE, and the answer and ICE
  in reply to an offer that arrived as `deliver`) skips rule 3's anchor clause; PHP when no
  channel is open; the #2947 stall e2e reports time to all links back and PHP signals sent, before
  and after, in `docs/realtime-capacity.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/ice-recovery.rebuild.test.ts src/lib/rtc/session/forward-signal.test.ts src/lib/rtc/session/forward-anchor.test.ts`
  and `pnpm --dir packages/apps exec playwright test e2e/meet-reconnect-after-stall.spec.ts`
- **Parallel with:** none

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from
  [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`:
  verifier `PASS` or `PASS_WITH_NITS` and parent ran
  [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API: OpenAPI first, failing feature tests for `fp` on each join and roster, normalize unit
  test, then `composer done-gate` (or the CI shards).
- [ ] Unit (Vitest): frame parse and limits; anchor choice is the same from any roster order;
  sponsor-choice rules; budget buckets and nack rate with fake timers; fingerprint check (match,
  mismatch, missing line, extra `sha-1` line, mixed case, media-level line); receiver checks one by
  one; no takeover of a connected link; in-order apply; answer-wait and nack fallback; certificate
  reuse across connections and on a same-id rejoin.
- [ ] Browser (Playwright): guests in a call forwarded; tampered forward dropped; presence open
  forwarded; guest in a document forwarded; stall rebuild through a remaining link; mixed builds
  (a peer without cap `fwd`) still connect over PHP.
- [ ] Measurement (own stack, not PR CI): the four scenarios in the spec, before and after each
  mesh step.

## Doc updates (only if user wants)

- `docs/realtime-capacity.md`: numbers per mesh step (part of chunks C to F).

# Peer-link signaling

Derived from [spec.md](./spec.md). Chunk layout for parallel or sequential implementation.

## Goal

Build one shared piece in `src/lib/rtc` that lets any mesh carry its offer, answer and ICE over the Team presence data channel when both people have one. Meet is the first mesh that declares it: carry a call's signaling over that channel when both people have one, keep PHP for the join, roster, cap, lobby, relay and control, and fall back to PHP per pair. Send media state to a new peer on the call's own data channel. Then raise the default room cap from 6 to 12.

## Budget

Draws from the shared-host request budget of #2284 (Traffic budget for shared hosting): it gives back most of the join-minute signaling budget (see spec, Measured numbers). Displaces nothing: no new server work, no new client poll. It adds data-channel frames on the presence link, a few KB per dial.

## Non-goals

- Variant S (forwarded signaling for guests) and variant M (media on the presence connection): see Considered.
- Any change to the presence mesh, the lobby, chat or host control.
- Turning the piece on for Docs/Sheets collab or presence: the shared piece makes that a one-option change, but each is its own later Task (spec, Other suite meshes).
- Starting a call from a document (Docs/Sheets), reusing the doc's collab links: only an idea.

## What exists

- Docs collab already multiplexes its traffic on the presence channel with a versioned envelope. `path: packages/apps/src/lib/rtc/session/collab-reuse-envelope.ts:2`
- A suite-level registry of open presence links, keyed by username, can send to every link of a user. `path: packages/apps/src/lib/rtc/session/principal-link-registry.ts:100`
- The presence session resolves the sender's username from the presence roster, not from the frame. `path: packages/apps/src/presence-core/src/presence-rtc-session.ts:111`
- The Meet roster carries the server-derived `user` for signed-in viewers; guests never see it. `path: packages/api/app/Services/Rtc/Signaling/HttpSignalingStore.php:261` and `:295`
- After its own join, a Meet client already sends a `meet-join-hint` over presence links so members poll at once. `path: packages/apps/src/meet-core/src/meet-join-hint.ts:26`, received at `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:193`
- Every offer, answer and ICE batch is one HTTP send today. `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:282`
- An ICE batch that arrives before its offer is dropped (no peer entry yet), so link frames must apply in order per sender. `path: packages/apps/src/lib/rtc/session/mesh-sdp-exchange.ts:128`
- The poll cadence already counts a peer linked through another channel as linked. `path: packages/apps/src/lib/rtc/session/poll-cadence.ts:50`; Meet passes no hook today, `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:514`
- Each browser posts its media state over HTTP every time a peer connects. `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:147`
- A data channel must not run control; the call chat path already ignores control text. `path: packages/apps/src/meet-core/src/meet-data-chat.ts:13`
- The relay ask fires 2 s after the first offer or answer. `path: packages/apps/src/lib/rtc/session/ice-recovery.ts:8`
- Relay asks are limited to 6 per minute per account and 30 per minute per address. `path: packages/api/app/Http/RateLimiting/RtcRoomRateLimiters.php:44` and `:46`
- Room cap: default 6, range 2 to 15. `path: packages/api/app/Services/Rtc/RtcSettingsService.php:23` and `:27`
- Only the cross-window leader tab holds presence links. `path: packages/apps/src/presence-core/src/presence-store.ts:49`
- The presence room holds at most 32 peers. `path: packages/api/app/Services/Principal/PrincipalSignalingService.php:30`
- Prototype of A and A2 behind localStorage flags, measured with the audio-large harness: branch [spike/meet-peer-signal](https://github.com/WeGotWorkspace/wegotworkspace/tree/spike/meet-peer-signal)

## Considered

Considered: the existing **collab-reuse path** (reuse the presence link) — chosen, same envelope style and same registry; **batching** offer, answer and ICE into fewer PHP sends — rejected as the main fix, it still costs every member a request per newcomer and keeps the poll; **pacing joins** on the server — rejected as the main fix, it makes the meeting start slower instead of cheaper, kept as a possible guard for guest-heavy calls; **variant S** (a peer in the call forwards signaling for people without a link, with a server-attested certificate fingerprint on the roster so the forwarder cannot sit in the middle) — deferred to its own Task after A, it only helps guests and cross-Team calls and needs an API change; **variant M** (call media on the presence connection, 28 → 14 connections at 15) — rejected for now, it couples the presence and call lifecycles (leader tab, Team room choice, relay, leave) for a small desktop CPU gain; revisit after #2466; a **longer `RELAY_ASK_MS`** on its own — rejected as the first fix: A alone took relay asks at 15 people from 44 to 3; a 5 s wait is kept for pairs on PHP only (chunk C), where the slow start is signaling.

Sketches of S and M, with what they would take: the spike note, copied in [tasks.md](./tasks.md#later-variant-s-and-variant-m).

## Affected packages

- packages/apps (`src/lib/rtc` shared piece; Meet declares it)
- packages/api (cap default only)
- docs

## Dependencies

1. Chunk A (envelope and routing) and chunk B (media state on the call channel) are independent.
2. Chunk C (relay wait) after A, because it measures with A on.
3. Chunk D (follower-tab proxy) after A.
4. Chunk E (cap 12, docs) after A, B and C are on main and the harness run on main confirms the numbers.

## Open decisions

None — every choice for this work is made. The Epic and Tasks are not filed yet; the product lead reads [tasks.md](./tasks.md) first.

## Invariants

- A call between people with no presence link (guests, other Teams) signals exactly as today. A wrong change leaves guests without audio. Proof: `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-guest-chat.spec.ts e2e/meet-adhoc-two-users.spec.ts`.
- A knocker or a Team member who is not on the mesh's roster can never get an offer applied over a link. A wrong change lets a Team member join a call they were not admitted to. Proof: `path: packages/apps/src/lib/rtc/session/peer-link-signal.test.ts` assertion `drops a frame whose sender is not on the Meet roster` and `drops a frame whose roster user differs from the link user`.
- An ICE batch sent over the link before its offer is applied after the offer. A wrong change connects some pairs only after the fallback. Proof: `path: packages/apps/src/lib/rtc/session/peer-link-signal.test.ts` assertion `applies frames from one sender in order`.
- No answer on the link falls back to PHP within the answer wait. A wrong change leaves a pair silent. Proof: `path: packages/apps/src/lib/rtc/session/peer-link-signal.test.ts` assertion `resends the offer and its ICE over PHP when no answer arrives`.
- Control (mute, end, admit) never takes effect from a data channel. Proof: `path: packages/apps/src/meet-core/src/meet-data-chat.test.ts` assertion `ignores control text other than media state`.
- After chunk A, main still works with B, C, D and E not built (A is additive; pairs without links unchanged). Proof: `cmd: pnpm --dir packages/apps exec playwright test e2e/meet-call-doorbell.spec.ts e2e/meet-mesh-channel-roster.spec.ts`.
- The join-minute request count per member stays under the budget at 12 people. A wrong change silently brings back PHP signaling. Proof: `cmd: WGW_MEET_MEASURE=1 pnpm --dir packages/apps exec playwright test e2e/meet-join-budget-measure.spec.ts` (new, chunk E).

## Chunks

### Chunk A: signaling over the presence link

- **id:** `chunk-a-link-signal`
- **Skill:** workspace
- **Inputs:** envelope style `path: packages/apps/src/lib/rtc/session/collab-reuse-envelope.ts:2`; registry send `path: packages/apps/src/lib/rtc/session/principal-link-registry.ts:100`; HTTP send `path: packages/apps/src/lib/rtc/session/peer-mesh.ts:282`; cadence hook `path: packages/apps/src/lib/rtc/session/poll-cadence.ts:50`
- **Done when:** the shared piece is in `src/lib/rtc` (spec, Shared piece): the `rtc-signal` envelope with `channel`, the sender rules (spec, Fallback rules 1 to 4 and 7), the receiver checks (spec, Security model 1 to 5), in-order apply per sender, the 32 KB and 100 frames per second limits, the waiting bounds (2 unknown senders and 16 frames per link, no extra polls beyond the regular cadence), and the PHP fallback are in; the spike's signaling-client wrapper is replaced by a real port on `RtcPeerMesh` (without crossing its 800-line ceiling); `createRtcSession` takes `peerLinks: { admit }`; Meet declares it with its lobby gate and no other Meet code knows about envelopes; behind no flag.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/peer-link-signal.test.ts src/lib/rtc/session/peer-link-signal-envelope.test.ts src/lib/rtc/session/principal-link-registry.test.ts src/presence-core/src/presence-rtc-session.test.ts` and `pnpm --dir packages/apps exec playwright test e2e/meet-peer-signal.spec.ts`
- **Parallel with:** B

### Chunk B: media state on the call channel

- **id:** `chunk-b-media-state-dc`
- **Skill:** workspace
- **Inputs:** HTTP post per connected peer `path: packages/apps/src/meet-core/src/use-meet-call-session.ts:147`; control stays off the data channel `path: packages/apps/src/meet-core/src/meet-data-chat.ts:13`
- **Done when:** a peer whose call data channel opens gets this tab's media state in one frame on that channel; own join and own toggles still post once over HTTP; the receiver accepts only `media` control from the data channel, for the connection it arrived on.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/meet-core/src/meet-data-chat.test.ts src/meet-core/src/meet-rtc-session.test.ts` and `pnpm --dir packages/apps exec playwright test e2e/meet-audio-only-camera.spec.ts`
- **Parallel with:** A

### Chunk C: relay wait

- **id:** `chunk-c-relay-wait`
- **Skill:** workspace
- **Inputs:** `path: packages/apps/src/lib/rtc/session/ice-recovery.ts:8`
- **Done when:** pairs that signal over PHP wait 5 s before the relay ask, pairs on a link keep 2 s (`relayAskMs` per pair from the signaling port), with a unit test for both paths.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc/session/ice-recovery.test.ts src/lib/rtc/session/mesh-relay.flow.test.ts`
- **Parallel with:** D

### Chunk D: call in a follower tab

- **id:** `chunk-d-follower-proxy`
- **Skill:** workspace
- **Inputs:** leader-only presence `path: packages/apps/src/presence-core/src/presence-store.ts:49`
- **Done when:** the leader forwards `rtc-signal` frames for a peer id that a follower registered, each with the server presence username of the link it arrived on (from the presence roster, never from the frame), and sends a follower's frames on its links, over the existing `wgw.principal.tab` BroadcastChannel; the follower runs receiver checks 1 to 5 against that username and drops a frame without one; a follower that gets no leader reply within the answer wait uses PHP.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/presence-core/src/follower-presence-session.test.ts` and `pnpm --dir packages/apps exec playwright test e2e/meet-peer-signal.spec.ts -g "follower tab"`
- **Parallel with:** C

### Chunk E: room cap 12 and the join budget

- **id:** `chunk-e-cap-12`
- **Skill:** api
- **Inputs:** `path: packages/api/app/Services/Rtc/RtcSettingsService.php:23`
- **Done when:** the default cap is 12 (range stays 2 to 15); the admin help text and `docs/realtime-capacity.md` state the join budget per newcomer for members and for guests; a measurement spec (skipped unless `WGW_MEET_MEASURE=1`) reproduces the join-minute table at 6 and 12 on main.
- **Verify with:** `composer --working-dir=packages/api test -- --filter=RtcSettings` and `WGW_MEET_MEASURE=1 pnpm --dir packages/apps exec playwright test e2e/meet-join-budget-measure.spec.ts`
- **Parallel with:** none

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] Unit (Vitest): envelope parse and limits; receiver checks one by one; in-order apply; answer-wait fallback with fake timers; duplicate offer; HTTP offer switches the pair; cadence counts a carried peer as linked.
- [ ] Browser (Playwright, two and three accounts in one Team): call connects with zero `POST /rooms/{room}/events` of type offer/answer/ice; a guest in the same call connects over PHP; a link closed mid-dial falls back; a peer on an old build (which ignores the unknown envelope kind) still connects over PHP after the answer wait.
- [ ] Measurement (harness, not PR CI): join-minute requests per member at 6, 10, 12, 15 people, 3 s and 8 s apart, before and after.

## Doc updates (only if user wants)

- `docs/realtime-capacity.md`: Meet join budget per newcomer, cap 12.
- `docs/architecture/` Meet signaling note: which signals may travel over a presence link.

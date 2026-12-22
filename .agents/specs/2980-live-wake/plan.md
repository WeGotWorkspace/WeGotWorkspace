# Lighter, faster live sync

Derived from [spec.md](./spec.md). Chunks map one to one to the Epic's child issues. Each lands alone and keeps the bell as it is until chunk `slow-class`.

## Goal

Peers wake each other per room after a write, so every UI change reaches members, guests with the document open and Project collaborators at once (accepted exceptions in #2980: a file-share guest with no document open, and a collaborator's write when no member has the Project open); the doorbell then slows to 15 s for linked browsers; reconnects after a stall stay calm; and one change costs about 3 requests per member instead of 9. An 8-person call and an office of 10 stay under the host's 60 requests a minute per address.

## Budget

Draws from the per-browser request budget of Epic #2284 (30 / 10 / 4 a minute on `shared`): room wakes add at most 20 early bell reads a minute per browser, inside the 30, and the slow class removes 8 regular reads a minute per linked browser. Displaces the named-only wakes of #1662 (`checkNowAfterWrite`, `sendMeshCheckNow`) and the `ack` / `local-ack` posts. Server cost per wake is one empty bell read for a receiver outside the audience.

## Non-goals

- A leader that polls for everyone (X6: saves at most 27 %, needs a new shared endpoint, leaks who has news when).
- #2546 variant S; this work rides the same meshes.
- The server per-address `retry` pacer (built in the spike as `spikeAddressPacedRetryMs`, not measured, and racy); not shipped.
- Scoped wakes (envelope v2).

## What exists

- Presence and collab caps lack `ice-batch`; Meet has it. `path: packages/apps/src/lib/rtc/signaling/create-client.ts:41`, `:42`, `:45`
- The batcher and the parser for batched or single candidates are shared. `path: packages/apps/src/lib/rtc/session/ice-batch.ts:16`, `:25`
- The wake envelope is `{v:1, kind:"check-now"}` and the parser rebuilds it with no other field. `path: packages/apps/src/presence-core/src/presence-envelope.ts:68`, `:165`
- Named wakes today. `path: packages/apps/src/lib/jmap-client/push/mesh-check-now.ts:43`; `path: packages/apps/src/lib/offline/core/collection-check-now.ts:128`
- The live-source declaration has no wake field yet. `path: packages/apps/src/lib/live/sources.ts:13`, `:67`
- One bell leader per browser: the hub in `path: packages/apps/src/lib/jmap-client/push/jmap-push-hub.ts:1`, using the lock helper in `web-locks-leader.ts`.
- A linked mesh already stretches the bell to 5 s. `path: packages/apps/src/lib/api/wgw/jmap-push.ts:149`; `path: packages/apps/src/lib/jmap-client/push/mesh-retry-interval.ts:23` (`linkedFactor`)
- Room authorisation for Team and Project rooms. `path: packages/api/app/Services/Principal/PrincipalRoomAuthorizer.php:39`
- `X-Wgw-Notified` is filtered to the writer's audience by #2978 (PR #2979). `path: packages/api/app/Services/Notify/NotifiedAudience.php:1` (on main since PR #2979)
- The ack routes. `path: packages/api/routes/api.php:211`, `:212`
- Atomic windowed counters after #2975/#2976. `path: packages/api/app/Support/WindowedRateLimiter.php`; concurrency test `path: packages/api/tests/Unit/Support/WindowedRateLimiterTest.php`

## Considered

Considered: extending today's named wakes (`X-Wgw-Notified` + `sendMeshCheckNow`) to every app — rejected: the server would have to name everyone in a Team for Team-wide writes, guests and collaborators are in no Team room, and names leak (#2978). Room wakes need no names.

Considered: a leader that knocks the server for everyone (X6) — rejected: fewer savings than room wakes, worse latency, and a new endpoint that tells a room who has news.

Considered: a new "my shared files" room for file-share guests with no document open — rejected: nobody shares that room, so it would need a server-side wake; the bell at 3 s is accepted (decision 2026-12-21).

## Affected packages

- packages/apps (wake layer, app declarations, signaling, sync round)
- packages/api (read-marker post, JMAP result references if a method lacks them)
- docs (`docs/realtime-capacity.md` numbers after `slow-class`)

## Dependencies

1. `ice-batch` (#2981): none. Lands before the Meet release.
2. `wake-layer` (#2982) after #2979.
3. `wake-apps` (#2983) after `wake-layer`.
4. `slow-class` (#2984) after `wake-apps`.
5. `calm-reconnect` (#2985): after the Meet release; independent of 2–4.
6. `one-request` (#2986): independent of 2–5.
7. `recheck`: after steps 1–3 (`ice-batch`, `wake-layer`, `wake-apps`, `slow-class`, `calm-reconnect`) are on main.

## Open decisions

- [ ] `own`: own devices waking each other (#2523 question 10). Not started until product answers.
- [x] `collab-to-members`: relay (decided 2026-12-21, spec Decision 5). A member in both the Project room and the Team room forwards a collaborator's wake once to the Team room; built in #2982 (the relay lives in `src/lib`), declared through `project` in #2983.

## Invariants

- A peer without `ice-batch` still gets trickle candidates and links up. A wrong change leaves old clients without links during rollout. Proof: `path: packages/apps/src/lib/rtc/session/ice-batch.test.ts` (case added by #2981: a peer without the cap gets one candidate per message), plus the e2e old/new mix in #2981.
- `X-Wgw-Notified` never names a guest to a member nor a member to a guest. A wrong change leaks usernames. Proof: `path: packages/api/tests/Feature/Notify/NotifiedHeaderAudienceTest.php` `test_a_guest_replying_learns_no_member_names` (on main since PR #2979).
- A wake carries only `v` and `kind`. A wrong change leaks ids to guests in a doc room. Proof: `path: packages/apps/src/presence-core/src/presence-envelope.test.ts` `round-trips check-now and strips anything but the kind`.
- The bell stays the safety net: a missed wake is caught at the next read, never later than one slow interval. Proof: the peer-drop cells of #2983 (`cmd: node tools/traffic-bare/drop-lab.mjs`, ported from the spike branch).
- Any server counter added or touched is windowed (window in the key) and atomic, with a concurrency test. A wrong change makes a "per minute" count grow forever. Proof: `cmd: php vendor/bin/phpunit --filter Concurrency` in the chunk that adds it.
- After each chunk main works without the next one: the bell interval is unchanged until `slow-class`. Proof: `path: packages/apps/src/lib/jmap-client/push/mesh-retry-interval.test.ts`.

## Chunks

### Chunk `ice-batch`: ICE batching on presence and collab (#2981)
- **Skill:** meet, client-transport, testing
- **Inputs:** caps at `packages/apps/src/lib/rtc/signaling/create-client.ts:41`; batcher at `packages/apps/src/lib/rtc/session/ice-batch.ts:25`
- **Done when:** #2981 acceptance criteria; e2e for open, stall, vanished peer, old/new mix.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/rtc`; the presence/collab Playwright specs.
- **Parallel with:** all.

### Chunk `wake-layer`: shared room-wake layer (#2982)
- **Skill:** live-source, client-transport
- **Inputs:** `packages/apps/src/lib/jmap-client/push/mesh-check-now.ts:43`; `packages/apps/src/lib/live/sources.ts:13`
- **Done when:** #2982 acceptance criteria; conformance test fails a source with a Tier 0 wake and no `tier0.wakeRoom`. The relay test passes: a collaborator write reaches a member who has only the Team room open, via one member in both rooms, forwarded once.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/live`
- **Parallel with:** `ice-batch`, `one-request`.

### Chunk `wake-apps`: apps declare their room (#2983)
- **Skill:** live-source, workspace, testing
- **Inputs:** plug-in table in spec.md; `packages/apps/src/lib/offline/core/collection-check-now.ts:128`
- **Done when:** #2983 acceptance criteria, including the latency cell and the peer-drop cells.
- **Verify with:** Playwright latency spec with a member, a guest and a collaborator; drop lab.
- **Parallel with:** `ice-batch`, `one-request`.

### Chunk `slow-class`: doorbell 15 s on `shared` (#2984)
- **Skill:** live-source, api
- **Inputs:** `packages/apps/src/lib/jmap-client/push/mesh-retry-interval.ts:22`; `.agents/specs/2523-bell-cadence-profiles/`
- **Done when:** #2984 acceptance criteria, measured on a production preview build on AC power.
- **Verify with:** `packages/apps/e2e/traffic-budget.spec.ts` scenario.
- **Parallel with:** none (after `wake-apps`).

### Chunk `calm-reconnect`: no offers during an outage, no ghost chase (#2985)
- **Skill:** meet, client-transport
- **Inputs:** spec.md step 3; #2937
- **Done when:** #2985 acceptance criteria.
- **Verify with:** 8-person stall and lid-close cells, compared with v0.1.136.
- **Parallel with:** `one-request`.

### Chunk `one-request`: one JMAP request per round, one read-marker post (#2986)
- **Skill:** api, client-transport
- **Inputs:** `packages/api/routes/api.php:211`, `:212`
- **Done when:** #2986 acceptance criteria.
- **Verify with:** API feature tests (`composer done-gate` shards); golden test for the sync round.
- **Parallel with:** `ice-batch`, `wake-layer`, `wake-apps`, `calm-reconnect`.

### Chunk `recheck`: re-checks after steps 1–3, and the variant S decision
- **Skill:** testing, live-source, meet
- **Inputs:** the "Re-check after steps 1–3" section of #2980 (absorbed #2290, #2472, #2720, #2243, #2604, #2457); #2546 for variant S; traffic harness `packages/apps/e2e/traffic-budget.spec.ts`
- **Done when:** every absorbed item is re-measured on a production preview build and either met or recreated as a Task from its section; the app-open burst (one Team, 6–15 people opening at once) is measured and the numbers are put to Wouter for the #2546 variant S decision.
- **Verify with:** harness runs on AC power with `pmset` logged; results posted on #2980.
- **Parallel with:** `one-request`. Starts after `ice-batch`, `wake-apps`, `slow-class` and `calm-reconnect` are on main.

### Chunk V: cross-chunk verify
- Read-only verifier per [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); done when it reports `PASS` or `PASS_WITH_NITS` and the harness numbers in the Epic's Done when are measured.

## Test plan

- [ ] API: failing feature test first for the read-marker post and any server change.
- [ ] Apps: Vitest for the wake layer (coalescer, budget, envelope), cap negotiation and the sync round.
- [ ] Browser e2e on a production preview build: latency cell (member, guest, collaborator), peer-drop cells, stall and lid-close cells, old/new client mix.
- [ ] Harness: requests a minute per address for the call, the idle office and the guest session.

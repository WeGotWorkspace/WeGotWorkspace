# Doorbell cadence per install profile

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation; chunks A and B can run in parallel once the header format is agreed (it is, in the spec).

## Goal

The server announces the whole doorbell cadence (active, idle, hidden, mesh, wake gap) per install profile in one header on push answers, derives the push route limits from it, and can raise every number under load and lower them again; the browser applies it in one place and clamps it. `shared` installs keep today's numbers.

## Budget

Draws from the per-browser request budget of Epic #2284 and the governor's background bucket: the bell is 20 of `shared`'s 30 background tokens, and the spec keeps at least a third of the bucket free for other background reads. Displaces nothing on `shared`; on `standard` and `own` it spends more requests (30 and 60 a minute active) in exchange for live updates about a quarter sooner on `standard` (measured median 1.17 s at 2 s, against 1.53 s today) and a guess for `own`. Server cost per request stays one cheap push read (about 20 ms with every type, `docs/realtime-capacity.md`); the backpressure counter adds one cache write per request, measured in chunk C.

## Non-goals

- Long-lived streaming, thread refresh, the 60 s safety polls and the availability bell (see spec).
- Changing governor numbers or classes.

## What exists

- The whole cadence table with values and owners, verified against `origin/main` `922488b32`. `path: packages/apps/src/lib/jmap-client/push/event-source-transport.ts:29`, `:42`; `path: packages/api/config/wgw.php:73`; `path: packages/api/app/Http/Controllers/Api/V1/Jmap/JmapEventSourceController.php:117`; `path: packages/apps/src/lib/jmap-client/push/mesh-retry-interval.ts:22`; `path: packages/apps/src/lib/activity/user-activity.ts:12`
- Route limits are constants, 60 and 300. `path: packages/api/app/Http/RateLimiting/JmapPushRateLimiters.php:35`, `:38`
- Governor profiles and the header on every API answer; unknown keys in it are ignored. `path: packages/api/app/Support/TrafficBudget.php:17`; `path: packages/api/app/Http/Middleware/SendTrafficBudget.php:13`; `path: packages/apps/src/lib/traffic/request-governor.ts:171`
- The SSE parser ignores unknown fields. `path: packages/apps/src/lib/jmap-client/push/sse-reader.ts:68`
- Push health flips on 429, two failures and "not offered", not on a long `retry:`. `path: packages/apps/src/lib/jmap-client/push/event-source-transport.ts:306`; `path: packages/apps/src/lib/api/wgw/use-jmap-state-change.ts:53`
- The poll ratchet lists every remaining interval with a reason. `path: tools/network-polls-ratchet.test.mjs:31`
- The measurement harness and how to run it. `path: packages/apps/e2e/traffic-budget.spec.ts:1`; `path: docs/realtime-capacity.md:230`
- Measured rates and delays for 2, 3, 5 and 10 s: spec.md, "Measured". The scratch scripts that produced them are in the spike note folder (`bell-cadence-measure/`), not in the repository; chunk E turns them into a permanent harness scenario. `path: docs/realtime-capacity.md:192`

## Considered

Considered: extending `X-WGW-Traffic-Budget` with bell keys — rejected: it goes on every API answer (a few dozen bytes on every request for a value only the push transport reads) and its parser requires the three governor keys, so it would couple two readers. A header on push answers only keeps the transport self-contained, and `retry:` stays the old-client channel.

Considered: an SSE field (`cadence: …`) in the body instead of a header — rejected: the header is available before the body, is easy to test with plain HTTP, and the SSE parser would need a new case. Either would work for old clients (unknown fields and headers are ignored).

Considered: only a multiplier on the client's built-in numbers — rejected: the server could still not make idle or hidden faster, which is what `standard` and `own` need.

Considered: backpressure by 429 or by a longer `Retry-After` — rejected: it flips push to "down" and wakes every app backup poll (4–10 s each), a worse load than the bell.

Considered: backpressure from CPU load or FPM status — rejected for `shared`: `sys_getloadavg()` shows the whole machine, and FPM status is not exposed on shared hosts. An install-wide request counter works everywhere and is what the host's own limit counts.

Considered: a per-user adaptive cadence (faster for 30 s after a change) — not chosen here; product question 6. Cheap to add later on top of the header.

Considered: long-lived SSE or WebSocket — rejected as default (holds a PHP worker per browser; shared hosting has about five). Possible later, opt-in, for `own` on a server that can hold many connections; the profile table has room for a `stream` number then. It would also change the rate limiter's meaning, so it needs its own spec.

Considered: one profile per number (separate env for governor and bell profiles) — rejected: two profile names would drift. One name, per-number overrides.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk A (server announces, no behaviour change on `shared`) and chunk B (client applies) are independent; either can land first because old and new parties ignore each other.
2. Chunk D (derived route limits) after A.
3. Chunk C (backpressure) after A and B, default off.
4. Chunk F (slow class by audience) after B and E and after the wake-gap tasks (Team grants, task comments, sharee writes, own devices; separate issues, see spec section 8).
5. Chunk E (measure, tune, docs, ratchet) last; it sets the real `standard`, `own` and soft-limit numbers and turns backpressure on per profile.

## Open decisions

- [ ] Product questions 1–7 in spec.md decide the default numbers of `standard` (question 1), the hidden rule (2), the name and switch of `own` (3), a stricter shared tier (4), the Admin Health line (5), conversation mode (6), streaming later (7). Chunks A–D build the mechanism and ship `shared` unchanged, so none of them waits for these answers; only chunk E's final numbers do.

## Invariants

- A `shared` install behaves exactly as today after every chunk: 20 / 10 / 2 requests a minute, 60 / 300 route limits. A wrong change makes zip installs poll faster and trips the host's per-IP firewall. Proof: `path: packages/api/tests/Unit/Support/BellCadenceTest.php` ("shared profile equals today's numbers") and `cmd: pnpm --dir packages/apps exec vitest run src/lib/jmap-client/push`.
- An honoured cadence never exceeds the profile's browser route limit, and the client clamp never lets a regular or wake interval go below 1000 ms. A wrong change lets a bad env value or a forged answer flood the host before the route limit answers 429. Proof: `path: packages/apps/src/lib/jmap-client/push/bell-cadence.test.ts` ("clamps to the floor") and `path: packages/api/tests/Unit/Support/BellCadenceTest.php` ("clamps an override below the floor", "route limit covers the honoured rate plus wake headroom").
- The bell's steady active rate stays under two thirds of the governor's background budget and its idle rate under one third, when the budget is not 0. A wrong change starves other background reads behind the bell. Proof: `path: packages/api/tests/Unit/Support/BellCadenceTest.php` ("keeps a third of the bucket free").
- An old client against a new server and a new client against an old server both work. A wrong change breaks upgrades in either order. Proof: `path: packages/apps/src/lib/jmap-client/push/event-source-transport.test.ts` ("no cadence header keeps the built-in numbers") and `path: packages/api/tests/Feature/Jmap/JmapEventSourceCadenceTest.php` ("retry: still carries the active value").
- Backpressure counts per account at most `announced pace x min(distinct browser ids, 3)` (announced pace = `60 000 / (active x factor)`), and never counts a request that was answered 429. A wrong change lets one stuck or hostile account (up to the 300 a minute account limit on `shared`, with self-made browser ids) slow every browser by one to two levels. Proof: `path: packages/api/tests/Unit/Support/BellBackpressureTest.php` ("one account over its cap adds only its cap at the announced pace, also at factor 2", "three honest browsers of one account count as three", "a 429 is not counted") and the feature test in chunk C.
- Backpressure never answers 429 and never leaves push "healthy" false. A wrong change wakes every app backup poll under load. Proof: `path: packages/apps/src/lib/jmap-client/push/event-source-transport.test.ts` ("a raised retry keeps push connected") and the feature test in chunk C.
- Backpressure converges and does not flip-flop. A wrong change oscillates between fast and slow every minute. Proof: `path: packages/api/tests/Unit/Support/BellBackpressureTest.php` ("steps up at once, down one level after a quiet minute, never oscillates under constant demand").
- Hidden and every announced number stay at or under 45 s from a profile or backpressure, so quiet room peers (60 s timeout) are not dropped. A wrong change drops lone peers from rosters. Proof: `path: packages/api/tests/Unit/Support/BellCadenceTest.php` ("caps at 45 seconds").
- The push route's limits come from the profile and a browser that honours the cadence never reaches them. A wrong change makes a faster profile answer 429 to well-behaved browsers, which flips push to "down". Proof: `path: packages/api/tests/Feature/Jmap/JmapPushRateLimitTest.php` (per-profile limits).
- After each chunk, main works without the next one. Proof: `cmd: composer --working-dir packages/api done-gate` and `cmd: pnpm --dir packages/apps exec vitest run` per PR.

## Chunks

### Chunk A: announce (small)

- **id:** `bell-cadence-announce`
- **Skill:** api, security
- **Inputs:** profile table and rules — spec.md sections 1 and 2; `path: packages/api/app/Support/TrafficBudget.php:17`; `path: packages/api/config/wgw.php:61`
- **Done when:** `BellCadence` (profile + overrides + clamp + governor-share rule, `own` added to `TrafficBudget` profiles) builds the cadence; the push controller sets `retry:` and `X-WGW-Bell-Cadence`; `WGW_JMAP_PUSH_RETRY_MS` still wins for `active` (so `jmap_push.retry_ms` in `config/wgw.php` defaults to null, not 3000, to tell unset from set); `shared` output equals today's numbers; OpenAPI documents the header; env vars are in `config/wgw.php`.
- **Verify with:** `php scripts/done-gate.php`; `vendor/bin/phpunit --filter 'BellCadence|JmapEventSource'`
- **Parallel with:** B

### Chunk B: apply (medium)

- **id:** `bell-cadence-apply`
- **Skill:** workspace, security
- **Inputs:** `path: packages/apps/src/lib/jmap-client/push/event-source-transport.ts:29`, `:306`, `:321`; `path: packages/apps/src/lib/jmap-client/push/mesh-retry-interval.ts:22`; `path: packages/apps/src/lib/api/wgw/jmap-push.ts:129`
- **Done when:** `bell-cadence.ts` parses and clamps the header; the transport updates its timing from every good answer and keeps the last accepted cadence in `localStorage` for 10 minutes (clamped again on read, ignored when older, malformed or unreadable); the absolute `mesh` number replaces the factor; unknown keys, missing keys and unknown `v` are ignored; the header is read only from a `200 text/event-stream` answer; a raised `retry:` keeps push connected; no new `*_POLL_MS` constant appears (the ratchet stays green).
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/jmap-client src/lib/api/wgw`; `node --test tools/network-polls-ratchet.test.mjs`
- **Parallel with:** A

### Chunk C: backpressure (medium)

- **id:** `bell-backpressure`
- **Skill:** api, security
- **Inputs:** spec.md section 4; `path: packages/api/app/Http/Controllers/Api/V1/Jmap/JmapEventSourceController.php:117`
- **Done when:** an install-wide per-minute counter, the factor rule with hysteresis, the factor applied to every announced number and to `retry:`, `load=` in the header, the factor stored for Admin Health, default off (`soft = 0`); measured cost of the counter writes per request on file, database and (when loaded) APCu stores, with sampling 1 in N as the fallback if the write is a visible cost; the per-account cap tests run against the APCu counter (on the file and database stores sampling replaces the cap, spec section 4), and the "a 429 is not counted" rule runs against every store.
- **Verify with:** `php scripts/done-gate.php`; `vendor/bin/phpunit --filter 'BellBackpressure|JmapEventSource'`
- **Parallel with:** D (after A and B)

### Chunk D: route limits (small)

- **id:** `bell-route-limits`
- **Skill:** api
- **Inputs:** `path: packages/api/app/Http/RateLimiting/JmapPushRateLimiters.php:35`, `:38`; spec.md section 5
- **Done when:** the limiter reads the profile's browser and account numbers (formula and overrides); `shared` stays 60 / 300; `docs/realtime-capacity.md` no longer says the limit is not a setting.
- **Verify with:** `vendor/bin/phpunit --filter 'JmapPushRateLimit|BellCadence'`
- **Parallel with:** C

### Chunk E: measure, tune, docs, ratchet (medium)

- **id:** `bell-cadence-measure-docs`
- **Skill:** testing, document
- **Inputs:** harness `path: packages/apps/e2e/traffic-budget.spec.ts:1`; `path: docs/realtime-capacity.md:230`; `path: tools/network-polls-ratchet.test.mjs:31`; k6 push scenario `path: tools/load/rtc-shared-hosting.k6.js`
- **Done when:** a permanent harness scenario measures doorbell requests a minute (active, idle, hidden), the delay until a change is seen (with and without mesh `check-now`) and the profile budget check, per profile, plus the delay of a wake reconnect and of a REST `GET .../changes` pull behind the bell under a tab-switch load on `shared` (their governor class and queue time; the result decides whether a wake reconnect needs a small priority credit, see 2525 section 1.7), and the server time per push request and per profile (pace times cost at 50 and 200 colleagues; it decides how much the server cache of 2525 section 2.6 is worth); the k6 push scenario runs at each profile's interval with 16 and 32 browsers against PHP-FPM with five children and records busy children, which sets the real soft limits; `own` is measured on a real own-server stack (or dropped to `standard` values); a parity test checks that the client's built-in numbers equal the `shared` profile; the docs tables (profiles, settings per install channel, interval by mesh state in `docs/architecture/jmap-push.md`, `docs/install-docker.md` env table, ratchet comment, cross-reference in `.agents/specs/2284-traffic-budget`) are updated; backpressure is turned on per profile with the measured soft limits.
- **Verify with:** `WGW_TRAFFIC_MINUTES=3 pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs -g "bell cadence"` (own ports, one stack at a time); `pnpm run check:agent-docs`; `node --test tools/`
- **Parallel with:** none (last)

### Chunk F: slow class by audience (medium; after the wake gaps close)

- **id:** `bell-slow-class`
- **Skill:** workspace, api
- **Inputs:** spec.md section 8; `path: packages/apps/src/presence-core/src/presence-store.ts:204`; `path: packages/apps/src/lib/offline/core/collection-check-now.ts:23`; `path: packages/api/app/Events/NotifyListener.php:30`
- **Done when:** the presence store reports "complete for every Team room" (all other users' peers linked, room under 32, held 30 s) through the existing mesh port; the transport uses the announced `mesh` value only while complete and only while every open source is covered or has a tolerance at least as long; the profile's `mesh` values move to the proposed slow class only after the wake gaps (Team grants, task comments, a sharee's writes, own devices) are closed by their own tasks; measured numbers for linked and unlinked per profile are in `docs/realtime-capacity.md`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/jmap-client src/presence-core`; the traffic harness scenario with two users, per profile
- **Parallel with:** none (after B and E, and after the wake-gap tasks)

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API unit: profile table, clamps, governor-share rule, 45 s cap, override precedence (`WGW_JMAP_PUSH_RETRY_MS` wins for active), derived route limits.
- [ ] API unit: backpressure factor rule, hysteresis, convergence under constant and falling demand, `soft = 0` off, per-account cap (one account sending far above its cap adds only `k x pace`; laptop, phone and a second browser count as three), a 429 is not counted.
- [ ] API feature: push answer carries `retry:` and `X-WGW-Bell-Cadence`; header absent for `off`; no 429 from backpressure; route limit per profile.
- [ ] Client unit: parse and clamp (floors, order, unknown keys, bad `v`, header on non-stream answers ignored), mesh absolute number, a raised `retry:` keeps push connected, built-in numbers without header, last accepted cadence reused within 10 minutes and ignored after (also malformed or storage error).
- [ ] Mixed versions: old client against new server (follows `retry:`), new client against old server (built-ins); both by test doubles in the unit and feature suites.
- [ ] Measurement (chunk E): per profile, doorbell requests a minute active / idle / hidden and delay until a change is seen, with and without mesh; k6 at each profile interval with 16 and 32 browsers on FPM with five children; compare with the spec's table and update it.
- [ ] Rollout check on a `shared` install: requests a minute unchanged (20 / 10 / 2) before and after chunks A and B.

## Rollout

1. Ship A and B in either order. `shared` is unchanged; `standard` changes when its numbers are set to 2 s (that default is product question 1; until answered, `standard` can ship with `shared`'s doorbell numbers and only the mechanism lands).
2. Ship D with the derived limits (`shared` identical).
3. Ship C with `soft = 0`. Turn it on per profile in E after measurement; announce it in the release notes with the env variable that turns it off.
4. Release note for admins: new settings, new `own` profile, floor of 1000 ms for the push retry (was 500).

## Doc updates

- `docs/realtime-capacity.md`: profiles table gains the bell columns and `own`; settings per install channel; "The push route also holds a fixed limit … not a setting" replaced.
- `docs/architecture/jmap-push.md`: interval section lists the announced cadence and backpressure.
- `docs/install-docker.md`: new env variables.
- `.agents/specs/2284-traffic-budget`: cross-reference to this folder.

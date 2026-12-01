Source: #2523 (body-hash: 73c81caa)
Goal: WeGotWorkspace/Product#153

# Doorbell cadence per install profile

Technical translation of #2523 (Epic #2284, milestone "Traffic budget"). Written against `origin/main` at `922488b32` (2026-12-01). Numbers are labelled **measured** (my runs, below), **read** (from code or docs) or **guess**. Design only: the pull request that adds these files changes no feature code. Measurements and the raw inventory are in the spike note `spike-bell-cadence.md` (shared notes folder of the session group).

## Goal

The push doorbell (`GET /api/v1/jmap/events/{types}/{closeafter}/{ping}`) is one short poll that answers at once and closes. It is the biggest background request of every browser: 20 a minute active, 10 idle, 2 hidden at the default 3 s. As more live data moves behind it (Epic #2284: Docs threads, rooms, Meet calls, the availability and task-comment bells in #2521), it becomes the one regulator of background traffic. Today its pace is split over one server variable (`WGW_JMAP_PUSH_RETRY_MS`, active only) and six client constants that the server cannot touch, and the route limits are fixed numbers.

This spec lets the server announce the whole cadence per install profile (`shared`, `standard`, `own`, `off`), next to the governor budget it already announces, and lets a busy server ask browsers to slow down and later speed up again. Strict shared hosts keep today's numbers exactly; Docker and own servers can be faster; no install is ever slower than it is today unless it is overloaded.

## Non-goals

- Long-lived streaming (SSE that stays open, WebSocket) as a default or for `shared` / `standard`: it holds a PHP worker per browser. Noted in plan.md as a later opt-in for `own` only.
- Moving the remaining polls behind the bell (thread refresh, 60 s safety polls, availability, admin update status). Sibling work: #2518, #2519, #2521 and later tasks. This spec only lists them.
- Changing the governor's budget numbers or its classes (`TrafficBudget` profiles stay as they are; `own` is added).
- A per-user adaptive cadence (faster after a change). Listed as a product question.
- Native DAV clients (their own schedule).

## Affected packages

- `packages/api`: `config/wgw.php`, `app/Support/BellCadence.php` (new, next to `TrafficBudget`), `JmapEventSourceController`, `app/Http/RateLimiting/JmapPushRateLimiters.php`, tests.
- `packages/apps`: `src/lib/jmap-client/push/` (cadence parse and apply, transport, hub), tests, e2e harness scenario.
- `docs`: `docs/realtime-capacity.md`, `docs/architecture/jmap-push.md`, `docs/install-docker.md`; ratchet comment in `tools/network-polls-ratchet.test.mjs`; cross-reference in `.agents/specs/2284-traffic-budget`.

## What is set today and by whom (read)

| Setting                                                     | Value                                                                                                 | Where                                                                                     | Side                                      | Env?                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------ |
| Base `retry:` (active interval)                             | 3000 ms, server clamps 500–600 000                                                                    | `config/wgw.php` `jmap_push.retry_ms`, `JmapEventSourceController::retryMs()`             | server announces                          | `WGW_JMAP_PUSH_RETRY_MS` |
| Client default until the first `retry:`; same clamp         | 3000 ms                                                                                               | `event-source-transport.ts` `DEFAULT_PUSH_TIMING.retryMs`, `MIN_RETRY_MS`, `MAX_RETRY_MS` | client                                    | no                       |
| Idle (no pointer, key, wheel or touch in any tab for 120 s) | `max(visible, 6000)`                                                                                  | `idleRetryMs`; `USER_IDLE_AFTER_MS` in `lib/activity/user-activity.ts`                    | client                                    | no                       |
| Hidden (every tab hidden, no Meet call)                     | `max(visible, 30 000)`                                                                                | `hiddenRetryMs`                                                                           | client                                    | no                       |
| Mesh-linked (link held 30 s)                                | visible × 5/3                                                                                         | `MeshRetryInterval`, `meshLinkedFactor`, `meshLinkedHoldMs`                               | client                                    | no                       |
| Wake gap between two early reconnects                       | 2000 ms                                                                                               | `wakeGapMs`, `reconnectNow()`                                                             | client                                    | no                       |
| Failure back-off, "down" after 2 failures                   | `min(60 s, retry × 2^(n-1))`                                                                          | `maxBackoffMs`, `#fail()`                                                                 | client                                    | no                       |
| Push not offered (501 or not an event stream)               | 300 000 ms                                                                                            | `unavailableRetryMs`                                                                      | client                                    | no                       |
| 429                                                         | wait the longer of `Retry-After` and the back-off; push counts as down, every app backup poll resumes | `unreadOutcome`, `#delayAfter`                                                            | client                                    | no                       |
| `check-now` per peer                                        | at most one per 2000 ms                                                                               | `check-now-throttle.ts`                                                                   | client (writer)                           | no                       |
| Push route limit                                            | 60 a minute per browser (`X-WGW-Browser-Id`), 300 a minute per account                                | `JmapPushRateLimiters` constants                                                          | server                                    | no                       |
| Governor background bucket                                  | `shared` 30 a minute burst 10; `standard` 120 burst 30; the bell is background class                  | `request-governor.ts`, `TrafficBudget.php`, `SendTrafficBudget`                           | server announces, service worker enforces | `WGW_TRAFFIC_*`          |

Facts the design relies on (read from code):

- One tab per browser holds the stream (Web Locks leader in `jmap-push-hub.ts`), so every number is per browser.
- Idle and hidden are absolute floors, `max(visible, floor)`: a server base of 10 s makes idle 10 s, and a server base of 2 s still leaves idle at 6 s. The server cannot make idle or hidden faster.
- "Push healthy" (what lets app backup polls rest) goes false on 429, on two failures in a row, and on "not offered". A long `retry:` does not change it. Backpressure by 429 would therefore wake every app poll (4–10 s each) and make load worse.
- Wake paths (`reconnectNow`: mesh `check-now`, tab visible) skip the interval; only the 2 s wake gap and the 60 a minute route limit bound them.
- The budget header parser ignores unknown keys (`parseTrafficBudget`) and the SSE parser ignores unknown fields (`sse-reader.ts`), so new numbers cannot break an old client.
- Heartbeat on push: the push read keeps a browser's named signaling peers alive; peers expire after 60 s (Meet) or 90 s (Docs, presence) without a read (`docs/realtime-capacity.md`). A hidden interval above about 45 s would let a quiet room's peers expire.

## Measured: what the cadence costs and buys

Local stack on one Mac (PHP built-in server, 5 workers, fresh SQLite, Vite dev, one browser stack at a time), 2026-12-01, harness meter counting what reaches the server. Method and raw files: spike note. The server was restarted with `WGW_JMAP_PUSH_RETRY_MS` 2000, 3000, 5000 and 10 000.

**Doorbell requests per minute of one browser** (120 s window each):

| Base `retry`                                | Active            | Idle    | Hidden  |
| ------------------------------------------- | ----------------- | ------- | ------- |
| 2000 ms                                     | 29.5              | 10      | 2       |
| 3000 ms (today)                             | 20                | 10      | 2       |
| 5000 ms                                     | 12                | 10      | 2       |
| 10 000 ms                                   | 6                 | 6       | 2       |
| 3000 ms with a linked mesh (two colleagues) | 11.9 (gap 5.05 s) | not run | not run |

The rate is `60 000 / interval` at every point. A base below 6 s changes only the active rate today, because idle and hidden are client floors.

**Delay until the doorbell answer carries a change** (another writer, 14 writes at random phases; 8 for idle; seen at the page that asked; the app's follow-up read adds a few hundred ms):

| Base `retry` | State       | Median | p90    | Max    |
| ------------ | ----------- | ------ | ------ | ------ |
| 2000 ms      | active      | 1.17 s | 1.68 s | 1.73 s |
| 3000 ms      | active      | 1.53 s | 2.81 s | 2.90 s |
| 5000 ms      | active      | 1.79 s | 4.13 s | 5.05 s |
| 10 000 ms    | active      | 6.98 s | 9.63 s | 9.99 s |
| 3000 ms      | idle (6 s)  | 3.11 s | 5.09 s | 5.09 s |
| 10 000 ms    | idle (10 s) | 6.07 s | 8.46 s | 8.46 s |

Rule of thumb that fits every row: median about half the interval, worst case about the interval. The 5 s and 10 s medians are noisy at 14 samples.

**Not measured:** the delay with a mesh `check-now` (the link is confirmed, a write in a colleague's browser was not driven; existing docs say well under a second: guess); intervals the client cannot be told yet (idle 4 s, hidden 20 s, active 1 s: rates are arithmetic, latencies follow the rule of thumb: guess); a real shared host, MySQL, PHP-FPM, a production build, server load per browser (only the existing laptop numbers in `docs/realtime-capacity.md`: 32 browsers at 3 s is 605 requests a minute and 0.73 of 5 children busy, 15%; at 5 s 363 a minute and 0.32, 6%); the governor queue delay a second background consumer sees behind the bell.

## Technical constraints

### 1. Profiles

One profile name picks both the governor numbers and the bell numbers: `WGW_TRAFFIC_PROFILE` gets a fourth value, `own`. Defaults stay: Docker channel `standard`, zip `shared`; `own` and `off` only when set. Values (milliseconds; requests a minute in brackets are `60 000 / interval`):

| Number                                             | `shared`     | `standard`     | `own`          | `off`     |
| -------------------------------------------------- | ------------ | -------------- | -------------- | --------- |
| `active` (`retry:`)                                | 3000 (20)    | 2000 (30)      | 1000 (60)      | built-in  |
| `idle`                                             | 6000 (10)    | 4000 (15)      | 3000 (20)      | built-in  |
| `hidden`                                           | 30 000 (2)   | 20 000 (3)     | 10 000 (6)     | built-in  |
| `mesh` (held link)                                 | 5000 (12)    | 3500 (17)      | 2000 (30)      | built-in  |
| `wake` (gap between early reconnects)              | 2000         | 2000           | 1000           | built-in  |
| Browser route limit, a minute                      | 60           | 70             | 130            | 60        |
| Account route limit, a minute                      | 300          | 350            | 650            | 300       |
| Install-wide soft limit for backpressure, a minute | 400          | 1200           | 0 (off)        | 0 (off)   |
| Governor numbers                                   | 30 / 20 / 10 | 120 / 120 / 30 | 120 / 120 / 30 | 0 / 0 / 0 |

Where the values come from:

- `shared` is today's behaviour, measured above (20 / 10 / 2, median 1.5 s, worst 2.9 s active; 3.1 s and 5.1 s idle). A zip install changes nothing.
- `standard` active 2000 is the measured 2 s row: 29.5 a minute, median 1.17 s, worst 1.73 s, which uses a quarter of the governor's 120. Idle 4 s, hidden 20 s and mesh 3.5 s keep today's ratios (idle ×2 of active, hidden ×10, mesh ×5/3 rounded up to the next 0.5 s); their rates are arithmetic, not measured.
- `own` is a guess extrapolated from those rows (1 s: 60 a minute). The code allows it (floor 500 ms). It is **provisional until measured** in chunk E on a real own-server stack and may be dropped to `standard` values.
- `off` announces nothing: a client keeps its built-in numbers (the `shared` row) and the route limits stay at today's constants. It is the "no cadence control" setting, not "no bell". Governor numbers are `off` as today.
- Route limits are derived, not typed: `browser = 60 000 / active + 60 000 / wake + 10` (regular reconnects, plus the most early reconnects the wake gap allows, plus margin; for `shared` that is 20 + 30 + 10 = 60, today's number); `account = 5 × browser` (about five busy browsers, as today).
- The soft limit for `shared` comes from the existing laptop table: 605 requests a minute used 15% of five children, so 400 a minute is about 10% of the pool (read, then arithmetic). `standard` is a guess (larger pools): chunk E measures both with FPM before the numbers ship.

Rules every profile obeys (server checks them when it builds the cadence, and clamps instead of failing):

1. **Governor share.** The bell is background class and draws from the background bucket (`docs/realtime-capacity.md`). Its steady active rate may not exceed two thirds of `background`, and its idle rate not one third: `60 000 / active ≤ ⅔ × background`, `60 000 / idle ≤ ⅓ × background`. `shared`: 20 ≤ 20 and 10 ≤ 10. `standard`: 30 ≤ 80, 15 ≤ 40. `own`: 60 ≤ 80, 20 ≤ 40. A `shared` server told `active=2000` is clamped to 3000 (29.5 would take the whole bucket). With `background = 0` (unpaced) the rule does not apply.
2. **Order.** `active ≤ idle ≤ hidden`, `mesh ≥ active`, all at least 1000 ms (`wake` too), all at most 45 000 ms (below the 60 s peer timeout, minus one round). An explicit env override above 45 000 up to 600 000 stays allowed as today, with a warning in the docs.
3. **Per-browser budget.** The Epic budget (30 active, 10 idle, 4 hidden a minute) is the `shared` profile's budget. Other profiles' budget is their governor numbers; the harness checks each profile against its own.

### 2. Announcing it

- A new response header on **push answers only**: `X-WGW-Bell-Cadence: v=1; active=3000; idle=6000; hidden=30000; mesh=5000; wake=2000; load=1`. Not on every API answer: the transport is the only reader, and the governor needs nothing from it.
- `retry:` keeps the active value (after backpressure) so an old client still follows the base. An old client ignores the header and keeps its own idle (6 s), hidden (30 s) and mesh (×5/3), which is today's behaviour.
- An old server sends no header: the client uses its built-in numbers (`DEFAULT_PUSH_TIMING`, equal to the `shared` row), exactly as today.
- Unknown keys in the header are ignored; a missing known key keeps its built-in value; a header with a different `v` is ignored whole.
- Admin settings: `WGW_TRAFFIC_PROFILE` (adds `own`), one override per number (`WGW_BELL_ACTIVE_MS`, `_IDLE_MS`, `_HIDDEN_MS`, `_MESH_MS`, `_WAKE_MS`), `WGW_BELL_BROWSER_PER_MINUTE`, `WGW_BELL_ACCOUNT_PER_MINUTE`, `WGW_BELL_SOFT_PER_MINUTE` (0 turns backpressure off). `WGW_JMAP_PUSH_RETRY_MS` stays and, when set, wins over the profile for `active`, so installs that raised it by hand keep their setting.

### 3. Applying it (client, one place)

- A new module `lib/jmap-client/push/bell-cadence.ts` parses and clamps the header; the transport calls it on every good push answer and updates its timing (`retryMs`, idle, hidden, mesh, wake gap) from it. Apps and the hub need no change: they only see the interval of the leader tab's transport.
- The mesh factor (`meshLinkedFactor`) becomes the announced absolute `mesh` number; `MeshRetryInterval` keeps its 30 s hold and its "lose the link at once" rule.
- **Clamp (client, does not trust the server):** each number into `[1000, 600 000]`, then `active ≤ idle ≤ hidden`, `mesh ≥ active`, `wake ≥ 1000`. Header trusted only from a `200 text/event-stream` answer to this origin's push request; never from an error, a cached answer (`Cache-Control: no-store` stays) or another origin. The client clamp alone allows up to 120 doorbell requests a minute from one browser (60 regular at the 1000 ms floor plus 60 early reconnects at the 1000 ms wake floor). The hard stop is the server's route limit for the install's profile (60 a minute on `shared`, 70 on `standard`, 130 on `own`): past it the browser gets a 429 and backs off. A forged or broken low number therefore costs at most that limit before the 429; an honoured cadence never reaches it; a high number only makes updates slower.
- First visit: built-in numbers until the first answer (one round). Nothing is persisted between visits.

### 4. Backpressure

- **Signal.** An install-wide count of push requests in the current and last full minute, kept as one cache counter per minute (`Cache::add` then `increment`, so file and database cache both work). It is a request count, not CPU: shared hosts rarely expose FPM status, and `sys_getloadavg()` shows the whole machine. The cost of the extra cache write per push request is part of the chunk C measurement.
- **Level.** `demand = observed rate × current factor` (the factor already thinned the rate). `factor = min(6, max(1, ceil(demand / soft)))` where `soft` is the profile's soft limit; `soft = 0` means factor 1 always.
- **What the factor does.** Every announced number is multiplied (active, idle, hidden, mesh) and `retry:` carries `active × factor`; the wake gap is multiplied too, so early reconnects cannot bypass it. Results are capped at 45 000 ms (rule 2). The header carries `load=<factor>` for diagnostics.
- **Rise and fall.** The factor rises at once when demand passes `soft × factor` (the next push answer carries it). It falls one level only after a full minute with `demand < 0.7 × soft × (factor − 1)`; that hysteresis stops the flip-flop where the thinned rate falls under the limit and releases everybody at once. A client adopts a new value on the first answer after it, so the worst delay is one old interval.
- **Not a 429.** The route limit stays the hard stop for one misbehaving browser; backpressure never answers 429 (it would wake every app poll, see above).
- **Visible.** The factor is written to the Admin Health data (read only) so a "browsers were asked to slow down" line is possible later; showing it is a product question.
- Backpressure is off by default (`soft = 0`) in the first release; chunk C ships it, chunk E turns it on per profile after the measurements.

### 5. Route limits as profile values

`JmapPushRateLimiters` reads `BellCadence::browserPerMinute()` and `accountPerMinute()` instead of constants. The formula in section 1 applies unless overridden. The limit still answers 429 with `Retry-After`. A browser that was told a cadence and honours it can never reach its limit (the limit includes the wake headroom).

### 6. Interaction with the governor's background bucket

The bell is the biggest consumer of the background bucket (20 of `shared`'s 30). The rules in section 1 keep at least a third of the bucket for everything else. A second background consumer waits in the service worker queue (up to 30 s) while the bell is active; the signaling lane exists for rooms. With every remaining poll moved behind the bell (siblings) the bell's share can shrink, and then `active` may be shortened for `shared` too: that is a later decision, with its own measurement.

### 7. What "everything through the bell" still lacks (read)

Requests that still run while push is healthy: thread refresh 15 s while visible (`thread-ui/src/use-thread.ts`, no thread or task-comment bell yet); notifications inbox safety poll 60 s; Calendar invitations safety poll 60 s (#2519); team availability 60 s while the panel is open (#2521, #2519); admin update status 60 s (2 s while an update runs; no push type); session keep-alive 5 min; presence team check 5 min; Meet room probes only inside Meet; room mailbox fast polls only while a peer connects (20 s window); Yjs HTTP fallback only without a data channel. The backup polls of Notes, Contacts, Tasks, Calendar, chat, Docs threads and call activity already run only while push is down (#2296). Detail table: spike note, section 2.

## Security

- The cadence header carries only configuration numbers; no user data, no secrets.
- A hostile page cannot lower the cadence: it cannot change a server answer. The risk is a forged or misconfigured answer (broken proxy, a bad env value). Both ends clamp: the server floors at 1000 ms and applies the governor-share rule; the client floors again at 1000 ms and trusts only a same-origin `200 text/event-stream` answer. The server's route limit for the profile, not the client clamp, is the hard stop (the client clamp alone allows 120 a minute).
- A caller can mint browser ids; the per-account cap (5 × browser) still bounds the total, as today. The `none` bucket for a missing id stays.
- Backpressure counter keys hold no user or browser identifier (one integer per minute).
- The route limit stays the enforcement; the announced cadence is a courtesy that keeps honest browsers under it.

## Edge cases

- Old client, new server: follows `retry:` (including backpressure), keeps its idle/hidden/mesh numbers. Tested.
- New client, old server: built-in numbers. Tested.
- Mixed fleet behind backpressure: only the new clients scale idle and hidden; old ones scale active only. The factor estimate uses the observed rate, so it still converges.
- A browser whose leader tab changes starts from the built-in numbers and is corrected by its first answer (module state is per tab; nothing is shared between tabs).
- Failure back-off still doubles from `retry` (the announced active value, so it grows with backpressure), capped at 60 s.
- A header that arrives with `active` above `idle` or an unknown `v`: clamped or ignored as described; the transport never throws on it.
- `own` with `retry` below 1000 set by an old env value: clamped to 1000 (a change from the old 500 floor; documented).
- `WGW_JMAP_PUSH_RETRY_MS=5000` on a `shared` install: active 5000, idle stays 6000, hidden 30 000, mesh derived (8500, active × 5/3 rounded up to the next 0.5 s) unless overridden; the governor-share rule passes (12 ≤ 20).

## Product questions (not decided here; for Wouter)

1. Should Docker and Kubernetes installs (`standard`) get live updates sooner by default (active 2 s, 30 requests a minute instead of 20), or stay at 3 s until more of the remaining polls move behind the bell?
2. Is a hidden tab allowed to be up to 30 s behind (20 s on `standard`)? Urgent news uses Web Push, so this only affects a tab nobody looks at.
3. What is the name and the way to switch on the own-server profile: only an admin setting, or something the installer asks? Is `own` the right word?
4. Do shared hosts need a stricter tier below today's numbers (for example 5 s / 10 s / 45 s) as a named choice, instead of the by-hand `WGW_JMAP_PUSH_RETRY_MS=5000` advice?
5. Should Admin Health show "browsers were asked to slow down (level 2)" when backpressure is on? An admin on a small host would probably want to know why updates got slower.
6. Faster for a short time after a change ("conversation mode": 1 s for 30 s after any change seen): wanted? It improves back-and-forth latency at no idle cost, but costs a burst of requests after each change.
7. Long-lived streaming for `own` servers later: wanted as an explicit opt-in, knowing it needs a server that can hold many connections?

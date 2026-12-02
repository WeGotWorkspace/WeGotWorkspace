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

| Number                                             | `shared`                                            | `standard`                | `own`                     | `off`     |
| -------------------------------------------------- | --------------------------------------------------- | ------------------------- | ------------------------- | --------- |
| `active` (`retry:`)                                | 3000 (20)                                           | 2000 (30)                 | 1000 (60)                 | built-in  |
| `idle`                                             | 6000 (10)                                           | 4000 (15)                 | 3000 (20)                 | built-in  |
| `hidden`                                           | 30 000 (2)                                          | 20 000 (3)                | 10 000 (6)                | built-in  |
| `mesh` (slow class, audience covered; section 8)   | 5000 (12) now, 10 000 (6) after the wake gaps close | 3500 now, 6000 (10) after | 2000 now, 3000 (20) after | built-in  |
| `wake` (gap between early reconnects)              | 2000                                                | 2000                      | 1000                      | built-in  |
| Browser route limit, a minute                      | 60                                                  | 70                        | 130                       | 60        |
| Account route limit, a minute                      | 300                                                 | 350                       | 650                       | 300       |
| Install-wide soft limit for backpressure, a minute | 400                                                 | 1200                      | 0 (off)                   | 0 (off)   |
| Governor numbers                                   | 30 / 20 / 10                                        | 120 / 120 / 30            | 120 / 120 / 30            | 0 / 0 / 0 |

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
- First visit: built-in numbers until the first answer (one round). **Last accepted cadence is kept for a short time:** after each accepted header the transport writes the clamped numbers (and the load factor) with a timestamp to `localStorage` (one key, per origin); at start-up, including after a deploy reload and when another tab becomes the leader, it reads them if younger than 10 minutes, clamps them again and uses them until the first answer replaces them. An older value is ignored (a config change must not live on), a storage error or a malformed value is ignored, and nothing is ever written for `off` or for a header that failed the checks above. Reason: without it every browser restarts at the built-in 3 s for one round exactly when a server under backpressure can least take it.

### 4. Backpressure

- **Signal.** An install-wide count of push requests in the current and last full minute, kept as one cache counter per minute (`Cache::add` then `increment`, so file and database cache both work). It is a request count, not CPU: shared hosts rarely expose FPM status, and `sys_getloadavg()` shows the whole machine. The cost of the extra cache write per push request is part of the chunk C measurement.
- **What is counted.** Per account, at most the honoured pace of **its browsers** per minute: `pace x min(distinct browser ids this minute, k)` with `pace = 60 000 / (active x factor)`, the pace the server **announced** to its browsers (20 on `shared` at factor 1, 10 at factor 2), and `k = 3` (a proposal: laptop, phone and a second browser, 60 a minute at factor 1, are honest and must not be counted as 20; a hostile account can mint ids but is capped at `k x pace`: 60 at factor 1, 30 at factor 2). Distinct ids are tracked as hashes of `X-WGW-Browser-Id` per account and minute. A request adds to the install-wide counter only while that account's own counter for this minute (a second cache key, named by a hash of the account name, expiring after two minutes) is still below that cap, `pace x min(distinct browser ids this minute, 3)`, not below one browser's pace. That is two to three cache operations per push request (the install-wide counter, the account counter, the id set), which the counter-store options below and the chunk C measurement cover. A request that was rejected with a 429 is never counted: the rate limiter answers before the controller runs, and the counter lives in the controller, so this holds by construction; it is also an invariant with a test (see plan.md). Reason: one account may send up to the account route limit (300 a minute on `shared`) with self-made browser ids, and on `shared` that alone is 75 percent of the soft limit; counting it fully lets one stuck or hostile client, or many forged `check-now` wakes, slow everyone by one to two levels (active 6 s instead of 3 s). With the cap one account adds at most `k x pace`. Using the announced pace keeps the demand arithmetic honest: demand is the counted rate times the factor, so a hostile account that stays at 60 a minute counts at most `k x 60 000 / (active x factor)` and contributes at most `k x 60 000 / active` to the demand (the quantity that stays 60 on `shared` at every factor; the counted cap itself is 60 at factor 1 and 30 at factor 2), instead of 60 times the factor. Honest browsers follow `retry:` and send at the announced pace, so they stay under the cap. The cap follows the factor with the one-minute lag of the counter.
- **Counter store (alternatives, chunk C measures).** The default cache store is `file`; its `increment` is a read and a write without a lock, so concurrent PHP-FPM children can lose increments (the count is then too low, which errs toward faster, never toward slower). The `database` store does the increment in a transaction, which costs one write per push request, possibly more than the push read itself (about 20 a minute per browser). Options, in order of preference when the measurement shows a cost: (1) **APCu when the extension is loaded** (atomic, in memory, no disk; one set of counters per host, which is what a shared host has): this is the combination meant for the per-account cap; (2) sampling, one in N requests increments by N, which cuts the writes N times and keeps the average, but **does not combine with the per-account cap** (the cap compares exact counts per account and minute, and a sampled count makes the cap noisy); so on an install with only the file or database store, sampling is used for the install-wide counter **instead of** the per-account cap, and the account route limit stays the bound (one account then adds up to its full 300 a minute, the one-to-two-level effect described above); (3) accept the undercount on the file store and say so in the docs. The install-wide counter holds no identifier; the per-account keys hold only hashes.
- **Level.** `demand = observed rate × current factor` (the factor already thinned the rate). `factor = min(6, max(1, ceil(demand / soft)))` where `soft` is the profile's soft limit; `soft = 0` means factor 1 always.
- **What the factor does.** Every announced number is multiplied (active, idle, hidden, mesh) and `retry:` carries `active × factor`; the wake gap is multiplied too, so early reconnects cannot bypass it. Results are capped at 45 000 ms (rule 2). The header carries `load=<factor>` for diagnostics.
- **Rise and fall.** The factor rises at once when demand passes `soft × factor` (the next push answer carries it). It falls one level only after a full minute with `demand < 0.7 × soft × (factor − 1)`; that hysteresis stops the flip-flop where the thinned rate falls under the limit and releases everybody at once. A client adopts a new value on the first answer after it, so the worst delay is one old interval.
- **Not a 429.** The route limit stays the hard stop for one misbehaving browser; backpressure never answers 429 (it would wake every app poll, see above).
- **Visible.** The factor is written to the Admin Health data (read only) so a "browsers were asked to slow down" line is possible later; showing it is a product question. `load=<factor>` in the push header is an integer from 1 to 6 that no client reads; whether to keep it there or show it only in Admin Health is open question 13.
- Backpressure is off by default (`soft = 0`) in the first release; chunk C ships it, chunk E turns it on per profile after the measurements.

### 5. Route limits as profile values

`JmapPushRateLimiters` reads `BellCadence::browserPerMinute()` and `accountPerMinute()` instead of constants. The formula in section 1 applies unless overridden. The limit still answers 429 with `Retry-After`. A browser that was told a cadence and honours it can never reach its limit (the limit includes the wake headroom).

### 6. Interaction with the governor's background bucket

The bell is the biggest consumer of the background bucket (20 of `shared`'s 30). The rules in section 1 keep at least a third of the bucket for everything else. A second background consumer waits in the service worker queue (up to 30 s) while the bell is active; the signaling lane exists for rooms. With every remaining poll moved behind the bell (siblings) the bell's share can shrink, and then `active` may be shortened for `shared` too: that is a later decision, with its own measurement.

### 7. What "everything through the bell" still lacks (read)

Requests that still run while push is healthy: thread refresh 15 s while visible (`thread-ui/src/use-thread.ts`, no thread or task-comment bell yet); notifications inbox safety poll 60 s; Calendar invitations safety poll 60 s (#2519); team availability 60 s while the panel is open (#2521, #2519); admin update status 60 s (2 s while an update runs; no push type); session keep-alive 5 min; presence team check 5 min; Meet room probes only inside Meet; room mailbox fast polls only while a peer connects (20 s window); Yjs HTTP fallback only without a data channel. The backup polls of Notes, Contacts, Tasks, Calendar, chat, Docs threads and call activity already run only while push is down (#2296). Detail table: spike note, section 2.

### 8. Slow bell class with a healthy link (audience-based)

Target model (Wouter): every change written through the web UI is signalled by a **wake** (`check-now`, Tier 0); the bell (Tier 1) exists mainly for changes made **outside** the web UI (native DAV clients, server-originated changes) and as a safety net; the backup poll (Tier 2) runs only while push is unhealthy. The tiers and the source contract are in `2525-live-architecture` (merged, PR #2526); this section covers only the bell's interval.

**Values.** `mesh` in the header becomes the slow class: the interval a browser uses while its link is healthy **for its audience** (below). Idle becomes `max(idle, mesh)`; hidden is unchanged. The rule `mesh ≥ active`, the 45 s cap, the 30 s hold before it applies and "a lost link counts at once" stay as today.

| Profile    | active, unlinked | slow class today (×5/3) | slow class proposed | rate a minute: unlinked / today / proposed | worst delay for an uncovered change: today / proposed |
| ---------- | ---------------- | ----------------------- | ------------------- | ------------------------------------------ | ----------------------------------------------------- |
| `shared`   | 3 s              | 5 s                     | 10 s                | 20 / 12 / 6                                | 5 s / 10 s                                            |
| `standard` | 2 s              | 3.5 s                   | 6 s                 | 30 / 17 / 10                               | 3.5 s / 6 s                                           |
| `own`      | 1 s              | 2 s                     | 3 s                 | 60 / 30 / 20                               | 2 s / 3 s                                             |

Measured anchors: 20 a minute unlinked, 11.9 a minute with a held link at 5 s (median gap 5.05 s), 6 a minute at a 10 s base (median delay 7.0 s, max 9.99 s; noisy, 14 samples). The `standard` and `own` rows, and everything for idle, are arithmetic (60 000 / interval; delay about half the interval on average and the interval at worst). The ratio (3 to 3.3 times the active interval, against 1.67 today) is a proposal, not a measurement: chunk E measures it.

**One browser versus an office (arithmetic).** Doorbell requests a minute behind one IP, all browsers active, `shared` profile:

| Browsers | Unlinked 3 s | Linked today 5 s | Linked proposed 10 s |
| -------- | ------------ | ---------------- | -------------------- |
| 1        | 20           | 12               | 6                    |
| 3        | 60           | 36               | 18                   |
| 10       | 200          | 120              | 60                   |

All browsers idle: 10 each at 6 s today (10 browsers: 100), 6 each at 10 s proposed (60). A host that blocks above 60 a minute per IP still needs an allowlist for ten people, but the proposed class is the first that brings the bell of ten colleagues down to the limit by itself (60 of the 60, before any other request).

**What the bell must still do (it never disappears):**

- Changes made outside the web UI: native DAV clients (Apple Calendar, Contacts, Reminders) and the MCP/AI tools write through the server and no browser is the writer; the server is not a WebRTC peer on PHP. Only the bell sees them. Native clients sync on their own, slower schedule, so a delay of one slow interval (10 s on `shared`) is far below what the client already has.
- Server-originated changes: due alerts, imports, cron work, anything a job writes.
- A lost wake: a wake has no acknowledgement. The bell is the retry.
- Catch-up: reload, sleep, offline-to-online, a tab becoming visible. These already reconnect at once (`reconnectNow`, limited by the profile's wake gap, section 1); that does not change.
- Peers without a link: a colleague whose WebRTC is blocked, a Team above the 32-peer cap, guests, and a link younger than 30 s.
- The user's own other devices (see below).

**A source the wake does not cover must not be slower than its own staleness tolerance.** Each live source declares its tolerance and wake coverage in the live source contract of `2525-live-architecture` (merged): `toleranceSec`, a cadence class (`interactive`, `ambient`, `lazy`), a coalescer gap (`coalesce.minGapMs`, 0 when there is none) and `tier0.coverage` (`all-ui-writes`, `partial` or `none`); here only the number and the coverage matter, and `partial` or `none` means "not covered". The bell is one poll for every source, so the rule is on the shared interval:

- `interval(slow class) + coalescer gap + server cache ttl ≤ min(tolerance of every source that is open in this browser and not covered by a wake)`. The tolerance is end to end: a source that spaces its pulls (availability, gap 60 s) is that much later than the bell alone. A source with no coalescer has gap 0 and one with no server cache (2525 section 2.6) has ttl 0.
- Until a source is covered, the browser keeps the normal class while that source is open. Proposed tolerances, to be confirmed (open question 13 of `2525-live-architecture`): DAV and server-originated changes 30 s (worst case is one slow interval, 10 s on `shared`); Drive metadata 15 s; task comments 15 s (today's thread poll); inbox and alerts 30 s; team availability 90 s (60 s coalescer gap, 10 s slow bell, margin; #2520).
- Worst-case delay of an uncovered change is `interval(slow class) + coalescer gap + cache ttl` (the slow interval alone where gap and ttl are 0, as for DAV changes), the average about half of the bell part. Raising the class from 5 s to 10 s doubles the bell part.

**Coverage today (read; the slow class is switched on only for covered sources):**

| Source                                                          | A wake covers it today?                              | Who is woken                                               | Not covered                                                                          |
| --------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Chat messages                                                   | yes, plus content preview                            | the channel's `members` roster (Teams expanded)            | message from a writer with no cached roster; unlinked members; guests                |
| Docs and Sheets edits                                           | content over the file's collab room, no wake on save | people with the file open                                  | people without it open (they use the bell for the file list)                         |
| Docs comments                                                   | yes                                                  | users named in `X-Wgw-Notified`                            | viewers who are not notified                                                         |
| Notes, Tasks, Contacts, Calendar                                | partly                                               | users with a user grant in the writer's cached `shareWith` | **Team (group) grants**, a sharee's own writes, collections whose list is not cached |
| Task comments                                                   | **no**                                               | nobody (no recipient is named, no nudge, no bell type)     | everyone                                                                             |
| Drive                                                           | **no** (by design: silent)                           | nobody                                                     | everyone                                                                             |
| Inbox / active news                                             | yes                                                  | users in `X-Wgw-Notified`                                  | unlinked users                                                                       |
| DAV client writes, server-originated changes, own other devices | **no**                                               | nobody                                                     | everyone                                                                             |

So before `shared` may move from 5 s to 10 s, these wake gaps must close or the source must keep the normal class: Team grants (the server must name the members, or the client needs the roster), task comments (name the audience, nudge, add the bell type; #2521 specs the bell), a sharee's writes, and the user's own devices. They are separate tasks; this spec only states the dependency (chunk F).

**"Healthy" means linked to the audience, not to any peer.** A user linked only to colleague C who receives an item written by A (not linked to them) would miss the wake and wait for the slow bell. Rule:

- The slow class applies only while the browser is **complete** for every Team room it is in: every other user's peer on that room's roster is linked (`session.isLinked`), the room is not full (under 32), and the link has held 30 s. A Team with no other peer online is complete by definition (nobody can write through the UI; DAV and server changes are the bell's job anyway).
- Personal shares and cross-Team shares: an individual share is only possible between colleagues who share a Team (Teams-visibility decision), so the writer and the sharee are in a common Team room and are covered by the same rule. A share to someone with no common Team room keeps the normal class.
- Cost: one colleague whose WebRTC is blocked keeps every member of that Team on the normal class (3 s instead of 10 s) while they are online. That is the safe failure; a per-peer exception list is possible later.

**The user's own other devices.** Today they are excluded from `meshLinked` and the writer never nudges its own username, so an edit on the laptop does not wake the phone; both rely on the bell. Recommendation (product question below): the writer also sends `check-now` to its own username (own devices are peers on the same Team rooms), and own peers count towards "complete". Cost: one more small message per write; no new trust (same user).

**Wake only.** Content over a Team room stays out of this spec (recommendation in #2526 section 4: not now).

### 9. Team room as a content channel: evaluated, not adopted here

Full table in the spike note, section 6.4; decision text in #2526 section 4. In short: a presence room per Team already exists (32-peer cap, accounts only, access re-checked on every poll, send and heartbeat) and carries wakes and the Meet chat preview today.

- **A. Wake only (recommended, today).** Smallest trust surface; the server stays the truth. Costs one pull after the wake (measured 0.1–0.8 s with a link).
- **B. Content for items whose audience is the whole Team** (Team Drive and Docs items, Team task lists, Team calendar events, Team channel chat), shown as unconfirmed and replaced by the pull. Needs the sender to know the audience (it does not for personal shares, Projects as a filter, per-calendar free/busy, DMs), and authorship and ordering from the server, because any member can spoof another. Teams above 32 peers, blocked WebRTC and users without a link keep the bell: no regression.
- **C. A room per item.** Exact ACL but too much signalling on shared hosting; already how open documents work.

Cadence effect: none of the options changes the bell values; content over RTC would only shorten what a user sees, never what the bell must cover. Backpressure never touches Tier 0.

## Security

- The cadence header carries only configuration numbers; no user data, no secrets.
- A hostile page cannot lower the cadence: it cannot change a server answer. The risk is a forged or misconfigured answer (broken proxy, a bad env value). Both ends clamp: the server floors at 1000 ms and applies the governor-share rule; the client floors again at 1000 ms and trusts only a same-origin `200 text/event-stream` answer. The server's route limit for the profile, not the client clamp, is the hard stop (the client clamp alone allows 120 a minute).
- A caller can mint browser ids; the per-account cap (5 × browser) still bounds the total, as today. The `none` bucket for a missing id stays.
- The install-wide counter key holds no identifier (one integer per minute). The per-account counter and the browser-id set that cap one account's share are keyed by hashes (of the account name, of the browser ids) and expire after two minutes, so no readable user or browser identifier is stored.
- The route limit stays the enforcement; the announced cadence is a courtesy that keeps honest browsers under it.

## Edge cases

- Old client, new server: follows `retry:` (including backpressure), keeps its idle/hidden/mesh numbers. Tested.
- New client, old server: built-in numbers. Tested.
- Mixed fleet behind backpressure: only the new clients scale idle and hidden; old ones scale active only. The factor estimate uses the observed rate, so it still converges.
- A browser whose leader tab changes starts from the last accepted cadence if it is younger than 10 minutes (section 3), otherwise from the built-in numbers, and is corrected by its first answer.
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
8. Is a delay of one slow interval (up to 10 s on `shared`) acceptable for edits made in native clients (Apple Calendar, Contacts) and for server-originated changes, given those clients sync every few minutes themselves? Or should the worst case stay at 5 s?
9. Should one colleague with blocked WebRTC keep their whole Team on the normal (faster, costlier) bell, or may the browser ignore that colleague after a while and accept that their writes arrive at the slow interval?
10. Should the user's own devices wake each other (a write on the laptop wakes the phone through the mesh)?
11. Closing the wake gaps (Team grants, task comments, a sharee's writes, Drive) is a precondition for the slower class on `shared`. Order of work: first the gaps, then the longer interval, or ship the longer interval only for sources that are covered?
12. Task comments: wake only (recommended), or content over RTC as well? (Content needs an "unconfirmed" look in the UI and a per-recipient check; see the spike note, section 6.)
13. Should `load=<factor>` stay in the push answer header, or live only in Admin Health? Today every signed-in user's browser can read the installation's load level (an integer from 1 to 6), and no client uses it. Recommendation: remove it from the header and show it in Admin Health (the diagnostic value stays for admins); header text unchanged until you answer.

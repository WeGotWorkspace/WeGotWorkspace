# Real-time capacity on shared hosting

Reference profile: PHP-FPM with `pm.max_children = 5`. One child serves one request. The instance does not call a third party for real-time traffic.

Clients poll their own signaling route only while a peer connects. Otherwise the JMAP push stream is the doorbell (#2294): its `RtcRoom` state changes when a peer joins or leaves a room the user is in, or a message reaches one of their peers, and each of the user's rooms then polls once. A room behind the doorbell does not poll at all: every push read names the browser's own live peers (`X-WGW-Rtc-Peers`) and refreshes their `seen_at`, so a lone peer stays on the roster (#2287; `packages/apps/src/lib/rtc/session/poll-cadence.ts`, `push-heartbeat-peers.ts`, `room-doorbell.ts`). Only peers the browser names are refreshed, so a closed laptop's peers still expire after the peer timeout (Meet 60 s, Docs and presence 90 s). The server refreshes a named peer at most every 20 s, and a Docs or presence peer only after the access check a room poll runs (share grant or Team membership), so a revoked member leaves a quiet room within about 30 s. A room on a channel the push read does not cover heartbeats every 30 s:

| Channel  | While connecting   | Push connected, nobody connecting    | Push down: nobody reachable | Push down: every reachable peer linked |
| -------- | ------------------ | ------------------------------------ | --------------------------- | -------------------------------------- |
| Meet     | 400 ms, then 1.2 s | no poll (push read is the heartbeat) | 4 s when alone              | 4 s                                    |
| Docs     | 400 ms, then 1.2 s | no poll (push read is the heartbeat) | 2 s                         | 5 s                                    |
| Presence | 400 ms, then 1.2 s | no poll (push read is the heartbeat) | 4 s                         | 20 s                                   |

The push stream itself reconnects every 3 s while someone works, every 6 s while a tab is visible but nobody touched any tab of the browser for 2 minutes (`lib/activity/user-activity.ts`; the first input wakes it at once), and every 30 s while every tab is hidden. A newcomer is therefore seen within one push round plus one poll: about 3.5 s active, about 7 s idle.

In Docs and Presence a peer counts as connecting for 20 s after it appears on the roster or its link drops (`UNLINKED_PEER_FAST_WINDOW_MS`). After that it no longer holds the room at 1.2 s: a page that closed without its leave beacon, or a browser whose WebRTC never opens, used to keep every room it shared at the connecting cadence (#2156). A Docs peer linked through the presence mesh (collab reuse) counts as linked. With push down, the 2 s for an empty Docs room is also how long a newcomer who is not linked yet waits to be found.

Docs over the HTTP fallback (no data channel) polls 1 s while edits flow and for 30 s after the last one, then 2 s. A pair that cannot link stays on the fallback for the whole session, so after 2 minutes without an edit, and once every peer on the fallback has failed 3 dials (the first after 5 s without a link, one more per 10 s), the poll backs off to 10 s: 6 polls a minute instead of 30 (#3259). An edit that arrives then takes at most 10 s plus one poll round trip; that edit, or a local one, puts the poll back on 1 s at once. Local edits are sent as before, 300 ms after typing (`docs-collab-http-poll-cadence.ts`).

Clients do not post session samples. The budget below is signaling polls only.

Presence has one room per own Team (#1921). With more than two Teams, each room's slow intervals (alone, idle) are stretched by `rooms / 2`, so a user in 4 Teams polls 2× one room, never more. Measured for one tab: 14.9 /min alone in one room, 30.0 /min alone in 4 Team rooms; 3.0 /min and 5.3 /min with a linked colleague.

## Scenario

`tools/load/rtc-shared-hosting.k6.js` drives that mix over HTTP:

- N presence peers in one Team room `p_groups.capacity` (default N = 8). Presence has one room per Team (#1921); a user in several Teams polls each of their rooms.
- two Docs rooms, two peers each
- one 6-person call (the Meet cap before #2545; a call now holds 8, or 12 with "Pass video on in large calls", see [Meet join budget per newcomer](#meet-join-budget-per-newcomer-2545))
- a join burst of 10 peers
- a later iteration where a 10th participant joins the call

Run it against a host whose FPM pool is capped at 5 children:

```bash
k6 run -e BASE_URL=https://example.test tools/load/rtc-shared-hosting.k6.js
```

## Sizing result

Rates below are the polls that mix produces. They come from the cadence above, not from a stopwatch on a rented server. Five children finish `60000 / poll_ms * 5` polls a minute. Compare the scenario rate to that ceiling.

| Slice                                                                | Peers  | Cadence | Polls per minute |
| -------------------------------------------------------------------- | ------ | ------- | ---------------- |
| Presence, steady                                                     | 8      | 20 s    | 24               |
| Two Docs rooms, steady                                               | 4      | 5 s     | 48               |
| 6-person call, steady                                                | 6      | 4 s     | 90               |
| **Reference mix, steady**                                            | **18** |         | **162**          |
| Join burst, or the 10th participant while peers are still connecting | 10     | 400 ms  | 1500             |

| If one signaling poll takes | Polls per minute with 5 children | Reference mix (162/min) | Connecting burst (1500/min)            |
| --------------------------- | -------------------------------- | ----------------------- | -------------------------------------- |
| 50 ms                       | 6000                             | about 3% of the pool    | about 25% of the pool                  |
| 200 ms                      | 1500                             | about 11% of the pool   | the pool is full for that short window |

The burst is the constraint. It lasts until ICE settles and Meet drops back to a 4-second poll. A poll that stays under 200 ms fits the reference mix on this profile, including the 10th joiner, as long as that connecting window is brief. A poll slower than 200 ms fills all five children for the whole burst.

Confirm the assumption on the host with the k6 script.

## Browser traffic budget (#2291)

A shared host's firewall may block an IP above about 60 requests a minute, and it counts every tab, window and device behind that IP. Every API answer therefore carries `X-WGW-Traffic-Budget: background=N; bulk=N; burst=N`, and the service worker of each browser (the one place all its tabs' requests pass) paces to it:

- **Background** (the push stream, signaling events, `…/changes`, notification lists, anything marked `X-WGW-Traffic: background`) draws from one token bucket per browser: `background` per minute, `burst` at once, a request waits at most 30 s.
- **Bulk** (marked `X-WGW-Traffic: bulk`: first downloads, prefetch) goes one at a time, `bulk` per minute.
- **Session reads** (`me`, `jmap/session`) of one signed-in session share one answer for 15 s; a write drops it.
- **Everything else** (foreground reads, writes) is never delayed; it takes no token, so a busy download cannot starve the push doorbell.
- A network error, 429 or 503 brakes background and bulk (2 s doubling to 60 s, or `Retry-After`, at most 5 minutes). A brake from a network error ends with the first good answer and never holds the signaling lane or a priority room poll back: after a Wi-Fi stall a call must reconnect at once, and the server was never the problem (#2937).

| Profile    | background / min | bulk / min | burst | Default for                                          |
| ---------- | ---------------- | ---------- | ----- | ---------------------------------------------------- |
| `shared`   | 30               | 20         | 10    | ZIP installs                                         |
| `standard` | 120              | 120        | 30    | Docker and Kubernetes (`WGW_INSTALL_CHANNEL=docker`) |
| `off`      | 0                | 0          | 0     | —                                                    |

`WGW_TRAFFIC_PROFILE` picks the profile; `WGW_TRAFFIC_BACKGROUND_PER_MINUTE`, `WGW_TRAFFIC_BULK_PER_MINUTE` and `WGW_TRAFFIC_BURST` override one number each (clamped 0–10000; `0` turns pacing off for the two per-minute numbers, a burst of `0` is applied as `1`). Until a browser has read the header it holds the `shared` numbers. Without a service worker (first visit, private window) the client's own pacing (pacer, idle cadence) still holds; the governor is the second line. A browser that is idle or has every tab hidden is slowed by the clients' cadence (6 s and 30 s push), not by this budget.

### Signaling lane (#2419)

While a room is joining or dialling a peer (a Meet call, a document's collab room `f_…`, the presence mesh `p_…`), the page tells the service worker (`wgw-meet-lane` message, a name kept for older workers: `join`, `negotiating`, `call`, `left`) and the governor lets that room's polls skip the background queue. The push doorbell read skips it while a peer is dialled or a Meet call is on. Once peers are linked, WebRTC carries the work without the server, so a short burst here buys a fast connect. Nothing else is touched: `/changes`, notifications and other paths stay governed, writes were never delayed, and a 429/503 brake still holds the lane back (a network-error brake does not).

- Collab and presence rooms joined the lane in November 2026. Measured on a dev stack (two browsers, one spreadsheet): connect took 7–8 s, sometimes over 30 s, with the service worker on, against 2.5–3.4 s without it. With the lane it is 2.5–3.0 s.
- The poll lane closes 5 s after the last `join` or `negotiating` signal. A page signals `negotiating` (at most every 2 s) only while a dial is fresh: unlinked for less than `LANE_DIAL_MS` (6 s), and not failed or closed (#2460). A rejoin or a dropped link starts a fresh dial. A peer that died without its leave therefore holds the lane for about 11 s, not the whole first minute. `maxOpenMs` (45 s) caps one opening, but a page that keeps signalling reopens it, so the buckets below are the real cap, not the window. The lane has its own bucket: 10 polls at once, 20 a minute.
- A lane poll takes a background token when the bucket has one, but never puts it in debt. Debt was the slow part: once the lane had pushed the bucket to its floor, the polls right after a join queued for seconds. The governed total is therefore the budget plus the lane: 30 + 20 = 50 a minute on `shared` when sustained. A worst first minute, with both buckets full, can reach both bursts on top; in practice lane polls use up background tokens first. Measured on a dev stack (teammate joining a settled document, first minute): healthy 52–62 requests, of which 8–12 room polls; with a stale presence peer on the roster about 73, of which 18–20 room polls (24 before #2460). The rest of the stale case is the presence room's 20 s fast cadence for an unlinked peer (#2156), which runs on background tokens with or without the lane. About 50 of every first minute are fixed: push reads every 3 s, join and offer writes, and the app's own load. Join and signaling writes (about 10) and doorbell reads stay on the clients' own cadence. The idle rate is unchanged: no signal, no lane.
- An unauthenticated guest (no push stream) gets 10 more polls per `join`, spent first.
- Server side nothing counts the lane: the budget header only tells the client its numbers, and the room routes' own limits (300 a minute per actor and room) are far above this. An office behind one IP still needs the host to allow it, as before.

### Native clients

A native sync client (WeGotDrive for macOS) has one doorbell loop per signed-in account per device, and it runs all day. Fifteen Macs with two accounts each are 30 loops: 120 requests a minute at 15 s, against the 60 a shared host allows. A client cannot see its neighbours, so the server paces it. A request of a signed-in user with `X-WGW-Native-Device` gets five more numbers behind the browser's three, which browsers ignore:

`X-WGW-Traffic-Budget: background=30; bulk=20; burst=10; native-active=90; native-idle=90; native-background=90; native-jitter=90; native-work=1`

| Number              | Meaning for the client                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `native-active`     | Seconds between two doorbell reads for two minutes after a local file operation or a ring. At least 6.                              |
| `native-idle`       | The same when nothing happens. At least 15.                                                                                         |
| `native-background` | The same with a locked screen, low power or no user. At least 60.                                                                   |
| `native-jitter`     | After a wake or a network change the first pull and the first doorbell read wait a random time up to this many seconds. At least 5. |
| `native-work`       | Other background requests a minute for the whole device: change feed, node reads, upload parts. `0` is unpaced.                     |

The client uses the last numbers it heard, keeps them across restarts and is never faster. A person who opens a folder does not wait for them.

- The server counts the loops it saw from an address in the past 20 minutes (`NativeDevices`, in the cache, under a keyed hash of the address) and stretches the intervals so that all loops together stay at `native_doorbell_per_minute`. The longest interval is 10 minutes.
- A loop that just arrived gets the numbers of the busiest moment of the past 8 days. On Monday morning the first Mac already hears the pace of a full office.
- One account counts for 8 loops at most, so made-up device ids cannot stop an office.

| Profile    | doorbell / min / address | work / min / address |
| ---------- | ------------------------ | -------------------- |
| `shared`   | 20                       | 20                   |
| `standard` | 240                      | 240                  |
| `off`      | unpaced                  | unpaced              |

`WGW_TRAFFIC_NATIVE_DOORBELL_PER_MINUTE` and `WGW_TRAFFIC_NATIVE_WORK_PER_MINUTE` override them.

Simulated with the real server code and a virtual clock, `shared` profile, the worst of 12 random starts (`NativeOfficeTrafficTest` holds the first row). Requests are the most in any 60 seconds:

| Office              | all start for the first time | idle | one change rings all | all wake within a minute after a weekend | change everywhere after | after the weekend |
| ------------------- | ---------------------------- | ---- | -------------------- | ---------------------------------------- | ----------------------- | ----------------- |
| 15 Macs, 2 accounts | 48                           | 23   | 38                   | 50                                       | 390 s                   | 430 s             |
| 15 Macs, 1 account  | 32                           | 23   | 38                   | 50                                       | 165 s                   | 225 s             |
| 5 Macs, 2 accounts  | 27                           | 20   | 40                   | 46                                       | 85 s                    | 140 s             |
| 30 Macs, 2 accounts | 78                           | 24   | 54                   | 65                                       | 480 s                   | 525 s             |

So a shared host holds about 15 Macs, and a full office pays with minutes of delay. Thirty Macs go over it when they all wake at once.

**A browser, a Mac and a phone on one address.** The native budget is for native clients only. The host counts everything: one working browser at 30 a minute next to a quiet office of Macs is 50, two are over. Native clients do not make room for browsers, because the server cannot tell how many browsers are busy. An office still has to ask its host to allow its address (below). A phone makes no loop: it pulls when its app or the Files picker opens.

**Waking instead of polling (not built).** The doorbell can become a safety net once a server can wake a device. The shape is fixed so it can be added without changing the client: per device a record with `type` (`apns-app` or `apns-fileprovider`), an opaque `device token` and a `secret`, removed with the device. A wake has no content and only means "pull now".

## JMAP push (event source)

Open apps learn about changes through short-burst requests to `GET /api/v1/jmap/events/{types}/{closeafter}/{ping}` ([architecture/jmap-push.md](architecture/jmap-push.md)). Each request computes the per-type states, answers at once and closes. The client reconnects after `retry:` (`WGW_JMAP_PUSH_RETRY_MS`, default 3000 ms). A request never holds an FPM child open.

The push route has its own rate limit (`wgw-jmap-push`): 60 requests a minute per user and browser (`X-WGW-Browser-Id`), and 300 a minute per account. Requests over the limit get a 429 with `Retry-After`. Push does not spend the account's `wgw-api` budget.

### Scenario

Set `PUSH_USER` and `PUSH_PASSWORD` to add push scenarios to the k6 script:

- `PUSH_BROWSERS` open apps (default 16), each polling the event source every `retry:` with `Last-Event-ID`
- one writer doing single Drive uploads (WebDAV PUT) into `push-load/`
- one writer doing a batch `FileNode/set` of `PUSH_BATCH_SIZE` creates (default 10)

`PUSH_ONLY=1` skips the real-time mix. With `WGW_JMAP_PUSH_SERVER_TIMING=1` on the server, every push response carries a `Server-Timing` header per state source; k6 reports those as `push_state_<source>_ms`.

- `PUSH_USER` may list several accounts with the same `PUSH_PASSWORD` (`load1,load2,load3`); the browsers spread over them. Writes go to the first.
- `PUSH_INTERVAL_MS` makes every browser reconnect at that interval instead of the server's `retry:`, as a browser with a linked presence mesh does (5000).
- `FPM_STATUS_URL` points at the pool's `pm.status_path`; a sampler reads it four times a second and reports busy children as `fpm_busy_children` (the status request itself is subtracted).
- Each browser starts at a random point in its interval, as real browsers do. Without that, every browser fires in the same millisecond and the pool sees bursts that no real install has.

```bash
k6 run -e BASE_URL=https://example.test -e PUSH_USER=… -e PUSH_PASSWORD=… tools/load/rtc-shared-hosting.k6.js
```

One account allows 300 push requests a minute, about 15 browsers at a 3-second interval, so more browsers need more accounts in `PUSH_USER`.

### Local measurement

Measured on a developer laptop (Apple Silicon), not on shared hosting: `php -S` with `PHP_CLI_SERVER_WORKERS=5`, SQLite, one account with an almost empty data set, `PUSH_ONLY=1`.

| Run                | HTTP requests (push and writes) | Push p95 (avg)    | Batch `FileNode/set`, 10 creates, p95 | Single WebDAV PUT, p95 |
| ------------------ | ------------------------------- | ----------------- | ------------------------------------- | ---------------------- |
| 5 browsers, 1 min  | 138, 0 failed                   | 50.6 ms (38.6 ms) | 59.2 ms                               | 203.7 ms               |
| 12 browsers, 2 min | 562, 1 failed                   | 65.8 ms (39.7 ms) | 63.9 ms                               | 205.1 ms               |

State cost per source inside one push request, p95 at 12 browsers: notes 1.9 ms, tasks 1.1 ms, contacts 1.1 ms, files 0.9 ms, chat 0.9 ms, calendars 0.9 ms, inbox 0.2 ms. The rest of the request time is outside the state code (framework boot, authentication, rate limiter).

Caveats:

- The single PUT sits at a flat 200 ms in both runs, while the batch of 10 creates takes about 60 ms. That points to a local network artefact (such as delayed ACK) rather than the marker upsert, but it is not proven, and this number does not isolate the write-side cost.
- The one failed request in the 12-browser run left no line in the server or application log; its cause is unknown.
- `php -S` does not report busy workers, so the FPM busy-children share is not measured. At about 40 ms average, 12 browsers polling every 3 seconds (240 a minute) keep about 0.16 of one child busy (Little's law), roughly 3% of a 5-child pool.

### 3 s or 5 s, by mesh state (#1943)

A browser reconnects every 5 s instead of 3 s while its presence mesh has held a link ([architecture/jmap-push.md](architecture/jmap-push.md#interval-by-mesh-state)). Measured on 2026-11-05 on a developer laptop (Apple Silicon), with PHP-FPM this time: `pm = static`, `pm.max_children = 5`, OPcache on, SQLite, a near-empty data set, three accounts, `PUSH_ONLY=1`, 2 minutes per row. The Drive writers run in every row (12 single PUTs and 2 batches of 10 a minute), so busy children include them.

| Browsers | Interval | Push requests per minute | Push median / p95 | Busy FPM children, average | Busy children, max |
| -------- | -------- | ------------------------ | ----------------- | -------------------------- | ------------------ |
| 5        | 3 s      | 96                       | 44 ms / 85 ms     | 0.11 (2% of the pool)      | 3                  |
| 5        | 5 s      | 57                       | 48 ms / 202 ms    | 0.12 (2%)                  | 2                  |
| 16       | 3 s      | 302                      | 47 ms / 234 ms    | 0.51 (10%)                 | 4                  |
| 16       | 5 s      | 180                      | 48 ms / 294 ms    | 0.32 (6%)                  | 4                  |
| 32       | 3 s      | 605                      | 41 ms / 188 ms    | 0.73 (15%)                 | 4                  |
| 32       | 5 s      | 363                      | 42 ms / 90 ms     | 0.32 (6%)                  | 4                  |

- 5 s cuts push requests by 40% at every size. That is the saving on a host where every browser has a linked mesh; a browser without one keeps 3 s.
- At 16 and 32 browsers the average busy children drop by 35–55%. At 5 browsers push is a small share next to the Drive writers, and the difference is within noise.
- The median request stays at 41–48 ms. The p95 and the maximum move between runs without a pattern: other work on the laptop (load average about 7 during these runs) set them more than the interval did. They are not a result.
- A first pass without the random start had all browsers in step: at 16 browsers and 3 s, p95 255 ms and 4 of 5 children busy at the 95th percentile, against an average of 0.35. Bursts, not the average, fill a small pool.

**Still to do:** run the push scenario on a host with `pm.max_children = 5`, MySQL and a realistic data set, and record push p95, write p95 and busy children here.

### 15 s slow class on `shared` (#2984)

On the `shared` profile the server announces a 15 s slow class (`X-WGW-Bell-Cadence`), which a browser uses once its presence mesh reaches every colleague in its rooms ([architecture/jmap-push.md](architecture/jmap-push.md#interval-by-mesh-state)). Measured on 2026-12-25 on a developer laptop (Apple Silicon) with `e2e/bell-slow-class.spec.ts` against a production preview build (`APP_ENV=production`), MariaDB, PHP-FPM; every API request of every browser counted together, as a shared host counts one address (`WGW_BELL_MEASURE=1` for the two office rows).

| Scenario                        | Bell reads per person per minute | All requests in one minute, together |
| ------------------------------- | -------------------------------- | ------------------------------------ |
| One linked member, quiet minute | 4 (12 at 5 s)                    | n/a                                  |
| Office of 10 idle Team members  | 4 (one browser 3)                | 39 (all bell reads)                  |
| 8-person audio call             | 4                                | 32 (all bell reads)                  |

- A change made outside the UI (written through the API, no wake) showed at p50 4.8 s, p95 8.0 s (n=8; 14.4 s max in an earlier run), inside one slow interval plus a pull.
- A lost link returns the browser to `retry` at once (live cell in the same spec); a colleague online but not linked does too (unit tests: `presence-store.test.ts`, `mesh-check-now.test.ts`).
- Both office rows stay under the 60 a minute a shared host allows one address, with no allowlist.

## Urgent Web Push (after-response send)

A meeting start (`meet.started`, #1670) sends its Web Push right after the response, on the PHP worker that served the write: at most 20 subscriptions per event, all at once over curl multi, within 1.5 s ([architecture/notifications.md](architecture/notifications.md), "Urgent active news"). That worker serves nothing else until the send is done.

### Scenario

Set `URGENT_USER` / `URGENT_PASSWORD` (who starts the meetings) and `URGENT_RECIPIENT` / `URGENT_RECIPIENT_PASSWORD` to add the `urgent` scenario; `URGENT_ONLY=1` runs it alone. Each iteration gives the recipient `URGENT_SUBSCRIPTIONS` push subscriptions, creates a meeting channel shared with them, and joins it, which starts the meeting. Right after the join's response a probe (`GET /api/v1/health`) goes out. Run the API with **one** PHP worker (`pm.max_children = 1`, or the built-in server with `PHP_CLI_SERVER_WORKERS=1`): the probe then waits until the send is done, so `urgent_worker_busy_ms` (join start to probe end, minus an idle probe) is how long one meeting start holds a worker. The subscriptions point at FCM with made-up tokens, so every send is a real TLS round trip that FCM answers with 410; the server prunes them and the next iteration posts them again. `WGW_PUSH_URGENT_MAX_SUBSCRIPTIONS` raises the cap for a measurement only.

### Measured cutoff (2026-11-03)

PHP built-in server with one worker, SQLite, on a MacBook over a home connection to FCM. Ten meeting starts per row (five for the uncapped 40). Encryption and the push round trips are both inside the numbers.

| Subscriptions of the recipient | Cap | Sent after the response    | `urgent_worker_busy_ms` median | p95    | max    |
| ------------------------------ | --- | -------------------------- | ------------------------------ | ------ | ------ |
| 0                              | 20  | 0                          | 16 ms                          | 37 ms  | 45 ms  |
| 5                              | 20  | 5                          | 138 ms                         | 230 ms | 245 ms |
| 10                             | 20  | 10                         | 144 ms                         | 215 ms | 230 ms |
| 20                             | 20  | 20                         | 181 ms                         | 236 ms | 249 ms |
| 40                             | 20  | 20 (20 left for the sweep) | 179 ms                         | 243 ms | 266 ms |
| 40                             | 40  | 40                         | 316 ms                         | 616 ms | 651 ms |

Up to 20 the cost is one round trip plus a little encryption per subscription; above 20 the tail grows (one slow handshake holds the whole batch). **The cutoff stays at 20**: a meeting start holds a worker for about 0.2 s, well inside the 1.5 s deadline, and a recipient with more devices gets the rest on the next cron tick. Not measured yet: a shared host with `pm.max_children = 5` and a slower CPU, where encryption weighs more.

## Requests per browser (#2284)

A shared host counts requests per IP, and a router puts every tab, PWA window and device of an office behind one. A host that flagged "more than 60 requests a minute" blocked a developer's IP; its log showed peaks of 1277 a minute. The suite therefore has a budget per browser, and a harness that measures it.

### Budget

| Situation                                                           | Budget                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------- |
| Active (someone touches a tab)                                      | at most 30 a minute                                      |
| Idle (nobody touched any tab for 2 minutes)                         | at most 10 a minute                                      |
| Every tab hidden                                                    | at most 4 a minute                                       |
| Any 10 seconds                                                      | at most 30 requests                                      |
| Cold start: a fresh browser opens five apps, 2000 contacts, 40 docs | fewer than 120 in minute 1, fewer than 40 a minute after |
| One push request with every type                                    | at most 25 ms on the reference stack                     |

Browsers add up. Two people with five tabs each can reach 60 a minute on the active budget alone; ten people would need a host limit of 300 or more a minute for their shared IP.

### Measured

Local stack on one Mac (PHP built-in server, SQLite, Vite dev with the service worker on, one run at a time), fresh browser context, 3-minute window per scenario, every `/api` request of the pages and of the service worker counted. One run per row unless stated. "Before" is `main` on 2026-11-19 (`6aa30fc55`, an earlier version of the same scenarios on the small dev data set). "After" is `main` on 2026-11-25 (`4033aa291`) on a book with 2000 contacts and 40 docs in the Team folder, so the first minutes of every "after" row include those offline downloads (paced to 20 a minute). Compare the last minute to judge the steady state, and treat the 3-minute window as too short to show it for the downloads.

| Scenario                                                            | Before: per minute (busiest 10 s)                                                    | After: per minute (busiest 10 s)                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| One Docs tab, idle                                                  | 80 / 80 / 81 (16)                                                                    | 37 / 25 / 10 (8)                                                            |
| One Docs tab, clicking every 20 s                                   | not measured                                                                         | 40 / 32 / 20 (10)                                                           |
| One Calendar tab, untouched (5 min, #2516)                          | 21 / 16 / 12 / 12 / 13 (5)                                                           | 21 / 14 / 10 / 10 / 11 (6)                                                  |
| Calendar, three colleagues ticked, 2 min (#2520; requests a minute) | active 24 (2 `TeamMember/get`, 4 `getAvailability`), writing 23.5, idle 10, hidden 2 | active 19.5 (0, 0), writing 23 (2, 4), idle 10, hidden 2                    |
| Five tabs, Docs in front, idle                                      | 82 / 69 / 69 (18)                                                                    | 43 / 34 / 32 (10); in an 8-minute run 43 / 35 / 32 / 24 / 10 / 11 / 11 / 11 |
| Five tabs, switching every 15 s                                     | 83 / 75 / 75 (34)                                                                    | 55 / 50 / 48 (16)                                                           |
| Calendar and Contacts, switching every 15 s                         | 73 / 74 / 74 (28)                                                                    | 53 / 31 / 28 (14)                                                           |
| Five tabs, connection drops for 60 s, returns                       | 83 / 88 / 85 (20)                                                                    | 59 / 98 / 31 (44; 79 attempts failed while blocked)                         |
| Cold start, five apps                                               | 397 / 48 / 48 (264; small address book)                                              | 215 / 42 / 32, 204 / 42 / 33, 224 / 41 / 34 (126 to 146)                    |
| One push request with every type (16 types), median, p95            | 14 ms for 13 types                                                                   | 16–17 ms, 19–20 ms (three runs of 200)                                      |

What this meets and does not meet:

- **Met:** the push request stays under 25 ms. One Docs tab idle reaches 10 a minute in its third minute. In the cold-start run whose timeline was read bucket by bucket, about 190 requests went out in the first 20 seconds and no later 10 s window held more than 12.
- **Not met:** cold start minute 1 (204 to 224, target under 120) and minute 2 (41 to 42, target under 40). Five idle tabs make 32 in the third minute (budget 10), because that minute still holds paced doc bodies and contact pages; in an 8-minute run they settle at 11 a minute from minute 5 (10 push requests and one `TeamMember/get`). Tab switching makes 48 to 55 a minute against 30. A dropped connection followed by recovery sends 44 requests in one 10 s window against 30.
- One Calendar tab, untouched (#2516; `d61c1bfa6` against this change, one run each, five-minute window after a 30 s settle, CI runner, PHP built-in server, SQLite, Vite dev, push connected). Pushes are 63 requests in both runs (12.6 a minute). The other groups: before, `GET /calendars/{id}/notifications` and `POST /jmap TeamMember/get` once in every minute (5 each), plus one `GET /settings/state` in minute 5; after, both once in minute 1 (at 32 s) and not again, plus the same `GET /settings/state`. The "before" run reverted only the two hooks of this change on this head. The report's `byGroup` covers the whole window; the per-minute split comes from its timeline. Not measured: a second run (the figures differ by a request or two between runs), a real host or production build, a window longer than five minutes, whether push stayed connected for every second (the 63 push requests suggest it did), and the team availability panel (it was closed, so `TeamMember/getAvailability` appears in neither run: a fresh context has no ticked teammate). The last minute still counts 11, one over the budget of 10, and all of it is push except the one `GET /settings/state`.
- Spread recovery (#2482, Epic #2284; three runs each, main `ff7be2467` against the change, one Mac, Vite dev, SQLite, tiny data): connection drop per minute before 22 / 64 / 36, 38 / 58 / 36, 36 / 32 / 74 (busiest 10 s: 36, 35, 37), after 36 / 47 / 34, 33 / 35 / 45, 40 / 44 / 36 (busiest 10 s: 24, 23, 23). Hidden tabs now take turns 8 s apart to come back online (the tab the user looks at is back at once), every backup poll starts at a random point of its first interval, and the inbox poll stays quiet while the tab is offline: inbox polls fell from about 40 to 8 per run. The recovery's total volume (about 55 catch-up requests) is not smaller, so a rolling minute around the recovery still reaches about 70 (before: 71–75); only the 10 s peak is inside the budget.
- With the service-worker governor (PR #2364, head `3d067ed93`, based on `main` of 2026-11-24; the API had no budget header, so the `shared` defaults applied; one run each): cold start 186 / 29 / 28 (busiest 10 s: 85), five idle tabs 40 / 23 / 30 (12), connection drop 40 / 23 / 30 (12; 24 attempts failed while blocked, against 79 without it). In the 8-minute idle run it also settles at 11 a minute. The five-tab and connection-drop runs gave the same per-minute counts although their timelines differ; they are probably the governor's token buckets, which was not checked.
- Not measured: photos, several Teams, a second user, a window longer than 3 minutes, a production build, a real host.

### Meet join budget per newcomer (#2545)

The room cap is a fixed 12 (`RtcSettingsService::MEET_MAX_PEERS`), with or without "Pass video on in large calls" (`meet_relay_tree`); there is no admin setting for it any more, and a `meet_max_peers` value stored by an older release is ignored. From #2627 until now it was 8 without the switch, because without it the speaker uploads about 0.5 Mbps to each viewer (12 people: about 5.5 Mbps and 11 links). A release build on a plain mesh (no frames, no relay tree) was measured at 8 to 15 people with a Galaxy A06 as one of them, in 60 s cells and a 5 minute warm hold at 12: on the phone 12, 13 and 14 passed every cell (no tile in view frozen over 3 s, audio continuous, page at 45 to 59 frames a second) and 15 passed 5 of 6. 12 keeps room to spare: from 13 the phone needs 4 to 12.6 s after joining to show the call screen. The desktop running the other tabs was the limit of that rig, not the call. The cap can rise after phone round 3 and a fix for that slow call screen; the relay tree was not measured above 12. Changes only affect new joins. Someone already in the call who reloads stays in: their leave beacon leaves a note for the Meet peer timeout (60 s), so the rejoin with a new peer id is let in over the cap once; the note is keyed on the browser id for a guest (a reload gives a guest a new session key) and on browser id plus account for a Team member, so the same account on another device still counts as a newcomer. The cap is set by what joining costs each browser already in the call, because the busiest minute of a call is the minute people join.

| Who joins                             | Costs each person in the call, in their join minute | Why                                                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Team member                         | about 2 requests                                    | offer, answer and ICE ride the presence link both already hold (#2541); media state goes over the call's own data channel (#2542). PHP sees the join, a roster poll or two and the doorbell. |
| A guest, or someone from another Team | about 5 requests                                    | no presence link, so that pair signals over PHP as before #2540.                                                                                                                             |

So 12 Team members joining at once stay well under a host limit of 60 a minute, while a call with many guests reaches it sooner: each guest costs about what a Team member cost before #2540, when the worst browser passed 60 from about 8 people. Nothing above 12 is served (#2627): with many cameras on, the sender's upload and CPU run out before the request budget does (spec `.agents/specs/2540-peer-link-signaling/`).

Measured 2026-12-03 on main with #2541 to #2544 (`e1b854e69`) plus this change, `e2e/meet-join-budget-measure.spec.ts` (skipped unless `WGW_MEET_MEASURE=1`): own stack on one Mac (Apache, php-fpm, MariaDB in Docker, production build), every member a browser context in one headless Chromium, fresh accounts in one Team and no other, everyone's presence links up before the first join, audio only, joins 3 s apart. "Join minute" = every API request one browser sends in the 60 s after its own Join click, service worker fetches included.

| People | Run | Join minute per browser (median / max) | Busiest 60 s (max) | Offer, answer and ICE sent to PHP | Every pair connected     |
| ------ | --- | -------------------------------------- | ------------------ | --------------------------------- | ------------------------ |
| 6      | 1   | 27 / 39                                | 39                 | not counted                       | yes (5 call links each)  |
| 6      | 2   | 35 / 49                                | 49                 | 0                                 | yes                      |
| 12     | 1   | 32 / 51                                | 51                 | not counted                       | yes (11 call links each) |
| 12     | 2   | 37 / 53                                | 53                 | 0                                 | yes                      |
| 12     | 3   | 30 / 46                                | 46                 | 0                                 | yes                      |

The Apache access log, counted per account over the same windows, gave the same numbers as the browser in runs 2 and 3 (12 people: 37 / 53 and 30 / 46). Run 1 counted offer, answer and ICE from page open, which mixes in the presence mesh's own dials; the spec now counts the call room after the join only.

The first to join is the busiest: its join minute holds every later join. The spike before #2540 measured 57 / 94 (max at 6 / 12) on the same kind of run with PHP signaling, and 29 / 48 with the prototype (spec, "Measured numbers"); per newcomer that was about 6 before; the runs above give about 1 to 2 after (the first joiner's max goes from 39–49 at 6 to 46–53 at 12). Not measured here: guests in the call (they take the PHP path the spike measured as "today"), separate machines, real phones (#2466), a real shared host.

### Cold start on a large tree (#2063)

A fresh browser opens one app alone, Drive or Docs, on an account whose home holds 20,000 files and folders (400 folders of 49 files, 2,000 of them Markdown; 20,093 live nodes on the server in all). The scenario `cold start on a large tree` counts every listing request (`FileNode/query`, `/search/results`, the REST listings) until none was sent for 90 s, and labels each one: the keyset walk, a folder listing (`parentId`), the top-level roots lookup (`isTopLevel`) or the search route. Same Mac, same data set, production build (`vite build` + `vite preview`) against an API from the same checkout, one run each on 2026-11-27. "Before" is `main` at `da19686dc`, before the file tree; "after" is `main` at `e94b5ce2f`, with every #2063 chunk.

| App alone | Before: listing requests                                                                        | After: listing requests                                                           | Before: all requests per minute (busiest 10 s) | After: all requests per minute (busiest 10 s) |
| --------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| Drive     | 1,244: 1,224 folder listings, 7 search, 7 roots, 4 name lookups, 2 starred; the last after 74 s | 10: walk 3 (15 + 16 + 16 pages), 4 roots, 2 starred, 1 folder; the last after 6 s | 903 / 450 / 23 (583)                           | 65 / 25 (37)                                  |
| Docs      | 479: 407 folder listings, 64 search, 3 starred, 3 shared with me, 2 roots; the last after 15 s  | 7: walk 3, 2 starred, 1 roots, 1 search; the last after 7 s                       | 553 / 35 (365)                                 | 70 / 18 (40)                                  |

- **Met:** the first sync of the tree takes 3 listing requests in both apps (the bound is at most 3 for 20,000 nodes), and it is the same walk whichever app opens first.
- **Left over** (not part of the walk, sent once per open): Drive sends the top-level roots lookup four times in parallel, plus one listing of the open folder; Docs sends one browse `GET /search/results` before it reads the tree, plus one roots lookup; both read `GET /files/starred` twice. Each is one request and does not grow with the tree. (Measured before #3222: stars are now one `FileNode/query { isStarred: true }` request; `GET /files/starred` stays, deprecated, only for the `wegot` CLI.)
- The "after" minutes still hold the other start-up requests (session, settings, push) and the paced offline downloads; the per-minute columns are all requests, not only listings.

To repeat it: write the folders straight into a copy of the data directory (`<data>/files/users/<user>/…`), then build the file and search indexes once per checkout with `SearchReindexRunner::run()` (it runs the FileNode reindex first), so both builds meet the same index. Run `-g "large tree"` with `WGW_TRAFFIC_TREE_MAX_MINUTES` (default 30) as the upper bound per app.

### Measuring the browser budget

The harness is `packages/apps/e2e/traffic-budget.spec.ts` with `e2e/helpers/traffic-meter.ts` and `playwright.traffic.config.mjs`. It is not part of the live tier and not part of CI: the scenarios take about 25 minutes together. A meter counts requests per tab (`sw` for the service worker's own), per endpoint group and per minute, and writes `test-results/traffic/<scenario>.json` with the busiest 10 s, a timeline and the window in epoch milliseconds.

1. Start an API and the app on ports nothing else uses. Playwright reuses a server that already answers on the default ports, so another checkout's stack would be measured by mistake (`lsof -nP -iTCP:9080 -iTCP:5173 -sTCP:LISTEN`). The defaults are API `127.0.0.1:9080` and app `127.0.0.1:5173`; `WGW_E2E_API_URL`, `WGW_APPS_E2E_BASE_URL` and `WGW_APPS_E2E_NO_SERVER=1` point the harness at stacks you started yourself.
2. Run it from `packages/apps`:

```bash
WGW_TRAFFIC_MINUTES=3 pnpm exec playwright test --config playwright.traffic.config.mjs
```

`-g "cold start"` runs one scenario. `WGW_TRAFFIC_MINUTES` is the window per scenario (default 3). `WGW_TRAFFIC_ENFORCE=1` fails a scenario that breaks the budget above; without it the run prints `OVER BUDGET` lines and passes. `WGW_TRAFFIC_OUT` moves the reports. `WGW_TRAFFIC_CONTACTS` (default 2000) and `WGW_TRAFFIC_DOCS` (default 40) size the cold-start data; the spec tops them up and never removes them. 3. The scenarios: one Docs tab idle; one Docs tab with a click every 20 s; one Calendar tab, untouched (`WGW_TRAFFIC_CALENDAR_MINUTES`, default 5; the report `calendar-one-tab-idle.json` has `perMinute` and `byGroup`, and after the idle point the scheduling-notification list and `TeamMember/get` are absent, measured in "Measured" above; `TeamMember/getAvailability` only runs for ticked teammates); five tabs idle; five tabs switching every 15 s; Calendar and Contacts switching; a 60 s connection drop; the cold start; the cold start of Drive or Docs alone on a large tree (#2063, above); and the cost of a push request with every type (plain requests, no browser). 4. Cross-check with the API's own log. With the PHP built-in server the log has one `Accepted` line per request:

```bash
node e2e/traffic-crosscheck.mjs test-results/traffic/suite-cold-start.json api-server.log
```

It prints the browser's per-minute counts next to the server's. They agree within a few requests (the log has whole seconds). Use a log of an API that nothing else talks to during the run: in one session a second client on the default port added 15 to 28 requests to a minute that the browser never sent. A browser count above the server's means requests that never arrived (blocked or cached); a count below means requests the meter missed. 5. To compare a build with and without the service-worker governor (#2291), run the same scenarios against each build's app on the same API and book, one after the other.

### Measuring change-to-visible latency per tier

`traffic-budget.spec.ts` also holds six scenarios named `change to visible: ...` (#2590, Epic #2525). One user writes a task into a list shared with a second user; the second user's open Tasks tab must show the row. The scenario measures the time from the write to the row on screen, once per tier and per tab state, because the doorbell's latency only holds for an active, visible tab:

| Arm                                         | Tier | Tab state                     | Median bound | Slowest sample bound |
| ------------------------------------------- | ---- | ----------------------------- | ------------ | -------------------- |
| Mesh up, writer has a browser               | 0    | active, visible               | 3 s          | 9 s                  |
| Mesh blocked, writer has a browser          | 1    | active, visible               | 10 s         | 30 s                 |
| Writer without a browser (API, as MCP does) | 1    | active, visible               | 10 s         | 30 s                 |
| Writer without a browser                    | 1    | idle (no input for 2 minutes) | 16 s         | 48 s                 |
| Writer without a browser                    | 1    | hidden                        | 40 s         | 120 s                |
| Doorbell request blocked, so only the poll  | 2    | active, visible               | 20 s         | 60 s                 |

The bounds are one retry of the state plus two paced background slots (2 s each on `shared`) plus the pull and paint; idle adds one idle interval (6 s), hidden one hidden interval (30 s), and the backup poll its own 10 s interval. They are loose on purpose, so a busy machine does not fail the run (bug #2604): a scenario fails when its **median** is over the median bound or one sample is over three times it. Each arm takes eight samples (four for idle and hidden, which wait long) at a random phase against the doorbell's retry. The tier 0 arm also fails if no `check-now` reached the observer, so a mesh that never linked cannot pass as tier 0. The scenario does not measure the governor class or queue delay of a wake reconnect (spec 2525 section 1.7); that stays with the traffic scenarios above.

Run them against your own stack as in "Measuring the browser budget" (the idle arm alone waits two minutes):

```bash
pnpm exec playwright test --config playwright.traffic.config.mjs -g "change to visible"
```

`WGW_LATENCY_SAMPLES` replaces the eight samples; `WGW_LATENCY_ENFORCE=0` prints and reports without failing. Each arm prints a `[latency]` line and writes `test-results/traffic/latency-<tier>-<tab state>-<writer>-<doorbell>.json` with every sample. The nightly live workflow runs the scenarios once a night as their own job ("Change-to-visible latency", with its own PHP, Vite and SQLite and the 50-minute global timeout of the traffic config inside the job's 60 minutes), so a tier that got slower shows up as a red nightly, not as user reports.

### Tier health in Copy diagnostics

Settings → Diagnostics → Copy diagnostics (#2204) adds a "Live updates" block to the text, also when no error was recorded. It is the tab's own view and stays on the device (counters live in memory; a reload starts them at zero):

```text
Live updates: tab visible, holds the push stream
Tier 0 RTC wake (presence mesh): healthy, linked to a peer of another user
  check-now wakes: 4 in the last 10 min, 9 since load, last 12 s ago
Tier 1 Doorbell (push stream): healthy, answering
  state changes: ...
Tier 2 Backup poll: healthy, standing by (the doorbell works)
```

| Tier | Healthy when                                                       | Counters                                                                                                 |
| ---- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 0    | this browser's mesh has an open channel to a peer of another user  | `check-now` wakes (counted in the tab that holds the stream)                                             |
| 1    | the doorbell answered in the last two rounds (`hub.connected`)     | state changes received, times it turned healthy and unhealthy (counted in the tab that holds the stream) |
| 2    | the doorbell works (poll stands by), or it is down and a poll runs | poll rounds                                                                                              |

An unhealthy tier 0 only costs latency (the mesh is optional). An unhealthy tier 1 with a healthy tier 2 means the polls cover for it, at the slower cadence of section "Measured". An unhealthy tier 2 means the doorbell is down and nothing polls: changes show up only after a reload. The code is `src/lib/live/tier-health.ts` (the object and the text) and `src/lib/jmap-client/push/tier-counters.ts` (the counters, fed by the push hub, the mesh transport and the backup poll).

### Settings per install channel

| Setting                                                                                                   | ZIP / SFTP (`packages/api/.env`)                                                                                | Docker and Kubernetes (`api.env`, `WGW_INSTALL_CHANNEL=docker`)                            |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `WGW_JMAP_PUSH_RETRY_MS`                                                                                  | 3000. Raise to 5000 on a very small host: push requests drop by about 40%, live updates arrive up to 2 s later. | Same default and meaning.                                                                  |
| `WGW_TRAFFIC_PROFILE` (governor, #2291)                                                                   | `shared` by default: 30 background, 20 bulk a minute, burst 10.                                                 | `standard` by default: 120 / 120 / 30. Kubernetes uses the image, so it is `standard` too. |
| `WGW_TRAFFIC_BACKGROUND_PER_MINUTE`, `WGW_TRAFFIC_BULK_PER_MINUTE`, `WGW_TRAFFIC_BURST` (governor, #2291) | Optional overrides of one number of the profile.                                                                | Same.                                                                                      |

The three `WGW_TRAFFIC_*` settings exist in the release that includes the service-worker governor (#2291). Native clients have `WGW_TRAFFIC_NATIVE_DOORBELL_PER_MINUTE` and `WGW_TRAFFIC_NATIVE_WORK_PER_MINUTE` next to them, both per address. The push route also holds a fixed limit of 60 requests a minute per browser and 300 per account; that is not a setting.

### Offices: ask the host to allow the office IP

Per-browser numbers cannot keep a whole office under a per-IP threshold. If the host limits requests per IP, ask it to allowlist the office's outgoing IP address (and the VPN's, if people connect through one), or to raise the limit for that address. Multiply the active budget by the number of people who work at the same time: 10 people at 30 a minute need a limit of at least 300 a minute, plus margin for their cold starts. Also ask for the exact limit and whether it counts static files, because the budget above counts API requests only. Without an allowlist, a host limit of 60 a minute fits about two people working at the budget.

# One live-update architecture that new apps plug into

Derived from [spec.md](./spec.md). Chunk layout, evidence tables and the alternatives considered. Evidence labels: **R** read, **M** measured by me (local stack, fresh SQLite, own ports, 2026-12-01), **G** guess.

## Goal

One consolidated live architecture: three tiers (RTC, doorbell, backup poll), one declared contract per source, shared code in `src/lib` and `packages/api`, guards in CI. Built in small steps that keep main working after each.

## Budget

Draws from the Epic #2284 traffic budget (the doorbell is the only free-running request of a healthy browser) and from the code-health budget of the "Technical debt" milestone. Displaces: three always-on or safety polls (chunks 1 to 3) and the per-source hand edits listed in spec section 2.3.

## Non-goals

See spec.md Non-goals. In short: no long-lived connection, no ACL change, no Drive engine, no cadence numbers (that is the cadence spec #2528, issue #2523), no mentions design choice.

## What exists

### Tiers and their measured cost and latency

| Claim                                                 | Value                                                                                                                                                                                                                                                                                     | Label                              | Evidence                                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| One Docs tab, visible and active, minute 1            | 20 requests, all `GET /jmap/events/…` (3 s retry)                                                                                                                                                                                                                                         | M                                  | traffic scenario "one Docs tab, idle", 2 min window                          |
| Same tab, minute 2 (user idle for 2 min, 6 s retry)   | 15 requests in the window that crosses into idle (a full idle minute is 10)                                                                                                                                                                                                               | M                                  | same run; idle floor `event-source-transport.ts` `idleRetryMs` 6 s, R        |
| Nothing else is sent by a healthy single Docs tab     | 35 of 35 requests in 2 min are the bell                                                                                                                                                                                                                                                   | M                                  | same run, `byGroup`                                                          |
| Five apps in five tabs, Docs in front, idle, 2 min    | 27 then 15 per minute; 34 of 42 requests are the bell, the rest are contact/team reads and room mailbox                                                                                                                                                                                   | M                                  | traffic scenario "five apps, idle"                                           |
| Five apps, user switches tab every 15 s, 2 min        | 40 then 30 per minute (35 average, **over the 30 budget**); the bell is 35 of 70; the rest are reads after a switch: inbox `GET /notifications?unread` 7, calendar invitations `GET /calendars/{id}/notifications` 4, `ContactCard/get` 6, room mailbox 4, session 3, task list changes 3 | M                                  | traffic scenario "five apps, switches tab"                                   |
| Calendar week + Contacts, switching every 15 s, 2 min | 45 then 39 per minute (42 average, **over 30**); bell 36 of 84; invitations 8, inbox 7, `AddressBook/changes` 7, `ContactCard/changes` 7, room mailbox 5                                                                                                                                  | M                                  | traffic scenario "Calendar week and Contacts"                                |
| Push route limits                                     | 60/min per browser id, 300/min per account, constants                                                                                                                                                                                                                                     | R                                  | `JmapPushRateLimiters.php:30-51`                                             |
| Tier 0 wake, task, mesh up                            | 171, 185 ms (and 1318, 1822 when a throttle or wake gap applied; G)                                                                                                                                                                                                                       | M                                  | scratch copy of `mesh-check-now.spec.ts`                                     |
| Tier 0 wake, DM to bell, mesh up                      | 106, 111 ms (774 and 2309 in the throttled rounds)                                                                                                                                                                                                                                        | M                                  | same                                                                         |
| Tier 1 alone, task, mesh blocked                      | 296, 1322, 1825, 3345 ms                                                                                                                                                                                                                                                                  | M                                  | same                                                                         |
| Tier 1 alone, DM, mesh blocked                        | 105, 963, 1787, 2051 ms                                                                                                                                                                                                                                                                   | M                                  | same                                                                         |
| Meet DM preview over the mesh (Tier 0 content)        | 120 ms                                                                                                                                                                                                                                                                                    | M                                  | `[mesh-check-now] Meet DM preview`                                           |
| Documented earlier                                    | wake 0.12 to 0.42 s mesh up; 0.2 to 3.5 s blocked; Sheets connect 2.5 to 3.0 s with signaling lane                                                                                                                                                                                        | R                                  | `docs/architecture/notifications.md:135-142`, `docs/realtime-capacity.md:82` |
| Chat on push, no mesh, written by an API client       | 0.3 to 9.5 s (governor queue at the high end)                                                                                                                                                                                                                                             | R, from a spec comment, not re-run | `e2e/meet-chat-push.spec.ts` header                                          |
| Server push read, all 16 types                        | median 4.4 ms (200 colleagues x 3 calendars: 4.78 ms), 27 queries                                                                                                                                                                                                                         | R                                  | #2521 harness note                                                           |
| Registry prototype resolve()                          | 2.284 ms vs 2.279 ms median, byte-identical state ids over 21 dumps                                                                                                                                                                                                                       | M (sync spike)                     | spike note, scratch branch                                                   |
| Not measured here                                     | hosted numbers on a real shared host; a Notes Yjs edit between two users; cold start (the sync spike measured 116 to 140 and the merged #2518 reports 116 to 126 requests in minute 1; not re-run here); the bell cost at other retry values (sibling task #2523)                         | -                                  | -                                                                            |

### The shipped latency spec is stale (M)

`packages/apps/e2e/mesh-check-now.spec.ts` waits for `.tasks-main-view__title`, a class with 0 matches in `packages/apps/src`. On current main both task cases fail at the selector while the task is on screen (the failure snapshot shows it). It is a live-tier spec, so this went unnoticed. Chunk 0 fixes the selector; chunk 9 makes the claim a scenario.

### Inventory (R): live channels by tier

Full tables with file:line are in the investigation note; these are the load-bearing rows.

| Tier | Channel                                                                    | Carries           | Code                                                                                        |
| ---- | -------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------- |
| 0    | Collab Yjs rooms (Docs, Sheets, Notes, Task text)                          | content           | `text-editor-core/docs-collab/`, `lib/rtc`, `api: Services/Collab/`                         |
| 0    | Principal mesh: presence, `check-now`, Meet channel previews, collab reuse | wake and previews | `presence-core`, `lib/jmap-client/push/mesh-check-now.ts`, `meet-core/src/meet-mesh-sot.ts` |
| 0    | Meet media and in-call data channel                                        | media, chat copy  | `meet-core/src/meet-rtc-session.ts`, `api: Services/Meet/MeetSignalingService.php`          |
| 0/1  | Room doorbell (`RtcPushHeartbeat`, `RtcRoom` state)                        | wake for rooms    | `api: Services/Rtc/Signaling/`                                                              |
| 1    | Resolver, 11 sources, 16 types, 4 state formats                            | state             | `JmapPushStateResolver.php`                                                                 |
| 1    | Hub, leader tab, `useJmapStateChange`                                      | ring              | `lib/jmap-client/push/*`, `lib/api/wgw/use-jmap-state-change.ts`                            |
| 2    | `usePushBackupPoll`, `JmapInboundAdapter`, `usePushPulledList`, own copies | pull              | `lib/live`, `lib/jmap-client/adapter`                                                       |

### Per app (R)

| App                | Tier 0                    | Tier 1 types             | Tier 2                       | Polls while push healthy              |
| ------------------ | ------------------------- | ------------------------ | ---------------------------- | ------------------------------------- |
| Notes              | Yjs body                  | Note, Notebook           | 10 s                         | no                                    |
| Calendar           | wake                      | CalendarEvent, Calendar  | 10 s                         | invitations 60 s, availability 60 s   |
| Contacts           | wake                      | ContactCard, AddressBook | 10 s                         | no                                    |
| Tasks              | Yjs text, wake            | Task, TaskList           | 10 s (own seat)              | no                                    |
| Drive              | wake (no nudge for Drive) | FileNode                 | none                         | no                                    |
| Docs               | Yjs, collab reuse         | FileNode, DocThread      | 4 s (pulled-list)            | no                                    |
| Sheets             | Yjs                       | DocThread (comments)     | 4 s                          | no                                    |
| Chat (Meet)        | preview + wake            | ChatMessage, ChatChannel | 4 s                          | no                                    |
| Meet calls         | media, data channel       | MeetCall, RtcRoom        | 5 s                          | invite probe 2.5 s on the invite page |
| Notifications      | wake                      | Notification             | 15 s                         | 60 s ack retry                        |
| Projects           | none                      | Project                  | none                         | no                                    |
| Threads (comments) | none                      | **none**                 | **15 s always**              | **yes**                               |
| Settings           | none                      | none                     | none                         | none                                  |
| Admin              | none                      | none                     | 60 s idle, 2 s during update | yes                                   |

### Divergence (R), the short list

Healthy vs Connected are one hook with two names; four variants of "poll while down"; 7 `NO_TYPES` copies and per-app type lists with no client registry; five cursor-storage schemes; four "wait for the other tab" constants and seven seat/leader/lock mechanisms; three different notify-other-tabs functions; app key strings that differ between client and server (`calendar`, `calendars`, `meet-chat`, `chat`); "adapter missing" returns false in three apps and true in three; ratchet blind spots; doc drift (OpenAPI list lacks `Project`, comment says 12 types). Three RTC channels differ in room naming, peer id format, auth, re-check on use (Meet does not), peer timeout and cap.

## Considered

- **Server registry as a pure refactor** (sync spike): rejected as a stand-alone refactor because it is bigger by 70 lines and cuts no request; accepted as chunk 4 because it makes the next source one class and pins state bytes with a golden test.
- **One shared source object for `Foo/get` and the push state**: rejected for now (large, touches every JMAP method, no user-visible gain). The conformance test ("state equals the pull") gives the same guarantee without the rewrite.
- **A new engine on the client**: rejected; the shared engines exist twice (`JmapInboundAdapter`, `usePushPulledList`). The chunk adds a declaration and one hook that composes them.
- **Long-lived SSE/WebSocket**: rejected by the product lead (shared hosts).
- **Team room as content channel**: not now; decided wake-only (spec section 4, question 1).
- **Per-type subscription instead of `*`**: decided against (question 8), confirmed after the review. The middle road is chosen instead: expensive `lazy` sources are cached per user for half their tolerance (spec section 2.6, chunk 4c); availability is excluded because its state stays precise (question 16).
- **Mentions as a ring per readable list vs an inbox action**: decided hybrid (question 2): thread bell for open threads, the dashboard reads the inbox filtered by mentions.
- **Mesh preview confirmed by a timer re-list**: replaced by an event (a pull that started after the preview and did not return its id); one bounded fallback pull for previews that cause no ring (spec 5.3.1).
- **Free-form ratchet notes** (today): replaced by machine-readable gates so a budget can be enforced.

## Affected packages

`packages/api`, `packages/apps`, `docs`, `.agents/skills`, `tools`.

## Dependencies

Related specs, linked and not repeated: `2523-bell-cadence-profiles` (merged in #2528: profiles, cadence announcement, backpressure; and in #2529: slow doorbell class by audience, wake coverage per source, own devices in the mesh). The contract's `cadence`, `toleranceSec` and `tier0.coverage` fields are the inputs #2529's slow-class rule reads; #2521 (availability and task-comment bell) and #2519 (calendar idle) are open and read only. #2518 is merged (cold start 116 to 126 requests in minute 1).

1. Chunk 0 first (no dependencies).
2. Chunks 1 and 3 are independent of each other and of 4 to 6. Chunk 2 needs the thread bell: `DocThread` exists for Docs; the task-comment bell is #2521 / #2173 chunk C.
3. Chunk 4 (server registry, golden test first) before 6's server conformance.
4. Chunk 5 (client declaration) before 6's client conformance and before 7.
5. Chunk 8 is independent of 4 to 7 (different files: `lib/rtc`, `meet-core`, `lib/offline/meet-chat`, `api: Services/Meet`).
6. Chunk 9 needs chunk 0.
7. Chunk 10 (question 2 decided: hybrid) benefits from 5 and 6. Chunk 11 is not planned (question 1 decided). Chunk 4b needs 4 (golden test first) and is its own release note (a full Drive resync only if the fallback approach is chosen).

## Open decisions

- [x] Questions 1 to 12 in spec.md section 8 were decided by the product lead on 2026-12-01 (recorded there). Question 12 now means chunk 4b; chunk 4 itself still keeps the state bytes.
- [x] 13 (tolerances, incl. availability 90 s) decided as proposed on 2026-12-04. Chunk 4c is now conditional on measurement (decision B stays; see spec 2.6). Decided on 2026-12-01 after the review: 14 (chat previews stay invisible), 15 (keep `*` plus a server cache for expensive sources, chunk 4c), 16 (availability state stays precise; leak documented as a risk note, chunk D of #2520 carries the advice not to build it without a fresh look).
- [ ] Open: 17 (mentions UI per app: list dots or a sidebar item; later). Chunk 10 builds only the data capability (inbox filtered by app and kind, rides the doorbell), no dot or sidebar UI.

## Invariants

- State ids and hashes stay byte-identical through chunk 4. A wrong change makes every client think everything changed once and pull everything. Proof: `path: packages/api/tests/Feature/Jmap/JmapEventSourceTest.php` (the 21-dump golden test is added beside it before any refactor).
- A healthy browser sends no request other than the doorbell, except entries the ratchet marks `always` with a reason. A wrong change reintroduces polling. Proof: `path: tools/network-polls-ratchet.test.mjs` (v2 budget count; the client conformance test is added in chunk 6).
- After each chunk main still works without the next. Proof: each chunk is additive on the wire (spec section 7); `cmd: pnpm run ci:quality:apps` and `cmd: php scripts/done-gate.php`.
- A peer message never changes server data and never outlives the next reconcile when the server does not list it. Proof: `cmd: pnpm --dir packages/apps exec vitest run src/meet-core src/lib/offline/meet-chat` (new tests added in chunk 8).

## Chunks

### Chunk 0: quick wins

- **id:** `live-quick-wins`
- **Skill:** apps-ui, workspace
- **Inputs:** stale selector — `path: packages/apps/e2e/mesh-check-now.spec.ts:96` and `path: packages/apps/e2e/push-mesh-interval.spec.ts:109` (also :119); two names — `path: packages/apps/src/lib/api/wgw/use-jmap-state-change.ts:59`; 7 `NO_TYPES` copies (`investigation.md`); mislabelled entry — `path: tools/network-polls-ratchet.test.mjs` (`use-meet-room-state.ts::setInterval`); comment says 12 types — `path: packages/api/app/Services/Jmap/Push/JmapPushEventId.php`; OpenAPI list lacks `Project` — `path: packages/openapi-types/generated/openapi-types.ts:5162`.
- **Done when:** `mesh-check-now.spec.ts` and `push-mesh-interval.spec.ts` pass on a fresh stack; one exported name; one shared `NO_TYPES`; ratchet entries correct; OpenAPI list and comment correct.
- **Verify with:** `pnpm run ci:quality:apps`, `pnpm --dir packages/apps exec playwright test --config playwright.live.config.mjs e2e/mesh-check-now.spec.ts`
- **Parallel with:** all

### Chunk 1: one backup rule

- **id:** `live-one-backup-poll`
- **Skill:** workspace
- **Inputs:** `path: packages/apps/src/lib/live/use-push-pulled-list.ts:233`, `meet-core/src/use-meet-channel-call-activity.ts:184`, `notifications-core/src/notifications-provider.tsx:289`
- **Done when:** the three consumers arm their backup through `usePushBackupPoll`; hidden tabs jitter.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/live src/meet-core src/notifications-core`
- **Parallel with:** 0, 2, 3, 4, 5, 8

### Chunk 2: threads behind the doorbell

- **id:** `live-thread-bell`
- **Skill:** api, workspace
- **Inputs:** `path: packages/apps/src/thread-ui/src/use-thread.ts:19,206`; #2521 spec for the task-comment bell; `DocThread` source
- **Done when:** the thread UI stops its 15 s poll while push is healthy; arms the shared backup when push is down; ratchet entry changes to `push-down`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/thread-ui`, `e2e/docs-comments-push.spec.ts`, traffic scenario with one open thread
- **Parallel with:** 0, 1, 3, 4, 5, 8 (after the thread source of #2521 lands)

### Chunk 3: safety polls

- **id:** `live-safety-polls`
- **Skill:** workspace
- **Inputs:** `calendar-core/src/calendar-refresh.ts:8`, `use-calendar-invitations.ts:153`, `notifications-provider.tsx:70`, `use-team-availability.ts:46`; PRs #2519 and #2521 (read only, coordinate)
- **Done when:** the three 60 s timers are gone or armed only while push is down.
- **Verify with:** `e2e/calendar-invitations-push.spec.ts`, notifications tests, traffic scenario "five apps idle"
- **Parallel with:** 0, 1, 2, 4, 5, 8

### Chunk 4: server source registry

- **id:** `live-server-registry`
- **Skill:** api
- **Inputs:** `JmapPushStateResolver.php:60-264`; spike prototype (`PushStateSource`, `PushStateContext`, 11 sources, byte-identical; the branch is local and unpushed, so the chunk rebuilds it)
- **Done when:** golden test of the 21 dumps committed first and passing before and after; one class per source; resolver loops the registry; OpenAPI and docs types table generated. The FileNode state keeps its `<seq>.<scopeHash>` bytes (the sequence is the `FileNode/changes` cursor).
- **Verify with:** `php scripts/done-gate.php`, `JmapEventSource*` tests, golden test
- **Parallel with:** 0, 1, 2, 3, 5, 8

### Chunk 4b: Drive state without the global change sequence

- **id:** `live-drive-state-opaque`
- **Skill:** api, security
- **Inputs:** `FileNodeSyncState::forScope`, `FileNodeChangesMethod`; spec section 5.1; question 12 (decided)
- **Done when:** the push state of `FileNode` carries no raw global sequence; preferred approach: a deterministic per-user encryption of the sequence (spec 5.1, option A), old plain cursors still accepted, so no full resync (fallback: new token plus a tested one-time resync named in the release note); tests for tamper, key rotation (one resync) and rollback; the golden test is updated in this step only, with the diff explained.
- **Verify with:** `php scripts/done-gate.php`, `FileNodeChanges*` tests, Drive offline sync e2e
- **Parallel with:** none (after 4)

### Chunk 4c: server cache for lazy sources (conditional)

- **id:** `live-lazy-state-cache`
- **Skill:** api, security
- **Inputs:** spec section 2.6; `JmapPushStateResolver.php`; the `ThreadEntry` source once it exists (#2173 chunk C)
- **Done when:** built only if the chunk E measurement (2523) shows a `lazy` source is clearly expensive, and never without APCu (the file store turns a hit into a file read); then: a source can declare `cache: { ttlFraction }` with `ttl = max(0, min(fraction x tolerance, tolerance - slow - gap))` per profile and a per-profile test of `slow + gap + ttl <= tolerance`; the key holds user, source and the access fingerprint; the golden test passes cold; conformance cases (access change moves the state in the same request, no sharing between users, ttl bound) pass; availability declares no cache; the saving is measured at 50 and 200 colleagues.
- **Verify with:** `php scripts/done-gate.php`, the conformance test
- **Parallel with:** none (after 4)

### Chunk 5: client declaration and hook

- **id:** `live-client-declaration`
- **Skill:** workspace
- **Inputs:** the three-call spine in `use-notes-live-inbound.ts:179-183`, calendar, contacts, meet-chat equivalents
- **Done when:** `LIVE_SOURCES` + `useLiveSource` exist (with the shared coalescer and the shared seat); the four adapter apps and every direct `useJmapStateChange` caller use them; cursor keys unchanged; the ratchet baseline list for direct callers is empty.
- **Verify with:** per-app `use-*-live-inbound` tests, `pnpm run ci:quality:apps`
- **Parallel with:** 0, 1, 2, 3, 4, 8

### Chunk 6: conformance and ratchet v2

- **id:** `live-conformance`
- **Skill:** testing, api, workspace
- **Inputs:** chunks 4 and 5; `tools/network-polls-ratchet.test.mjs`
- **Done when:** generic server and client conformance tests run per source; ratchet v2 detects the blind spots and enforces the `always` budget; `live-source` skill and `live:new` generator exist; `client-transport` points to the skill.
- **Verify with:** the tests, `pnpm run ci:quality:apps`, `pnpm run check:agent-docs`
- **Parallel with:** none (after 4 and 5)

### Chunk 7: Tasks onto the shared seat

- **id:** `live-tasks-seat`
- **Skill:** workspace
- **Inputs:** `lib/offline/tasks/use-tasks-live-inbound.ts:110`, `tasks-inbound-sync.ts`, `lib/api/wgw/use-shared-inbound-sync.ts:70`
- **Done when:** Tasks uses the same seat and wait constant as the adapters.
- **Verify with:** tasks inbound tests, `e2e/tasks-push.spec.ts`
- **Parallel with:** none (after 5)

### Chunk 8: peer-message trust

- **id:** `live-tier0-trust`
- **Skill:** security, workspace, api
- **Inputs:** spec section 5.3 file:line list
- **Done when:** previews flagged unconfirmed (internal, not visible: question 3) and confirmed or dropped by the `/changes` event rule of spec 5.3.1 (no timer re-list; one coalesced fallback pull per channel); author/channel checks; `call-active` sender check; Meet membership re-check on poll (decided, question 4); new unit tests per gap, including every preview case listed in 5.3.1 (flag only on a new row; pull confirms, preview arrives, pull without the id: row stays; page cap or failed pull gives no verdict).
- **Verify with:** `meet-chat-sync-matrix`, `mesh-check-now` e2e, new vitest and PHP tests
- **Parallel with:** 0, 1, 2, 3, 4, 5

### Chunk 9: latency scenario and tier counters

- **id:** `live-observability`
- **Skill:** testing, workspace
- **Inputs:** the scratch spec described in spec section 6
- **Done when:** the scenario exists in `traffic-budget.spec.ts`; a tier-health object feeds "Copy diagnostics"; documented in `docs/realtime-capacity.md`.
- **Verify with:** harness run (`docs/realtime-capacity.md` "Measuring the browser budget")
- **Parallel with:** after 0

### Chunk 10: mentions dashboard (first new consumer)

- **id:** `live-first-consumer`
- **Skill:** workspace, api
- **Done when:** the dashboard becomes live by the contract alone (hybrid, question 2: it reads the inbox filtered by mentions; the producers `docs.mentioned`, `tasks.mentioned`, `sheets.mentioned` write there), touch points counted and recorded against the target of about 6. The inbox read can be filtered by app and kind so any app can ask "unread mentions for me here" without an extra poll; no dot or sidebar UI (question 17).
- **Parallel with:** none (after 5, 6 and question 2)

### Chunk 11: Team room content channel (not planned: question 1 decided wake-only)

- **id:** `live-team-room-content`
- **Skill:** security, workspace
- **Done when:** per spec section 4 rules; otherwise not built.

## Test plan

- [ ] API: golden state test first, then registry, then `composer done-gate` / `php scripts/done-gate.php`
- [ ] Client: conformance test with the mock hub; `pnpm run ci:quality:apps`
- [ ] E2E: `mesh-check-now`, `*-push` specs, traffic scenarios before and after chunks 1 to 3
- [ ] Docs: `pnpm run check:agent-docs`

## Appendix A: review triage (2026-12-01)

An outside review of the three live specs (2525, 2523, 2520) was checked claim by claim against the spec text and `origin/main`. Verdicts: **valid**, **partly** (the direction is right, a detail or size is not), **not valid**. "Spec" file names are under `.agents/specs/`; 2520 is in PR #2521 and its changes stack on that PR. The reviewer's numbering is kept.

### Most important

| #   | Finding                                                                                               | Verdict                                                                                         | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Change                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Mesh-preview confirmation timer causes many channel re-lists once the slow class is on                | **Partly.** The old rule is fragile and wasteful in its tails, the size is overstated           | Old 2525 5.3.1: an unconfirmed row older than one backup interval starts a re-list; Meet chat backup is 4 s (investigation.md, per-app table). The honest writer sends the preview **and** `check-now` right after the REST save (`meet-mesh-sot.ts:190-216`), so a ring and a pull normally follow in about a second, not "almost every message". The 10 s slow class is not live yet: it ships after the wake gaps close (2523 chunk F); today's linked interval is 5 s, still above 4 s. The reviewer's event rule is sound because the writer awaits the save before sending    | 2525 5.3.1 rewritten: event-based (a pull that started after the preview and does not list the id drops the row); added one bounded, coalesced fallback pull because a forged preview causes no ring; tests listed; chunk 8 updated |
| 2   | Backpressure: one account can slow the whole installation                                             | **Partly.** One account cannot reach factor 6 on `shared`; it can raise it by one to two levels | Account limit 300 a minute (`JmapPushRateLimiters.php:30-33`); soft limit 400 (2523 section 1); factor = `ceil(demand / soft)`. One account alone is 300, so factor 1; 300 plus ordinary load of 100 to 150 is demand 400 to 450, factor 2 (active 6 s, up to +3 s). Factor 6 needs demand over 2000 a minute, about seven abusing accounts. 429-rejected requests: the rate limiter middleware answers before the controller, and the counter lives in the controller (2523 plan, chunk C inputs), so rejected requests are not counted by construction; this was not written down | 2523 section 4: count per account at most its own honoured pace; never count a rejected request; invariants and test rows added; chunk C                                                                                            |
| 3   | Availability leaks the moment of writing across a Team boundary                                       | **Valid** (as a statement of fact; the fix is a product choice)                                 | 2520 section 4 "Residual signal" says it; plan.md Refinement B (chunk D) lets the viewer pick the set. Limit: the viewer can already poll the colleague's busy periods, so the new information is write timing of non-busy edits and of writes by people in the colleague's other Teams                                                                                                                                                                                                                                                                                             | Decided 2026-12-01: state stays precise; the leak is documented as a conscious trade-off and a risk note (2525 section 8, 2520 section 4); advice against chunk D kept visible                                                      |
| 4   | Server time is pace times cost, the budget only looks at cost; contradiction between 2525 Q8 and 2520 | **Partly.** Direction right, the 1.6-core estimate is the worst corner                          | Measured 4.4 ms per push request, +3.6 ms (50 colleagues) and +11.4 ms (200) from 2520. Pace 20, 30, 60 a minute (2523 section 1). 60 x 16 ms = 0.96 s a minute per browser = 1.6 percent of a core; 100 browsers all active on `own` with 200 colleagues is about 1.6 cores, at 50 colleagues about 0.8. The 25 ms limit is per request (2520 section 2); 2523 backpressure counts requests (2523 section 4). The wording contradiction exists: 2525 Q8 says keep `*`, 2520 calls dropping `*` a lever                                                                             | Decided 2026-12-01 (question 15): keep `*` and add the server cache of section 2.6 (per user, half the tolerance; availability excluded); server time per profile added to 2523 chunk E; 2520 wording aligned                       |
| 5   | Governor bucket costs latency; no spec says which class a wake reconnect or pull falls in             | **Partly.** Valid that it was unstated; the suggested class does not exist                      | `request-governor.ts`: classes are `coalesce`, `background`, `bulk`, `foreground`, `write`; `burst` is a bucket size. Doorbell path `/jmap/events/` is `background` (`:56`), also for a wake reconnect; the lane skips the queue only during a call or negotiation (`takeLane`). JMAP pulls are unmarked POST, class `write`, never delayed; REST `GET .../changes` is `background`. Bell is 20 of the 30 tokens on `shared` (2523 section 6). The investigation measured 35 to 42 requests a minute on tab switch and 0.3 to 9.5 s chat latency at the high end through the queue  | New 2525 section 1.7 (table of classes); measurement of wake and REST-pull delay added to 2523 chunk E; any priority credit decided by that measurement, no code change now                                                         |

### Consistency between the specs

| Finding                                                                                                                             | Verdict    | Evidence                                                                                                                                                                                                                                                                 | Change                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2520 does not follow the 2525 contract: no `toleranceSec`, `cursor: "none"` not allowed, `tier0: { kind: "none" }` lacks `coverage` | **Valid**  | 2520 spec section 1d declaration lacks `toleranceSec` (60 s only in prose; 2525 checklist item 8 makes it mandatory); `cursor` values in 2525 2.1 were `adapter-memory \| meta:<key>`; `tier0` lacks `coverage`                                                          | 2525 2.1 allows `cursor: "none"` for `pull: "custom"` with no changes cursor; 2520 declaration gets `toleranceSec`, `coverage: "none"`, `coalesce` (separate commit, stacks on #2521) |
| Field name for tier 0 differs (`tier0.wake` vs `tier0: { kind, coverage }`)                                                         | **Valid**  | 2525 1.6 and 2523 section 8 wrote `tier0.wake`; 2525 2.1 and checklist item 6 use `kind` and `coverage`                                                                                                                                                                  | One name, `tier0.coverage`, in 2525 1.6 and 2523 section 8                                                                                                                            |
| 2520 calls `useJmapStateChange` directly; ratchet v2 (d) forbids that outside `lib/live`                                            | **Valid**  | 2520 section 5; 2525 2.5.4(d)                                                                                                                                                                                                                                            | 2525 2.5.4(d): baseline list that only shrinks, migrated in chunk 5; 2520 uses the `lib/live` wrapper from its first commit                                                           |
| Coalescer belongs in `useLiveSource`; `ThreadEntry` has the same problem                                                            | **Valid**  | 2520 section 3 owns the coalescer; `ThreadEntry` always on (2520 section 1b, question 5); the hub folds only pushes arriving during a running listener                                                                                                                   | 2525 2.1: coalescing is part of the contract (`coalesce.minGapMs`, leading and trailing, retry on next gap, hidden waits); conformance test row; checklist item 5                     |
| Tolerance 60 s does not match the 5-minute idle gap; also add availability to Q13                                                   | **Valid**  | 2520 section 3: idle visible tab pulls at most every 5 minutes; coalescer gap 60 s; worst case is bell interval plus gap (10 + 60 = 70 s)                                                                                                                                | 2525 1.6: tolerance is end-to-end including the coalescer gap; 2523 rule includes the gap; 2520 declares 90 s, idle exception stated; Q13 lists availability                          |
| `seat: "per-tab"` probably not needed                                                                                               | **Partly** | The ticked set is per device (`calendar-view-prefs.ts:17`, view prefs in `localStorage`) and the week cache is shared; but the shared seat helper today serves only adapter apps (`use-shared-inbound-sync.ts`), so a shared seat needs the generic `useLiveSource` seat | 2520 declares `seat: "shared"`; per-tab until chunk 5 provides it                                                                                                                     |
| Wake gap 2 s repeated; per profile in 2523                                                                                          | **Valid**  | `event-source-transport.ts:35` default 2000; 2523 section 1 table: 2000, 2000, 1000, multiplied under backpressure; 2525 1.2 rule 4 and 5.2 named 2 s and "30 extra a minute"                                                                                            | Both 2525 places refer to 2523; 2523 catch-up bullet says "wake gap" without a number                                                                                                 |
| Spec status wording differs                                                                                                         | **Valid**  | 2523 section 8 says "PR #2526, read only" and elsewhere "merged"; 2525 1.6 and plan dependencies called #2528 "approved" and #2529 a "stacked draft"; both are merged (`git log`: merge of #2529)                                                                        | Status wording fixed in 2525 (header, 1.6, plan) and 2523 (section 8, header)                                                                                                         |
| Tier 1 latency 0.1 to 3.3 s holds only for an active visible tab                                                                    | **Valid**  | 2525 1.1 table; idle 6 s and hidden 30 s (2523 section 1)                                                                                                                                                                                                                | 2525 1.1 names idle and hidden; section 6 scenario bounds come with a tab state                                                                                                       |

### Traffic and UX, smaller

| Finding                                                                             | Verdict                              | Evidence                                                                                                                                                                                                                                                                                                                                            | Change                                                                                                                                              |
| ----------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing persisted between visits: deploy or leader change restarts at built-in 3 s  | **Partly**                           | 2523 section 3 "Nothing is persisted"; but the first answer corrects it, so the cost is one round at the built-in pace per browser, not a sustained peak; the reload itself is the bigger burst                                                                                                                                                     | 2523 section 3: store the last accepted cadence in `localStorage` with a 10-minute TTL, still clamped, replaced by the first answer; tests; chunk B |
| Backpressure counter: file cache increment not atomic; database cache costs a write | **Partly**                           | Default cache store is `file` (`config/cache.php:20`). Laravel's file store increments by read and write without a lock (framework code, `vendor` not installed in this checkout, so not re-read here); the database store increments in a transaction (a write per request). Lost increments undercount, so the error is toward faster, not slower | 2523 section 4 and chunk C: alternatives listed (sampling 1 in N, APCu when available, accept undercount); chunk C measures                         |
| `load=<factor>` shows every user the installation's activity                        | **Partly**                           | It is an integer 1 to 6, nothing reads it (2523 section 2 "for diagnostics")                                                                                                                                                                                                                                                                        | Open question 13 in 2523: drop it from the header and show it in Admin Health only (recommended); header text unchanged until answered              |
| Q3: users see a message vanish without explanation; flip the default                | **Not changed** (decided, confirmed) | Product lead decided invisible on 2026-12-01                                                                                                                                                                                                                                                                                                        | Question 14 decided 2026-12-01: invisible, no style at all                                                                                          |

### Checked and confirmed (the reviewer's praise)

Route limits compute exactly: 20 + 30 + 10 = 60, 30 + 30 + 10 = 70, 60 + 60 + 10 = 130, and account = 5 x browser = 300, 350, 650 (2523 section 1). The `shared` soft limit 400 is 400 / 605 x 15 percent, about 10 percent of the pool (2523 section 1). The "bell never disappears" rule has a test row (2525 2.5.5). Not re-verified by me: the batched-query measurement of 2520 (taken from the spec) and the capability flag for a new client on an old server (2520 section 6, text only).

### Second round (2026-12-01, review of draft PR #2534)

| #   | Finding                                                                                                                                                                                                                | Verdict                                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Change                                                                                                                                                                                                                                                                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | The preview confirmation rule can discard real messages: preview and `check-now` leave together, the wake's pull can confirm the row first, a late preview flags it, the cursor is past the id, the message is dropped | **Valid** (the flaw; the timing is less than "always") | `meet-mesh-sot.ts` sends the envelope and the wake together after `await operations.sendMessage`; `applyMessage` calls `applyMeetMeshChatMessage`, which calls `ingestRemoteChatMessage`, which upserts over an existing row (`meet-chat-jmap-inbound.ts:58-69`); `had` only guards the reply counter. The preview normally arrives first (about 120 ms against a wake plus ring plus pull), but an in-flight pull or a delayed data channel gives exactly this order. The "self-healing" claim was wrong in that case (the cursor is the newest id seen, `chatMessagesBinding.writeToken`) | 2525 5.3.1 rewritten: flag only when a preview creates a new row; a preview for an existing row changes nothing; verdict only from a completed pull (all `hasMoreChanges` pages drained, no page cap, no error) that started after the preview and does not list the id, plus the cursor list; new test cases including the exact sequence |
| 2   | `ThreadEntry` breaks `slow + gap + ttl <= tolerance` at a 10 s slow class and would keep Tasks users on the normal class                                                                                               | **Valid**                                              | 10 + 0 + 7.5 = 17.5 s against 15 s; 5 s today gives 12.5 s. No wake covers task comments (2523 section 8 coverage table), so the rule applies                                                                                                                                                                                                                                                                                                                                                                                                                                               | 2525 2.6: `ttl = max(0, min(fraction x tolerance, tolerance - slow - gap))` per profile; with the proposed 2 s gap `shared` gets 3 s, `standard` 7 s, `own` 7.5 s; per-profile test                                                                                                                                                        |
| a   | Chunk 4c may give almost nothing                                                                                                                                                                                       | **Valid**                                              | Availability is excluded; `ThreadEntry` costs about one query (G) beside an access read the resolver already holds; the ttl on `shared` is about the bell interval (3 s), so almost every request misses; the default store is `file` (`config/cache.php:20`), a hit is a file read                                                                                                                                                                                                                                                                                                         | 2525 2.6 and chunk 4c: build only if chunk E shows a `lazy` source is clearly expensive, and never without APCu. **Marked for the product lead**: decision B (keep `*` and cache expensive sources) stays; only the build is conditional on measurement                                                                                    |
| b   | The per-account cap undercounts honest multi-device users                                                                                                                                                              | **Valid**                                              | One account with three browsers sends 60 a minute and counted as 20                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 2523 section 4: cap `pace x min(distinct browser ids, 3)`; two to three cache operations per request; sampling does not combine with a per-account counter, so the meant combination is APCu for both, and sampling replaces the cap where only file or database store exists                                                              |
| c   | Chunk 4b without a resync: deterministic encryption or MAC of the sequence with a per-user key                                                                                                                         | **Valid and sound, with one limit**                    | `FileNodeSyncState.php`: `sinceSeq` and `seqOf` parse `<seq>.<scopeHash>` and can decrypt without a table; the old plain form can stay accepted. Equal sequence gives equal token (rings unchanged); a user cannot read the volume or compare with another user; a forged token only picks a sequence, as a plain cursor already allows. It hides the amount, not the moment, if the state moves on writes the user cannot see (not verified here)                                                                                                                                          | 2525 5.1: option A (encrypted token, key from the application key and username, key rotation or rollback is one resync) preferred; option B (new token plus resync) fallback; chunk 4b text and release note updated                                                                                                                       |
| d   | JMAP pulls after a ring are class `write` and outside the governor, so the coalescer is the only brake; require `minGapMs > 0` for many-ring sources                                                                   | **Valid**                                              | 2525 1.7 (`request-governor.ts`: unmarked POST is `write`, never delayed); only availability declared a gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 2525 2.5.2: client conformance test requires `coalesce.minGapMs > 0` for a source that can ring more than a few times a minute (`ThreadEntry`, proposed 2 s)                                                                                                                                                                               |

### Third round (2026-12-01, two small notes from the same reviewer)

| #   | Finding                                                                                                         | Verdict   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Change                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The per-account cap should use the announced pace `60 000 / (active x factor)`, not the fixed `60 000 / active` | **Valid** | Demand is the counted rate times the factor (2523 section 4). With the fixed pace a hostile account at 60 a minute at factor 2 counted as 60 and then doubled by the factor; the cap at `k x 60 000 / (active x factor)` times the factor is `k x 60 000 / active`, so at most 60 on `shared` for any factor. Honest browsers follow `retry:` (`active x factor`) and send at the announced pace, so they stay under the cap. The cap lags a factor change by the one-minute counter | 2523 section 4 and plan invariants: announced pace, test row at factor 2                                                                       |
| 2   | Chunk 4b option A: tag length, and the key from the user name changes on rename                                 | **Valid** | The integrity check of a truncated tag depends on its length. `wgw.users` has a surrogate integer `id` and `username` as a separate unique column (`wgw_create_core_identity_tables`); no rename path was found by search, and a Drive root `/users/{name}` is never renamed (`DriveShareAuthorizer.php:160`); not verified whether the admin UI can change a username                                                                                                               | 2525 5.1 option A: tag at least 64 bits; key from the immutable user id; the name-derived variant named next to key rotation as a resync cause |

### Fourth round (2026-12-01, review loop on the ready PR)

| #   | Finding                                                                                                                            | Verdict   | Evidence                                       | Change                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tolerance rule quoted without the cache ttl in 2525 1.6; worst-case sentence in 2523 still says one slow interval                  | **Valid** | 2525 section 1.6 versus 2.6 and 2523 section 8 | One rule everywhere: `slow + gap + ttl <= tolerance`, worst case `slow + gap + ttl`                                                      |
| 2   | ttl stated as the unclamped half; counterexample used gap 0; 4c row said half                                                      | **Valid** | 2525 2.6, chunk 4c row                         | ttl is at most half and clamped; counterexample 10 + 2 + 7.5 = 19.5 s; row aligned                                                       |
| 3   | Cache store fell back to the default store, contradicting never without APCu                                                       | **Valid** | 2525 2.6 scope and build condition bullets     | APCu only; without it no cache and nothing written to file or database                                                                   |
| 4   | Per-account cap compared to one browser's pace; duplicated sentence; 60 only at factor 1                                           | **Valid** | 2523 section 4                                 | One comparison against `pace x min(distinct ids, 3)`; 60 at factor 1, 30 at factor 2; the demand contribution stays `k x 60000 / active` |
| 5   | Chunk 4b row still described a resync; chunk C tests mixed sampling and the cap                                                    | **Valid** | 2525 chunk table, 2523 plan chunk C            | Row names the encrypted token (no resync) and the fallback; cap tests run on the APCu counter                                            |
| 6   | A preview row listed only as destroyed matched neither clear nor drop; a pull started before the preview should only forbid a drop | **Valid** | 2525 5.3.1                                     | Destroyed is a drop; an earlier pull never drops but still clears                                                                        |

The reviewer's own checks of the first round (factor 6 exaggerated, no `burst` class, "re-list for almost every message" too big, decisions neatly recorded) agree with the first-round table above.

## Removed since previous revision

- renamed Chunk 11: Team room content channel (only if approved) → Chunk 11: Team room content channel (not planned: question 1 decided wake-only) — the product lead decided wake-only on 2026-12-01.

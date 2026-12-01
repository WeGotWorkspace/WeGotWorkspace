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
- **Team room as content channel**: not now (spec section 4).
- **Per-type subscription instead of `*`**: not now; one state id and one cache key are simpler.
- **Mentions as a ring per readable list vs an inbox action**: left to product (question 2); the contract supports both.
- **Free-form ratchet notes** (today): replaced by machine-readable gates so a budget can be enforced.

## Affected packages

`packages/api`, `packages/apps`, `docs`, `.agents/skills`, `tools`.

## Dependencies

Related specs, linked and not repeated: #2528 (`2523-bell-cadence-profiles`, approved: profiles, cadence announcement, backpressure) and its stacked draft #2529 (slow doorbell class by audience, wake coverage per source, own devices in the mesh). The contract's `cadence`, `toleranceSec` and `tier0.coverage` fields are the inputs #2529's slow-class rule reads; #2521 (availability and task-comment bell) and #2519 (calendar idle) are open and read only. #2518 is merged (cold start 116 to 126 requests in minute 1).

1. Chunk 0 first (no dependencies).
2. Chunks 1 and 3 are independent of each other and of 4 to 6. Chunk 2 needs the thread bell: `DocThread` exists for Docs; the task-comment bell is #2521 / #2173 chunk C.
3. Chunk 4 (server registry, golden test first) before 6's server conformance.
4. Chunk 5 (client declaration) before 6's client conformance and before 7.
5. Chunk 8 is independent of 4 to 7 (different files: `lib/rtc`, `meet-core`, `lib/offline/meet-chat`, `api: Services/Meet`).
6. Chunk 9 needs chunk 0.
7. Chunk 10 needs question 2 answered and benefits from 5 and 6. Chunk 11 only after question 1.

## Open decisions

- [ ] Questions 1 to 13 in spec.md section 8 (product). Chunk 8 needs question 3 and 4; chunk 10 needs 2; chunk 11 needs 1; chunk 3 needs 5; question 12 is not a dependency of chunk 4 (the state bytes stay).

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

### Chunk 5: client declaration and hook

- **id:** `live-client-declaration`
- **Skill:** workspace
- **Inputs:** the three-call spine in `use-notes-live-inbound.ts:179-183`, calendar, contacts, meet-chat equivalents
- **Done when:** `LIVE_SOURCES` + `useLiveSource` exist; the four adapter apps use them; cursor keys unchanged.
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
- **Done when:** previews flagged unconfirmed and reconciled by `/changes`; author/channel checks; `call-active` sender check; Meet re-check per question 4; new unit tests per gap.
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
- **Done when:** the dashboard becomes live by the contract alone, touch points counted and recorded against the target of about 6.
- **Parallel with:** none (after 5, 6 and question 2)

### Chunk 11: Team room content channel (only if approved)

- **id:** `live-team-room-content`
- **Skill:** security, workspace
- **Done when:** per spec section 4 rules; otherwise not built.

## Test plan

- [ ] API: golden state test first, then registry, then `composer done-gate` / `php scripts/done-gate.php`
- [ ] Client: conformance test with the mock hub; `pnpm run ci:quality:apps`
- [ ] E2E: `mesh-check-now`, `*-push` specs, traffic scenarios before and after chunks 1 to 3
- [ ] Docs: `pnpm run check:agent-docs`

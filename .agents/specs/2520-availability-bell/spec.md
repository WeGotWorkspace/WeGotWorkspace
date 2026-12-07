Source: #2520 (body-hash: d10e2fd6)

# Team availability push doorbell

Technical translation of #2520 (Epic #2284, milestone "Traffic budget"). Written against `origin/main` at `d61c1bfa6` (2026-12-01). The numbers marked **measured** come from a local PHP harness (below); everything marked **guess** was not measured. Design only: no feature code is part of the PR that adds these files.

## Goal

Calendar shows colleagues' availability (Epic #1907: computed on request, Free/Busy next to RSVP). Nothing pushes a colleague's change today, so the client re-reads on a 60-second timer (`use-team-availability.ts`, `TEAM_AVAILABILITY_TICK_MS`), and PR #2519 (open, draft) rests that timer after 2 idle minutes, which leaves an untouched tab stale until the next input. This task adds the suite's push doorbell rule to availability: a new push type, `TeamAvailability`, whose state is one opaque value per user. When it changes, Calendar pulls availability once (members list, visible weeks, prefetch window). The timer stays only as the backup poll while push is unhealthy. The push carries no content: no person, calendar, week or appointment.

## Non-goals

- Content in the push, one push per appointment, one value per calendar or per person.
- Changing who may see whose availability, or what a colleague sees of an appointment (Epic #1907 rules stay).
- A `TeamAvailability/get` or `/changes` method. The state is a doorbell only, like `Project` and `MeetCall`; the client never compares it itself, the push hub does.
- A busy-time digest (a state that moves only when busy time moves): see plan.md, Considered.
- Making `TeamMember/get` cheaper (it costs 208 queries at 50 colleagues, measured; separate follow-up, not needed for the bell).
- Changing the push hub's `*` subscription (every browser asks for every type today); noted as a lever in plan.md. The product lead decided to keep `*` (#2525 questions 8 and 15) and to cache other expensive sources server side (#2525 section 2.6); availability is excluded and stays precise (question 16).

## Affected packages

- `packages/api` — a push state source, the resolver, a session capability flag.
- `packages/apps` — `calendar-core/src/use-team-availability.ts`, the coalescer and the `lib/live` wrapper from the live-source contract of #2525 (section 2.1; until chunk 5 of #2525 builds them, a thin local version in `src/lib/live` that moves there), ratchet entry.
- `docs` — `docs/architecture/jmap-push.md` (type row), `.agents/specs/2284-traffic-budget` cross-reference.

## Technical constraints

### 1. What feeds the state (answer to "which collections")

For a viewer V, the contributors are the people `AvailabilityAudience::visibleTo(V)` returns: V's real Team mates (admin role gives nothing extra, `sharesTeamIgnoringAdminRole`), with the Team availability switch on and an enabled account, plus V while V's own switch is on. This is checked on every push request; nothing is cached across requests.

For each contributor P the state reads, in the same way `AvailabilityCalculator` builds P's busy time (`CalendarCollectionAccess::availabilitySourceInstances`, `AvailabilityWeekCache::fingerprint`):

- P's own personal event calendars (`access = owner`, kind `EventCalendar`), minus calendar subscriptions;
- the event calendars owned by every Team P is in (not only Teams shared with V: they feed P's busy time), minus team subscriptions;
- minus calendars of archived Projects (`ProjectRegistry`);
- minus calendars P excluded (`calendar_availability_prefs.include = false`);
- each remaining calendar's `calendars.synctoken` (Sabre bumps it on every write path: DAV, REST, JMAP, MCP, raw PDO).

Plus the inputs of `TeamMember/get` (`AvailabilityTeamMembers`): P's display name, P's switch and pref stamps (`updated_at`), and the Teams P shares with V (only those, never P's other Teams).

Per contributor one line `username | name | owner-stamp | pref-stamps | shared Teams | calendarId:token…` (calendar ids sorted); lines sorted by username; the state is the first 16 hex characters of the SHA-256 over the lines, or `0` when nobody is visible (V's switch off and no colleague sharing). The pushed `state` is that opaque string; the event-id hash is `JmapPushEventId::hash('TeamAvailability', state)` like every type. No raw token, calendar id or username is ever sent.

**Do the existing `CalendarEvent` / `Calendar` types already cover these collections? No.** Their state is `CalendarCollectionAccess::accessibleInstancesByKind(V, [EventCalendar])`: V's own calendars, calendars shared to V, and the Team calendars of V's Teams. That misses (a) every colleague's personal calendars, which are the main source of busy time and which V cannot read at all, (b) Team calendars of Teams V is not in but P is, and (c) changes of switch, include/detail, rename and Team membership that change who is listed. So a new type is needed. V's own writes ring both `CalendarEvent` (events) and `TeamAvailability` (own row): one extra availability pull per own edit, bounded by the coalescer below.

What else moves busy time? Nothing outside those rows: RSVP and Free/Busy live in the calendar objects (token moves); recurrence expansion is computed from the objects; the 5-minute week cache is keyed on the same tokens. No clock-driven input exists, so no timer-derived component in the state.

### 1a. Same pattern as the other push sources

This is one more source of the kind `JmapPushStateResolver` already has, not a new mechanism. Every source yields one composite state per user over the collections that user can access, from one cheap read, registered in `SOURCE_OF_TYPE` (type to source), resolved once per request in `resolveSource()`, timed per source in the `timings` array (the `Server-Timing` header), and hashed into one per-type entry of the event id. Notes, calendars, chat, tasks and meet calls are CalDAV collections read together through `CalendarCollectionAccess::accessibleInstancesByKind()` (`CALDAV_KIND_OF_SOURCE`); contacts are address books; files are the root-marker special case. `TeamAvailability` is the new type with the new source `teamavailability`, in `SOURCE_OF_TYPE` and `SOURCE_URN` (served only while the availability capability is on), with its own timing entry.

- **Which collections feed it:** the event calendars of the colleagues the viewer may see as free/busy, as listed in section 1 (their own and their Teams' event calendars that count towards busy time), not the collections the viewer can open.
- **What it shares with the other sources:** the Team mates read (`TeamColleagues`, memoised per request and already used by the calendar, chat and project sources), the archived-Projects read (`ProjectRegistry`, memoised), the per-request fresh graph, the `*` subscription, the event-id hashing and the 25 ms all-types budget.
- **What it cannot share:** `accessibleInstancesByKind()` returns the collections the viewer can access. A colleague's personal calendars and the Team calendars of Teams the viewer is not in are not among them, so this source does its own `calendarinstances` read, keyed by the principals of the visible people and their Teams. It stays one read, not one per colleague.
- **Cost in the existing timings:** the source adds 10 queries (about 3.6 ms at 50 colleagues x 3 calendars, 11.4 ms at 200, measured on SQLite; see section 2) to a push request that costs 4.4 ms for all 16 types today. The build records it as a `teamavailability` entry next to `caldav` in the timings and keeps the all-types total at 25 ms or less.
- **What is different:** (a) visibility is free/busy only and per person (`AvailabilityAudience`: shared Team, switch on, enabled), not collection access; the viewer can not read these calendars at all, so the state must be an opaque hash and never expose tokens the way `Calendar` states do; (b) over-triggering: a collection token moves on any write, including edits that do not change busy time and writes by other members of a colleague's other Teams, so the client coalesces pulls (section 3); (c) the set of collections depends on other people's settings (switch, include), so those settings are part of the state.

### 1b. Every source today, and what does not ring yet

Checked against `origin/main` (`JmapPushStateResolver::TYPES`, `docs/architecture/jmap-push.md`, `docs/architecture/threads.md`, `.agents/specs/2173-task-threads/`). Every row is a composite over collections or roots the user may read, one cheap read per source; the two gaps below follow the same rule.

| Data | Push type(s) | Rings today | Collections the state covers |
|---|---|---|---|
| Notes | `Note`, `Notebook` | yes | notebook collections the user can access (shared CalDAV read) |
| Calendar events | `CalendarEvent`, `Calendar` | yes, for the user's own, shared and Team calendars | event calendars the user can access (shared CalDAV read) |
| Contacts | `ContactCard`, `AddressBook` | yes | address books the user can access |
| Chat | `ChatMessage`, `ChatChannel` | yes | channel collections the user can access (shared CalDAV read) |
| Tasks | `Task`, `TaskList` | yes | task list collections the user can access (shared CalDAV read) |
| Files (Drive, Docs home) | `FileNode` | yes | change marker per visible root plus member grants |
| Docs comments | `DocThread` | yes | thread pools behind the user's Drive roots |
| Inbox | `Notification` | yes | marker per principal |
| Signaling rooms | `RtcRoom` | yes | rooms where the user has a live peer |
| Projects | `Project` | yes | marker per Team |
| Meet calls | `MeetCall` | yes | rooms of the user's channels and DMs |
| **Colleagues' availability** | `TeamAvailability` | **no, this task** | colleagues' counted calendars (sections 1 and 1a) |
| **Task comments** | `ThreadEntry` | **no, planned** in Epic #2173 chunk C; not in the resolver on main | see below |

**Task comments, and why the bell may not need a new type here.** The assumption "if comments live inside the VTODO, the existing `Task` state moves on a new comment" is **refuted** by the specs and the code on main. Task comments are not stored in the task. Epic #2173 stores each comment as one VJOURNAL in a DAV-hidden `thread_pool` collection (one pool per owner and subject type, `task-threads` for tasks), keyed on the task's UID and its current list (`X-WGW-SUBJECT-*`), with an index table `thread_index` (the shared thread service, `App\Services\Threads`, and the `task` subject type are built; the panel, push and offline parts are not). A comment therefore changes the hidden pool's sync token and `thread_index`, and does not touch the VTODO, its list's token or the `Task`/`TaskList` states. Tasks already ring; their comments will not, until `ThreadEntry` exists.

The right pattern is the `DocThread` one: a pool scoped to what the user can read, one composite state. #2173 already specifies it: `ThreadEntry`, source `threads`, state = a hash of `max(thread_index.modseq)` per **readable scope**, over every registered subject type's readable scopes (for tasks: the task lists the user can read), so a comment in another list of the same owner's pool never moves a user who cannot read that list. That keeps the bell cheap and leak-free for these reasons: it is one grouped read of `thread_index` by `subject_scope` over the list ids the resolver already has from the shared task-list read (so unlike availability it shares the existing CalDAV read and adds one query); it needs no per-comment fan-out; and it does not use the pool's own token, which would also move for lists the user cannot read. This spec does not build `ThreadEntry`: chunk C of #2173 owns it. What this task adds for tasks is only a requirement: availability and task comments use the same architecture (one source in `SOURCE_OF_TYPE`, one composite state, one timing entry), and the 25 ms all-types budget is measured with both new sources present once `ThreadEntry` lands. Decision (product lead, 2026-12-01, Q5): task comments must ring for **all readable lists**, not only while a task's thread panel is open, so that a future dashboard can show mentions from Docs, Sheets, Tasks and Chat. This PR therefore also edits the three sentences that said the client asks for `ThreadEntry` only while a thread is open (`.agents/specs/2173-task-threads/spec.md`, its `plan.md` chunk C, and `docs/architecture/threads.md`), so the specs do not contradict each other; nothing else in #2173 changes. Whether the task list shows a dot or a count is a separate product choice, **not decided and not part of this work**; the default stays: no visible hint in the list for now. What follows from the decision is cost: an always-on `ThreadEntry` state is computed in every push request of every user (the hub asks for `*`), and rings on every comment, reply, edit and reaction in any readable list. Section 1c gives the lighter option for the dashboard's mentions case.

### 1c. The dashboard case: mentions

Reason for the decision above: a future dashboard that shows mentions from Docs, Sheets, Tasks and Chat. For "mentions" two designs fit the one-architecture rule (a composite over what the user may read, one cheap read per source, the push result decides the follow-up requests). The choice is Wouter's; both are described, neither is built here.

**Do mentions already create inbox notifications today? Partly.** On `origin/main`: Chat does (`chat.mentioned`, `ChatMentionedNotify`, written from `ChatMessageRepository` after the message is stored). Docs parses mentions from comment bodies but only uses them to subscribe people to thread activity (`docs.thread_activity`); the emitter says "future docs.mentioned", so there is no mention notification yet. Tasks have `tasks.assigned`, `tasks.status_changed`, `tasks.alert_due` and `tasks.list_shared`; `tasks.mentioned` and `tasks.thread_activity` are specified in #2173 chunk D and not built. Sheets has none. The inbox itself is complete and already rings: every create, supersede, read and delete of a row bumps the per-principal marker (`NotificationInboxMarkers`), the `Notification` push type reads it with one keyed read, and it is part of the 4.4 ms all-types number today.

| | Option 1: `ThreadEntry` rings for every readable list | Option 2: a mentions action in the inbox (`Notification` bell) |
|---|---|---|
| What rings the dashboard | any comment, reply, edit or reaction in any list the user can read (and later Docs and Sheets threads on their own types) | only an entry that mentions or concerns this user |
| What it takes | build `ThreadEntry` as #2173 chunk C but always on; plus `DocThread` (exists) and a Sheets type; the dashboard pulls each source's `/changes` and filters mentions itself | add `docs.mentioned`, `tasks.mentioned`, `sheets.mentioned` producers to the allow-list (`NotifyListener`), reuse `chat.mentioned`; the dashboard reads the inbox filtered by action. No new push type |
| Rings per minute for a busy Team (**guess**, not measured: 50 people, about 100 comments an hour across readable lists) | about 1.7 a minute for every user, whoever is mentioned | a few an hour for one user: only their own mentions (the inbox already rings today for invites, assignments and the like) |
| Per-request cost in the existing timings | one more source: one grouped read of `thread_index` over the list ids the resolver already holds; about one query (**not measured**, not built); `DocThread` and a Sheets type are separate sources on top | nothing added: the inbox source is already in the 4.4 ms (measured) |
| Pulls per tab | at most `60 / gap` (coalescer), whatever the rings; each pull reads every source's changes | at most `60 / gap`; each pull is one inbox read |
| Privacy | state is a hash over readable scopes only; a viewer learns write timing in lists they can read | a user learns only about entries that name them |
| Limit | dashboard sees every thread activity, not only mentions; more pulls | only what a producer writes; a new app needs a new producer |

A hybrid is possible and keeps one architecture: Option 2 for the dashboard, and `ThreadEntry` for an open thread panel and for whichever "new comment" hint the product later chooses. The spec does not choose. Whichever is chosen, the same rules make it safe:

- **Everything goes through the doorbell.** No free-running poll for any of these. The push result decides the follow-up requests. A backup poll runs only while push is unhealthy (`usePushBackupPoll`).
- **Coalesce pulls.** A tab pulls at most once per gap, so pulls per tab are at most `60 / gap` whatever the number of rings (spec section 3). A busy Team therefore costs a tab no more than today's timer.
- **The ratchet.** `tools/network-polls-ratchet.test.mjs` fails CI on a new interval without a listed reason, so a free-running poll for any of these cannot come in unnoticed. It stays a ratchet entry only for the backup poll.
- **State stays opaque and cheap.** A state never contains raw tokens, counts or names; each source is one cheap read; the all-types push request stays at 25 ms or less with every source present (re-measured when each lands).

### 1d. Where the bell is declared in the live-source contract

The live architecture spec (#2525, PR #2526) defines one live-source contract with three tiers (RTC wake, doorbell, backup poll) and a source registry. `TeamAvailability` is a doorbell-tier source in that contract; this spec makes no promise about its internals. Its declaration, in the shape of #2525 section 2.1 (names may change with that spec; the values are what this spec decides or proposes):

```ts
Availability: {
  pushTypes: ["TeamAvailability"],        // server source `teamavailability`, opaque state (section 1)
  pull: "custom",                          // coalesced TeamMember/get + TeamMember/getAvailability (not /changes)
  cursor: "none",                          // allowed by #2525 2.1 for pull "custom" with no changes cursor: a dirty flag; the Dexie week cache is the data
  seat: "shared",                          // the ticked set is per device (view prefs in localStorage) and the week cache is shared, so one tab per browser pulls; per-tab until #2525 chunk 5 provides the generic seat
  tier0: { kind: "none", coverage: "none" }, // no RTC wake: a colleague's calendar write is not a room event
  coalesce: { minGapMs: 60_000 },          // leading + trailing, the contract's coalescer (section 3)
  toleranceSec: 90,                        // end to end: 60 s coalescer gap + up to 10 s slow bell + margin; an idle visible tab may take up to 5 minutes (section 3)
  backup: { class: "lazy", intervalMs: 60_000 }, // only while push is unhealthy; one `tick()` on entry in a visible tab only
  cadence: "lazy",                         // can wait a minute, as #2525 lists availability
  offline: "cache-then-pull",              // cached weeks paint; the offline notice stays (Epic #1907)
}
```

The cadence spec (#2523, PRs #2528 and #2529, both merged: profiles, then the slow bell class by audience and wake coverage) regulates how often the doorbell itself asks. This spec adds no bell cadence of its own: the coalescer gap spaces the pulls after a ring, not the doorbell. Interaction with the #2523 rule `interval(slow class) + coalescer gap + cache ttl <= tolerance` for a source the wake does not cover: availability is not covered by a wake (a colleague's write is not a room event). The earlier proposal of 60 s (the timer it replaces) ignored the coalescer: the worst case for an active visible tab is the slow bell (10 s on `shared`) plus the 60 s gap, about 70 s, so the declared `toleranceSec` is **90**. An **idle visible tab** (no input for 2 minutes) pulls at most every 5 minutes (section 3), so a Calendar left open on an office screen can run up to 5 minutes behind; that is stated here rather than hidden in the tolerance, and is open to a product answer (plan.md Q1). The number is a proposal, listed in #2525 question 13, and needs no cache ttl term because availability has no server cache. When #2525's registry lands, the declaration above is the entry; until then the hook declares the same facts locally and the build task moves it.

### 2. How the state is computed (cost)

A new service `TeamAvailabilityPushState` (next to `MeetCallPushState`) with a fixed number of queries whatever the number of colleagues. Plan of reads, each a `whereIn` on a key or an existing index (`calendar_availability_owners` PK `principal_uri`; `calendar_availability_prefs` PK `(principal_uri, calendarid)`; `calendarinstances` by `principaluri`; `groupmembers`; `principals.uri`). The harness ran on SQLite, so the build confirms the plans with `EXPLAIN` on MariaDB (**not yet checked**):

1. Team mates of V — the memoised `TeamColleagues` read the Calendar, Chat and Project sources already trigger in the same request (shared, not added).
2. `calendar_availability_owners` for the candidates (`enabled = 1`, with `updated_at`).
3. `users` enabled among them.
4. `groupmembers` ⋈ `principals` for the visible people's Teams.
5. `calendarinstances` ⋈ `calendars` for the principal URIs of visible people and their Teams (`access = owner`, kind event via `calendar_collection_meta`).
6. `calendar_subscriptions` for those principals.
7. `ProjectRegistry::archivedCalendarIds()` — memoised per request, shared.
8. `calendar_availability_prefs` for visible people.
9. `principals` display names.

Never one query per colleague (`availabilitySourceInstances` and `AvailabilityTeamMembers::visibleTo` called per person were measured as the naive version below).

**Measured** (PHP 8.5, in-memory SQLite, 15 runs per case, a fresh request graph each run, median; harness `AvailabilityBellBenchTest` kept in the session notes, not committed; seeding: 1 viewer in 3 Teams, 50 colleagues each with 3 personal event calendars, each in one of the viewer's Teams and every third in an outside Team, 5 Team calendars, 10 outsiders; 181 calendar collections):

| Case | Median | Queries |
|---|---|---|
| Push request, all 16 current types, viewer (today) | 4.4 ms | 27 |
| Calendar types only (today) | 1.8 ms | 7 |
| `TeamMember/get` state (today, for comparison) | 12 ms | 208 |
| Bell, naive per-colleague reuse of existing services | 41.6 ms | 483 |
| Bell, batched prototype (the design) | 3.6 ms | 10 |
| Same case with 200 colleagues: today / naive / batched | 4.8 / 144.7 / 11.4 ms | 27 / 1883 / 10 |

Behaviour checks in the same run: a write to a visible colleague's default or second calendar moves the batched state; a write to an outsider's calendar does not.

So today plus the bell is about 8 ms at 50 colleagues and about 16 ms at 200 colleagues on this laptop: inside the 25 ms budget (Epic #2284). **Guess, not measured:** MySQL adds a round trip per query (the push doc's existing numbers are laptop numbers with a near-empty set too), so the 10 added queries may add a few milliseconds; shared-host MySQL is still unmeasured, as in `jmap-push.md`. The build task re-measures with 50 x 3 and 200 x 3 and fails its own gate above 25 ms. The prototype hydrates Eloquent models; the build uses plain query-builder rows, which should cut the 200-colleague figure (**guess**).

Gating the cost: the web push hub subscribes to `*` (`api/wgw/jmap-push.ts`), so every browser pays every type, also a Drive-only tab. The type is therefore served only while the availability capability is on (`SOURCE_URN` entry), and a viewer with nobody sharing costs the owners read and little else (state `0`; **guess**, the harness did not measure that case).

### 3. Over-triggering and bundling

The state moves on any write to a counted calendar, also edits that do not change busy time (a title, a description, an attendee note) and edits to events in weeks nobody looks at. Also any write by any member to a Team calendar that counts for any visible person, ticked or not. This is accepted for the combined-number design and bounded on the client:

- **One pull per ring**, never per colleague: `tick()` as today (`TeamMember/get`, then `TeamMember/getAvailability` for ticked people over visible weeks and the prefetch window). The server week cache (5 minutes, keyed on the same tokens) makes unchanged colleagues cheap to recompute.
- **Coalescing**: leading + trailing with a minimum gap between pulls, owned by the coalescer. The coalescer is **not specific to Calendar**: #2525 section 2.1 puts it in the contract (`coalesce.minGapMs`, in `useLiveSource`) because `ThreadEntry`, always on, rings just as often; this task uses it with a 60 s gap. The hub folds only pushes that arrive while a listener is still running; the listener here returns at once, so that fold does not cover the pull and the coalescer is the only bundling. With the gap, pulls per minute are at most `60 / gap`, whatever the number of rings. Proposed defaults (see plan.md Q1): gap 60 s while the user is active, which makes the bell never more expensive than today's 60 s timer and never staler than it; the first ring after a quiet period pulls at once (leading).
- **Hidden and idle tabs** (the plan.md Q1 default, until Q1 is answered): a hidden tab only marks the availability dirty and pulls when it becomes visible; an idle visible tab pulls at once, but at most once every 5 minutes (a longer gap than the active one, so the idle request budget holds in a busy office). The 2-minute idle rule comes from `lib/activity/user-activity.ts`; this replaces #2519's idle gate on the timer, so no input is needed for a ring to be seen. The idle push stream alone is about 10 requests a minute, which is why the idle gap is long.
- **Busy-office arithmetic** (a guess from the shape of the design, not measured): 50 colleagues each writing about 2 times an hour is about 1.7 rings a minute; with a 60 s gap that is at most 1 pull a minute (2 to 3 requests, as today's timer), where an un-coalesced bell would pull 1.7 times a minute. With few colleagues ticked, most rings are irrelevant to the pull; refinement B in plan.md (scope the state to the people ticked on this device) removes that noise and bounds the cost at 32 people.

### 4. Privacy

- Only people the viewer can already read free/busy of contribute: the same `AvailabilityAudience::visibleTo` rule as `TeamMember/get` (shared Team, switch on, account enabled, no admin override), evaluated per request. A person who switches off, is disabled or leaves the last shared Team disappears from the state on the next request.
- A person's calendars that the viewer cannot read (personal calendars, Team calendars of other Teams) feed the state **as a hash input only**. The viewer learns that something changed, never what, where, when in the calendar, or for whom: one combined value, so a ring does not say which colleague.
- Residual signal, stated plainly: the viewer learns the timing of writes to a visible colleague's counted calendars, including writes that do not change busy time and writes by other members of that colleague's other Teams. They can already read the result of such writes (the busy periods) by polling, so what is new is write timing of non-busy edits. Accepted for this design; the busy-digest alternative that removes it is rejected on cost (plan.md, Considered). **Decided 2026-12-01 (product lead, #2525 question 16): the state stays precise and moves at once; no coarsening, and "nothing is cached across requests" stays.** The leak is a conscious trade-off: a viewer who calls the push route with `types=TeamAvailability` at the allowed pace can infer when a colleague writes in another Team, to the second (also Teams the viewer is not in); in a Team of two the combined value is one person. Refinement B (plan.md chunk D) lets the viewer choose the set and tick exactly one colleague, which sharpens the signal: **risk note, advice kept visible: do not build chunk D without a fresh look at this leak.** The server cache of #2525 section 2.6 does not apply to availability.
- The shared Teams listed in each line are the intersection with the viewer's Teams, so a colleague joining an unrelated outside Team is not announced by Team name (their calendars joining their busy time is, because busy time really changes).
- The state is a hash: the raw `synctoken` values (write counters) never leave the server, unlike the `Calendar` state which exposes tokens of the viewer's own calendars.
- Test: a user who is not a visible colleague, a colleague with the switch off, and an excluded calendar never move the state (feature tests, both directions).

### 5. Client

Reuse, do not copy (Wouter: shared by default):

- The `lib/live` wrapper over `useJmapStateChange` (#2525 section 2.1; ratchet v2 forbids a direct `useJmapStateChange(` call outside `lib/live`, so this hook does not call it directly) subscribes to `["TeamAvailability"]`, only while at least one colleague is ticked on this device. `onChange` marks the availability dirty and asks the coalescer, and returns `true` at once, so the hub confirms the hash and does not offer it again. A failed pull therefore stays dirty in the tab: the coalescer retries on each gap until a pull succeeds or the subscription drops (the retry the removed 60-second interval gave through the `catch` in `tick` today). A closed tab re-pulls on its next open anyway.
- The 60-second `tick` becomes the backup poll: `usePushBackupPoll(useIntervalPollTarget(tick), TEAM_AVAILABILITY_TICK_MS)` (`lib/live/use-push-backup-poll.ts`), which runs only while push is unhealthy and spreads hidden tabs. `useIntervalPollTarget` and `usePushBackupPoll` stay unchanged (other hooks, such as Tasks inbound, rely on a first poll one interval after push stops; `use-push-backup-poll.test.tsx` locks it). The availability hook itself calls `tick()` once when push turns unhealthy, beside the helper, **only in a visible tab**, so a visible tab keeps today's "pull at once, then every minute". A hidden tab does not tick at once: it keeps the helper's jittered first poll (the helper delays a hidden tab's start by a random part of the interval so hidden tabs do not poll in the same moment, #2284). `usePushPulledList` is not used: it is a list + `/changes` helper and availability has no `/changes`; its `pullChangesPages` and `PushPulledChangesPage` do not fit. The pieces it composes (`useJmapStateChange`, `usePushBackupPoll`) are what this uses.
- **Replaces #2519**: the idle-gated interval on `tick` (`useIdleGatedInterval`) and the poll-ratchet entry `calendar-core/src/use-team-availability.ts::setInterval` go; `tools/network-polls-ratchet.test.mjs` instead lists the backup poll through the shared helper (no `setInterval` left in the hook). If #2519 merges first, the build removes its availability use of the gate; the gate stays for invitations. If this lands first, #2519 drops its availability hunk.
- First load: the Dexie cache paints. The first delivery of the type is **not** guaranteed at once: a new tab that has not confirmed the type is offered it only on the hub's next regular reconnect, so a Calendar opened with an empty cache would show no availability for 3 to 6 s visible or up to 30 s hidden. So the hook makes **one pull on mount when the cache holds nothing for the ticked people and weeks in view** (a visible tab; a hidden tab waits until visible), and otherwise relies on the cache and the first ring. With push down, a visible tab's one-off `tick()` runs at once (above).
- Ticked set or visible range changes keep their existing key-based fetch (`fetchedKeyRef`); they are not time-driven and not part of the bell.

### 6. Rollout and old clients

- **Old client, new server:** the web hub always asks for `*`, so an old client does receive the `TeamAvailability` state in every StateChange and the server computes it for that client too (the cost gating in section 2 is the capability switch and the empty-audience early exit, not which client asks). An old client ignores it: its listeners only act on types they subscribed to, and `push-confirmations.ts` counts a type nobody subscribes to as confirmed from the latest server hash. RFC 8620 §7 tells clients to ignore unknown types (the same path `MeetCall` and `RtcRoom` took). On the request side the server drops unknown names in an explicit `types` list, and `JmapPushEventId::parse` keeps unknown names in a `Last-Event-ID`.
- **New client, old server** (a rollback, or a client cached ahead of the API): the type is never pushed, push still looks healthy, so no timer would run and availability would never refresh. The session therefore advertises the type in the availability account capability (`pushType: "TeamAvailability"`, additive next to `maxIdsPerCall`), and the client keeps the plain timer when it is missing. Tested both ways.
- No migration, no new table, no config. The type follows the availability capability switch.

### 7. Tests and before/after

- API: `JmapPushTeamAvailabilityStateTest` (both directions of every privacy case in section 4, switch/include/Team join/leave/rename, state `0`, a state that does not contain raw tokens); `done-gate`; OpenAPI note for the capability flag.
- Apps: Vitest for the coalescer (leading, trailing, gap, a failed pull retried on the next gap, hidden tab waits until visible, idle tab pulls at most every 5 minutes), for the hook (no interval while push is connected; one pull per ring; a `tick()` at once and then the timer when push turns unhealthy in a visible tab, and only the helper's jittered first poll in a hidden tab; one pull on mount with an empty cache; timer kept when the capability flag is missing), and for ticked-set subscription.
- Own browser e2e: two accounts in a Team; account B adds an appointment; account A's open Calendar shows the block within a few seconds, in an untouched tab too.
- Before/after request counts with `playwright.traffic.config.mjs` for three Calendar states: active, idle, hidden, each with 3 ticked colleagues and with nobody writing, plus one run with a scripted colleague writing once a minute. Before numbers (**read from the code, not yet measured**): the timer is `TeamMember/get` + one `getAvailability` per contiguous week run and per batch of 50 people (the visible run and the prefetch run, so 2 to 3 requests a minute). The build task replaces these with measured numbers before the PR is ready.

## Edge cases

- Nobody visible (`AvailabilityAudience::visibleTo` is empty: the viewer's own switch is off and no colleague with the switch on shares a Team): state `0`; the first person switching on rings once. While the viewer's own switch is on, the viewer is in the set and their own calendars move the state.
- A colleague's calendar deleted, or its Project archived: the calendar id leaves the line, the state moves.
- Many Teams: the colleague's Team calendars are deduplicated per line by calendar id.
- Push request with `types=TeamAvailability` only (an external client): works; no other type is computed.
- Event written while the push request runs: the next request sees it; no lost ring (same as every type).
- The viewer's tab has no ticked colleague: no subscription, no timer, no pull.
- #2519 not yet merged when the build starts: see section 5.

## Open questions for Wouter (not decided here)

See plan.md, "Open decisions" (Q1 to Q5; Q5 is decided, the follow-up choice between the two mentions designs is open). Nothing in this spec depends on an answer except the proposed defaults named there.

## Build record (2026-12-06)

What was built, where it differs from the design above, and the measured numbers.

- **Server:** `TeamAvailabilityPushState` (`app/Services/Calendars/Availability/`), one self-contained class; the resolver has one entry in `TYPES`, `SOURCE_OF_TYPE`, `SOURCE_URN`, one constructor dependency and one `match` arm, so the server registry refactor (#2583) can move it as it is. The session names the type as `pushType` on the availability account capability.
- **Client:** `src/lib/live/pull-coalescer.ts` and `use-coalesced-doorbell.ts` are the thin local version of the coalescer and live-source wrapper (to move into #2525 chunk 5); `calendar-core/src/use-team-availability-refresh.ts` holds the availability rules. The idle-gated timer and its ratchet text are gone; the timer is the backup poll through `usePushBackupPoll`.
- **Decided:** tolerance 90 s (60 s coalescer gap, 10 s slow bell, margin); the state stays precise (no rounding); the cross-Team write-timing signal in section 4 is an accepted trade-off.
- **Difference:** the pull on mount is kept (one per Calendar open, not only with an empty cache) and does not count towards the gap, so the first ring after opening pulls at once. Pulls from the backup timer and the "push just broke" pull do count.
- **Measured, API** (`JmapPushTeamAvailabilityBenchTest`, `WGW_PUSH_BENCH=1`, in-memory SQLite, 50 colleagues x 3 calendars, median of 15, request with every type): on main with the registry (#2619): before 2.04 ms and 31 queries; after 5.04 ms and 40 queries (+9). Budget 25 ms. MariaDB `EXPLAIN` was not run.
- **Measured, traffic harness** (`traffic-budget.spec.ts`, own stack, SQLite, Vite dev, 2-minute windows, three colleagues ticked; before = client of the merge-base, after = this head; requests a minute / `TeamMember/get` / `getAvailability` in the window): active tab 24 / 2 / 4 before, 19.5 / 0 / 0 after; colleague writing once a minute 23.5 / 2 / 4 before, 23 / 2 / 4 after (the rings still pull, now coalesced); idle tab 10 / 0 / 0 both; hidden tab 2 / 0 / 0 both. The live spec `calendar-team-availability-push.spec.ts` shows the block appears on the ring without input and that no timer pull runs while push is healthy.

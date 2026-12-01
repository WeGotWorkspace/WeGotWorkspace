Source: #2525 (body-hash: 1c4a57c7)
Goal: WeGotWorkspace/Product#149

# One live-update architecture that new apps plug into

Technical translation of #2525 (Epic, parent Goal Product#149; related Epic #2284 traffic budget). Written against `origin/main` at `e0dddaeb3` (2026-12-01). Design only: no feature code is part of the PR that adds these files. Evidence labels: **R** read from code, **M** measured by me on a local stack, **G** guess. The full investigation, with tables and file:line evidence for every claim below, is committed as [investigation.md](./investigation.md); the load-bearing tables are copied into [plan.md](./plan.md#what-exists). The registry prototype and the 21-dump golden file from the sync spike live on an unpushed scratch branch, so chunk 4 rebuilds them from scratch (its first step is the golden test on unchanged main).

## Summary for the product lead

**What exists.** Live updates already work in every app, but they grew one app at a time. There are three layers. WebRTC between browsers (fast, 0.1 to 0.2 s). A "doorbell": the browser asks the server every few seconds "did anything I can see change?" and, when yes, fetches only that. And a slow backup check that runs only when the doorbell is broken.

**The main problems.** (1) Adding a live app means touching about 20 places, and the rules live in people's heads. (2) Three or four apps still check on their own timer while the doorbell works (open comment thread every 15 s, invitations, inbox, availability). In a 2-minute test where the user switches between apps, the doorbell was about half of all requests and two scenarios went over the 30-a-minute budget (measured on a local stack). (3) The same "check only while the doorbell is down" job is written four times. (4) A message from another browser is treated as truth by chat without a "not confirmed yet" marker, and the three WebRTC channels each have their own join and trust rules. (5) Nothing in CI pins how fast each layer is, and the shipped latency test is already broken (it looks for a screen element that no longer exists).

**The target.** One short written contract, "the live source contract". An app declares: what it listens to on the server, how it pulls, whether WebRTC may carry a wake or content, what its backup check is, and how often it may ask on each kind of install. Shared code in one place does the rest. A test per source and a stricter timer check stop drift. A new app then touches about 6 places, not about 20.

**What it costs.** Small and medium chunks, no large ones. Chunks 2 and 3 cut steady requests and chunk 1 removes request bursts while push is down; the rest is code health and safety. Users should notice nothing, except fewer background requests on small hosts and chat/preview messages marked as "sending" until the server confirms.

**What is needed from you.** The product questions in section 8; the most important are Team room as a content channel (default: not now), how mentions reach the dashboard, and whether a mesh preview needs a visible "unconfirmed" look.

## Goal

Define ONE consolidated live architecture that is correct for what exists today and absorbs new apps (the mentions dashboard is next) through a small declared contract, on hosts of every size. Specify the contract, the shared implementation boundaries in `src/lib` and `packages/api`, the guards that keep it from drifting, the order to consolidate in, and the trust rules for peer messages.

## Non-goals

- Replacing the doorbell with a long-lived SSE or WebSocket (shared hosts keep a small PHP-FPM pool; decided).
- Changing who may see what. Teams stay the access rule, Projects a filter, individual shares only on personal items (decided).
- Making `Foo/get` and the push state share one source object (large, risky, no user-visible gain; see plan.md Considered).
- Moving Drive onto the shared pull engine (path-keyed tree, moves, kept-unsaved rules are a real deviation).
- Picking the cadence numbers per install profile: that is the cadence spec #2528 (issue #2523). This spec only fixes the slot (cadence class, section 1.6).
- Choosing mentions design option 1 or 2 (a product question).

## Affected packages

- `packages/api`: a push source registry in `app/Services/Jmap/Push/`, a golden state test, conformance tests, generated type list for OpenAPI and docs, security fixes (section 5).
- `packages/apps`: `src/lib/live/` (a declared `LiveSource` and one hook), `src/lib/jmap-client/push/`, `src/lib/api/wgw/use-jmap-state-change.ts`, per-app live-inbound hooks, `src/lib/rtc/` trust fixes, `tools/network-polls-ratchet.test.mjs`.
- `docs`: `docs/architecture/jmap-push.md` becomes the contract's home (types and apps tables generated), `docs/realtime-capacity.md`.
- `.agents/skills`: new skill `live-source` and a pointer from `client-transport`.

## 1. The target model on one page

### 1.1 Tiers

| Tier | Name        | Carries                                                                                                                                                                                                                                                       | Latency (M, local)                                        | Needs                        | Failure                                                                          |
| ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------- |
| 0    | RTC         | (a) content only where the channel has its own authority (Yjs body); (b) otherwise a **wake** (`check-now`, a source id, never a body); (c) one allowed preview class: Meet channel chat (rule 9 of `docs/architecture/notifications.md`), always unconfirmed | wake 0.1 to 0.2 s when not throttled; Meet preview 120 ms | WebRTC, a Team presence link | Tier 1 still delivers; nothing is lost                                           |
| 1    | Doorbell    | one composite **state** per source per user, never content. The state change decides which pulls happen next                                                                                                                                                  | 0.1 to 3.3 s with a 3 s retry (M)                         | the push route               | after 2 failures, a 429 or "not offered", health flips to down and Tier 2 starts |
| 2    | Backup poll | a `/changes` pull on a timer                                                                                                                                                                                                                                  | one interval per source (4 to 10 s today)                 | nothing                      | runs only while Tier 1 is unhealthy                                              |

The doorbell is a short poll (it answers at once and closes). Its cadence is therefore the traffic regulator, and it is the only free-running request of a healthy browser.

**The roles of Tier 0 and Tier 1 (product lead's refinement).** Every change written through the web UI is signalled by a Tier 0 wake (`check-now`, or content where a Yjs channel has authority). The normal bell is the **slow safety net**, and the **only channel** for changes made outside the web UI: native DAV clients (Apple Calendar, Contacts, Reminders), the MCP/AI tools, and anything the server itself originates (due alerts, imports, cron). The server is not a WebRTC peer, so only the bell can see those. The bell **can never disappear**: not for a source with full wake coverage, not on any install profile (`off` means "no cadence control", not "no bell"), and not when every peer is linked. A wake has no acknowledgement; the bell is its retry. What may change with wake coverage is only the bell's interval, and that is #2528/#2529's business (section 1.6).

### 1.2 What each tier may carry, who may send, what a peer can never decide

A peer message is a hint. Rules that hold for every channel:

1. The **server stays the source of truth.** A peer cannot create, change or delete anything the server did not store itself.
2. A peer message is applied only if its sender is known from the connection or roster (never from a payload field) and the sender is allowed to see that item by the server's own rule.
3. Anything shown from a peer is **unconfirmed** until the next server pull returns it. A preview the server never stores must disappear on the next reconcile.
4. A peer can never decide: access (rights come from the server roster or a signed ticket), identity (`authorId`, `from`, user names), what is persisted, which source id to pull from (the client pulls only sources it declared), or the cadence of anyone else beyond one extra request (a forged wake costs one request, bounded by a 2 s gap and the 60/min route limit).
5. Content on Tier 0 is allowed only when **the audience of the item equals the audience of the room** (section 4).

### 1.3 The server's role

For each source the server owns three things: the **state basis** (a cheap read over the collections the user may read), the **ACL scope** of that read, and the **matching pull** (`/changes` or a list read) whose result must equal the state. It also owns the room rosters and rights for Tier 0 and announces the traffic budget (and, from #2523, the cadence). It never trusts a peer for anything (section 1.2).

### 1.4 Failure and fallback

```mermaid
flowchart TD
  W[Write by user A] --> S[(Server: source of truth)]
  W -->|"Tier 0 wake (check-now) 0.1-0.2 s"| B1[Browser B, tab leader]
  W -->|"Meet preview 120 ms, unconfirmed"| B1
  S -->|"Tier 1 doorbell: state changed, 0.1-3.3 s"| B1
  B1 -->|"pull /changes once"| S
  S -->|"Tier 2 backup poll: only while Tier 1 is down"| B1
  B1 -.->|"never: content from a peer as truth"| S
```

- Tier 0 down (no WebRTC, blocked signaling, no Team link): nothing changes for the user except latency (M: 0.1 to 3.3 s instead of 0.1 to 0.2 s).
- Tier 1 down (2 failures, 429, 501): health flips to down, **every** source starts its backup poll once, with the shared jitter. A 429 reports push down today, so it wakes every backup poll; this spec keeps that behaviour. Backpressure by a longer `retry:` is designed in #2528 (not here).
- Tier 2 is the floor. Its interval is the only per-source timer allowed.

### 1.5 Where code lives (target)

| Concern                                                                  | One home                                                                                                                                      |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Server source declaration (name, types, gate, state function, ACL scope) | `packages/api/app/Services/Jmap/Push/Sources/` (one class per source implementing `PushStateSource`), registered in one list                  |
| Client source declaration                                                | `packages/apps/src/lib/live/sources.ts` (typed registry mirroring the server list)                                                            |
| The one hook an app calls                                                | `packages/apps/src/lib/live/use-live-source.ts` (seat, state change, backup poll, health, tab share)                                          |
| Push hub, leader, SSE, wake                                              | `lib/jmap-client/push/*` (unchanged)                                                                                                          |
| Pull engines                                                             | `lib/jmap-client/adapter` (JMAP), `lib/live/use-push-pulled-list.ts` (list + changes), app-specific only for Drive and the Notification inbox |
| Poll ratchet                                                             | `tools/network-polls-ratchet.test.mjs` (v2, section 2.5)                                                                                      |
| Types table and apps table in docs and OpenAPI                           | generated from the two registries                                                                                                             |

### 1.6 Cadence classes per install profile (slot only)

The cadence numbers, the install profiles (`shared`, `standard`, `own`, `off`), the slow class while a link is healthy for the audience, backpressure and the wake coverage table per source are specified in #2528 (`2523-bell-cadence-profiles`, approved) and its stacked draft #2529 (slow doorbell class by audience, wake coverage, mesh-linked interval per profile, own devices in the mesh). This spec does not repeat them. It keeps only the **slot** in the contract:

- Each source declares a **cadence class** (`interactive`, `ambient`, `lazy`) and a **staleness tolerance** (seconds) for changes no wake covers. The #2529 rule `interval(slow class) <= min(tolerance of every open source that no wake covers)` reads these two fields.
- Each source declares its **wake coverage** (`tier0.wake`): `all-ui-writes` (the writer's tab names every audience member), `partial` (named gaps, for example Team grants or a sharee's own writes), or `none`. Coverage of UI writes never removes the bell: the slow class only lengthens its interval, and an outside-UI change waits at most one slow interval.
- Until #2528/#2529 land, every class maps to today's intervals, so adding the fields changes nothing.

## 2. The live source contract

### 2.1 Declaration (what an app states)

```ts
// lib/live/sources.ts (target shape)
export const LIVE_SOURCES = {
  Notes: {
    pushTypes: ["Note", "Notebook"], // must exist in the server registry
    pull: "jmap-adapter", // jmap-adapter | pulled-list | rest-changes | inbox | custom
    cursor: "adapter-memory", // adapter-memory | meta:<key> ; one key scheme per pull kind
    seat: "shared", // shared (one syncing tab) | per-tab | none
    tier0: { kind: "wake", coverage: "partial" }, // none | wake | content with audience (section 4); coverage: all-ui-writes | partial | none
    backup: { class: "ambient", intervalMs: 10_000 }, // runs only while push is unhealthy
    cadence: "ambient", // interactive | ambient | lazy
    toleranceSec: 30, // staleness for changes no wake covers (DAV clients, server jobs), read by #2529
    offline: "cache-then-pull", // what the cache does when the doorbell is silent
  },
  // ...
} satisfies Record<string, LiveSourceDeclaration>;
```

```php
// packages/api: one class per source (target shape)
final class NotesPushSource implements PushStateSource {
    public function types(): array { return ['Note', 'Notebook']; }
    public function gate(): ?string { return JmapCapabilities::NOTES; }
    public function aclScope(): AclScope { return AclScope::AccessibleCollections; } // documented, tested
    public function state(PushContext $ctx): string { /* one cheap read */ }
}
```

### 2.2 Checklist for an app (existing or new)

| #   | Piece                                                                                                                 | Where                                                  | Required                                |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------- |
| 1   | Server source: types, state basis, ACL scope, gate, empty state                                                       | `packages/api/.../Push/Sources/<Source>PushSource.php` | yes                                     |
| 2   | State equals the pull's state (`Foo/get` / `changes`)                                                                 | conformance test row                                   | yes                                     |
| 3   | Writers bump the marker (only for marker-based sources: Sabre tokens need nothing)                                    | write paths                                            | when marker-based                       |
| 4   | Client declaration                                                                                                    | `lib/live/sources.ts`                                  | yes                                     |
| 5   | Pull kind and cursor key                                                                                              | declaration                                            | yes                                     |
| 6   | Tier 0: none / wake / content + audience, and wake coverage (`all-ui-writes` / `partial` / `none`)                    | declaration                                            | yes, default `wake`                     |
| 7   | Backup poll class and interval; runs only while unhealthy                                                             | declaration                                            | yes, default derived from cadence class |
| 8   | Cadence class and staleness tolerance for changes no wake covers (the bell stays for them)                            | declaration                                            | yes                                     |
| 9   | Offline behaviour: cache read, outbox interplay, what a missed bell means                                             | declaration + app cache                                | yes                                     |
| 10  | Ratchet entry: **derived** from the declaration, no hand-written entry                                                | ratchet v2                                             | derived                                 |
| 11  | Tests: server conformance (generic), client conformance (generic), one e2e `<app>-push.spec.ts` for visible behaviour | per source                                             | e2e only for user-visible apps          |
| 12  | Docs: types and apps tables                                                                                           | **generated**                                          | derived                                 |

### 2.3 Before and after: places a new app touches

|                                                         | Server                                                                                                                                                                           | Client                                                                                                                                                      | Tests                                                   | Ratchet / baselines | Docs / OpenAPI | Total    |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------- | -------------- | -------- |
| Today (R, from the dashboard walk in the investigation) | 9: resolver TYPES, SOURCE_OF_TYPE, match arm, SOURCE_URN/CALDAV kind, state class + constructor, provider wiring, migration+model+bumps, openapi + generated types, feature test | 5 to 6: hook with own PUSH_TYPES/NO_TYPES, one of three backup-poll helpers, poll constant, seat key, cache + cross-tab topic + token key, app registration | 2                                                       | 2 to 3              | 2              | about 20 |
| Target                                                  | 2: source class (+ migration only for a marker source), source registered in one list                                                                                            | 2: `LIVE_SOURCES` entry, the app's pull mapper                                                                                                              | 1: generic conformance picks it up; e2e only if visible | 0 (derived)         | 0 (generated)  | about 6  |

For a mentions view over the existing `Notification` inbox: 0 server touch points, 3 to 5 client ones (and the producers `docs.mentioned`, `tasks.mentioned`, `sheets.mentioned`).

### 2.4 Scaffold and skill

- New skill `.agents/skills/live-source/SKILL.md`: the checklist above, the declaration shapes, the two conformance tests to run, the cadence-class rule, and the "no timer without a registry entry" rule. `client-transport` gets a one-line pointer in its "Live updates: the doorbell pattern" section, which today names only the pulled-list helper.
- A generator `pnpm run live:new -- <name>` that writes the server class skeleton, the registry entry and the test row (chunk 6, small).

### 2.5 Guards so the architecture cannot drift

1. **Server conformance test per source** (one generic test iterating the registry): the state equals what the pull returns; a user without access sees an unchanged state when the data changes; a user who gains access sees it move; the empty state is stable; the id hash is stable (golden file of 21 dumps, from the sync spike: byte-identical before and after the registry); the state contains no raw secret (checked per source against a declared "opaque" or "mirrors Foo/get" flag).
2. **Client conformance test per source** (generic, with the mock hub): with push healthy no request fires for the source over N intervals; when push goes down exactly one backup poll arms; when it returns the poll stops; a ring causes one pull; a hidden tab arms nothing before the jitter.
3. **Registry parity test**: the client `LIVE_SOURCES` push types equal the server registry (via a generated JSON fixture); OpenAPI and docs tables are regenerated and `typegen:check` fails on drift (today `Project` is missing from the OpenAPI list and the code comment says 12 types for 16).
4. **Ratchet v2** extends `tools/network-polls-ratchet.test.mjs`: (a) detect every `setInterval`, every constant named `*_POLL_*`, `*_TICK_*`, `*_INTERVAL_*`, `*_RESYNC_*`, and recursive `setTimeout` loops (today blind to `TEAM_CHECK_INTERVAL_MS`, `TEAM_AVAILABILITY_TICK_MS`, the session keeper, `YJS_HTTP_RESYNC_MS`, `lib/rtc/session/mesh-poll-loop.ts`, and a second `setInterval` in an already listed file); (b) each entry carries a machine-readable `gate`: `push-down`, `no-network`, `mailbox`, `local-ui`, `signaling-lane`, or `always` with a reason; (c) a budget table in the test: the count of `always` entries may only go down (today the investigation lists about 16 request-sending entries with no push gate, of which the doorbell-able ones are thread UI, invitations, inbox, availability and admin status; G count); (d) a direct `useJmapStateChange(` call outside `lib/live` fails (one hook).
5. **The bell cannot disappear**: the client conformance test fails a source with no push type (except pure-RTC sources, which must say so and name their bell source), and the registry parity test fails a profile that would announce no bell. Coverage `all-ui-writes` is never a reason to drop the subscription.
6. **Latency scenario** (section 6): a harness scenario that measures change-to-visible per tier, so "Tier 0 is fast" is a tested claim.

## 3. Consolidation order

Sizes only. Marks: **[health]** code health, no request change; **[cuts]** reduces requests; **[safety]** trust fix. "Protected by" names the tests that exist today. Order follows the sync spike unless noted.

| #     | Chunk                                                                                                                                                                                                                                                                                                                                                                       | Size   | Kind    | Removes                                                                  | Users notice                                 | Risks                                                                     | Protected by (R)                                                          | Traffic effect                                          |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------- | ------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| 0     | Quick wins: fix the stale `.tasks-main-view__title` selector in `e2e/mesh-check-now.spec.ts` and the same selector at `e2e/push-mesh-interval.spec.ts:109,119`; one name for `useJmapPushHealthy`/`Connected`; one shared `NO_TYPES`; fix the mislabelled ratchet entry (`use-meet-room-state.ts`); `JmapPushEventId` comment says 12 types; OpenAPI list missing `Project` | small  | health  | confusion, a red nightly spec                                            | nothing                                      | none                                                                      | `tools/network-polls-ratchet.test.mjs`, typegen check                     | none                                                    |
| 1     | Pulled-list, Meet call activity and Notifications backup use `usePushBackupPoll` (jitter, hidden skip)                                                                                                                                                                                                                                                                      | small  | cuts    | 3 copies of the rule; synchronized bursts of hidden tabs when push drops | nothing                                      | cadence change for those three                                            | `use-push-pulled-list.test.tsx`, `use-push-backup-poll.test.tsx`, ratchet | removes bursts only while push is down                  |
| 2     | Thread UI behind the doorbell: poll only while push is down. Needs the thread bell (`DocThread` exists for Docs; `ThreadEntry` for task comments per #2521/#2173 chunk C)                                                                                                                                                                                                   | medium | cuts    | the 15 s always-on poll (up to 4 requests/min per open thread per tab)   | nothing; fresher comments                    | needs the new source first                                                | thread-ui tests, `docs-comments-push` e2e                                 | -4/min per open thread while push works (G: arithmetic) |
| 3     | Safety polls: invitations 60 s, inbox 60 s, availability tick 60 s rest or go (availability via #2520, calendar side via #2519)                                                                                                                                                                                                                                             | small  | cuts    | 3 timers                                                                 | nothing                                      | a missed bell is no longer caught for up to a minute                      | `calendar-invitations-push` e2e, notifications tests                      | about -3/min per browser (G)                            |
| 4     | Server registry: `PushStateSource`, one class per source, golden test of the 21 dumps, generated types table. Done as a prototype in the sync spike: byte-identical, +70 code lines, resolver 223 to 105, resolve() 2.28 ms vs 2.28 ms (M, spike)                                                                                                                           | medium | health  | up to 6 edits per new source in one file; hand-written type lists        | nothing                                      | state or hash drift                                                       | 7 `JmapEventSource*` test files (66 tests) + the golden test, made first  | none                                                    |
| 5     | Client `LIVE_SOURCES` + `useLiveSource`; migrate Notes, Contacts, Calendar, Meet chat (the four adapter apps); one cursor-key scheme for new sources, old keys kept                                                                                                                                                                                                         | medium | health  | the repeated three-call spine, 7 `NO_TYPES`, per-app type lists          | nothing                                      | cache key moves must not lose cursors                                     | per-app `use-*-live-inbound` tests (93 push/inbound/sync client tests)    | none                                                    |
| 6     | Conformance tests (server + client) and ratchet v2, `live-source` skill, `live:new` generator                                                                                                                                                                                                                                                                               | medium | health  | drift                                                                    | nothing                                      | tests too strict on existing oddities: start in report mode, then enforce | the tests themselves                                                      | none                                                    |
| 7     | Tasks onto the shared seat (its own `storedByOtherTab`, a second 5 s wait constant)                                                                                                                                                                                                                                                                                         | medium | health  | about 60 to 80 lines                                                     | nothing                                      | tab handover, cursor persistence                                          | tasks inbound tests                                                       | none                                                    |
| 8     | Tier 0 trust fixes (section 5.3): unconfirmed flag on mesh previews, author/channel checks on patch/reaction/upsert, `call-active` sender check, Meet re-check on poll                                                                                                                                                                                                      | medium | safety  | the gaps found in section 5                                              | previews marked until confirmed (question 3) | cache schema flag                                                         | `mesh-check-now`, `meet-chat-sync-matrix`, new tests                      | none                                                    |
| 9     | Latency harness scenario + tier health counters (section 6)                                                                                                                                                                                                                                                                                                                 | small  | health  | blind spots                                                              | nothing                                      | none                                                                      | harness itself                                                            | none                                                    |
| 10    | Dashboard mentions as the first new consumer (design per question 2)                                                                                                                                                                                                                                                                                                        | medium | feature | proves the contract                                                      | the dashboard                                | depends on question 2                                                     | conformance tests                                                         | per design                                              |
| 11    | Team room content channel, only if approved (section 4)                                                                                                                                                                                                                                                                                                                     | medium | feature | n/a                                                                      | previews in Team places                      | a content channel is a new trust surface                                  | n/a                                                                       | none                                                    |
| never | Drive onto the engine                                                                                                                                                                                                                                                                                                                                                       | large  | health  | 0                                                                        | n/a                                          | offline moves, path cache                                                 | n/a                                                                       | n/a                                                     |

Chunks 1, 2 and 3 are the only ones that cut requests. 0, 4 to 7 and 9 are pure code health. 8 is safety. Chunks 4, 5 and 6 are independent of 1 to 3 and of each other's files (server vs client vs tests), except that 6 needs 4 and 5.

## 4. Team room as a content channel: recommendation

**Recommendation: not now. Keep Tier 0 for Teams as wake-only; build the `audience` rule into the contract so it can be switched on per source later.**

Why: (R) the presence room per Team already exists (32-peer cap, accounts only, access re-checked every poll/send/heartbeat), and `check-now` plus the Meet preview already use it. Content on it widens the trust surface (section 5), and the benefit over the doorbell is small for list data: M shows a wake already brings a change into view in 0.17 to 0.19 s when not throttled, which is near what content would give; content only saves one pull.

If product later wants it, the granularity rules are:

1. **Audience rule:** an item may ride a Team room only if its audience is the whole Team: Team Drive and Team Docs items, Team task lists, Team calendar events, Team channel chat. A personal item, an item shared to individuals, or an item with a narrower audience than the Team carries **only a wake with a source id** (never a title, body or id of a hidden item).
2. The sender writes to the server first (the server decides the audience), then sends. A receiver applies the content only after checking that the item's collection is one it may read, using its cached ACL; unknown means pull, not apply.
3. Content is a preview: rendered unconfirmed, replaced by the server pull, dropped at the next reconcile when the server does not list it.
4. A Team larger than the 32-peer cap, and any user without a mesh, keep the doorbell; nothing may depend on Tier 0 being present.
5. A Project is a filter, so it never narrows or widens a room; a Project filter is applied client-side after the audience check.
6. Hard cap on size (4 KB per frame) and rate (the existing 2 s per peer throttle) per source.

## 5. Security and privacy

### 5.1 What state ids reveal (R)

- CalDAV sources (Notes, Calendar, Chat, Tasks) and Contacts: the `StateChange` data carries collection URIs and raw Sabre synctokens in clear text, the same information `Foo/get` returns to a user who can read the collection. No new exposure, but the state is not opaque.
- `FileNode`: the pushed value carries the global server-wide change sequence, though only when the user's own scope hash changed. It reveals total write volume to every user (inference, not tested). The sequence is also the `FileNode/changes` cursor (`FileNodeSyncState::forScope` returns `<seq>.<scopeHash>`; `FileNodeChangesMethod` computes the delta from it), so it cannot be dropped: hash-only would make every changes call `cannotCalculateChanges`. Chunk 4 keeps the state bytes. Hiding write volume would need a server token that still resolves to the sequence, as its own step with a one-time full resync called out. Product question 12.
- `RtcRoom`, `MeetCall`: a count plus a hash; time-dependent, so they ring when peers expire.
- `Notification`, `Project`: a counter / a hash.
- The id hash (32 hex of sha256) never contains a raw token. The registry's conformance test records per source whether the state is "opaque" (a hash) or "mirrors Foo/get" so a new source cannot silently leak.
- New sources must be opaque unless they mirror a pull the user can already make. The team availability bell (#2520) is opaque by design (the viewer cannot read the colleagues' calendars).

### 5.2 Spoofing and abuse (R)

- A forged `check-now` costs one request: the receiver accepts it from any rostered user and bounds it by a 2 s early-reconnect gap (at most 30 extra requests/min) and the 60/min per-browser route limit.
- The per-browser limit is keyed on the client-chosen `X-WGW-Browser-Id`; a missing id shares one `none` bucket. A hostile page can mint ids to dodge it; the real bound is the 300/min per account. Both are constants, not settings (`JmapPushRateLimiters.php:30-51`). Proposal: keep, document, add the per-IP signal as a note for hosts.
- A hostile page of another origin cannot call the push route (bearer auth, no CORS for other origins) (NV: not re-tested).
- Room routes: 300/min per actor and room, 1500/min per actor, 60/min anonymous joins per IP, 6/min relay.
- Guests: the push route answers 403 to a guest role (R: `wgw.role:user`), though the guest session still advertises an `eventSourceUrl` (`GuestJmapGateway.php:80`) (NV whether a test pins this). Guests live on their own mailbox paths.

### 5.3 Peer-message gaps to close (R, not exploited, not tested)

1. Mesh `channel-message` previews are stored as normal rows (`pendingSync=false`), so they cannot be told from confirmed messages. An incremental `/changes` applies only created, updated and destroyed ids (`meet-chat-inbound-sync.ts`), so it can never remove a preview the server never stored; only `reconcileMeetChatSnapshot` (a channel re-list) drops cached ids the server did not return (R, verified in review). Fix: add an `unconfirmed` flag set on mesh ingest and cleared when `/changes` lists the id; an unconfirmed row older than one backup interval triggers a re-list of that channel, which drops it if the server never stored it. Rows cached before the flag exists stay as they are until the next snapshot; that is a known, bounded gap.
2. `channel-message` upsert by id does not check that an existing cached row has the same author and channel (`meet-mesh-sot.ts:63-81`). `channel-reaction` edits by message id without checking the message belongs to the event's channel (`:125-142`). Require author and channel to match.
3. `call-active` is applied without a sender-in-members check (`use-meet-mesh-sync.ts:71-91`): UI state only, but fix with the same roster check as previews.
4. Meet signaling does not re-check membership on poll/send (collab and principal do, every request); the push heartbeat says so explicitly. Add the check or accept the 60 s peer timeout as the bound (question 4).
5. Presence `chat`/`typing` and collab-reuse Yjs travel on the mesh outside the "preview" rule; document them as ephemeral (no server copy) in the contract, which already holds for Yjs (guarded, ticketed).

### 5.4 Hostile peer, in one line per channel

Collab: a `read` peer changes nothing; a commenter only comments; no entries attributed to others; destructive wipes dropped (`docs-collab-update-guard.ts`). Principal: Team members only; hints only. Meet: knock and admit; knock peers cannot send media types. In all channels a peer id never grants access, because the server stamps `from` from the authenticated row.

## 6. Observability

- **Server**: `Server-Timing` per source is already emitted behind `WGW_JMAP_PUSH_SERVER_TIMING`; the registry makes it a field of every source. Add a per-source counter of rings per minute (opaque, no user ids) for hosts that want it.
- **Client**: a tier-health object per browser (leader tab only): Tier 0 linked yes/no and age, Tier 1 healthy yes/no and last success, Tier 2 armed yes/no, last wake received, pulls per source in the last minute. It feeds the existing "Copy diagnostics" action (#2204) and a debug line; nothing is sent to the server.
- **Harness** (`packages/apps/e2e/traffic-budget.spec.ts`): promote the scratch latency measurement into a scenario "change to visible, per tier" with three arms (mesh up, mesh blocked, writer without a browser such as MCP/API), source Tasks and Meet chat, N=8 samples with a random phase, reported as median and max. Enforce only loose bounds (mesh up under 3 s, blocked under one retry plus two paced background slots). Not part of PR CI (it needs the browser stack); run nightly in the live tier.
- **Production**: the cheapest honest signal is request counts per minute per browser (the host's own per-URL breakdown) against the budget table in `docs/realtime-capacity.md`.

## 7. Rollout and old clients

- All chunks are additive on the wire. The SSE parser ignores unknown fields; the budget header parser ignores unknown keys; the push route accepts unknown type names (ignored) and a malformed event id means "send every type". So a new source or a new announced cadence key never breaks an old PWA.
- Order: server registry (chunk 4) ships first and is byte-identical (golden test), then client migration, then removal of safety polls. A removed safety poll relies on the doorbell and on the backup poll; an old client that still has the poll just keeps polling.
- A new push type is invisible to a client that did not request it by name; clients that use `*` receive it and ignore it.
- A cached service worker (old build) keeps working against a new server; the contract adds no required field.
- Feature flags are not needed; each chunk is reversible by revert. Safety fixes in chunk 8 add a cache field: rows cached before it read as confirmed and are cleaned only by the next channel re-list.

## 8. Product questions (not decided here)

| #   | Question                                                                                                                                                                                                                                                            | Proposed default                                                                                                          | Costs                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Team room as a content channel?                                                                                                                                                                                                                                     | No. Wake-only now; audience rule built into the contract (section 4)                                                      | nothing now; later one medium chunk and a wider trust surface                                                                                                   |
| 2   | How do mentions reach the dashboard: (1) `ThreadEntry` rings for every readable list and the dashboard filters, or (2) mention producers write to the existing inbox? (You decided the thread bell is always on as a capability; this is about the dashboard feed.) | Hybrid: thread bell for open threads (already decided), dashboard reads the inbox filtered by mention                     | option 2 needs three producers (`docs.mentioned`, `tasks.mentioned`, `sheets.mentioned`); option 1 about 1.7 rings/min per user for a busy Team (G, from #2521) |
| 3   | Should a mesh preview look different (a "sending" style) until the server confirms?                                                                                                                                                                                 | Invisible to users, flagged internally; the row is removed if the server never lists it                                   | tiny cache field; a visible style needs a design                                                                                                                |
| 4   | Meet signaling re-check on poll: add membership check, or accept the 60 s peer timeout?                                                                                                                                                                             | Add the check                                                                                                             | small server change; one more read per Meet poll                                                                                                                |
| 5   | Remove the 60 s safety polls (invitations, inbox, availability)?                                                                                                                                                                                                    | Yes, after chunks 1 to 3; a missed bell is then caught only by the backup poll when push is down                          | up to a minute of staleness in the rare case of a silent bell failure                                                                                           |
| 6   | Drive, Projects and Docs lists have no backup poll (push only plus reload)? Keep?                                                                                                                                                                                   | Keep (documented as accepted)                                                                                             | stale until push returns or reload                                                                                                                              |
| 7   | Do guests need live updates?                                                                                                                                                                                                                                        | No (they have no bell today)                                                                                              | n/a                                                                                                                                                             |
| 8   | Should a client subscribe only to the push types its open app needs instead of `*`?                                                                                                                                                                                 | No: `*` keeps one state id and one cache key; the cost is bytes                                                           | a per-app type list and a changing event id                                                                                                                     |
| 9   | Latency scenario enforced in the nightly live tier (red on regression)?                                                                                                                                                                                             | Yes, with loose bounds                                                                                                    | occasional flaky red                                                                                                                                            |
| 10  | Which chunks first?                                                                                                                                                                                                                                                 | 0, 1, 2, 3 (they cut requests), then 4, 5, 6                                                                              | order only                                                                                                                                                      |
| 11  | Does the cadence spec #2528 (issue #2523) land before chunk 5, so the declaration carries real cadence classes?                                                                                                                                                     | Either order works; the class field exists from chunk 5 with today's numbers                                              | none                                                                                                                                                            |
| 12  | Hide total write volume (the FileNode state carries the global change sequence, which is also the changes cursor)?                                                                                                                                                  | No, not now: the leak is a count of writes, and a fix needs a new token plus a one-time full resync of every Drive client | a separate small-to-medium step later; nothing in chunk 4                                                                                                       |
| 13  | Staleness tolerance per source class for changes no wake covers (native DAV clients, server jobs): are the #2529 proposals right (DAV and server changes 30 s, Drive 15 s, task comments 15 s, inbox 30 s)?                                                         | Yes, as proposed in #2529                                                                                                 | sets how slow the bell may get once the wake covers UI writes                                                                                                   |

## Technical constraints

- State strings and hashes must stay byte-identical through chunk 4 (proof: the 21-dump golden test).
- SSE wire format, event id format, cursor storage keys (`readTasksChangesState` and the rest), and the 10 s / 4 s backup cadences must not change in chunks 4 to 7.
- The poll rule (a backup poll runs only while push is down) is enforced by test, not by convention, from chunk 6.
- No live host URL, user name or data in any test fixture.

## Edge cases

- Push healthy but a source's type is gated off (capability or setting): the type is absent from the id and from `changed`; the client must treat "never rings" as normal, not as a failure.
- A new source whose state is time-dependent (like `RtcRoom`, `MeetCall`) rings only when the next push request recomputes; document it in the declaration (`timeDependent: true`) so the conformance test does not expect a bump on write.
- A user who loses access: the state moves (instance/root set changed); the client must drop the cache for that collection, not retry it.
- Hidden tab, idle user, Meet call: the doorbell's own cadence rules (visible, idle 6 s, hidden 30 s, mesh-linked 5 s) are unchanged; backup polls skip hidden tabs.

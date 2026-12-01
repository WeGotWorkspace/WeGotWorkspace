# Team availability push doorbell

Derived from [spec.md](./spec.md). Chunk layout for the build.

## Goal

Replace the 60-second availability timer in Calendar by a `TeamAvailability` push type (one opaque state per user) plus a coalesced pull, keeping the timer only as the backup poll while push is unhealthy.

## Budget

Draws from the push request budget (≤ 25 ms with every type; Epic #2284) and displaces Calendar's steady availability timer (2 to 3 requests a minute per Calendar tab with colleagues ticked, read from the code). Keeps the per-browser budget: pulls are bounded by the coalescer gap.

## Non-goals

- See spec.md.

## What exists

- The push resolver composes per-user states from the collections the user can access, one source per type. `path: packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php:80` (`SOURCE_OF_TYPE`), `:109` (`SOURCE_URN`).
- `CalendarEvent`/`Calendar` states cover the viewer's own, shared and Team event calendars only. `path: packages/api/app/Services/Jmap/Push/JmapPushStateResolver.php:251`, `packages/api/app/Services/Calendars/CalendarCollectionAccess.php` (`accessibleInstancesByKind`).
- Per-collection tokens are composed by `JmapAccountStateCodec`; `FileNodeSyncState` and `MeetCallPushState` show the opaque-hash pattern. `path: packages/api/app/Services/Meet/MeetCallPushState.php:34`.
- Who may see whom, and which calendars count, already exist. `path: packages/api/app/Services/Calendars/Availability/AvailabilityAudience.php:30`, `AvailabilityCalculator.php`, `CalendarCollectionAccess.php:482` (`availabilitySourceInstances`), `AvailabilityTeamMembers.php`.
- The week cache fingerprint is the same token set. `path: packages/api/app/Services/Calendars/Availability/AvailabilityWeekCache.php:34`.
- The client timer and pull. `path: packages/apps/src/calendar-core/src/use-team-availability.ts:324` to `:345` (the `tick` and its interval).
- The shared push subscription and backup poll. `path: packages/apps/src/lib/api/wgw/use-jmap-state-change.ts`, `packages/apps/src/lib/live/use-push-backup-poll.ts`. The hub already merges pushes that arrive while a listener runs. `path: packages/apps/src/lib/jmap-client/push/state-change-subscription.ts`.
- The web hub asks for `*`. `path: packages/apps/src/lib/api/wgw/jmap-push.ts:44`.
- PR #2519 (open, draft, `claude/calendar-idle-budget-f11489`) wraps the availability interval in `useIdleGatedInterval` and keeps a ratchet entry for it; it is not on main. `path: tools/network-polls-ratchet.test.mjs:54` (main entry).
- Epic #1907 specs: availability is computed on request; there is no `/changes` or push for availability today. `path: .agents/specs/1907-team-availability/spec.md` (Offline, 60-second tick).

## Considered

- **Reuse the `Calendar`/`CalendarEvent` push state**: rejected, it does not contain colleagues' calendars (spec section 1).
- **Write-time marker per Team or per person** (like `FileNodeRootMarkers`, `ProjectMarkers`): rejected. Every write path (DAV, REST, JMAP, MCP, raw PDO) would need a hook, and the jmap-push design deliberately has no recipient fan-out for CalDAV data; the Sabre `synctoken` already moves on every path.
- **A busy-time digest** (the state moves only when somebody's busy time moves): would remove the title-edit noise and the write-timing signal, but needs the occurrences read for the viewer's window per push request (the calculator's cost, measured as hundreds of queries for `TeamMember/get` alone). Rejected on the 25 ms budget.
- **One state per calendar / per person**: rejected by Wouter (one combined number), and it would tell the viewer which colleague changed.
- **Naive per-colleague reuse of `availabilitySourceInstances` / `AvailabilityTeamMembers::visibleTo`**: measured 41.6 ms at 50 colleagues and 144.7 ms at 200 (483 and 1883 queries): rejected.
- **`usePushPulledList`**: rejected for this hook; it is the list-plus-`/changes` pull and availability has none (spec section 5). The shared pieces under it are reused.
- **Keep #2519's idle gate on the timer and add the bell on top**: rejected, the timer then runs while push is healthy.
- **Refinement B: scope the state to the people ticked on this device**: the web push leader sends the ticked usernames in a header, like the room heartbeat does with `X-WGW-Rtc-Peers` (capped at 32, validated against the audience), and the state covers only those people. Removes the rings caused by unticked colleagues, bounds the work at 32 people, and shrinks the signal to what the viewer is watching. Costs a header, a per-device pref read in the leader tab (the view prefs already live in `localStorage`), and a ring when the ticked set changes. Kept as an optional chunk behind Q2.
- **A new type for task comments inside this task**: rejected, they are not in the VTODO (the `Task` state does not move) and #2173 chunk C already owns `ThreadEntry` with the `DocThread` pattern; see spec.md section 1b. Q5 only changes when the client subscribes: whenever a task view is loaded, not only while a thread panel is open (the wording of #2173 chunk C), not who builds it. The server still computes the state on every push request, because the web hub asks for `*`.
- **Switch the web hub from `*` to the union of subscribed types**: would stop every browser computing every type. A saving on the most frequent request, but it touches every app; separate follow-up, not part of this task. The product lead decided to keep `*` (#2525 questions 8 and 15); the cheaper middle road (recompute a `lazy` source at most once per half its tolerance, per user) is specified in #2525 section 2.6 and does not apply to availability.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk A (server) first. It is useful alone: nothing requests the type yet.
2. Chunk B (client) needs A for the real e2e and needs the decision in Q1 for its constants. If #2519 has merged, B removes its availability use of the idle gate; if not, B tells #2519 to drop its availability hunk. Both edit `use-team-availability.ts`, so B is rebased on whichever lands second.
3. Chunk C (docs and numbers) last.
4. Chunk D only after Q2 is answered.

## Open decisions

Product questions, for Wouter, not decided here. The spec uses the proposed default until answered.

- [ ] **Q1: idle and hidden tabs.** When a colleague changes something while the Calendar tab sits untouched or hidden, should the tab pull availability at once, or wait for the next click or for the tab to come back? Proposed default (the one spec.md section 3 uses): hidden tabs wait until visible; an idle visible tab pulls at once but at most once every 5 minutes (so the idle request budget keeps holding in busy offices). The alternative (pull at once always) is simplest but can exceed the idle budget when many colleagues edit.
- [ ] **Q2 (risk note, advice: do not build without a fresh look at the privacy leak): scope to ticked colleagues (refinement B).** Build the combined state over everyone visible (the design Wouter asked for), or only over the colleagues ticked on this device? Everyone-visible is simpler; ticked-only rings far less in big Teams. Proposed default: ship everyone-visible first, build chunk D if the measured ring rate in a 50-person Team is more than the timer it replaces. Risk note (2026-12-01): chunk D lets a viewer tick exactly one colleague and so isolate that person's write timing to the second; the product lead decided the precise state stays (#2525 question 16), and the advice not to build chunk D without a fresh look stays visible here as a risk, not a decision.
- [x] **Q3: write timing signal (decided 2026-12-01 by the product lead: accept, document as a conscious trade-off, state stays precise).** The state moves on any write in a counted calendar, including edits that do not change busy time. Is that acceptable between colleagues who already see each other's availability, or should a stricter (costlier, slower) design be considered? Proposed default: accept; document it in the privacy notes.
- [ ] **Q4: a visible hint after a stale stretch.** When push is down and the tab is idle, availability can be a minute or more old. Do we keep the existing "updated {time}" wording only offline, or also show age when push is down? Proposed default: no change.
- [x] **Q5: task comments ring outside an open task.** Decided by the product lead, 2026-12-01: include the capability. Task comments (`ThreadEntry`, Epic #2173 chunk C) ring for all readable lists, not only while a task's thread panel is open, so a future dashboard can show mentions from Docs, Sheets, Tasks and Chat. Whether the task list shows a dot or count is a separate product choice, not decided and not part of this work; default: no visible hint. Still open for Wouter: whether the dashboard's mentions use `ThreadEntry` (Option 1) or a mentions action in the inbox (Option 2); both are costed in spec.md section 1c.

## Invariants

- The state never contains a raw sync token, calendar id, username or count. A wrong change leaks colleagues' write counters. Proof: `path: packages/api/tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php` (assert the state is only hex, and unchanged after an unrelated change of the same size).
- A person the viewer may not read free/busy of, a switched-off person, and an excluded calendar never move the viewer's state. A wrong change tells a viewer about people they cannot see. Proof: `path: packages/api/tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php` (both directions per case).
- The set of people comes from `AvailabilityAudience::visibleTo` on every request; nothing is cached across requests or viewers (decided 2026-12-01, #2525 question 16: stays). Proof: `path: packages/api/tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php` (a Team leave takes effect on the next request).
- Pulls per minute from one tab are at most `60 / gap`, whatever the number of rings. A wrong change makes a busy Team cost more than the timer it replaces. Proof: `path: packages/apps/src/lib/live/use-coalesced-pull.test.tsx` (to add).
- No interval runs while push is healthy and the server advertises the type; the interval resumes when push is down or the flag is missing. Proof: `path: packages/apps/src/calendar-core/src/use-team-availability.test.tsx` (extended).
- A push request with every type, including this one, stays ≤ 25 ms in the harness at 50 x 3 and 200 x 3. Proof: `cmd: OUT_FILE=/tmp/bell.json vendor/bin/phpunit --filter test_bench tests/Feature/Jmap/AvailabilityBellBenchTest.php` (chunk A, output in the PR) and `cmd: WGW_TRAFFIC_MINUTES=3 pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs` (`pushMs`).
- Old clients and old servers keep working. Proof: `path: packages/api/tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php` (unknown type in `types` and in `Last-Event-ID`) and `path: packages/apps/src/calendar-core/src/use-team-availability.test.tsx` (flag missing keeps the timer).
- Shared by default: the coalescer lives in `src/lib/live`, apps only declare their pull. Proof: `cmd: pnpm --dir packages/apps exec eslint src`.

## Chunks

### Chunk A: bell-server

- **Skill:** api, security, testing
- **Inputs:** spec.md sections 1, 2, 4, 6; the harness `AvailabilityBellBenchTest` (session notes, to be rewritten as a committed bench under `tests/` that skips without `OUT_FILE`); `path: packages/api/app/Services/Meet/MeetCallPushState.php` as the pattern.
- **Done when:** `TeamAvailabilityPushState` + resolver type + `JmapCapabilities` flag exist; feature tests for every privacy case pass; the bench shows ≤ 25 ms with every type at 50 x 3 and 200 x 3 and a recorded before/after; `EXPLAIN` of the new reads on MariaDB shows keyed lookups; `jmap-push.md` is untouched until chunk C.
- **Verify with:** `php scripts/done-gate.php`; `vendor/bin/phpunit tests/Feature/Jmap/JmapPushTeamAvailabilityStateTest.php`
- **Parallel with:** none.

### Chunk B: bell-client

- **Skill:** workspace, testing
- **Inputs:** spec.md sections 3, 5, 6, 7; `path: packages/apps/src/calendar-core/src/use-team-availability.ts`; `lib/live/use-push-backup-poll.ts`; the decision for Q1.
- **Done when:** the hook subscribes only while someone is ticked, pulls once per ring through a shared coalescer in `src/lib/live`, runs the backup poll only while push is unhealthy or the flag is missing; the idle gate and the ratchet entry for availability are gone; own browser e2e (two accounts) and before/after request counts for active, idle and hidden are in the PR.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/calendar-core src/lib/live`; `tools/node-test.sh tools/network-polls-ratchet.test.mjs`; `WGW_TRAFFIC_MINUTES=3 pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs`
- **Parallel with:** none (after A for the e2e).

### Chunk C: bell-docs

- **Skill:** document
- **Inputs:** the numbers from A and B.
- **Done when:** `docs/architecture/jmap-push.md` lists `TeamAvailability` (source, privacy rule, cost); `docs/realtime-capacity.md` and the Epic #2284 table carry the new per-state numbers; the Epic #1907 spec's 60-second-tick lines point to the bell.
- **Verify with:** `pnpm run check:agent-docs`
- **Parallel with:** none.

### Chunk D: bell-scope-ticked (optional, after Q2)

- **Skill:** api, workspace, security
- **Inputs:** Considered, refinement B; `path: packages/api/app/Services/Rtc/Signaling/RtcPushHeartbeat.php` and `packages/apps/src/lib/api/wgw/push-heartbeat-peers.ts` as the header pattern.
- **Done when:** the state covers only the ticked people that pass the audience check (cap 32), a header from the push leader carries them, and the per-device ticked set of every tab is merged; tests for a header naming a person the viewer may not read (ignored, no signal).
- **Verify with:** `php scripts/done-gate.php`; `pnpm --dir packages/apps exec vitest run src/lib/api src/calendar-core`
- **Parallel with:** none.

## Test plan

- [ ] API (chunk A): failing feature test first, both directions of every privacy case; then the state source; done gate.
- [ ] Bench (chunk A): 50 x 3 and 200 x 3, push all types before/after, query counts; MariaDB `EXPLAIN`.
- [ ] Apps (chunk B): Vitest for the coalescer, the hook, old server, old client; ratchet test.
- [ ] Own browser e2e (chunk B): two accounts, a colleague's new appointment appears in an untouched tab; a cold browser, a second tab, and push down (timer returns).
- [ ] Before/after request counts from `playwright.traffic.config.mjs`, cross-checked with the server log, never overclaimed.

## Doc updates (only if user wants)

- `docs/architecture/jmap-push.md`: the `TeamAvailability` type (chunk C).
- `docs/realtime-capacity.md`: the new Calendar numbers (chunk C).

# Spike: would moving the data layer to a Web Worker make the apps feel faster? (#2780)

**Answer: no-go for "all data via workers" as a suite-wide change.** On cold Contacts, Calendar
and Mail, data work is 5–7% of main-thread long-task time. Those long tasks are what users feel
as jank and what TBT counts. Only Home crosses the 20% bar, and almost all of Home's data time
is one function: the bootstrap mirror write in `src/lib/offline/core/mirror-cache.ts`. Fix that
function in place first. Look at a worker again only if that fix falls short.

Scope was cut to step 1 (measurement only) by the track-4 lead. No prototype was built.

## How it was measured

- Production build of `main` at `e0c53563e`, sourcemaps written as hidden files (no change to
  the code that runs). Perf-budget seed from `tools/perf/seed.mjs`: 5,040 contacts, 3,000
  events, 3,000 tasks, 2,000 notes, and a 2,000-message mailbox on the test Dovecot. Gzip front
  as in `tools/perf`.
- Headless Chromium (Playwright's pinned build), desktop viewport, **4x CPU throttle**, a fresh
  context each run (no service worker, no IndexedDB), token sign-in.
- Chrome trace with sampled JS stacks, from navigation until ready + 10 s (Mail: ready + 30 s,
  so the first-fill sync is inside the window). 3 rounds per page; the table shows medians.
- Each sample inside a main-thread task of 50 ms or more goes into exactly one bucket:
  - **data**: Dexie, `lib/offline`, `lib/jmap-client`, `lib/api`, sync, cross-tab, JSON
    parsing. `response.json()` was wrapped as `text()` + `JSON.parse` so that parsing shows up
    in the samples.
  - **derive**: turning stored data into view models (`calendar-event-model`,
    `calendar-engine` recurrence, `jmap-client/mapping`, `dashboard-model`). A worker could
    take this on as well, but only by sending ready-made models to the page.
  - **React**: react-dom and scheduler, plus component code running under them.
  - **style/layout**: style, layout, paint and hit-test trace events, forced reflows included.
  - **other app JS**: app code outside React, such as the Lit calendar elements, router setup
    and the Temporal polyfill.
  - **other**: compile, `(program)` and time with no sample.
- The Mac was on battery (66% → 55%) for every counted run. All runs were under the same
  power state, as the measure-on-battery rule asks. Shares are stable across rounds (±3 points).
- Harness and raw results are next to this file: `trace-breakdown.mjs`, `aggregate.mjs`,
  `results/*.json`.

## Breakdown: long tasks (≥ 50 ms), cold load, 4x

| page | ready (ms) | long-task ms | TBT | data | derive | React | style/layout | other app JS | GC | other |
|---|---|---|---|---|---|---|---|---|---|---|
| Contacts | 1288 | 456 | 217 | 25 (7%) | 5 (1%) | 217 (47%) | 89 (20%) | 92 (18%) | 5 (1%) | 28 (6%) |
| Calendar week | 2483 | 1816 | 1254 | 154 (7%) | 156 (9%) | 272 (15%) | 782 (43%) | 418 (22%) | 12 (1%) | 50 (3%) |
| Home | 1178 | 676 | 276 | 199 (30%) | 193 (25%) | 126 (19%) | 26 (4%) | 101 (16%) | 10 (2%) | 28 (4%) |
| Mail, first fill | 1182 | 378 | 128 | 20 (5%) | 0 | 187 (48%) | 55 (14%) | 94 (25%) | 4 (1%) | 26 (6%) |

## Breakdown: all main-thread tasks (short ones too), same runs

| page | busy ms | data | derive | React | style/layout | other app JS | other |
|---|---|---|---|---|---|---|---|
| Contacts | 1498 | 250 (17%) | 19 (1%) | 338 (22%) | 223 (15%) | 109 (7%) | 545 (36%) |
| Calendar week | 4120 | 684 (17%) | 280 (7%) | 426 (11%) | 987 (24%) | 555 (14%) | 1050 (26%) |
| Home | 2406 | 776 (33%) | 207 (8%) | 229 (10%) | 92 (4%) | 116 (5%) | 923 (38%) |
| Mail, first fill | 1438 | 326 (23%) | 0 | 362 (25%) | 185 (13%) | 124 (9%) | 403 (28%) |

Counting short tasks too, data work is 17–33% of all main-thread time. Most of it runs in small
tasks between frames, which is how the sync is built (pages, pacing, small Dexie
transactions). It costs battery and CPU, but it does not block input. Mail's first fill is the
clearest case: about 330 ms of data work, nearly all in short tasks.

## What this means

**The ceiling.** A worker can at most remove the data column from the long tasks:

- Contacts: about 25 ms of 456 ms.
- Mail: about 20 ms of 378 ms.
- Calendar: about 150 ms of 1,816 ms. Its long tasks are mostly style/layout (43%) and the Lit
  timeline elements (22%).
- Home: about 200 ms, or about 390 ms if the view-model step moves too. That is the only page
  where a worker would change the felt load.

**Where Home's and Calendar's data time goes.** It is almost all Dexie, called from
`replaceMirrorRows` in `src/lib/offline/core/mirror-cache.ts`: 170 ms of Home's 199 ms and
114 ms of Calendar's 154 ms. This is the cold bootstrap writing the Calendar (and Tasks)
mirrors. For every bootstrap it reads the whole table with `table.filter(keep).toArray()` to
find the rows to keep, then writes everything with one `bulkPut`, and each row's `data` is a
`JSON.stringify` string. That is one big synchronous chunk per bootstrap. Three cheaper fixes,
without a worker:

- find the pending rows through an index instead of a full-table filter;
- `bulkPut` in chunks that yield between them;
- skip the keep-read on a device with no copy yet.

**JSON parsing is not the problem.** Calendar parses about 16 MB of JSON per cold load in
about 76 ms at 4x, and Home 16 MB in about 60 ms. The 16 MB itself is a request-size finding
for the traffic work, not a main-thread one.

**What actually blocks:**

- Contacts and Mail: React render and commit (47–48%).
- Calendar: layout plus the Lit timeline.
- Home: the mirror write plus building the calendar event model (`calendar-event-model.ts`,
  recurrence, Temporal).

## Go / no-go

- **No-go** on a suite-wide data worker now. It would mean moving `window` and `localStorage`
  access out of the http and token layer, running the Web Locks leader-tab sync
  (`lib/jmap-client/push/web-locks-leader`, `use-shared-inbound-sync.ts`) inside a worker,
  splitting the bundle, and testing on Safari/iOS. For four of the apps measured, the gain is
  at most 5–8% of long-task time.
- **Go, without a worker**, on the Home/Calendar mirror write in `mirror-cache.ts`: indexed
  keep-read and chunked writes. Then re-measure Home with this harness.
- **Re-open the worker question** only if, after that fix, data plus derive is still above
  about 20% of Home's long-task time. The first thing to move would then be the bootstrap and
  mirror writes for Calendar and Tasks (fetch, map, write) in one dedicated worker, with the UI
  reading Dexie as it does now.

## Side findings (not data layer, worth a look)

- `src/lib/rtc/session/peer-mesh.ts` costs 58–74 ms of long-task self time on cold **Home**
  and **Mail**, pages with no call open. This was not investigated further.
- Calendar week: style/layout is 782 ms of long tasks at 4x, and `@lit/reactive-element` plus
  `lit-html` add about 135 ms. That is the biggest single item in this spike.
- `src/lib/api/wgw/jwt-exp.ts` showed up at 20–30 ms in short tasks on Mail. It probably
  decodes the token on every request. Small, but cheap to cache.

## Follow-up: what makes the React time blocking?

Two extra views of the same cold loads.

**1. The long-task samples that have a React frame on the stack** (`react-zoom.mjs`, same 3
traces per page, 4x). This counts everything that runs under React, so the view-model code
called during render (`calendar-event-model` and friends) is included. That makes the totals
higher than the React column above.

| page | ms under React | render phase | commit: layout effects / refs | commit: DOM writes | useEffect | sync work loop | concurrent work loop |
|---|---|---|---|---|---|---|---|
| Contacts | 235 | 63% | 25% | 4% | 2% | 100% | 0% |
| Calendar week | 396 | 70% | 19% | 4% | 2% | 100% | 0% |
| Home | 308 | 85% | 9% | 1% | 1% | 100% | 0% |
| Mail | 198 | 65% | 22% | 4% | 2% | 100% | 0% |

- **Every render is synchronous.** Each sample has `workLoopSync` or `performSyncWorkOnRoot` on
  the stack; `workLoopConcurrent` never appears. React only yields to input during transitions
  (`startTransition`, `useDeferredValue`), and only 5 files in the app use those. So each data
  update renders as one task that cannot be interrupted.
- **React's own fiber work is the biggest single item**: Contacts 99 ms, Mail 85 ms,
  Calendar 108 ms of the samples. Expensive components are not the main cost. The
  exceptions are Calendar and Home, where the event-model code runs inside render (about
  70–90 ms).

**2. How many components render, and what starts it** (`render-count.mjs`, one round per page,
not timed). A stub DevTools hook walks the fiber tree on every commit. An *origin* is a
component that re-rendered while its parent did not, i.e. where a state change started.

| page | commits | component renders | mounts | re-renders | main origins (times; re-renders under them) |
|---|---|---|---|---|---|
| Contacts | 34 | 4,443 | 1,221 | 3,222 (73%) | `ContactsWorkspace` 7×; 1,410, `ContactsApp` 6×; 1,333 |
| Calendar week | 34 | 7,833 | 1,218 | 6,615 (84%) | `CalendarWorkspace` 12×; 4,613, `CalendarApp` 6×; 1,531 |
| Home | 28 | 3,436 | 456 | 2,980 (87%) | `Dashboard` 14×; 2,675 |
| Mail | 32 | 4,414 | 1,102 | 3,312 (75%) | `MailApp` 4×; 1,316, `MailWorkspaceScoped` 4×; 1,173 |

- **The pattern is the same in every app.** The app controller (`useContactsController`,
  `useCalendarController`, the dashboard data, the Mail app) holds its state at the top of
  the app. Every data step sets that state, which re-renders the whole app, the sidebar and
  shell chrome included. Data steps include a first-download page, a cache re-read, the
  online status and a sync round. Calendar re-renders about 385 components per pass, 18
  times during one cold load.
- **The components that re-render most are shell chrome, not content:**
  - `Tooltip`: Contacts 138×, Calendar 373×, Mail 187×, Home 100×;
  - lucide `Icon` (up to 443×);
  - `IconButton`;
  - Radix `Presence`, `Dialog` and `Popper` providers, i.e. menus and dialogs mounted while
    closed;
  - `UserAvatar`, `AppRailItem`.
- **`MailListRow` is wrapped in `memo` but still renders 375 times.** Its props probably
  change identity on every parent render, so the memo does not hold.
- About a quarter of React time on Contacts and Mail goes to the commit's layout-effect phase
  (`useLayoutEffect`, refs). This runs synchronously before paint. Measuring hooks are a
  likely cause, but this was not narrowed down further.

**What this suggests.** These are not done, and their effect is not measured.

1. Put data-driven updates in `startTransition`: cold-download pages, cache re-reads and sync
   rounds. React can then render them in slices and let input through. This is a small
   change per app controller.
2. Stop the shell from re-rendering on app data: memoised sidebar/rail/toolbar subtrees with
   stable props, and closed menus and dialogs not mounted.
3. Fewer top-level commits per load: batch the progress pages, and split controller state so
   that a list update does not re-render the shell.

This links back to the data layer. The data work itself is cheap. What costs time is how
often its results land in top-level React state: 13–18 whole-app re-renders per cold load.
A worker does not change that; batching and transitions do.

## Follow-up 2: do transitions alone help? (measured: barely)

**Change.** Spike only, behind localStorage `wgw.spike.transitions` = "1", so one build serves
both sides. In `useHybridBootstrap` (the shared hook behind Contacts, Calendar, Notes, Tasks,
Docs, Drive and chat), every data update after the first paint lands inside `startTransition`:
progress pages, the final snapshot, the background reload after a cache hit, and
`patchBootstrap`.

**How it was measured.** Same build both sides, interleaved off/on, 6 rounds each. The Mac was
on battery, 27% → 15%. Rounds 5–6 ran below 20% with more dropped frames on *both* sides.

- **Contacts at 6x** (`ab-transitions.mjs`): open cold, then straight away, while the first
  download and its passes are still running, three loops of: type in search, clear it, open
  4 contacts, switch between 3 lists, scroll. Latency is the Event Timing duration (input until
  the next paint), the maximum per interaction.
- **Calendar week at 4x** (`trace-breakdown.mjs` with `FLAG`): the long-task breakdown.

| | ready | TBT | long-task ms | interactions p50 / p95 | search p95 | open contact p95 | switch list p95 | frames > 50 ms |
|---|---|---|---|---|---|---|---|---|
| Contacts 6x, off | 1431 | 335 | 583 | 32 / 64 ms (n=283) | 64 | 64 | 80 | 107 / 1437 |
| Contacts 6x, on | 1387 | 296 | 559 | 32 / 64 ms (n=280) | 56 | 64 | 72 | 135 / 1437 |

| | ready | long-task ms | TBT | React | style/layout |
|---|---|---|---|---|---|
| Calendar 4x, off | 2486 | 1787 | 1237 | 270 | 750 |
| Calendar 4x, on | 2445 | 1717 | 1167 | 256 | 750 |

**Result.**
- TBT drops 12% on Contacts and 6% on Calendar, both within the spread between rounds.
- Interaction latency is the same: p50 32 ms and p95 64 ms on both sides.
- Frame drops while scrolling are not better either: 107 → 135, mostly from the low-battery
  rounds, on both sides.
- Transitions only help when a click or keystroke collides with a data render. After ready
  there are only 4–7 long tasks in 25 s, so collisions are rare. What the user feels is the
  render that the interaction causes itself: 200–385 components, the shell included. Calendar's
  long tasks are mostly layout and the Lit timeline, which a transition does not touch.

**Conclusion.** Transitions are a cheap safety net, but not the fix. The gain has to come from
rendering less per update:
1. app data in a store with selectors, so that the list, sidebar and detail panel each read
   only their own piece;
2. the React Compiler, which is not in the project yet (React 19.3), to memoise automatically
   and keep the shell stable;
3. closed menus and dialogs not mounted.

The next spike to measure this: Contacts with the React Compiler on, counted with
`render-count.mjs` and timed with `ab-transitions.mjs`.

## Follow-up 3: React Compiler (in progress: build and compile stats only)

**Setup.** `babel-plugin-react-compiler` 1.0 runs through `@vitejs/plugin-react`'s babel option,
behind `WGW_REACT_COMPILER=1`, with `panicThreshold: "none"` and a JSONL logger
(`WGW_RC_LOG`). Babel had to be told to parse Lit's standard decorators and `accessor` fields
(`parserOpts`, parse only). Without that the build fails on `src/lib/calendar-elements`.

**Compile result** (`results/react-compiler/compiler-events.jsonl`):
- 1,156 files were looked at; 1,305 functions were compiled.
- 294 files have at least one function skipped: 624 skip events.
- Top reasons for skipping:
  - reading a ref during render (338);
  - `try`/`finally` and `try` without `catch` not supported yet (94);
  - existing `useMemo`/`useCallback` that could not be preserved (52);
  - an eslint-disable for react-hooks in the file (34);
  - mutating a value the compiler treats as immutable (30).
- **The components that start the whole-app re-renders are among the skipped ones:**
  - `ContactsApp` (eslint suppression);
  - `useContactsController` (5× "existing memoization could not be preserved");
  - `CalendarWorkspace` (same);
  - `MailApp` (a `try`/`finally`);
  - `MailWorkspace` (refs during render).

  The shell chrome mostly compiles: `IconButton`, `AppRail`, `AppSidebar`, `UserAvatar`,
  `ListItem`, `MailListRow`, the dashboard and the workspace layout. `Tooltip` compiles 3
  functions and skips some with "Immutability".

**Bundle.** All JS gzipped: 3.08 MB → 3.40 MB (+10%). Main entry raw: 1,590 KB → 1,664 KB (+5%).

**Smoke test.**
- Typecheck passes.
- Unit and jsdom tests on compiler output (`WGW_REACT_COMPILER=1` also switches the plugin on in
  `vitest.config.ts`): 3 of about 1,140 test files fail, 6 tests in total. The same 3 files
  pass without the compiler.
  - `drive-list-row.test.tsx` (2 tests): render-count assertions that now see fewer renders. A
    test artefact, not a bug.
  - `notifications-host.test.tsx`, "subscribes after SPA login when the host mounted on
    /login": the subscribe no longer happens. A real behaviour change.
  - `settings-security-pane.test.tsx`, the three "with two-factor on" tests: the two-factor
    variant of the app-password dialog no longer shows. A real behaviour change. Likely cause,
    not verified: `use-settings-app-passwords.ts` writes a ref during render
    (`twoFactorRef.current = twoFactorOn`) while the compiler memoises the pane around it.
- Click-through of Contacts, Calendar, Mail, Docs and Home: both builds behave the same, with
  no new errors.

**Renders** (`render-count.mjs`, one run per build, not timed):

| page | component renders per cold load, base → compiler | re-renders | renders per click, base → compiler |
|---|---|---|---|
| Contacts | 4,443 → 2,414 | 3,222 → 1,193 (−63%) | 1,548 → 573 (open contact) |
| Calendar week | 7,833 → 3,156 | 6,615 → 1,938 (−71%) | not triggered by the script |
| Home | 3,230 → 1,304 | 2,774 → 848 (−69%) | not triggered by the script |
| Mail | 4,414 → 2,409 | 3,312 → 1,307 (−61%) | 1,739 → 588 (open message) |

Mounts are the same on both sides (Contacts 1,221, Calendar 1,218, Home 456, Mail 1,102).

**Timing.** Two builds served side by side, base and compiler interleaved, 6 rounds each, on AC
(the battery was charging from 13% to 18%).

| | ready | TBT | long-task ms | interactions p50 / p95 | search p95 | open p95 | switch p95 |
|---|---|---|---|---|---|---|---|
| Contacts 6x, base | 1367 | 281 | 531 | 32 / 64 ms (n=305) | 64 | 48 | 64 |
| Contacts 6x, compiler | 1378 | 288 | 538 | 32 / 64 ms (n=324) | 64 | 48 | 64 |
| Calendar 4x, base | 2447 | 1030 | 1554 | – | – | – | – |
| Calendar 4x, compiler | 2449 | 1092 | 1623 | – | – | – | – |

Calendar React time over *all* main-thread tasks: 398 → 357 ms (−10%). Long tasks show no
change.

**Bundle.** All JS gzipped: 3.08 MB → 3.40 MB (+10%). Main entry raw: +5%.

**This corrects Follow-up 1.** Removing 4,700 component renders on Calendar saves about 40 ms
at 4x. Re-rendering the shell chrome is cheap per component: most of those renders are small
wrappers such as `Slot`, `Icon` and `Tooltip`. The time that blocks goes elsewhere:
- mounting, which is the same on both sides;
- the big components the compiler skips (the app controllers);
- view-model code that runs during render;
- layout: 43% of Calendar's long tasks.

The whole-app re-render count was a real pattern, but not the main cost.

**Go / no-go: no-go on landing the compiler for speed now.**
- No measurable gain in TBT, ready or interaction latency.
- +10% JS.
- 2 real behaviour breaks.
- The components that start the re-renders are exactly the ones it skips.

To land it later anyway (it is cheap to keep and does no harm once correct):
1. Upgrade `eslint-plugin-react-hooks` to v6, so its compiler rules flag ref reads and writes
   during render (338 functions), mutation and suppressions.
2. Fix the two behaviour breaks.
3. Get `useContactsController`, `CalendarWorkspace` and `MailApp` to compile: preserved memos,
   `try`/`finally`.
4. Re-measure then.

**Where the time is, given everything measured in this spike:**
- mounts: closed menus and dialogs mounted, on the order of 1,100–1,200 mounts per app;
- Calendar's layout and Lit timeline;
- the event-model work done during render on Calendar and Home;
- Home's mirror write.

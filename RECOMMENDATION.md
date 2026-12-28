# Performance spike: recommendation

Based on the measurements in [`RESULTS.md`](RESULTS.md). The ranking puts responsiveness
first and fewer server requests second. Gains are relative numbers from one cloud run
(see the caveats in `RESULTS.md`). They show what moves and by roughly how much; they are
not device timings. Size: **S** = a contained change in one or two files, **M** = several files
or a shared hook with call sites, **L** = a design change.

## Ranked low-hanging fruit

| # | Fix | Apps | Expected gain | Size | Shared / app |
|---:|---|---|---|:---:|---|
| 1 | Use the browser's native `Temporal` when present | Calendar most; every app that formats dates | Calendar: "next period" worst event 2,016 → 488 ms, idle TBT 20 → 1.2 s per minute, cold TBT 5.4 → 1.8 s (measured, experiment B) | S | Shared |
| 2 | Seed the Notes pending registry in one read and one write | Notes | Removes the 6.7 s long task on cold load and the 2.7 s one on warm load | S | Notes + `lib/collab` |
| 3 | Stop serialising the whole doc to Markdown on every keystroke | Docs, Sheets | Long doc: ~200 ms of Markdown serialisation per key, typing p75 210–340 ms, 50–67 long tasks per 40 keys → expected near Notes (16–24 ms) | S | `docs-core` / `text-editor-core` |
| 4 | Tasks "parent task" select: stop rendering every task as an option | Tasks | Open task 123k–136k renders → expected a few thousand | S | Tasks |
| 5 | Port Mail's shared render fixes to `main` | All list apps | Sidebar click 4k–27k renders → Mail's ~200; open item 4k–8k → ~250 | S–M | Shared |
| 6 | Mount tooltips lazily, one `TooltipProvider` per app | All | Drive grid scroll 305k renders, Docs typing ~200 tooltip renders per key, the `Presence`/`Popper`/`TooltipProvider` share of the idle renders | S–M | Shared (`ui`) |
| 7 | Keep the same pending-id `Set` when nothing changed; delete the unused Tasks hook | Calendar, Contacts | Calendar idle TBT −26%, "next" TBT −18% (measured, experiment A); fewer idle re-renders in Contacts | S | Shared pattern |
| 8 | Keep background sync from re-rendering and re-deriving whole lists | Contacts, Calendar, Docs home, Sheets home, Drive, Home | Idle renders: Contacts 29.8k, Docs/Sheets home 31k, Calendar 13.6k per 20 s → near 0; Contacts idle 2.2 s CPU per 30 s | M | Shared |
| 9 | One JMAP session and client per page; dedupe first-load fetches | All | −2 to −6 requests per load (`jmap/session` 2–5×, `settings/state` 2×, `notifications?unread` 2×); Calendar cold has 28 duplicate `POST /jmap` | S | Shared (`lib/api/wgw`) |
| 10 | Tasks: show the first list before all lists have downloaded | Tasks | First row 11.2 s → about 2.3 s on this data, if the first request (answered in 1.8 s) already holds the selected list | M | Tasks + API |
| 11 | Lazy-load the Settings panes out of the shell entry | All (entry) | Entry −~200 KiB minified (settings-core 96, zod 81, react-hook-form 44), less parse on every cold start | S | Shared (shell) |
| 12 | Window the Calendar list view | Calendar | List view 12.5k renders, 408 ms switch; back to calendar 1,384 ms | S–M | Calendar |
| 13 | Load the rich-text editor in Tasks only when a task opens | Tasks (also Sheets) | Tasks route chunk 1,379 KiB min: about half is editor code not needed for the list | S–M | Tasks |
| 14 | Pace or narrow the service-worker precache | All (first visit) | 267 files / 10.8 MiB in one burst → shell only, routes on demand; 280–360 asset requests per cold start | M | Shared (`sw.ts`) |

### 1. Native Temporal when the browser has it

- **What.** The Temporal polyfill and its jsbi math take 73% of the Calendar's CPU while idle
  and most of every period switch. Chromium here ships a native `Temporal` that is about
  18× faster for the same conversions. Export `globalThis.Temporal ?? polyfill` from one
  module and import that everywhere, instead of `@js-temporal/polyfill`. Experiment B did
  this with a build alias (`tools/perf-spike/experiments/`).
- **Caveat.** Safari and older browsers keep the polyfill and the slow path. Follow up by
  cutting the number of conversions in the Calendar timeline (see the structural list).
- Check the native and polyfill output for the same zones and recurrences in tests,
  because the polyfill version may differ slightly from the spec the browser ships.

### 2. Notes pending registry seeding

- **What.** `notes-core/src/use-notes-pending-sync.ts` `seedPendingRecord` calls
  `lib/collab/docs-collab-pending-registry.ts` once per note. Each call reads, parses,
  writes and stringifies the whole localStorage record, so 3,000 notes cost 7.7 s of CPU.
- **Fix.** Add a batch variant to the registry (read once, apply all, write once), or skip
  the notes whose record is unchanged.

### 3. Docs: one Markdown serialisation, off the keystroke path

- **What.** On every editor update, `docs-core/src/collab/docs-collab-workspace.tsx`
  `handleMarkdownChange` runs `getContent()` in `onMarkdownChange`
  (`text-editor-core/docs-collab/use-docs-collab-save.ts`) and again for `setMarkdown`.
  Each run serialises the whole document with prosemirror-markdown. The `setMarkdown`
  state update then re-renders the workspace and re-parses the outline.
- **Fix.** The Y.Doc listener already marks the doc dirty. Call `getMarkdown()` once, when
  the debounced save fires. Throttle the `markdown` state (outline, word count) to idle
  time, or derive the outline from the editor's own heading nodes.
- Sheets uses the same collab hook. Check its cost there with the same profile case.

### 4. Tasks parent-task select

- **What.** `tasks-core/src/tasks-subtasks-section.tsx` renders a `SelectItem` (with its Radix
  item, indicator and text parts) for every task in the list, for every task opened. That
  is 1,800 options on the big list, rendered even while the select is closed.
- **Fix.** Render the options only while the select is open, or switch to a searchable
  combobox that renders only the matches.

### 5. Port Mail's shared render fixes

- **What.** These commits on `integration/401-mail` fix shared components and are not on `main`:
  - `action-bar` + `lib/use-stable-items.ts` (0aa95b3b)
  - `sidebar-section` (72b74e25)
  - `app-sidebar` / `workspace-app-layout` (494c714d)
  - text-editor format bar (d14d41da)
  - lazy images in `chat-ui` and `apps-home` (7d3260ce)

  Every list app uses `app-sidebar`, `sidebar-section` and `action-bar`.
- **Fix.** Cherry-pick or re-land these as a shared-components change, then re-run the
  render pass of this spike to confirm.

### 6. Lazy tooltips

- **What.** `ui/tooltip.tsx` mounts the Radix Provider, Popper and Presence for every
  tooltip trigger, even while closed. `ui/truncated-label.tsx` adds its own
  `TooltipProvider` per label. These sit in `field-label-row`, `card`, `tag`,
  `icon-button`, `action-bar` and list rows, so every row re-render costs several extra
  components.
- **Fix.**
  - Render the bare trigger until the first pointer enter or focus, then mount the Radix
    tooltip.
  - Use one provider at the app root.

### 7. Stable pending-id sets

- **What.** `use-contacts-pending-sync.ts` and `use-calendar-pending-sync.ts` set a new
  `Set` every 4 s even when nothing is pending. Every consumer then re-derives. Notes
  already guards this with `sameIdSet`. `useTasksPendingSync` is not used anywhere.
- **Fix.** Apply the same equality check (patch A), or move it into the shared
  pending-sync helper, and delete the dead hook.

### 8. Background sync without whole-list re-renders

- **What.** While a paced background download runs, each page that lands re-renders and
  re-derives the full view:
  - The contacts download for birthdays re-renders Contacts and the Calendar overlay.
  - The docs offline hydrate re-renders Docs home and Sheets home.
  - `CalendarEvent/get` re-renders Home.

  For example, Contacts spends 2.2 s per 30 s in `contacts-display-utils.ts`.
- **Fix.**
  - Memoise derived display fields per record version.
  - Apply sync pages to the store without changing the identity of unchanged rows.
  - Have views that do not show the synced data (the doc body hydrate for Docs and
    Sheets home) not subscribe to it.

### 9. One JMAP session per page, deduped first load

- **What.**
  - The JMAP clients for tasks, notes, drive, calendar, contacts, meet-chat, push and
    calendar-reply each fetch `/jmap/session` themselves.
  - `settings/state` and `notifications?unread=1` are fetched twice on load.
  - The service-worker governor coalesces these, but not on a first visit, before it
    controls the page.
- **Fix.**
  - Share one session promise (and one client) in `lib/api/wgw`.
  - Add the same in-page dedupe for the two shell fetches.
  - Look at the 28 duplicate `POST /jmap` calls of a cold Calendar.

### 10. Tasks first paint

- **What.** The list waits for one combined JMAP request for all lists. The server takes
  8.5 s to answer it on 3,000 tasks.
- **Fix.**
  - Render the selected list as soon as its own query returns, and fetch the other lists
    after that.
  - Check the server side of `Task/query` + `Task/get` for the slow part (probably
    per-task work in the query or the get).

### 11–14

- **11.** `settings-core/src/register-builtin-settings.tsx` imports every pane statically. Two
  sections there already use `lazy(() => import(...))`; do the same for the rest.
- **12.** The list view renders all 1,857 rows of the visible range. Use the shared
  `workspace-list` windowing.
- **13.** Tasks imports the task detail editor (tiptap, prosemirror, markdown-it,
  pagination, track changes) with the route. Import the detail pane lazily.
- **14.** `sw.ts` calls `precacheAndRoute` with the whole manifest. Precache the shell and
  let route chunks runtime-cache on first use, or pace the install.

## Bigger structural findings

These are not low-hanging. They explain most of what is left after the list above.

1. **The entry chunk carries the whole suite.**
   - 639 KiB gzip, 2 MiB minified, parsed before any app shows.
   - It holds the offline sync of every app (`lib/offline`), RTC, presence, meet, all API
     clients, Dexie, Yjs and rrule.
   - Splitting the shell from per-app sync and calls is the largest load-time lever (L).
2. **Push reconnects every 3 s.**
   - The JMAP event stream is short-lived and reconnects every 3 s, which is 19–20 requests
     per minute per open tab, a third of the host's 60-per-minute limit.
   - Raising the interval is a one-line change but delays push.
   - The real fix is a longer-lived stream, or one connection shared across tabs (via the
     service worker or a `BroadcastChannel` leader) (M–L).
3. **Background first-sync on every new device.**
   - Contacts download, docs offline hydrate and calendar sync each run at about 20
     requests per minute until done, in parallel.
   - Together with push, one idle tab sits at 39–46 requests per minute; two tabs can trip
     the ban.
   - These jobs need one shared request budget across jobs and tabs (M).
4. **First loads wait for full downloads.**
   - Calendar (10–12 s cold), Tasks (11 s) and Drive/Docs/Sheets home (5.9 s) show nothing
     until their first sync finishes.
   - Showing the first page or the visible range first, and backfilling, is a per-app
     design change (M each).
5. **The Calendar timeline is built on Temporal.**
   - Even with fix 1, Safari users keep the polyfill cost: 6.6 s of CPU for three period
     switches on this data.
   - Precomputing epoch-millisecond ranges once per event and occurrence, and using
     Temporal only at the edges (input, display, DST), would make the timeline fast
     everywhere (L).
6. **Lighthouse is a poor gate for these apps.**
   - It scores Tasks 89 while the list takes 11 s, and its TBT for Notes moves 5× between
     runs.
   - A small harness like `tools/perf-spike/measure.spec.ts`, with a `ready` selector per
     view and a render count per interaction, would catch the regressions measured here.
     It could run in CI with ratchets, like the bundle-size ratchet (M).
7. **Long-document editing.**
   - After fix 3, the 30k-word document still costs about 1.2 s of Markdown parse and
     0.5 s of `tiptap-pagination-plus` on load.
   - Typing still triggers about 2,800 component renders per key through the editor chrome.
   - Incremental pagination and moving the editor chrome off the document state are a
     larger editor project (M–L).

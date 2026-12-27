# Tasks over JMAP: requests and bytes (#3170)

Measured 2026-12-27 for chunk D, again after every `Task/get` got a
`properties` list (below). Chunk E changes no app code, so it does not
change these numbers.

## Method

- **Spec:** `packages/apps/e2e/tasks-request-count.spec.ts` (traffic tier).
  One browser context with an empty cache, signed in as the owner.
- **Data:** one account with 1001 tasks: 5 lists of 100, 150, 200, 250 and
  300 tasks, plus one other task. Every third task has notes, every fourth a
  priority, every fifth a due date. List 1 is shared with a teammate who
  may write. Both runs reseed the same data before they start.
- **Builds:** the same local API (SQLite, `main` with chunk C, which still
  serves the REST routes) behind two Vite dev servers:
  - **REST:** `origin/main` at `b3e88b38f`.
  - **JMAP:** this branch.
- **Counting:** every request to `/api/` that reached the server: the
  service worker's own fetches, plus page requests the worker did not
  answer. Bytes are `request.sizes().responseBodySize` (no compression on
  the local PHP server). "Tasks" covers `/tasks/*`, `/jmap/session` and
  JMAP requests with `Task`/`TaskList` methods. "All" adds everything else
  the page sends in that window: the push stream, presence rooms,
  settings, notifications.
- **Steps:**
  1. Cold open: `/tasks`, open list 1, wait until its first task shows, then
     15 s settle.
  2. Remote change: the teammate renames one task over the API. The window
     runs until the open tab shows it, plus 10 s.
  3. Ten offline edits: tick 10 tasks done while offline, go back online.
     The window runs until the outbox is empty, plus 10 s.
  4. Idle: 120 s with the app open.
- Run it with:

  ```bash
  WGW_TASKS_COUNT_BUILD=jmap WGW_APPS_E2E_NO_SERVER=1 WGW_APPS_E2E_BASE_URL=<app> WGW_E2E_API_URL=<api> \
    pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs e2e/tasks-request-count.spec.ts
  ```

## Results (Tasks requests)

| Step | REST requests | JMAP requests | REST bytes | JMAP bytes |
| --- | ---: | ---: | ---: | ---: |
| 1. Cold open (1001 tasks) | 15 | 4 | 478.3 KB | 476.4 KB |
| 2. Another user changes one task | 3 | 1 | 51.9 KB | 3.3 KB |
| 3. Ten offline edits, back online | 13 | 2 | 56.7 KB | 13.1 KB |
| 4. Idle 120 s | 0 | 0 | 0 | 0 |

KB is 1000 bytes. Step 4 for REST comes from the first run (this run's log
was cut after step 3); no REST build sent a Tasks request while idle.

The first run, before the `properties` list, measured JMAP cold open at
556 KB against 476 KB for REST (+17%). Steps 2–4 were the same within a few
hundred bytes.

Where the requests go:

- **Cold open.**
  - REST: lists + one list read + 12 pages of `GET /tasks/items` (the
    account also holds lists from other e2e runs) + the session.
  - JMAP: two snapshot requests, because 1001 tasks need two pages of 500
    (`TaskList/get + Task/query + Task/get`, then `Task/query + Task/get` ×
    2), plus the session, fetched twice in this run. An account with 500
    tasks or fewer needs one snapshot request.
- **Remote change.**
  - REST: changes + lists + the whole changed list (46 KB).
  - JMAP: one changes round that carries only the changed task.
- **Ten offline edits.**
  - REST: 10 `PATCH` writes plus a pull of the changed list.
  - JMAP: one `Task/set` with all ten updates (and their read-back), plus
    one changes round.
- **Idle.** Neither build sends a Tasks request. Both builds poll the
  push stream about once every 3 s.

## Against the estimate

| Step | Estimate | Measured |
| --- | --- | --- |
| Cold open | ~7 → 1 | 15 → 4. REST pages by list (12 pages here). JMAP needs 2 snapshot requests above 500 tasks, plus the session. Bytes: 478 → 476 KB. |
| Sync | ~3 → 1, only the changed task | 3 → 1, 52 KB → 3 KB |
| Flush of 10 edits | 10 → 1 | 10 → 1 write request (13 → 2 including the pull and list reads) |
| Idle | unchanged | unchanged (0 → 0) |

## Findings

- **Cold-open bytes are now level with REST** (478 → 476 KB, −0.4%).
  Before, they went up by about 17% (476 → 556 KB): one JMAP task carried
  about 50 B more than its REST form. Every `Task/get` (snapshot, changes
  round, write read-back) now sends `properties` with only what the app
  keeps (`TASK_PROPERTIES` in `JmapTasksAdapter.ts`). It leaves out
  `@type`, `useDefaultAlerts`, `isDraft` and `created`: no app code reads
  them. One small task went from 475 B to 386 B of JSON; the same task over REST is
  427 B.
- **`percentComplete` stays on the list.** No view shows it, but a task
  rescued into another list is rebuilt from the cached copy
  (`taskCreateFromTask`), and the copy would lose the value without it.
  `JmapTasksProperties.test.ts` fails when the app reads a field the list
  does not ask for, or when the Task schema gains a field nobody decided on.
- **A small read at cold open besides the snapshot**, seen in the first
  run: a `TaskList/get` with `ids: []` (312 B). A second bootstrap of the
  page finds the cache the snapshot just wrote and checks it with this one
  state read, as designed. In this run the second bootstrap fetched the
  session again instead (8 KB). Neither downloads the tasks again.
- The "All" column (not shown) has presence-room traffic that differs
  between the two builds. It is not Tasks traffic, and I did not look
  into it here.

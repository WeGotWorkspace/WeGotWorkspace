# Tasks over JMAP: requests and bytes (#3170)

Measured 2026-12-27 for chunk D. Final numbers follow after chunk E (no
change expected: E only moves e2e helpers and consumers that already use
the chunk D functions).

## Method

- **Spec:** `packages/apps/e2e/tasks-request-count.spec.ts` (traffic tier).
  One browser context with an empty cache, signed in as the owner.
- **Data:** one account with 1001 tasks: 5 lists of 100, 150, 200, 250 and
  300 tasks, plus one other task. Every third task has notes, every fourth a
  priority, every fifth a due date. List 1 is shared with a teammate who
  may write. Both runs reseed the same data before they start.
- **Builds:** the same local API (SQLite, the chunk C branch, which still
  serves the REST routes) behind two Vite dev servers:
  - **REST:** `origin/main` at `ed9938419`.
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
| 1. Cold open (1001 tasks) | 13 | 4 | 476 KB | 556 KB |
| 2. Another user changes one task | 3 | 1 | 51.0 KB | 3.1 KB |
| 3. Ten offline edits, back online | 13 | 2 | 55.9 KB | 14.6 KB |
| 4. Idle 120 s | 0 | 0 | 0 | 0 |

Where the requests go:

- **Cold open.**
  - REST: lists + one list read + 10 pages of `GET /tasks/items` + the
    session.
  - JMAP: two snapshot requests, because 1001 tasks need two pages of 500
    (`TaskList/get + Task/query + Task/get`, then `Task/query + Task/get` ×
    2), plus one `TaskList/get` state read (see Findings) and the session. An account with
    500 tasks or fewer needs one snapshot request.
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
| Cold open | ~7 → 1 | 13 → 4. REST pages by list (10 pages here). JMAP needs 2 snapshot requests above 500 tasks, plus a state read and the session. |
| Sync | ~3 → 1, only the changed task | 3 → 1, 51 KB → 3 KB |
| Flush of 10 edits | 10 → 1 | 10 → 1 write request (13 → 2 including the pull and list reads) |
| Idle | unchanged | unchanged (0 → 0) |

## Findings

- **Cold-open bytes go up by about 17%** (476 → 556 KB). One JMAP task is
  about 50 B larger than its REST form: it also carries `useDefaultAlerts`,
  `percentComplete`, the `taskListIds` map and the `@type`/`wgw:` names. A
  `properties` list on the snapshot's `Task/get` could take this back.
  That is a follow-up, not part of D.
- **One small read at cold open besides the snapshot:** a `TaskList/get`
  with `ids: []` (312 B). A second bootstrap of the page finds the cache the
  snapshot just wrote and checks it with this one state read, as designed.
  It does not download the tasks again.
- The "All" column (not shown) has presence-room traffic that differs
  between the two builds. It is not Tasks traffic, and I did not look
  into it here.

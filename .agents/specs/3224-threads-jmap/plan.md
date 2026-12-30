# Comments and threads over JMAP

Derived from [spec.md](./spec.md).

## Goal

One JMAP `ThreadEntry` model for Docs files and shared subjects, the web app on it, and the REST thread routes removed.

## Budget

Draws from the Epic #3216 budget (API: everything over JMAP); displaces the two REST thread surfaces.

## Non-goals

- Visible UI changes.
- Docs storage on `thread_index`.

## What exists

- The shared thread service and its `task` subject type. `path: packages/api/app/Services/Threads/ThreadRepository.php`
- Docs threads in owner pools, keyed by path. `path: packages/api/app/Services/Docs/DocsThreadRepository.php`
- The `DocThread` and `ThreadEntry` push types. `path: packages/api/app/Services/Jmap/Push/Sources/ThreadEntriesPushSource.php`
- The Tasks REST-to-JMAP move used a REST-shaped JMAP test client. `path: packages/api/tests/Support/Tasks/TasksJmapClient.php`

## Considered

Considered: two JMAP types (`DocThread` for Docs threads, `ThreadEntry` for shared entries) — rejected, the issue asks for one model across subjects. Considered: a `Thread` type per subject holding `canPost` — rejected, `canPost` travels on `ThreadEntry/query` as a WGW extension. Considered: a `thread_index.subject_id` column to find an entry's subject — rejected for `resolveByKey()` on the subject type, which needs no migration. Considered: priming a newly readable place in `/changes` without replay, as Chat does — rejected, a place's first comment would be lost.

## Affected packages

- packages/api | packages/apps | docs | tools/team-sim

## Dependencies

1. The server model (chunk A) before the web client (chunk B), the tests (chunk C) and e2e/tools (chunk D).
2. Route removal after B, C and D.

## Open decisions

None — every choice for this work is made.

## Invariants

- Only someone who can see the subject reads or writes its thread, and a reader without comment rights cannot write. Proof: `path: packages/api/tests/Feature/Jmap/JmapThreadEntryTest.php` assertion `test_doc_thread_is_closed_to_who_may_not_see_or_comment`.
- Every write moves the `ThreadEntry` state and the push carries the same state; writes the user cannot read do not. Proof: `path: packages/api/tests/Feature/Jmap/JmapThreadEntryTest.php` assertion `test_every_write_moves_the_account_state_and_changes_list_it`.
- A subject that moved hides its old entries. Proof: `path: packages/api/tests/Feature/Jmap/JmapThreadEntryTest.php` assertion `test_entries_of_a_moved_subject_leave_its_new_thread`.

## Chunks

### Chunk A: server model

- **id:** `chunk-a-server`
- **Skill:** api
- **Inputs:** the thread repositories. `path: packages/api/app/Services/Threads/ThreadRepository.php`
- **Done when:** the five `ThreadEntry` methods answer for Docs and task subjects with the old access rules.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Jmap/JmapThreadEntryTest.php`
- **Parallel with:** none

### Chunk B: web client

- **id:** `chunk-b-web`
- **Skill:** workspace
- **Inputs:** the thread clients. `path: packages/apps/src/lib/api/wgw/threads.ts`
- **Done when:** Docs, Sheets and task comments call only JMAP.
- **Verify with:** apps vitest and typecheck
- **Parallel with:** `chunk-c-tests`, `chunk-d-e2e`

### Chunk C: API tests and route removal

- **id:** `chunk-c-tests`
- **Skill:** testing
- **Inputs:** the thread feature tests. `path: packages/api/tests/Feature/Docs/DocsThreadsTest.php`
- **Done when:** every thread test runs over JMAP and the REST routes, controllers and requests are gone.
- **Verify with:** `composer done-gate`
- **Parallel with:** `chunk-b-web`, `chunk-d-e2e`

### Chunk D: e2e and team-sim

- **id:** `chunk-d-e2e`
- **Skill:** testing
- **Inputs:** the comment push specs. `path: packages/apps/e2e/docs-comments-push.spec.ts`
- **Done when:** e2e and team-sim call JMAP; a file comment and a task comment each reach a second user on push.
- **Verify with:** e2e typecheck; Playwright in CI
- **Parallel with:** `chunk-b-web`, `chunk-c-tests`

## Test plan

- [ ] API: `JmapThreadEntryTest` plus every ported thread test, then `composer done-gate`
- [ ] UI: vitest for the JMAP thread clients; e2e push specs in CI

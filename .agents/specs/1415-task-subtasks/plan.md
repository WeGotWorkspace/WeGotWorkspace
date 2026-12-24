# Subtasks in Tasks — plan

## Goal

Expose RELATED-TO as `relatedTo` end to end and let a user add, tick, open and delete subtasks from a task's detail, with children grouped under their parent in the list.

## Budget

Draws from the Tasks P3 budget (Goal WeGotWorkspace/Product#62). Displaces nothing; one draft PR.

## Non-goals

See [spec.md](./spec.md#non-goals).

## What exists

- RELATED-TO lines survive edits byte-identically through the in-place patcher. `path: packages/api/app/Services/VObject/ICalendarInPlacePatcher.php:1`, proof `path: packages/api/tests/Unit/Tasks/TaskRoundTripLossTest.php` `test_rt_t1_related_to_links_survive_a_title_edit`.
- Today RELATED-TO is only an `icsProps` string (one value, no RELTYPE). `path: packages/api/app/Services/Tasks/Conversion/TaskConversionSupport.php:87`, `docs/architecture/jscalendar-conformance.md` row `relatedTo`.
- PATCH merge has per-entry merge for alerts/participants and plain replace for other keys. `path: packages/api/app/Services/Tasks/Conversion/TaskConversionSupport.php:156`
- List rows get a lean projection. `path: packages/api/app/Services/Tasks/TaskMapper.php:40`
- The detail view is `NoteDetailView` with field rows and a footer for comments. `path: packages/apps/src/tasks-core/src/tasks-detail-view.tsx:1`
- The list and board derive their rows in the controller. `path: packages/apps/src/tasks-core/src/use-tasks-controller.tsx:74`

## Considered

- **Children as their own VTODOs with RELTYPE=PARENT (chosen)** vs. a checklist inside the parent (`X-` property or description markdown): only the first one interoperates with Tasks.org, jtx Board, Thunderbird and Apple Reminders, and each child keeps its own due date, assignee and comments.
- **Link only on the child (chosen)** vs. also writing `RELTYPE=CHILD` on the parent: one write per change, no two-object consistency problem; the clients above all read the child-side link.
- **PATCH replaces the map (chosen)** vs. per-entry merge like alerts: a task has one parent in practice; replace is simpler for every client and matches `categories`.
- **Hide a child row only when its parent is in the same rows (chosen)** vs. always hiding children: always hiding makes a child vanish when its parent is filtered out or deleted.
- **Detail-only expansion (chosen)** vs. expandable rows in the list: the list is a virtualised fixed-row list with drag and multi-select; nested rows would touch all of it. The parent row's count tells the user the subtasks exist.
- **Deleting a parent keeps the children (chosen for now)** vs. cascading delete: no surprise data loss, simple undo. Listed under decisions to review in the PR.

## Affected packages

- packages/api | packages/apps | packages/openapi-types | docs

## Dependencies

1. Chunk A (API) before chunk B uses the generated `relatedTo` type.
2. Chunk B before C (e2e in the real app).

## Open decisions

None — every choice is made; the ones Wouter may want to flip are listed in the PR under "Decisions to review".

## Invariants

- A title edit keeps every stored RELATED-TO line byte-identical. Proof: `path: packages/api/tests/Unit/Tasks/TaskRoundTripLossTest.php` `test_rt_t1_related_to_links_survive_a_title_edit`.
- RELATED-TO with RELTYPE CHILD, PARENT, SIBLING and an unknown type round-trips. Proof: `path: packages/api/tests/Unit/Tasks/TaskRelatedToConversionTest.php`.
- No task disappears from the list because of grouping. Proof: `path: packages/apps/src/lib/models/task-subtasks.test.ts` `keeps a child whose parent is not in the rows`.

## Chunks

### Chunk A: API relatedTo
- **Skill:** api
- **Inputs:** converters and request rules above.
- **Done when:** converter reads/writes `relatedTo`; RELATED-TO is mapped; REST create/PUT/PATCH validate it; lean list includes it; MCP `task_write` takes and returns it; OpenAPI + generated types updated; conformance doc row updated.
- **Verify with:** `cd packages/api && php artisan test --filter 'TaskRelatedTo|TaskRoundTripLoss|TaskRelatedToValidation'`, `composer lint`, `pnpm check:api-types`
- **Parallel with:** none

### Chunk B: Web app subtasks
- **Skill:** workspace, apps-ui
- **Inputs:** `relatedTo` on `Task`; controller rows; detail view.
- **Done when:** helpers find parent/children; list hides grouped children and shows "done / total" on the parent row; detail shows a Subtasks section (tick, open, delete, add) and a parent link; labels; story; unit tests.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/models/task-subtasks.test.ts src/tasks-core`, typecheck.
- **Parallel with:** none

### Chunk C: Real-app e2e
- **Skill:** testing
- **Done when:** in the running app: add two subtasks, tick one, see "1/2" on the parent row, open a subtask and go back to its parent, delete one; an ICS with RELATED-TO from another client imports grouped.
- **Verify with:** screenshots in the PR.

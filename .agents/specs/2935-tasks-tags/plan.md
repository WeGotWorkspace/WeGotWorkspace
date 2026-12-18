# Tags on tasks

Derived from [spec.md](./spec.md). One builder, sequential chunks in one PR.

## Goal

See [spec.md](./spec.md#goal).

## Budget

Client-only feature work in tasks-core. No new request types: a tag edit is one task patch, the same request an edited due date sends. No polling.

## Non-goals

See [spec.md](./spec.md#non-goals).

## What exists

- The API stores `categories` on a task and maps them to VTODO `CATEGORIES`. `path: packages/api/app/Http/Requests/Api/V1/TaskPatchRequest.php:56`, `path: packages/api/app/Services/Tasks/Conversion/JmapToIcsTaskConverter.php:184`
- Filtering by `tag:` and the tag list already exist in tasks-core but nothing uses them since the tags UI was removed (c96fcb760, "remove tags UI until feature is ready"). `path: packages/apps/src/tasks-core/src/tasks-task-utils.ts:228`
- Search already matches categories. `path: packages/apps/src/tasks-core/src/tasks-task-utils.ts:319`
- The open task renders through `NoteDetailView`, with its tag slot switched off. `path: packages/apps/src/tasks-core/src/tasks-detail-view.tsx` (`showTags={false}`)
- Shared tag rules, delta helpers, chips and the sidebar section. `path: packages/apps/src/lib/tags/tag-rules.ts:1`, `path: packages/apps/src/tag/src/tag-sidebar-section.tsx:1`
- Per-task write chain with etag hand-over and overlays. `path: packages/apps/src/tasks-core/src/use-task-detail-autosave.ts`
- Offline patch coalescing and the conflict dialog's Tags row. `path: packages/apps/src/lib/offline/tasks/tasks-patch-merge.ts:59`, `path: packages/apps/src/lib/offline/tasks/tasks-conflict-merge.ts:23`
- The tag route redirects to All. `path: packages/apps/src/wegotworkspace/src/wegotworkspace-routes.tsx:582`

## Considered

- **A `categoriesAdd`/`categoriesRemove` delta on the task patch** (what Notes and Drive send) — rejected for this slice. Tasks sends every field as a value with If-Match on a per-task chain, so a delta would not avoid the conflict on a stale version; the offline merge and the conflict dialog already handle `categories` as a value. The cost is that two devices tagging the same task offline meet in the conflict dialog instead of both landing. If that shows up in use, the delta is an API + outbox change on its own.
- **Tag chips in list rows** (Drive's pattern) — left out: Notes rows show no tags (product decision 2026-12-18). Board cards do show them, view only, A–Z, at the bottom right before the marks (own line when the meta needs the room); they are edited in the quick view.
- **Keeping the rename dialog in notes-core and importing it from Tasks** — rejected: cross-app import; it moves to `tag/` (shared by default) with a Notes wrapper.
- **Tags in the form autosave (`taskEditPatch`)** — rejected: the form saves after a typing pause and on leave; a tag is a discrete undoable action with a toast, as in Notes.

## Affected packages

- packages/apps

## Dependencies

A → B → C (each builds on the hook from A).

## Open decisions

None — every choice for this work is made.

## Invariants

- Editing a task's title, notes, status or due date never changes its tags. Proof: `path: packages/apps/src/tasks-core/src/use-task-detail-autosave.test.ts` (patch has no `categories`).
- Notes' rename dialog looks and behaves the same after the move. Proof: `path: packages/apps/src/notes-core/src/notes-rename-tag-dialog.test.tsx`.
- Tag writes ride the task's save chain. Proof: `path: packages/apps/src/tasks-core/src/use-tasks-tags.test.tsx`.

## Chunks

### Chunk A: Tag writes and the detail editor

- **id:** `chunk-a-tag-writes`
- **Skill:** workspace
- **Inputs:** per-task chain — `path: packages/apps/src/tasks-core/src/use-task-detail-autosave.ts`
- **Done when:** `use-tasks-tags.tsx` adds/removes one tag, tags several tasks (drop) and renames, each undoable; the detail (list pane and board) shows the `TagGroup` editor; read-only lists show chips only.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/tasks-core`
- **Parallel with:** none

### Chunk B: Sidebar, tag view and routes

- **id:** `chunk-b-tag-view`
- **Skill:** workspace
- **Inputs:** `path: packages/apps/src/tag/src/tag-sidebar-section.tsx:1`
- **Done when:** the Tags section lists the tags in use, picks filter across lists, a re-pick clears, drop tags tasks, `/tasks/tags/<tag>` loads the view, the title is the tag, and quick add in the view starts with the tag.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/tasks-core src/wegotworkspace`
- **Parallel with:** none

### Chunk C: Rename a tag

- **id:** `chunk-c-tag-rename`
- **Skill:** workspace
- **Inputs:** `path: packages/apps/src/notes-core/src/notes-rename-tag-dialog.tsx:1`
- **Done when:** the dialog lives in `tag/`, Notes uses it unchanged, and "Edit tag" in a Tasks tag view renames across writable tasks with merge and undo.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/tag src/notes-core src/tasks-core`
- **Parallel with:** none

## Test plan

- [ ] Vitest: tag hook (add, remove, undo, drop, rename, read-only skip), route parse/target, sidebar section, quick add with tag, detail editor.
- [ ] Storybook: the detail story shows tags.
- [ ] Apps done gate (pre-push).
- [x] Own browser e2e on the live stack: tag a task, reload, open the tag from the sidebar, add a task there, drop a task on the chip, rename, undo, and check the VTODO has `CATEGORIES`.

## Follow-ups

- Calendar has the same joined-string `CATEGORIES` write (`path: packages/api/app/Services/Calendars/Conversion/JmapEventToVEventConverter.php:331`). Not touched here; its own issue.

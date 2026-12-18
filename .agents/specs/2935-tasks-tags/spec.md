Source: #2935 (body-hash: 972c1ccf)
Goal: WeGotWorkspace/Product#58

# Tags on tasks

Technical translation of #2935. The AC live in the issue; this file says how.

## Goal

Tasks gets tags with the Notes pattern and the shared tag code: chips with an add field in the open task, a Tags section in the sidebar that filters across lists (`tag:<name>` view, `/tasks/tags/<name>`), view-only chips at the bottom right of board cards (edited in the quick view), drop-to-tag, a new task in a tag view starting with the tag, and renaming a tag from the tag view. A tag is a label on a task (VTODO `CATEGORIES`), not a stored entity: the tags in use are the union over the loaded tasks.

## Non-goals

- Chips on list rows (Notes rows show none; product decision 2026-12-18).
- Selection-bar tagging, delete-everywhere, colours, nested tags.
- Any API change beyond one fix. The server already reads and writes `categories` (`TaskPatchRequest`, `TaskUpsertRequest`, both ICS converters, `TaskChangeSet`). The fix: `JmapToIcsTaskConverter` wrote several tags as one joined string, so the comma was escaped (`CATEGORIES:a\,b`) and they read back as a single tag. It now writes a list. Values stored the old way stay one tag; no migration, since nothing in the UI could write two tags before this change.

## Affected packages

- packages/apps only (tasks-core, the shared `tag/` components, the route tree)

## Technical constraints

- **Rules:** one rule with Notes and Drive: `lib/tags/tag-rules.ts` (`isValidNewTag`, `normalizeTag`, `tagToggle`, `tagsAfterAdd`). A new tag is lowercase a-z and hyphen, at most 255; removal matches case-insensitively, so a `Work Stuff` category from another app shows and can be removed, but cannot be typed.
- **Wire:** the task patch's `categories` (whole list), as every other task field is sent. A write goes on the task's own save chain (`patchTaskInOrder`) with the If-Match of the version the previous write produced, so a tag change never races a title or status save of the same task. The chain's overlay (`shown`) keeps the new tags on screen while earlier writes return.
- **Undo:** `queueMutation` like Notes: the toast's Undo restores the screen, and `revert` sends a compensating write computed from the task as it is then (the inverse delta applied to the current categories via `tagsAfterDelta`), not the stale list from before. Multi-task writes (drop, rename) mark each landed task so a half-failed batch reverts only what landed.
- **Offline:** nothing new: `TasksAPIOperations.patchTask` already queues in the tasks outbox, `coalesceTaskPatches` lets the later `categories` win, `applyTaskPatch` applies it to the cached row, and the conflict dialog already has a Tags row (`tasks-conflict-merge.ts`).
- **Shared by default:** the sidebar uses `TagSidebarSection`; the detail uses `NoteDetailView`'s existing `TagGroup` slot (Tasks already renders through `NoteDetailView` with `showTags={false}`); the rename dialog moves from `notes-core` to `tag/src/tag-rename-dialog.tsx` with generic labels, and Notes keeps a thin wrapper, with no visible change.
- **Size checks:** `useTasksMutations` is grandfathered at 260 lines and `useTasksController` is near 200: tag logic lives in a new `use-tasks-tags.tsx` (≤200 lines); neither existing hook grows. `tasks-workspace.tsx` stays under 800 lines.
- **Routes:** `/tasks/tags/$tagSlug` renders Tasks again (it redirects to All today); `tasksViewFromLocation` / `tasksNavigateTarget` / `normalizeTasksView` handle `tag:` like Notes.

## Edge cases

- **Read-only list:** chips show, no add field or remove buttons; drop and rename skip those tasks (rename toast says how many were skipped, as in Notes).
- **Unknown tag in the URL** (no loaded task has it): the view shows an empty list with the tag as title, like Notes; the sidebar does not list it.
- **Rename onto an existing tag:** merges (a task with both keeps one), with the merge hint in the dialog.
- **Tag view and the board:** the board filters by the same view; its column add starts the task with the tag.
- **Project scope (#818):** the tags in use come from the tasks in the visible lists, so a Project only offers its own tags.
- **Text room open (#2208):** title and description belong to the room; tags never travel through it and never through the form autosave (`taskEditPatch` does not diff categories).

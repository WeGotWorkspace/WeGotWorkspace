Source: #1415 (body-hash: df300042)
Goal: WeGotWorkspace/Product#62

# Subtasks in Tasks

## Goal

A task can have subtasks. A subtask is a normal VTODO in the same task list that points at its parent with `RELATED-TO;RELTYPE=PARENT:<parent UID>` (RFC 5545 §3.8.4.5), the shape Tasks.org, jtx Board, Thunderbird and Apple Reminders already write. The server maps every RELATED-TO line to the JSCalendar `relatedTo` map (RFC 8984 §4.1.3) on read and back on write. REST and MCP expose it. The web app groups children under their parent: the detail view gets a Subtasks section, the list shows a "done / total" count on the parent row.

## Non-goals

- Creating a subtask of a subtask from the web app. Deeper trees from other clients still show (each task's detail lists its own direct children).
- Moving or deleting children together with their parent. Orphans show as normal tasks.
- Subtasks on the board view; cards stay one per task.
- UI for RFC 9253 relation types (FINISHTOSTART, DEPENDS-ON, …); they are kept in `relatedTo`.
- Server-side checks across tasks (parent exists, same list, cycles). Other clients can write any link; the client tolerates them.

## Affected packages

- `packages/api` — VTODO conversion, request validation, OpenAPI, MCP `task_write`, capabilities.
- `packages/apps` — Task model helpers, list grouping, detail view Subtasks section, labels, stories, tests.
- `packages/openapi-types` — regenerated types.

## Wire shape

```json
"relatedTo": {
  "parent-uid-123": { "@type": "Relation", "relation": { "parent": true } }
}
```

- Read: each `RELATED-TO` line adds `relatedTo[<value>]`; its RELTYPE, lower-cased, is a key in `relation` with value `true`. No RELTYPE means `parent` (RFC 5545 default). Two lines for one UID merge their relation keys.
- Write: one `RELATED-TO;RELTYPE=<KEY upper-cased>:<uid>` line per relation key; an empty `relation` writes one line without RELTYPE.
- `RELATED-TO` joins the mapped VTODO properties, so it no longer rides in `icsProps`. A client that still sends `icsProps.RELATED-TO` has it ignored, like every other mapped property.
- PATCH replaces the whole map (no per-entry merge); `null` or `{}` clears it.
- Recurrence override VTODOs never get `relatedTo`; the link lives on the master.

## Technical constraints

- Validation (create, PUT, PATCH, MCP): at most 64 entries; each key a non-empty UID of at most 255 characters without control characters; each value an object whose optional `relation` maps `^[a-z0-9-]{1,64}$` keys to `true`; `@type`, when present, is `Relation`. A key equal to the task's own UID is refused on create and PUT and dropped on PATCH (the request does not know the UID up front). Errors are 400, like the other field rules.
- The in-place patcher (#1392) keeps stored RELATED-TO lines byte-identical when the edit does not change `relatedTo`, so a title edit never rewrites a link another client made.
- `relatedTo` is part of the lean list projection: the list needs it to group rows.
- The client works out the parent per task from `relatedTo` (first key with `relation.parent === true`) and looks the parent up by UID among all loaded tasks.

## Edge cases

- Parent filtered out, searched out, in a hidden list, or deleted: the child shows as a normal row.
- Child with a parent in another list: grouped as long as both are in the same view.
- Several parents on one child (other clients): the first one wins for display; all links are kept.
- Subtasks of a read-only parent: no add, no delete; done boxes follow each child's own list rights.
- Creating a subtask while offline: goes through the normal create path, so the outbox carries `relatedTo` with the rest of the body.
- A parent that is still `pending-…` (optimistic create): adding subtasks waits until it has its server UID (the add field is disabled).

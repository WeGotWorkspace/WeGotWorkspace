# Tasks API documentation

JMAP Tasks ([draft-ietf-jmap-tasks-07](https://www.ietf.org/archive/id/draft-ietf-jmap-tasks-07.txt)) over CalDAV VTODO persistence ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)). Before #3170 the app used JMAP-shaped REST ([#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)).

**Canonical architecture:** [`docs/architecture/tasks.md`](../../../../docs/architecture/tasks.md)

## Documents

| File | Purpose |
|------|---------|
| [jmap-tasks-summary.md](./jmap-tasks-summary.md) | Implemented JMAP Tasks methods, vendor fields, deviations, the routes that stay on REST |
| [ics-jmap-task-conversion-matrix.md](./ics-jmap-task-conversion-matrix.md) | VTODO ↔ Task field mapping, multi-VTODO ids, recurrence |

## Related

- [jmap-rest-parity-gaps.md](../jmap-rest-parity-gaps.md) — v1 scope vs CalDAV/JMAP gaps
- [jmap-sync-rest-mapping.md](../contacts/jmap-sync-rest-mapping.md) — the synctoken strategy behind the task state (REST-era routes)
- [jmap-collection-crud.md](../contacts/jmap-collection-crud.md) — collection CRUD (REST era; task lists now use `TaskList/set`)
- [jmap-envelope.md](../calendars/jmap-envelope.md) — the JMAP method table, Tasks rows included

## REST paths

The web app uses JMAP. The list, item and capabilities routes (`/tasks/capabilities`, `/tasks/tasklists*`, `/tasks/items*`) are still registered until chunk F of #3170 removes them. These stay after chunk F: import (`POST /tasks/items/import`), live text (`/tasks/items/{taskId}/text`) and the members picker (`GET /tasks/tasklists/{taskListId}/members`). Use **`/tasks/items`**, not `/tasks/tasks`.

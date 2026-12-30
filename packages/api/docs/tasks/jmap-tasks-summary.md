# JMAP Tasks summary

> **Epic:** [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170) (spec: [`.agents/specs/3170-tasks-jmap/`](../../../../.agents/specs/3170-tasks-jmap/spec.md))  
> **Architecture:** [docs/architecture/tasks.md](../../../../docs/architecture/tasks.md)  
> **Method table:** [jmap-envelope.md](../calendars/jmap-envelope.md) (Tasks rows and "Tasks capability and vendor fields")

## Scope

- **Spec:** [draft-ietf-jmap-tasks-07](https://www.ietf.org/archive/id/draft-ietf-jmap-tasks-07.txt), capability `urn:ietf:params:jmap:tasks`, over `POST /jmap`. Task objects are RFC 8984 JSCalendar, as on Calendar (not jscalendarbis).
- **Storage:** CalDAV VTODO (RFC 5545) in the Sabre tables stays the document of record. External clients use CalDAV directly.
- **Clients:** the web app reads and writes tasks and task lists over JMAP only. MCP task tools call the repositories directly, not over HTTP.
- **History:** before #3170 the app used JMAP-shaped REST (`/tasks/tasklists`, `/tasks/items`, `/tasks/capabilities`, shaped after -06). Chunk F of #3170 removed those routes.

## Methods

| Method | Notes |
|--------|-------|
| `TaskList/get`, `TaskList/changes`, `TaskList/set` | -07 §3. `onDestroyRemoveTasks`; a list with tasks is refused with `taskListHasTask` without it. Inbox and Team lists cannot be destroyed (`forbidden`). A sharee's destroy dismisses their copy. |
| `Task/get` | -07 §4.3. Adds the read-only vendor property `wgw:etag`. `ids: null` reads every task the caller can see. |
| `Task/changes` | Per task, not per list. A moved task is `updated`. A gone list reports every task id it held as `destroyed`. |
| `Task/query` | Filters `inTaskList`, `uid`, `progress`, `title`, `text`, `after`, `before`. Sorts `id`, `uid`, `due`, `start`, `sortOrder`, `priority`, `progress`, `percentComplete`, `created`, `updated`. `expandRecurrences: true` is refused. |
| `Task/queryChanges` | Always `cannotCalculateChanges`. |
| `Task/set` | Each entry runs through the same `TaskRepository` write as REST did: per-task lock, etag check, organizer pin, assignee guard, Yjs text cleanup on delete. A changed `taskListIds` moves the task. |
| `TaskNotification/*` | `get`/`changes`/`query`/`queryChanges` answer empty; `set` create is `forbidden`, update/destroy are `notFound`. The notification inbox stays the feed. |

Not built: `Task/copy`, `Task/parse` and recurrence expansion.

## Mapping and vendor fields

`JmapTaskMapper` maps the stored VTODO to the -07 Task: `taskListIds` (one list), the string `progress`, `percentComplete`, `keywords`, and `useDefaultAlerts: false`. `icsProps` is not sent; unknown properties stay in the stored ICS.

- **Concurrency per task.** `Task/set` takes the vendor argument `wgw:ifMatch: {taskId: etag}`. A stale etag refuses only that id, with the SetError `wgw:etagMismatch` and the current `wgw:etag`. Ids not listed apply without a check.
- **State.** `TaskList` and `Task` share one account state over the task-list synctokens. The push source `TasksPushSource` sends the same state. Per-task rows live in `jmap_task_states`.
- **Reads (#3304).** `Task/query` filters, sorts and pages on `task_query_rows`, read once per object etag by `TaskQueryIndex`, so a page does not parse every VTODO; a `title` or `text` filter reads the tasks. Only the ids on the returned page get a `jmap_task_states` row. `Task/get` with ids resolves them in one batch (`TaskLocator::findMany`), so list access is computed once per request, and writes the missing state rows in one insert.
- **Limits.** `maxObjectsInGet` 500, `maxObjectsInSet` 200, `maxCallsInRequest` 32.

### Deviations from -07

- **Shared `keywords`.** Tags are the list's VTODO `CATEGORIES`, shared by everyone on the list. -07 §4.2 stores `keywords` per user.
- **`failed` is stored as `cancelled`.** VTODO `STATUS` has no failed value, so a client that writes `failed` reads back `cancelled`.

## Still on REST

The list, item and capabilities routes are gone (#3170 chunk F). These three stay:

- `POST /tasks/items/import` (ICS import)
- `GET`/`PUT /tasks/items/{taskId}/text` (live task text, Yjs)
- `GET /tasks/tasklists/{taskListId}/members` (assignee picker)

## Persistence

- Converters: `app/Services/Tasks/Conversion/`; JMAP shape: `app/Services/Tasks/JmapTaskMapper.php`, `JmapTaskReader.php`, `JmapTaskWriter.php`
- Persistence: Sabre CalDAV PDO (`calendarobjects`, `calendarinstances`)
- Feature gate: `tasks_enabled` setting (mirror `contacts_enabled`)
- Default task list: VTODO-only CalDAV collection uri `tasks-inbox` (display name "Personal", `wgw:role: inbox`), provisioned on install and upgrade via `InboxTaskListProvisioner` / `wgw:tasks:provision-inbox`. The CalDAV name `inbox` is reserved for the RFC 6638 schedule-inbox.
- Strict separation: task lists are **VTODO-only** collections; calendars are **VEVENT** collections only
- Provisioning: `home` / `work` VEVENT calendars and the `tasks-inbox` VTODO list (display name Personal) via `UserCalendarCollectionsProvisioner`; fresh installs do not create `tasks-home` / `tasks-work`
- Legacy mixed `default` calendar: migration `2026_07_07_000140_wgw_migrate_default_mixed_calendar_vtodos` moves VTODOs to `tasks-inbox` and strips VTODO from `default`
- Pre-#482 instances with VTODO uri `inbox` are renamed to `tasks-inbox` by `InboxTaskListProvisioner` / migration `2026_08_19_000240_wgw_rename_tasks_inbox_uri`
- Task list sharing: `TaskList/set` `shareWith` uses the same collection-ACL extract as Calendar (`CalendarShareInvites` / `calendar_share_dismissals`). Inbox can be shared; a shared Inbox is never the recipient's default.

Conversion detail: [ics-jmap-task-conversion-matrix.md](./ics-jmap-task-conversion-matrix.md).

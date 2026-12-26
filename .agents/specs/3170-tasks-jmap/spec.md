Source: #3170 (body-hash: 51951fd0)
Goal: WeGotWorkspace/Product#180

# Tasks app speaks JMAP (draft-ietf-jmap-tasks-07)

Technical translation of [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170). Not a duplicate of the issue AC. Chunks: [plan.md](./plan.md). Rows: [tasks.md](./tasks.md).

## Goal

The Tasks app and its client consumers read and write tasks over `POST /jmap` (`urn:ietf:params:jmap:tasks`): `TaskList/get|changes|set` and `Task/get|changes|set|query|queryChanges`, as specified by [draft-ietf-jmap-tasks-07](https://www.ietf.org/archive/id/draft-ietf-jmap-tasks-07.txt). CalDAV VTODO in the Sabre tables stays the document of record. Task changes sync per task through `Task/changes`, not per list. After the apps switch, the REST task and task-list routes are removed. Import, live text and the members picker stay on REST.

## Why -07 and not -06

-07 (2026-11-19, new authors from Fastmail and audriga) is a rewrite of -06 (2023-03, expired):

| Topic | -06 (our REST shape today) | -07 (target) |
|-------|----------------------------|--------------|
| Capabilities | `tasks` + `recurrences`, `assignees`, `alerts`, `multilingual`, `customtimezones` | `tasks` and optional `tasks:parse` |
| List membership | `taskListId` (one) | `taskListIds: Id[Boolean]`, limited by `maxTaskListsPerTask` |
| Status | `workflowStatus` + integer `progress` | JSCalendar `progress` (needs-action, in-process, completed, failed, cancelled) + `percentComplete` |
| Ordering | none | `sortOrder` on Task and TaskList |
| Assignment | `tasks:assignees` extension | dropped ("may be specified in a future extension"); `participants` allowed, no iTIP |
| Extra properties | `estimatedWork`, `impact`, `checklists`, `comments` | gone |
| Methods | stubs pointing at JMAP Calendars | fully specified; filters, sorts, recurrence expansion, `Task/parse` |
| Per-user props | — | `keywords`, `color`, `alerts`, `useDefaultAlerts`; TaskList `name`, `color`, `sortOrder`, `isVisible`, ... |

-07 "deliberately mirrors JMAP for Calendars". Our Calendar JMAP surface is built on the same CalDAV tables, so it is the template.

## Non-goals

- `TaskNotification` objects. The methods exist so the capability is honest, but they return empty results. Our notification inbox (`tasks.assigned`, status changes) stays the user-facing feed.
- `Task/copy`, `Task/parse`, and `expandRecurrences: true` in `Task/query` (refused with `invalidArguments`). The UI does not edit recurrence.
- JSCalendar 2.0 (jscalendarbis). Objects stay RFC 8984 like Calendar (`docs/architecture/jscalendar-conformance.md:3`). The bis move is later work for both apps at once.
- JMAP Sharing (RFC 9670) Principal methods. `shareWith` keys stay our user ids, as on Calendar.
- ICS import, live text (Yjs), the members picker and task comments over JMAP. They keep their REST routes.
- MCP tools (`packages/api/app/Mcp/Tools/Task*.php`). They call the repositories directly, not over HTTP.
- Server-side search of tasks. Calendar objects are not indexed on purpose (`SearchIndexerService.php:254-256`).
- Any visible UI change.

## Affected packages

- `packages/api`: JMAP methods, capability provider, task state rows, JMAP task mapper, push source, REST removal, OpenAPI.
- `packages/apps`: `lib/jmap-client` tasks client and adapter, `lib/offline/tasks/*`, `lib/api/wgw/tasks.ts`, the dashboard, the calendar due overlay, the settings picker, and e2e helpers.
- `docs`: `docs/architecture/tasks.md`, `jmap-push.md`, `jscalendar-conformance.md`, `packages/apps/docs/offline-platform.md`.

## Technical decisions

1. **Capability.** The session value is `{}`. The account value has the -07 §1.5.1 fields: `maxTaskListsPerTask: 1` (one CalDAV collection per object), `minDateTime`/`maxDateTime`/`maxExpandedQueryDuration` (same constants as Calendar), and `mayCreateTaskList` (false for guests, matching `ExternalUserGate::assertMayCreatePersonal`). The provider gates on `tasks_enabled`, replacing the `wgw.tasks` middleware. Guests keep the capability (Project collaborators use Tasks), so it is **not** added to `ExternalUserGate::EXCLUDED_JMAP_CAPABILITIES`.
2. **Ids.** The TaskList id is the instance uri, unchanged (`group-<slug>` for Team lists). The Task id is the object uri without `.ics`, plus `#<uid>` for multi-VTODO files, unchanged. The ids are stable across the switch, so Dexie rows keep their keys.
3. **Task wire shape.** This is a JMAP task mapper, not a change to the REST mapper. REST keeps its shape until it is removed.
   - `taskListIds: {<id>: true}` replaces `taskListId`. A `Task/set` update that names another list moves the task. This is the existing PUT move path, and the YJS state is dropped as it is today.
   - `progress` (string) replaces `workflowStatus`, and `percentComplete` (integer) replaces the integer `progress`. This closes RT-T7 / conformance B6. `failed` keeps mapping to STATUS:CANCELLED. `pending` is no longer accepted.
   - `sortOrder` keeps mapping to `X-APPLE-SORT-ORDER` and becomes writable on any update.
   - `participants` stays as today (`u:`/`e:` ids, organizer pinned by the server, `TaskAssigneeGuard`).
   - `relatedTo` stays as today (subtasks).
   - `useDefaultAlerts: false` is always returned, because there are no default alerts yet.
   - Tags stay shared on the list (VTODO `CATEGORIES`) and are exposed as `keywords`. This deviates from -07 §4.2, which stores `keywords` per user; the deviation is documented in the capability docs and `jscalendar-conformance.md` (decided 2026-12-26).
   - `etag` and `icsProps` are not sent over JMAP. Concurrency uses `ifInState` and state rows, as on Calendar.
4. **TaskList wire shape.** The -07 §3 properties: `name`, `description`, `color`, `sortOrder` (= calendarorder), `isSubscribed`, `isVisible` (always true until per-user visibility exists), `isDefault` (the Inbox), `timeZone: null`, `defaultAlertsWithTime/WithoutTime: null`, `shareWith`, `myRights`. `myRights` uses the five -07 rights (`mayReadItems`, `mayWrite`, `mayUpdatePrivate`, `mayShare`, `mayDelete`), mapped from the REST rights by a `TaskListRightsMapper` next to `CalendarRightsMapper`. Vendor fields the app needs and -07 lacks (`role`, `scope`, `groupSlug`, `projectId`, `isSharee`) are kept with a `wgw:` prefix (`wgw:role`, ...). They are documented in the capability note.
5. **TaskList/set.** `onDestroyRemoveTasks` replaces `onDestroyRemoveContents`. The SetError is `taskListHasTask`, replacing `taskListHasContents`. A sharee may set only `name` and `color`, as today. `shareWith` keeps sending `CollectionSharedNotify`. A `wgw:groupSlug` change moves the owner, as today.
6. **Task/changes.** This is per task, built like `CalendarEventChangesMethod`: the account state is `JmapAccountStateCodec` over the task-list synctokens, and per-list deltas come from Sabre `calendarchanges`. Per-task state rows go in a new `jmap_task_states` table (or a generalised `jmap_calendar_event_states` with a kind column; chosen in chunk C), so destroys and `ifInState` work as on Calendar. `hasMoreChanges` is false.
7. **Task/query.** Filters: `inTaskList`, `uid`, `progress`, `title`, `text` (substring on title and description; no stemming), `after`/`before` (-07 §4.8.1 semantics, using the `timeZone` argument). Sorts: `id`, `uid`, `due`, `start`, `sortOrder` (MUST), plus `priority`, `progress`, `percentComplete`, `created`, `updated`. Unset values sort last. `Task/queryChanges` answers `cannotCalculateChanges`, as on Calendar.
8. **Push.** `TasksPushSource` keeps its types (`Task`, `TaskList`). Its state becomes the JMAP account state, so a pushed `Task` state equals what `Task/get` and `Task/changes` return (the #2257 get-state rule).
9. **Client.** The `JmapClient.connect()` capability check also accepts the tasks capability. A `JmapTasksClient` and `JmapTasksAdapter` follow `JmapCalendarsClient` / `JmapEventsAdapter`. The outbox ops keep their names. `create`, `update`, `move` and `delete` become `Task/set`, and `move` becomes a patch of `taskListIds`. The 412 conflict path maps from `stateMismatch`. The inbound pull becomes `Task/changes` + a referenced `Task/get` (`changes-round.ts`) instead of full list re-lists. Dexie rows move from `taskListId` to `taskListIds` and from `workflowStatus` to `progress` in a schema bump inside the tasks block (40–49). The mapping is done once on upgrade, and the `taskListId` index becomes a derived single-list index.
10. **Order of landing** (as Contacts and Files did): server methods next to REST → apps switch → REST removed in an api-only chunk, merged only after the apps chunk is on main.

## Technical constraints

- The CalDAV interop must not change: `TasksCalDavInteropTest`, `TaskAssigneesInteropTest` and `TasksCalDavSharingTest` stay green unchanged.
- Every write still goes through Sabre `CalDAV\Backend\PDO` (synctokens, observer plugins, organizer pin, notifications).
- Request budget: one inbound round is one HTTP request (`/changes` + back-referenced `/get`). This is fewer requests than today's list + N list re-lists.
- Payload bounds: `maxObjectsInGet` and `maxObjectsInSet` as for Calendar. Oversized `participants` and `relatedTo` keep their existing caps.
- The import, text and members routes keep `wgw.tasks`. Import keeps `wgw.not-external`.

## Edge cases

- **Multi-VTODO `.ics` objects** (`<base>#<uid>` ids): a move is refused (`invalidProperties`), as the REST 409 is today.
- **A sharee destroying a shared list** dismisses the share. It never deletes the owner's list.
- **Inbox and Team lists** cannot be destroyed (`forbidden`).
- **The client-UID idempotent create (#2155)** survives: a `Task/set` create with an existing `uid` in the target list returns the existing task in `created`. This is not an error.
- **A refused assignee** (`invalidParticipant`) keeps its retry without `participants` in the outbox, now keyed on the SetError `properties`.
- **An old Dexie cache from before the upgrade** with queued REST-shaped outbox rows: the upgrade rewrites queued payloads (`workflowStatus` → `progress`, `taskListId` → `taskListIds`) before the first flush.
- **A guest without a personal list**: `mayCreateTaskList: false`. A create is refused with `forbidden`.
- **A Team list renamed by a sharee**: the per-user `name` keeps today's behaviour (the sharee renames only their own instance).

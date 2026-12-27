# Tasks app speaks JMAP (draft-ietf-jmap-tasks-07)

Derived from [spec.md](./spec.md). Engineering rows: [tasks.md](./tasks.md). Source: [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170).

## Goal

Tasks becomes the last client app to move from its own REST API to JMAP. The server gains `TaskList/*` and `Task/*` methods (draft-ietf-jmap-tasks-07) on top of the CalDAV VTODO store, with per-task `/changes`. The apps switch their offline outbox, inbound sync and other consumers to those methods. After that, the REST task and task-list routes are removed. Import, live text and the members picker keep REST.

## Budget

This draws from the API milestone's contract work (Epic #3081 / #3134 style, one strict surface for the CLI) and from the request budget, where it is a net saving: one `Task/changes` + `/get` request replaces a list `/changes` + N full list re-lists. It displaces the planned REST `GET /tasks/items/changes`, which was never built (`packages/api/docs/tasks/jmap-tasks-summary.md:28`, `docs/architecture/tasks.md:188`) and is now dropped. It also displaces the RT-T7 part of conformance item B6 (task progress fields), which this work closes; the rest of B6 stays open.

## Non-goals

- `TaskNotification` objects, `Task/copy`, `Task/parse`, `expandRecurrences: true`: see [spec.md](./spec.md#non-goals).
- JSCalendar 2.0 (jscalendarbis). It moves later for Calendar and Tasks together.
- Import, live text, the members picker and comments over JMAP.
- MCP tool changes, search indexing, and visible UI changes.

## What exists

- Calendar already serves JMAP over the same Sabre CalDAV tables. The methods are registered in the dispatcher constant. path: packages/api/app/Services/Jmap/JmapMethodDispatcher.php:81-89
- Calendar's account capability follows jmap-calendars-27, and its objects follow RFC 8984, not jscalendarbis. path: packages/api/app/Services/Jmap/JmapCapabilities.php:141-145, path: docs/architecture/jscalendar-conformance.md:3
- Per-event `/changes` splits the account state per calendar and merges Sabre `calendarchanges` deltas. path: packages/api/app/Services/Jmap/Methods/CalendarEventChangesMethod.php, path: packages/api/app/Services/Calendars/CalendarEventQuerySupport.php:283-312
- Per-event state rows back `ifInState` and destroy expansion. path: packages/api/app/Services/Calendars/JmapCalendarEventStateService.php:116-152
- REST rights map to JMAP calendar rights in one place. path: packages/api/app/Services/Jmap/Methods/CalendarRightsMapper.php
- The Tasks REST surface is ten paths behind `wgw.tasks`. path: packages/api/routes/api.php:376-404
- The only tasks sync feed is per task list, and any task change marks its list updated. path: packages/apps/src/lib/api/wgw/tasks.ts:102-110, path: packages/api/app/Services/Tasks/TaskListRepository.php:229-236
- The client re-lists every touched list in full on each inbound round. path: packages/apps/src/lib/offline/tasks/tasks-inbound-sync.ts:76-117
- The REST Task body is JMAP-like but uses the -06 era fields `taskListId`, `workflowStatus` and integer `progress`. path: packages/api/app/Services/Tasks/Conversion/IcsToJmapTaskConverter.php:130-183
- STATUS maps to `workflowStatus`, with `pending` → NEEDS-ACTION and `failed` → CANCELLED (lossy). path: packages/api/app/Services/Tasks/Conversion/TaskConversionSupport.php:28-43
- `sortOrder` is stored as `X-APPLE-SORT-ORDER`. path: packages/api/app/Services/Tasks/Conversion/TaskConversionSupport.php:80-84
- A Task push source already exists with the draft's type names. Its state is the REST list state. path: packages/api/app/Services/Jmap/Push/Sources/TasksPushSource.php:22-25, path: packages/api/app/Services/Jmap/Push/Sources/TasksPushSource.php:44-50
- A guest's JMAP session excludes mail, contacts, availability and quota only, so a tasks capability would reach guests. path: packages/api/app/Services/Guest/ExternalUserGate.php:28-33
- The client's `connect()` refuses a session without calendars, contacts, notes or filenode. path: packages/apps/src/lib/jmap-client/core/JmapClient.ts:68-77
- The shared inbound helper already batches `/changes` + a referenced `/get`. path: packages/apps/src/lib/jmap-client/adapter/changes-round.ts
- Tasks owns Dexie versions 40–49, and 40/41 are used. path: packages/apps/src/lib/offline/core/offline-version-allocation.ts:21, path: packages/apps/src/lib/offline/core/offline-version-allocation.ts:62-65
- The tasks outbox ops (create, update, move, delete, list ops) live in one flush module. path: packages/apps/src/lib/offline/tasks/tasks-outbox-flush.ts
- A list delete with tasks and without the flag is refused with `taskListHasContents`. path: packages/api/app/Services/Tasks/TaskListRepository.php:216-218
- Tasks are not indexed for search, on purpose. path: packages/api/app/Services/Search/SearchIndexerService.php:254-256
- The MCP task tools call the repositories, not HTTP. path: packages/api/app/Mcp/Tools/TaskWriteTool.php
- Contacts and Files used the same order: server envelope → apps chunk → api-only REST removal merged after the apps chunk. path: .agents/specs/000-ad-hoc-jmap-files-rest-gone/plan.md:20

## Considered

Considered: the existing Calendar JMAP stack (`CalendarEvent*` methods, `JmapAccountStateCodec`, state rows, `JmapEventsAdapter`), reused as the template, versus three alternatives:

- **Stay on REST and add `GET /tasks/items/changes`.** Rejected. It keeps Tasks the only app on its own protocol, gives the CLI (Product#180) no standard surface, and the draft is now active.
- **Vendor `urn:wgw:jmap:tasks` like Notes.** Rejected. -07 defines the standard URN, and REST already advertises it (`TasksCapabilitiesService`).
- **Target JSCalendar 2.0 now.** Rejected. Calendar is on RFC 8984. Splitting the two apps would mean two converters and a mixed due overlay. The fields Tasks needs (`progress`, `percentComplete`, `sortOrder`, `relatedTo`, `participants`) have the same meaning in both.
- **Spike first.** Rejected. There is no performance or feasibility question. The storage, state and push paths already run in production for Calendar.
- **`Task/parse` + `Task/set` for import.** Rejected. Import stores the ICS losslessly, and conversion would drop unknown properties.

## Affected packages

- packages/api
- packages/apps
- docs

## Dependencies

1. Chunk A (wire shape) and chunk B (TaskList methods) are independent.
2. Chunk C (Task methods) needs A (mapper) and B (dispatcher registration, capability provider).
3. Chunk D (apps data layer) needs C on main.
4. Chunk E (other client consumers, e2e helpers) needs D.
5. Chunk F (REST removal) and chunk G (docs) need D and E on main.
6. Chunk V runs last.

## Open decisions

- [x] **Chunk A: tags.** Decided 2026-12-26: tags stay shared on the list (VTODO `CATEGORIES`) and are exposed as `keywords`. -07 §4.2 stores `keywords` per user; we deviate and note it in the capability docs. Rejected: per-user `keywords` (personal tags, a product change, invisible to CalDAV clients).

## Invariants

- CalDAV clients keep seeing the same VTODO data through every chunk. A wrong mapper change rewrites STATUS, ATTENDEE or RELATED-TO for Apple Reminders and other clients. Proof: path: packages/api/tests/Feature/Tasks/TasksCalDavInteropTest.php
- After chunks A–C, the REST API is unchanged, so the shipped app keeps working without chunk D. A wrong change to the shared `TaskMapper` breaks the live app before it switches. Proof: path: packages/api/tests/Feature/Tasks/TasksTasksTest.php, path: packages/api/tests/Feature/Tasks/TasksClientUidCreateTest.php
- Calendar JMAP keeps its behaviour when chunk C adds the Task methods next to it (shared dispatcher and codec; the state table is a new one, spec decision 6). A wrong change to the dispatcher or codec breaks `CalendarEvent/changes`. Proof: path: packages/api/tests/Feature/Jmap/JmapCalendarMethodsTest.php
- Guests keep Tasks, and a guest still cannot create a personal list. A wrong gate either hides Tasks from Project collaborators or lets guests create lists. Proof: path: packages/api/tests/Feature/Jmap/JmapCapabilityGatingTest.php, path: packages/api/tests/Feature/Tasks/TasksAccessControlTest.php
- A pushed `Task` state equals the state `Task/get` returns. Otherwise every push looks stale, and the client syncs in a loop. Proof: path: packages/api/tests/Feature/Jmap/JmapPushStateGoldenTest.php
- After chunk D, offline writes queued before the switch still flush. A wrong flush-time translation in the adapter drops or mis-shapes queued rows. Proof: path: packages/apps/src/lib/offline/tasks/tasks-outbox-flush.test.ts, path: packages/apps/e2e/tasks-sync-matrix.spec.ts
- After chunk E, the Calendar due overlay and the Home dashboard still show due tasks. They read the tasks store that chunk D now fills from JMAP through the adapter. Proof: path: packages/apps/src/calendar-core/src/use-calendar-task-due-overlay.test.tsx
- After chunk F, import, live text and the members picker still work. A route deletion that is too broad removes them. Proof: path: packages/api/tests/Feature/Tasks/TasksImportTest.php, path: packages/api/tests/Feature/Tasks/TaskTextCollaborationTest.php, path: packages/api/tests/Feature/Tasks/TaskListMembersTest.php
- MCP task tools keep working, because they bypass HTTP. Proof: path: packages/api/tests/Feature/Mcp/McpTasksToolsTest.php

## Chunks

### Chunk A: JMAP task wire shape

- **id:** `chunk-a-task-wire-shape`
- **Skill:** api
- **Inputs:** REST body fields — path: packages/api/app/Services/Tasks/Conversion/IcsToJmapTaskConverter.php:130-183; status map — path: packages/api/app/Services/Tasks/Conversion/TaskConversionSupport.php:28-43; mapper — path: packages/api/app/Services/Tasks/TaskMapper.php; -07 §4 Task properties.
- **Done when:** a `JmapTaskMapper` turns stored VTODO into the -07 Task shape (`taskListIds`, `progress` string, `percentComplete`, `sortOrder`, `useDefaultAlerts: false`, shared tags as `keywords`; no `etag`, `icsProps` or `workflowStatus`), and back for writes. Unit tests cover each RT-T* case in `TaskRoundTripLossTest` for the new fields. The REST mapper output is byte-identical. (`wgw:etag` is added to `Task/get` in chunk C, not by this mapper.)
- **Verify with:** `cmd: pnpm test:api-done-gate`
- **Parallel with:** chunk-b-tasklist-methods

### Chunk B: TaskList methods and capability

- **id:** `chunk-b-tasklist-methods`
- **Skill:** api
- **Inputs:** Calendar method template — path: packages/api/app/Services/Jmap/JmapMethodDispatcher.php:81-89; rights — path: packages/api/app/Services/Jmap/Methods/CalendarRightsMapper.php; list repository — path: packages/api/app/Services/Tasks/TaskListRepository.php:229-236; push source — path: packages/api/app/Services/Jmap/Push/Sources/TasksPushSource.php:44-50.
- **Done when:** the session advertises `urn:ietf:params:jmap:tasks` when `tasks_enabled` (account fields per spec decision 1). `TaskList/get|changes|set` pass feature tests for owner, sharee, Team list, Inbox and guest, including `onDestroyRemoveTasks`/`taskListHasTask`, `onSuccessSetIsDefault` (ignored when not permitted) and the five -07 rights. `TasksPushSource` state equals the JMAP account state. `TaskNotification/get|changes|query|queryChanges` return empty results, and `/set` destroy returns `notFound`.
- **Verify with:** `cmd: pnpm test:api-done-gate`
- **Parallel with:** chunk-a-task-wire-shape

### Chunk C: Task methods with per-task changes

- **id:** `chunk-c-task-methods`
- **Skill:** api
- **Inputs:** changes template — path: packages/api/app/Services/Jmap/Methods/CalendarEventChangesMethod.php; deltas — path: packages/api/app/Services/Calendars/CalendarEventQuerySupport.php:283-312; state rows — path: packages/api/app/Services/Calendars/JmapCalendarEventStateService.php:116-152; chunk A mapper.
- **Done when:** `Task/get|changes|set|query|queryChanges` pass feature tests. One task edit yields exactly that id in `Task/changes.updated`. A destroy appears in `destroyed`. `ifInState` mismatch gives `stateMismatch`. A stale `wgw:ifMatch` etag refuses only that id with `wgw:etagMismatch` (current `wgw:etag` included) while the other ids apply; `wgw:etag` is returned by `Task/get`. A move via `taskListIds` patch works, and is refused for multi-VTODO objects. A client-`uid` resend returns the existing task. Query filters and sorts follow spec decision 7, and `expandRecurrences: true` gives `invalidArguments`. Payload bounds tests mirror `JmapCalendarPayloadBoundsTest`. State rows live in a new `jmap_task_states` table (spec decision 6).
- **Verify with:** `cmd: pnpm test:api-done-gate`
- **Parallel with:** none

### Chunk D: Apps data layer on JMAP

- **id:** `chunk-d-apps-data-layer`
- **Skill:** workspace
- **Inputs:** client template — path: packages/apps/src/lib/jmap-client/calendars/JmapCalendarsClient.ts; capability check — path: packages/apps/src/lib/jmap-client/core/JmapClient.ts:68-77; outbox — path: packages/apps/src/lib/offline/tasks/tasks-outbox-flush.ts; hybrid ops — path: packages/apps/src/lib/offline/tasks/tasks-hybrid-operations.ts; Dexie — path: packages/apps/src/lib/offline/tasks/tasks-schema.ts; inbound — path: packages/apps/src/lib/offline/tasks/tasks-inbound-sync.ts:76-117.
- **Done when:** `JmapTasksClient` and `JmapTasksAdapter` exist. Every task and task-list read and write in `lib/offline/tasks/*` and `lib/api/wgw/tasks.ts` goes over `/jmap`, except import, text and members. The adapter maps JMAP ↔ the app's Task and TaskList models (spec decision 9); Dexie rows, indexes and queued payloads keep today's shape, with no schema bump. The inbound round is one request (`Task/changes` + back-referenced `Task/get` + `TaskList/changes`). Queued etags go out as `wgw:ifMatch`, conflicts map from the per-id `wgw:etagMismatch` SetError to the existing conflict dialog, the adapter maps `myRights.mayWrite` to an explicit `mayWriteAll` and the `wgw:` TaskList fields back to their unprefixed names, and the refused-assignee retry keys on the SetError. The existing tasks Vitest suite passes; adapter tests cover every mapped field both ways and a queued REST-era row of each op kind. The tasks e2e suite passes against the real API.
- **Verify with:** `cmd: pnpm test:apps-done-gate`, `cmd: pnpm --dir packages/apps exec playwright test e2e/tasks-sync-matrix.spec.ts e2e/tasks-push.spec.ts e2e/tasks-inbound-sync.spec.ts`
- **Parallel with:** none

### Chunk E: Other client consumers

- **id:** `chunk-e-apps-consumers`
- **Skill:** workspace
- **Inputs:** dashboard — path: packages/apps/src/wegotworkspace/src/dashboard/use-dashboard-data.ts; settings picker — path: packages/apps/src/lib/app-picker-collections.ts; due overlay — path: packages/apps/src/calendar-core/src/use-calendar-task-due-overlay.ts.
- **Done when:** the dashboard, due overlay and settings picker read the app's Task and TaskList models (the adapter maps JMAP at the client boundary). No file under `packages/apps/src` or `packages/apps/e2e` calls `/tasks/items` or `/tasks/tasklists`, except import, text and members (checked with a grep in the PR). The e2e helpers that seed tasks over REST (`e2e/helpers/tasks-matrix.ts`) use JMAP.
- **Verify with:** `cmd: pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk F: Remove REST task routes

- **id:** `chunk-f-rest-gone`
- **Skill:** api
- **Inputs:** routes — path: packages/api/routes/api.php:376-404; the removal pattern — path: .agents/specs/000-ad-hoc-jmap-files-rest-gone/plan.md:20.
- **Done when:** the capabilities, tasklists (CRUD + changes), items (CRUD + query) routes and their OpenAPI paths are gone. Import, text and members stay, with their middleware. REST-only feature tests are deleted or moved to JMAP tests with the same assertions. Interop, import, text and members tests are unchanged and green. Merged only after D and E are on main.
- **Verify with:** `cmd: pnpm test:api-done-gate`
- **Parallel with:** chunk-g-docs

### Chunk G: Docs

- **id:** `chunk-g-docs`
- **Skill:** document
- **Inputs:** stale lines — path: docs/architecture/jmap-push.md:383, path: docs/architecture/jscalendar-conformance.md:103-104, path: docs/architecture/jscalendar-conformance.md:431.
- **Done when:** `docs/architecture/tasks.md`, `jmap-push.md` (tasks has an adapter and a JMAP state), `jscalendar-conformance.md` (RT-T7 closed, B6 partly; deviations: shared `keywords`, `failed` stored as cancelled) and `packages/apps/docs/offline-platform.md` describe the JMAP path. `packages/api/docs/tasks/jmap-tasks-summary.md` points at -07.
- **Verify with:** `cmd: pnpm run check:agent-docs`
- **Parallel with:** chunk-f-rest-gone

### Chunk V: Cross-chunk verify

- **id:** `chunk-v-verify`
- **Skill:** testing
- **Inputs:** [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); #3170 Done when.
- **Done when:** the verifier returns `PASS` or `PASS_WITH_NITS`, and the parent ran the [done-checklist](../../skills/developer/done-checklist.md). Offline create, edit, move, complete and delete were tested in a cold browser and a second tab.
- **Verify with:** `cmd: pnpm test:api-done-gate && pnpm test:apps-done-gate`
- **Parallel with:** none

## Test plan

- [ ] API: feature test first per method (owner, sharee, Team, guest, Inbox), then implement → `composer done-gate`.
- [ ] API: the CalDAV interop suite stays unchanged and green through every chunk.
- [ ] Apps: adapter tests cover each mapped field both ways, and queued REST-era rows of each op kind flush through the adapter.
- [ ] E2E: the tasks Playwright suite against the real API, including offline/reload/second-tab cases.

## Doc updates (only if user wants)

- See chunk G.

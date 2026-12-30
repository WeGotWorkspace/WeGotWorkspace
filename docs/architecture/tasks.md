# Tasks module architecture

Canonical reference for engineers (human and AI) working on the WeGotWorkspace Tasks product surface, JMAP API, and CalDAV interop.

**Tracker:** [GitHub #330](https://github.com/WeGotWorkspace/wegotworkspace/issues/330) · **Release packing:** [milestone:v0.9](https://github.com/WeGotWorkspace/wegotworkspace/issues?q=is%3Aissue+milestone%3Av0.9) · **Product Goals:** [Product Project](https://github.com/orgs/WeGotWorkspace/projects/1)

**API detail (conversion matrices, JMAP methods):** [`packages/api/docs/tasks/`](../../packages/api/docs/tasks/) — JMAP Tasks since [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170); JMAP-shaped REST before ([#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)).

---

## Introduction

WeGotWorkspace assigns each datatype the most suitable **open protocol**, not one uniform format across the suite.

| Domain    | Sync protocol | On-disk / wire format              | Web app API shape                                                                                                                                                                                                                                                                                                                                                                            |
| --------- | ------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Calendar  | CalDAV        | VEVENT (RFC 5545)                  | JMAP-shaped `Calendar` / `CalendarEvent` ([#133](https://github.com/WeGotWorkspace/wegotworkspace/issues/133))                                                                                                                                                                                                                                                                               |
| **Tasks** | **CalDAV**    | **VTODO (RFC 5545)**               | JMAP Tasks (-07) `TaskList` / `Task` over `/jmap` ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)); JMAP-shaped REST before ([#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134))                                                                                                                                                                     |
| Contacts  | CardDAV       | vCard (+ `vCardProps` passthrough) | JMAP-shaped JSContact ([#131](https://github.com/WeGotWorkspace/wegotworkspace/issues/131))                                                                                                                                                                                                                                                                                                  |
| **Notes** | **CalDAV**    | **VJOURNAL (RFC 5545)**            | JMAP-shaped `Notebook` / `Note` (`id` = `UID`). VJOURNAL-only collections; stars are a per-user table with FK cascade. Live collab is an ephemeral Yjs session that commits with `If-Match`. Notes leave Drive. Canonical: [`notes.md`](notes.md) ([Product#88](https://github.com/WeGotWorkspace/Product/issues/88) / [#662](https://github.com/WeGotWorkspace/wegotworkspace/issues/662)). |

**Product (v0.9):** Single **Tasks** app at `/tasks` — unified to-do surface ([#296](https://github.com/WeGotWorkspace/wegotworkspace/issues/296)). Optional “Remind me” alerts ([#299](https://github.com/WeGotWorkspace/wegotworkspace/issues/299)) persist as VTODO VALARM ([#147](https://github.com/WeGotWorkspace/wegotworkspace/issues/147)). **No** standalone Reminders app ([#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313)). In-app alert **delivery** is v1.0 ([#300](https://github.com/WeGotWorkspace/wegotworkspace/issues/300)–[#303](https://github.com/WeGotWorkspace/wegotworkspace/issues/303)).

Persistence reuses the existing Sabre CalDAV PDO backend (`calendars`, `calendarinstances`, `calendarobjects`, `calendarchanges`) — no separate Tasks storage tier.

---

## Decision 1 — Sync protocol: CalDAV VTODO

**Decision:** Tasks sync via **CalDAV VTODO**, not WebDAV/Markdown files.

**Why:** VTODO has a living client ecosystem (Thunderbird Tasks, Tasks.org, OpenTasks, OmniFocus, 2Do, Fantastical, Android/iOS CalDAV clients). Same Sabre server as Calendar — no new infrastructure.

**Sabre / API implication:**

- Task lists = CalDAV calendar collections whose `supported-calendar-component-set` includes `VTODO`.
- Task items = `calendarobjects` rows containing VTODO components.
- Web client uses JMAP Tasks over `POST /jmap` (Decision 3); external clients use CalDAV directly.

---

## Decision 2 — Apple Reminders.app (known asterisk)

**Decision:** Apple Reminders.app syncs tasks over CalDAV for lists in a CalDAV account (not iCloud). Treat it as a supported client, with a reduced feature set.

**Why:** Verified on macOS 26.6.2 against the local stack (2026-10-18): `remindd` reads and writes VTODOs in a WGW task list, including `DUE`, `DTSTART` and a `VALARM`. Features from Apple's upgraded iCloud reminders are not available for CalDAV lists: indent (subtasks), tags and sections are disabled. The earlier claim that Reminders does not sync via CalDAV at all was wrong. Captures: `packages/api/tests/fixtures/Interop/RealClients/apple-reminders-macos26-todo.*`.

**Implication:** Reminders is a target client for round-trip safety (Goal [Product#138](https://github.com/WeGotWorkspace/Product/issues/138)). Subtask interop (RT-T1) is tested with other clients.

---

## Decision 3 — JMAP Tasks on the wire

**Decision:** The web app reads and writes tasks over `POST /jmap` with JMAP Tasks, [draft-ietf-jmap-tasks-07](https://www.ietf.org/archive/id/draft-ietf-jmap-tasks-07.txt) (`urn:ietf:params:jmap:tasks`, Epic [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)). CalDAV VTODO in the Sabre tables stays the document of record.

- **Methods:** `TaskList/get|changes|set` and `Task/get|changes|query|set`. `Task/queryChanges` answers `cannotCalculateChanges`; `TaskNotification/*` reads answer empty and writes are refused. Detail: [jmap-tasks-summary.md](../../packages/api/docs/tasks/jmap-tasks-summary.md).
- **One write path.** `JmapTaskMapper` maps the stored VTODO to the -07 Task. `Task/set` runs each entry through the same `TaskRepository` write as REST did (per-task lock, etag check, organizer pin, assignee guard, Yjs text cleanup on delete). So the rules in Decisions 17 and 18 hold for it.
- **Concurrency per task.** `Task/get` adds a read-only `wgw:etag`. `Task/set` takes `wgw:ifMatch: {taskId: etag}`; a stale etag refuses only that id with the SetError `wgw:etagMismatch`.
- **The app keeps its model.** `JmapTasksAdapter` maps both ways at the client boundary. Dexie rows and queued outbox payloads keep the app's Task and TaskList shape: no schema bump, and REST-era queued payloads are translated when sent.
- **Stays on REST:** ICS import, live task text (Yjs) and the members picker. MCP task tools call the repositories directly, not over HTTP.

**History:** Before #3170 the app used JMAP-shaped REST (`/tasks/tasklists`, `/tasks/items`, [#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)), because there was no active JMAP Tasks draft. -07 (November 2026) is one. Chunk F of #3170 removed the REST list, item and capabilities routes.

**Why:** Tasks was the only app on its own protocol, and the CLI needs one standard surface. JMAP also cuts requests: one changes round replaces a list `/changes` plus a re-list of every changed list. Measured with 1001 tasks in 5 lists, Tasks requests and bytes, REST → JMAP ([method](../../.agents/specs/3170-tasks-jmap/measurements.md)):

| Step                           | Requests |               Bytes |
| ------------------------------ | -------: | ------------------: |
| Cold open                      |   15 → 4 | 478.3 KB → 476.4 KB |
| Another user changes one task  |    3 → 1 |    51.9 KB → 3.3 KB |
| Ten offline edits, back online |   13 → 2 |   56.7 KB → 13.1 KB |
| Idle 120 s                     |    0 → 0 |               0 → 0 |

**Deviations from -07:**

- Tags stay shared on the list (VTODO `CATEGORIES`) and are exposed as `keywords`. -07 §4.2 stores `keywords` per user.
- `failed` is stored as `STATUS:CANCELLED`, so it reads back as `cancelled`.

**Implication:** converters stay under `app/Services/Tasks/Conversion/`; the JMAP shape sits on top (`JmapTaskMapper`, `JmapTaskReader`, `JmapTaskWriter`). Do not build a parallel non-JMAP JSON schema for Tasks.

---

## Decision 4 — Lists and tags

**Decision:**

| Concept             | CalDAV / VTODO                                                                           | WGW app layer                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **List**            | VTODO-only CalDAV collection (`supported-calendar-component-set: VTODO`)                 | JMAP `TaskList` = `calendarinstances` row                                                                                                                           |
| **List membership** | Exactly **one** list per task (object lives in one collection; `maxTaskListsPerTask: 1`) | Move = a `taskListIds` patch in `Task/set` (CalDAV clients: WebDAV `MOVE`), **preserve `UID`**                                                                      |
| **Tags**            | `CATEGORIES` property on VTODO                                                           | Cross-list labels; sidebar filter                                                                                                                                   |
| **Tag taxonomy**    | Not a CalDAV concept                                                                     | Workspace/app table: canonical names, colors, autocomplete ([#149](https://github.com/WeGotWorkspace/wegotworkspace/issues/149) `icsProps` for unknown vendor tags) |

**Why:** Matches Things/Todoist single-list model and RFC 5545 `CATEGORIES` semantics. Tag colors and autocomplete are UX sugar, not interop requirements.

**Sabre implication:** CalDAV clients manage lists with `MKCALENDAR` / `PROPPATCH`. The web app uses `TaskList/set` (Decision 11).

---

## Decision 5 — Projects and shared lists

**Decision:** Projects (color, archive, deadline, members) = **separate CalDAV collections** on a **principal**, with RBAC via `calendarinstances.access` and CalDAV sharing — not a new URL tree.

**Paths:** `calendars/{principal}/{list-uri}/` (e.g. `calendars/users/alice/work/`). **Not** `/workspaces/{id}/tasks/...`.

**Why:** Consistent with existing CalDAV calendar sharing and Shared Drives ACL vocabulary (owner / member). Group principals follow the same pattern when [#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157) lands.

**Implication:** Shared group task lists appear in the Lists sidebar section with `myRights` from `TaskList/get`; ACL tests in [#163](https://github.com/WeGotWorkspace/wegotworkspace/issues/163).

---

## Decision 6 — Kanban and STATUS

**Decision:** Kanban columns map **1:1** to VTODO `STATUS`: `NEEDS-ACTION`, `IN-PROCESS`, `COMPLETED`, `CANCELLED`. Extra columns (e.g. “Review”, “Blocked”) require non-interop `X-` extensions.

**Why:** RFC 5545 defines exactly four task states. Custom columns trade UX flexibility for CalDAV client interop.

**JMAP implication:** the -07 `progress` string ↔ `STATUS`, and `percentComplete` ↔ `PERCENT-COMPLETE` (`JmapTaskMapper`). The app model keeps `workflowStatus` and an integer `progress`; `JmapTasksAdapter` maps them. Kanban is a **main-column view mode** ([#297](https://github.com/WeGotWorkspace/wegotworkspace/issues/297)), not a sidebar section or separate storage model.

---

## Decision 7 — Recurrence (JMAP model)

**Decision:** Master VTODO + `RRULE`; round-trip `recurrenceRules`, `excludedRecurrenceDates`, and `recurrenceOverrides` / RECURRENCE-ID per [#146](https://github.com/WeGotWorkspace/wegotworkspace/issues/146) — same pattern as Calendar [#139](https://github.com/WeGotWorkspace/wegotworkspace/issues/139).

**Rejected:** In-place master mutation on complete (Tasks.org / Nextcloud style — recompute next `DUE`, reset `STATUS` on same VTODO without overrides).

**Why:** Positions WGW for CalDAV client interop and future JMAP Tasks; clients that write RECURRENCE-ID overrides must not be clobbered.

**Implication:**

- `Task/get` returns **master + overrides** — no server-side instance expansion (client expands locally).
- Completing/skipping one occurrence = write a **recurrence override**, not mutate master dates in place.
- Reuse Calendar recurrence conversion helpers where possible.
- v0.9 may ship recurrence UI as **stretch** ([#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313)); architecture commits to this model regardless.

---

## Decision 8 — VTODO spec gaps

| Gap                    | Approach                                       | Interop                |
| ---------------------- | ---------------------------------------------- | ---------------------- |
| No native subtask tree | `RELATED-TO;RELTYPE=PARENT` (flat)             | Partial across clients |
| No checklist standard  | WGW structured data in `icsProps` or `X-WGW-*` | Non-interop            |
| `DUE` xor `DURATION`   | One per task, never both                       | RFC 5545               |

Document in conversion matrix when [#149](https://github.com/WeGotWorkspace/wegotworkspace/issues/149) lands.

---

## Decision 9 — Multi-VTODO `.ics` files

**Decision:** CalDAV may store multiple `VTODO` in one `.ics` (imports). JMAP maps one `Task` per VTODO.

| Scenario                            | `Task.id`                            |
| ----------------------------------- | ------------------------------------ |
| One VTODO per `.ics` (create path)  | `calendarobjects.uri` without `.ics` |
| Multiple VTODO in one `.ics` (read) | `{objectUri}#{vtodoUid}`             |

**Implication:** Create always writes a single-VTODO object; update/delete targets one component inside a multi-VTODO blob when needed ([#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)). A move of such a task is refused (`invalidProperties`).

---

## Decision 10 — Alerts (VALARM)

**Decision:** Task reminders = **VALARM** on VTODO. v0.9 ships alert **pickers + API persistence** ([#299](https://github.com/WeGotWorkspace/wegotworkspace/issues/299), [#147](https://github.com/WeGotWorkspace/wegotworkspace/issues/147)). In-app **delivery** deferred v1.0 ([#300](https://github.com/WeGotWorkspace/wegotworkspace/issues/300)–[#303](https://github.com/WeGotWorkspace/wegotworkspace/issues/303)).

---

## Decision 11 — Collection management

**Decision:** The web app creates, renames, recolours, shares and deletes task lists with `TaskList/set` ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170); REST CRUD from [#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157) before). `onDestroyRemoveTasks` deletes a list with tasks; without it the SetError is `taskListHasTask`. The Inbox and Team lists cannot be destroyed. CalDAV clients use `MKCALENDAR` / `PROPPATCH`.

REST-era detail: [`packages/api/docs/contacts/jmap-collection-crud.md`](../../packages/api/docs/contacts/jmap-collection-crud.md).

---

## Decision 12–13 — UI shell and sidebar

**Decision:** `tasks-core` uses the **Collection** workspace pattern (`WorkspaceApp` list + detail) — same as Notes/Mail. Reuse `AppSidebar`, `SidebarSection`, `WorkspaceUserFooter` from [notes-core](../../packages/apps/src/notes-core/README.md).

**Sidebar order (top → bottom):**

1. **States** — client-side views (`state:all`, `state:today`, `state:needs-action`, …)
2. **Tags** — cross-list `CATEGORIES` filter (`tag:{name}`); drag-assign like Notes
3. **Lists** — CalDAV `TaskList` scope (`list:{taskListId}`); personal + group-shared when [#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157)

**Single active view:** One mutually exclusive `view` key drives the list column (peer to Notes `all` / `nb:` / `tag:`). Combined state+list filters are post-v0.9.

**Kanban:** Optional main-column layout toggle — four columns = four `STATUS` values. Not a fourth sidebar section.

See [#296](https://github.com/WeGotWorkspace/wegotworkspace/issues/296), [#297](https://github.com/WeGotWorkspace/wegotworkspace/issues/297), [workspace-shells.md](../../packages/apps/docs/workspace-shells.md).

---

## Decision 14 — Offline

**Decision:** **Contacts-pattern** Dexie offline — **not** Notes dual-path (Yjs body + Dexie metadata).

**Why:** Tasks are structured entities (title, status, due, tags), not long-form documents. Whole-task CRUD fits the Contacts bootstrap → cache → outbox → reconnect flush model.

**Implementation ([#331](https://github.com/WeGotWorkspace/wegotworkspace/issues/331)):**

- Dexie domain block **40–49** in `offline-version-allocation.ts`
- Files in `lib/offline/tasks/`: `tasks-schema.ts`, `tasks-offline-store.ts`, `tasks-outbox-flush.ts`, `tasks-hybrid-operations.ts`, and `tasks-domain-contract.ts` for the shared store contract
- Snapshot: one request for up to 500 tasks (`TaskList/get` + `Task/query` + a back-referenced `Task/get`), then later `Task/query` + `Task/get` pages are packed into as few requests as `maxCallsInRequest` allows (`floor(maxCalls/2)` pages each). Every `Task/get` sends a `properties` list with only the fields the app keeps.
- Incremental sync: one request per round (`TaskList/changes` + `Task/changes` + back-referenced gets), so only changed tasks come down. `cannotCalculateChanges` or no stored state falls back to the snapshot.
- Outbox flush: the first queued write of each task goes in one batched `Task/set`, up to the first queued list write. Each row settles on its own result.
- Conflicts: the queued etag goes as `wgw:ifMatch`; `wgw:etagMismatch` opens the conflict dialog ([#161](https://github.com/WeGotWorkspace/wegotworkspace/issues/161)).

Guide: [offline-platform.md](../../packages/apps/docs/offline-platform.md).

---

## Decision 15 — Collaboration (phased)

| Tier             | Scope                                   | Mechanism                                                                                                             |
| ---------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **1 (v0.9)**     | Shared group task lists                 | JMAP push wakes a changes round, a backup poll runs while push is down, ETag conflict UX — **no Yjs for whole tasks** |
| **2 (optional)** | Rich-text description or live checklist | Yjs/RTC mesh per field room (reuse `docs-collab` stack) — **not** Notes body dual-path for metadata                   |

**Why tier 1 first:** Multi-user list editing needs eventual consistency and conflict handling, not character-level CRDT on task title/status.

---

## Decision 16 — Branding

**Decision:** Use existing **`tasks.svg`** and warm coral accent **`#ea8c72`** — **not** `reminders.svg`.

| Surface         | Wiring                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Icon            | `packages/apps/src/assets/app-icons/tasks.svg` → `/app-icons/tasks.svg`                                                                     |
| Accent          | `WORKSPACE_APP_ACCENT.tasks`, `--tasks-accent` in `tasks-workspace.css`                                                                     |
| PWA             | `public/manifests/tasks.webmanifest`, `workspace-pwa-head.ts` ([#305](https://github.com/WeGotWorkspace/wegotworkspace/issues/305) pattern) |
| Home / switcher | `WORKSPACE_APP_IDS` includes `tasks`                                                                                                        |

Only the **`/tasks`** route ships in v0.9. `workspace-app-icons.ts` may still list a future `reminders` icon asset — that is not a separate app surface.

---

## Decision 17 — Assignees

**Decision:** An assignee is a VTODO `ATTENDEE` (Epic [#2172](https://github.com/WeGotWorkspace/wegotworkspace/issues/2172); spec in [`.agents/specs/2172-task-assignees/`](../../.agents/specs/2172-task-assignees/)). There is no `X-WGW-ASSIGNEE`: Thunderbird and jtx Board show task attendees, and the converter already round-trips them.

| Topic                            | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Participant id                   | `u:<username>` for someone in the list audience whom the reader may see (by `X-WGW-USERNAME`, or by the email of such a person), `e:<lowercased email>` for any other address, `org` for the `ORGANIZER`. A reader may see themself, the list owners and their Team colleagues (`TaskListAudience::visibleTo`, the picker's rule; product owner, 2026-11-18), so reads differ per reader. On a read, other addresses are never looked up, so a task tells nobody whether an account exists. A `u:` id the reader may see reads with that person's own profile name and email, whatever the stored line says; any other `u:` reads as stored. Assigning the address of a list member the actor could not assign (a reader, or someone they share no Team with) is refused like a `u:` id, with 422 `invalid_participant`; an address of anyone outside the audience is stored as an external guest and never notified. Stable across reads, so a patch can add or remove one person (`participants/<id>`; `null` removes). Old positional ids (`att1`) in a patch are 422 `stale_participant_id`. Over JMAP, both refusals are the SetError `invalidParticipant` on `participants`. |
| Stored form                      | The server writes an assignee as `ATTENDEE;CN=…;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=…;X-WGW-USERNAME=<username>:mailto:<email>`, with the name and address from the profile. Lines another client wrote stay byte-identical on unrelated edits (in-place patcher, #1392).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Who can be assigned              | `TaskListAudience`: the owner, the members of an owning Team and every visible sharee (Team grants expanded, hidden grants and disabled accounts left out). Only people with **write** access, so the assignee can tick the task off, and (like the picker) only the actor, the list owner, or someone the actor shares a Team with. JMAP `Task/set` and MCP reject any other newly added assignee (`invalidParticipant` / 422 `invalid_participant`) with one fixed sentence that names nobody; attendees a task already has are not re-checked within its list. A `Task/set` or MCP move to another list drops the assignees outside the target audience, with their name and address; an `e:` address of someone in that audience stays, and reads as them, only when the mover could assign them there. An ICS import drops `X-WGW-USERNAME`. CalDAV never rejects an `ATTENDEE`.                                                                                                                                                                                                                                                                                              |
| Organizer                        | Product owner, 2026-11-18. When a JMAP `Task/set` or MCP write (so also the web app) adds an attendee to a task with no `ORGANIZER`, the server sets `ORGANIZER` to the acting user (profile email, or the username without one; `CN` = display name; always a person, never a Team). An edit that adds nobody names no organizer. A CalDAV PUT with no stored `ORGANIZER` is stored as sent. Once stored, from any client, the `ORGANIZER` stays: a `Task/set` or MCP write cannot add or replace it (`invalidParticipant` / 422 `invalid_participant`), an update without `participants` keeps it, and a CalDAV PUT gets the stored line back (`TaskOrganizerPinPlugin`: same `UID` and `RECURRENCE-ID`, or else on the incoming master), sets `$modified` so no `ETag` is sent, and is never refused. A `Task/set` or MCP move to a list whose audience the organizer is not in makes the mover the organizer; a CalDAV `MOVE` changes nothing. It only records who assigned first: RFC 5546 defines iTIP for VTODO, but Sabre does not run it, and we deliberately send no iTIP and track no per-person progress.                                                              |
| Native clients and the organizer | Checked against the client code, not on a device. **Thunderbird 158** (CalDAV calendars always report scheduling support): when the `ORGANIZER` is not one of your addresses and you are an `ATTENDEE`, the task is an invitation. Opening it shows a read-only summary with Accept/Decline instead of the editor; ticking it off, progress and priority from the task list still work. Everyone who is not an attendee edits as before. Our server announces `calendar-auto-schedule`, so Thunderbird sends no invitation mail itself; an Accept/Decline is a normal PUT of `PARTSTAT`. **jtx Board** decides read-only from the collection only and has no invitation handling, so a non-organizer edits as before. **Apple Reminders** shows no attendees; whether it keeps the `ORGANIZER` and `ATTENDEE` lines on its own edit needs a device capture.                                                                                                                                                                                                                                                                                                                        |
| Picker                           | `GET /api/v1/tasks/tasklists/{id}/members` (REST; stays after #3170), callable by people who can edit the list. It returns `TaskListAudience::visibleTo` for the caller: the caller, the owners and the people the caller shares a Team with (#1915), read-only members included, each with their access.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Change set                       | `TaskChangeSet::between(before, after)` is a pure diff. `TaskChangeReactions` runs it after every JMAP `Task/set`, MCP and CalDAV task write (`TaskChangeObserverPlugin` for CalDAV `PUT`/`DELETE`, 2xx only). Epic #2173's activity log reads the same set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Notification                     | `tasks.assigned` to each newly added `u:` assignee with write access, minus the actor; supersede per task and assignee; nothing on unassign; rate limited per actor, per recipient and per pair (`TaskAssignedRateLimiter`). See [suite-notify.md](suite-notify.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Assigned to me                   | A client-side view (`state:assigned-to-me`) over the cross-list task set: participant id `u:<me>`, or an `e:` attendee with the viewer's email (never a `u:` id of someone else); open tasks only; it ignores lists hidden in the sidebar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

**Why ATTENDEE and not a WGW property:** the assignment then shows in the native clients that display task attendees. Apple Reminders shows none; whether it keeps the lines on its own edit still needs a device capture (see the native clients row).

---

## Decision 18 — Task threads

A task has a thread: comments, replies, reactions and, later, an activity log. It is built on the shared thread service ([threads.md](threads.md)) with `task` as the subject type (Epic #2173). Decision 17 is #2172's (assignees).

- **API.** JMAP `ThreadEntry` with `subjectType` `task` and the task id as `subjectId` (#3224, [threads.md](threads.md#api-one-jmap-model-3224)). The task is found the same way `Task/get` finds it (`TaskRepository::locate`), so whoever cannot read the task cannot read its thread.
- **Who.** Read access to the list reads the thread. Commenting, replying, reacting, and editing or deleting your own comments need write access (`canPost`).
- **The history belongs to the list.** A thread is keyed on the list's calendarid plus the task UID. Any move, through `Task/set` (the web app), MCP or a CalDAV `MOVE`, writes "moved here" under the new key, and the old entries stay with the old list's audience. A delete deletes nothing: the entries come back if the same UID is written to that list again. A CalDAV `DELETE` followed by a `PUT` elsewhere counts as a delete plus a new task.
- **Storage.** One VJOURNAL per entry in the list owner's DAV-hidden `task-threads` pool (kind `thread_pool`), indexed in `thread_index`. Only the owner deleting the list removes its entries; a sharee's delete only dismisses their copy.
- **Native clients** never see threads. They are web-only (Known limitations).

---

## UI architecture

`tasks-core` mirrors the **Notes collection shell** — reuse layout and sidebar primitives; do not invent a new workspace layout. Blueprint: [notes-core/README.md](../../packages/apps/src/notes-core/README.md). Shell pattern: [workspace-shells.md](../../packages/apps/docs/workspace-shells.md) (Collection = list + detail + mobile back).

### Shell and component reuse

| Layer          | Notes reference                                        | Tasks equivalent                                                                                  |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Layout         | `WorkspaceApp`                                         | Same — list + detail panes                                                                        |
| Sidebar chrome | `AppSidebar`, `SidebarSection`, `WorkspaceUserFooter`  | Same imports as [notes-workspace.tsx](../../packages/apps/src/notes-core/src/notes-workspace.tsx) |
| Sidebar model  | `useNotesSidebarModel`                                 | `useTasksSidebarModel` — `MenuItemProps[]` per section                                            |
| Controllers    | `useNotesShell` / `useNotesList` / `useNotesMutations` | `useTasksShell` / `useTasksList` / `useTasksMutations`                                            |

Mock-tier Storybook ([#298](https://github.com/WeGotWorkspace/wegotworkspace/issues/298)) should render all three sidebar sections before live API.

### Sidebar (top → bottom)

```text
AppSidebar
├── [primary CTA: New task]
├── SidebarSection — States
├── SidebarSection — Tags          (title: "Tags")
└── SidebarSection — Lists         (title: "Lists")
    ├── Personal lists
    └── Shared / group lists       (when #157 sharing ships)
```

#### States (client-side views — not CalDAV collections)

Cross-list filters; map to a **`view` query / route segment** like Notes `all` / `starred` / `archive`.

| State item                                        | Filter logic                                      | Protocol tie-in                                   |
| ------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------- |
| All active                                        | `STATUS !== COMPLETED && !== CANCELLED` (default) | Client filter across loaded tasks                 |
| Today / Upcoming / Overdue                        | `DUE` date windows                                | Client filter                                     |
| Needs action / In process / Completed / Cancelled | `workflowStatus` ↔ `STATUS`                       | Kanban-aligned filters, not extra storage columns |

View keys: `state:all`, `state:today`, `state:upcoming`, `state:overdue`, `state:needs-action`, `state:in-process`, `state:completed`, `state:cancelled`.

#### Tags (cross-list — `CATEGORIES`)

Same UX as Notes tags ([use-notes-sidebar-model.tsx](../../packages/apps/src/notes-core/src/use-notes-sidebar-model.tsx) `tagSidebarItems`):

- Sidebar item per tag; selecting filters tasks **across all lists** where `categories` includes the tag.
- Drag-drop onto a tag row assigns `CATEGORIES` (like Notes `assignTagToNotes`).
- Canonical tag colors / autocomplete from the workspace/app table (Decision 4).

View keys: `tag:{name}`

#### Lists (CalDAV collections)

Same UX as Notes **notebooks** (`notebookSidebarItems`):

- One sidebar item per `TaskList` (VTODO-only CalDAV calendar).
- Selecting a list scopes the list column to the cached tasks of that list (`taskListId`).
- Drag-drop onto a list row moves the task with a `taskListIds` patch in `Task/set` (preserve `UID`).
- Group / shared lists in the same section (or “Shared” sub-heading) when [#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157) lands; badge or indent for non-owned lists (`myRights` read-only vs read-write).

View keys: `list:{taskListId}`

### Single active view

Like Notes, **one** sidebar selection drives the list column at a time. States, tags, and lists are peers — not combined filters in v0.9.

### Main column

- **Default:** list + detail panes (Collection pattern).
- **Kanban (optional v0.9 / follow-up):** alternate **main-column layout** when viewing a list or certain states — four columns = four `STATUS` values. Not a fourth sidebar section.
- **Detail pane:** status, priority, due date, tags, subtasks, “Remind me” picker ([#299](https://github.com/WeGotWorkspace/wegotworkspace/issues/299)).

### Branding and theme

Use existing [tasks.svg](../../packages/apps/src/assets/app-icons/tasks.svg) — circle + checkmark; `--wai-bg` **`#ea8c72`** (coral), `--wai-fg` ink. Public copy: `/app-icons/tasks.svg`. Inline markup already in `WORKSPACE_FUTURE_APP_ICON_INLINE.tasks` — promote to `WORKSPACE_APP_ICON_INLINE` when wiring.

| Surface | Action                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSS     | `tasks-workspace.css`: `--tasks-accent: #ea8c72`, mirror Notes sidebar/button tokens                                                                                        |
| Accents | `WORKSPACE_APP_ACCENT.tasks = "#ea8c72"` in [workspace-app-icons.ts](../../packages/apps/src/lib/workspace-app-icons.ts)                                                    |
| PWA     | `public/manifests/tasks.webmanifest` (`theme_color` / `background_color` `#ea8c72`); register in [workspace-pwa-head.ts](../../packages/apps/src/lib/workspace-pwa-head.ts) |
| Icons   | Run `generate-pwa-icons.mjs` for `tasks-180.png` ([#305](https://github.com/WeGotWorkspace/wegotworkspace/issues/305) pattern)                                              |

**Do not** use Calendar or Reminders icons/colors for the Tasks app surface.

---

## Offline and collaboration

### Why Tasks ≠ Notes offline shape

|                  | Notes                                                                                                           | Tasks                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Primary artifact | Long-form **markdown body** (`DESCRIPTION`) + metadata (`SUMMARY`, `CATEGORIES`, notebook, archive)             | Structured **entity** (title, status, due, tags, list)                                                                 |
| Offline path     | **Dual-path:** Dexie working set (metadata) + UID-keyed y-indexeddb crash buffer (Yjs body)                     | **Single-path:** whole task record like **Contacts**                                                                   |
| Transport        | Live inbound: `POST /jmap` `Note/changes`; body persist: `PATCH /notes/items/{uid}` + `If-Match`; metadata same | `POST /jmap`: snapshot, `TaskList/changes` + `Task/changes` round, batched `Task/set` with `wgw:ifMatch` (Decision 14) |
| Stars            | Notes stars table (not Drive `/files/star`)                                                                     | —                                                                                                                      |

Tasks follow the **[Contacts offline reference](../../packages/apps/docs/offline-platform.md)** (bootstrap → cache → outbox → reconnect flush), not Notes dual-path — unless a field needs document-style CRDT (tier 2 below).

### Tier 1 — Offline + shared-list sync (v0.9)

**Offline (personal + cached shared lists):**

- Claim Dexie block **`tasks: 40–49`** in `offline-version-allocation.ts` (next free after drive 30–39).
- Plugin layout mirrors Contacts, in `lib/offline/tasks/`: `tasks-schema.ts`, `tasks-offline-store.ts`, `tasks-outbox-flush.ts`, `tasks-hybrid-operations.ts`; `use-tasks-api.ts` wires hybrid bootstrap + pending/failed sync indicators.
- Cache task lists + items for sidebar/list column; outbox coalesces creates, updates, moves and deletes while offline, and the flush sends them as `Task/set`.
- **Conflict model:** per-task etag as `wgw:ifMatch` ([#161](https://github.com/WeGotWorkspace/wegotworkspace/issues/161)) + conflict dialog on `wgw:etagMismatch` — **not** Yjs CRDT for task fields.
- **Incremental sync (online):** one JMAP request per round, `TaskList/changes` + `Task/changes` with back-referenced gets ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)). The REST `/tasks/items/changes` from [#158](https://github.com/WeGotWorkspace/wegotworkspace/issues/158) was never built and is dropped.

Tracked in [#331](https://github.com/WeGotWorkspace/wegotworkspace/issues/331). [#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313) v0.9 DoD does not yet list Tasks offline — architecture commits to Contacts parity; schedule as v0.9 stretch after [#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134) lands.

**Multi-user shared lists (tier 1 — sufficient for v0.9):**

- Not live cursors; **eventual consistency** when teammates edit the same list:
  - Online: a JMAP push wakes one changes round; a backup poll runs while push is down
  - Offline edits queue in outbox; flush on reconnect
  - Conflicts: ETag mismatch → user-facing retry/discard (Contacts pattern)
- Depends on shared task lists ([#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157)); personal-list offline works without sharing.

### Tier 2 — Yjs / RTC mesh (optional)

Docs collab ([collab-hooks.md](../../.agents/skills/workspace/collab-hooks.md)) is Yjs + TipTap + `/files/collaboration` + RTC mesh. Notes reuse the mesh but persist with `PATCH /notes/items/{uid}` (room = VJOURNAL UID) — not `/files/collaboration`. Reuse **only** for rich-text fields — do not mount `useDocsCollab` for the whole task record.

| Field                                    | Tier 1 (JMAP + offline)      | Tier 2 (Yjs)                                            |
| ---------------------------------------- | ---------------------------- | ------------------------------------------------------- |
| Title, status, due, priority, tags, list | ✅                           | ❌ overkill                                             |
| Plain-text description                   | ✅ patch coalesced in outbox | optional                                                |
| Rich-text description (TipTap)           | —                            | ✅ one collab room per task                             |
| Structured checklist (checkboxes)        | ✅ `Task/set` patch          | optional Y.Map room if live multi-user checklist needed |

---

## Property mapping (VTODO ↔ JMAP Task)

Native fields map to the -07 JMAP `Task` (`JmapTaskMapper`). Unmapped VTODO properties stay in the stored ICS: writes patch the VTODO in place (#1392). `icsProps` ([#149](https://github.com/WeGotWorkspace/wegotworkspace/issues/149)) is not sent over JMAP.

| VTODO (RFC 5545)                   | JMAP field                                                          | Notes                                                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UID`                              | stable id component                                                 | With composite id for multi-VTODO                                                                                                                                                                         |
| `SUMMARY`                          | `title`                                                             |                                                                                                                                                                                                           |
| `DESCRIPTION`                      | `description`                                                       | Plain text v0.9                                                                                                                                                                                           |
| `DTSTART`                          | `start`                                                             |                                                                                                                                                                                                           |
| `DUE`                              | `due`                                                               | Mutually exclusive with `DURATION`                                                                                                                                                                        |
| `DURATION`                         | `duration`                                                          | Not with `DUE`                                                                                                                                                                                            |
| `COMPLETED`                        | `completed`                                                         |                                                                                                                                                                                                           |
| `STATUS`                           | `progress` (string)                                                 | Four stored values; `failed` is stored as `CANCELLED` (deviation from -07)                                                                                                                                |
| `PERCENT-COMPLETE`                 | `percentComplete`                                                   | Integer                                                                                                                                                                                                   |
| `PRIORITY`                         | `priority`                                                          | 0–9                                                                                                                                                                                                       |
| `CATEGORIES`                       | `keywords`                                                          | Tags, shared on the list (-07 §4.2 has them per user)                                                                                                                                                     |
| `CLASS`                            | `privacy`                                                           | public/private mapping                                                                                                                                                                                    |
| `RRULE`, `EXDATE`, `RECURRENCE-ID` | `recurrenceRules`, `excludedRecurrenceDates`, `recurrenceOverrides` | [#146](https://github.com/WeGotWorkspace/wegotworkspace/issues/146)                                                                                                                                       |
| `VALARM`                           | `alerts`                                                            | [#147](https://github.com/WeGotWorkspace/wegotworkspace/issues/147)                                                                                                                                       |
| `ORGANIZER`, `ATTENDEE`            | `participants` (`org`, `u:<username>`, `e:<email>`)                 | Assignees are attendees; the server adds `X-WGW-USERNAME`, sets `ORGANIZER` to the first assigner and keeps it fixed (Decision 17, [#2172](https://github.com/WeGotWorkspace/wegotworkspace/issues/2172)) |
| `RELATED-TO;RELTYPE=PARENT`        | (app subtask link)                                                  | Flat hierarchy                                                                                                                                                                                            |
| `RELATED-TO` (other)               | `icsProps` or related field                                         |                                                                                                                                                                                                           |
| Unknown / `X-*`                    | — (kept in the stored ICS)                                          | Round-trip preservation                                                                                                                                                                                   |
| WGW checklist                      | `icsProps` or `X-WGW-CHECKLIST`                                     | Non-interop                                                                                                                                                                                               |

Full matrix (REST field names): [`packages/api/docs/tasks/ics-jmap-task-conversion-matrix.md`](../../packages/api/docs/tasks/ics-jmap-task-conversion-matrix.md) (with [#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)). The REST → JMAP renames are in `JmapTaskMapper`.

---

## CalDAV collection structure

```
/calendars/{username}/           ← calendar-home-set (AppCalendarRoot)
/calendars/{username}/{list-uri}/   ← TaskList (VTODO-only collection)
/calendars/{username}/{list-uri}/{object}.ics   ← VTODO resource(s)
```

- **Principal:** `principals/users/{username}` today; group principals when sharing lands.
- **ACL:** `calendarinstances.access` (1=owner, 2=read, 3=read-write); CalDAV sharing plugin.
- **App API:** `POST /api/v1/jmap` with `urn:ietf:params:jmap:tasks` ([#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)). The web app uses JMAP. The REST list, item and capabilities routes are gone (#3170 chunk F); REST stays for import (`/tasks/items/import`), live text (`/tasks/items/{id}/text`) and the members picker (`/tasks/tasklists/{id}/members`).

**Installer note:** Fresh installs seed VEVENT calendars (`default`, `home`, `work`) plus one VTODO-only task list, `inbox`, named "Personal" (an existing task list keeps its name, and no `tasks-home` or `tasks-work` is created). Upgrade path:

- `2026_07_07_000130_wgw_provision_inbox_task_lists` — Inbox for existing users
- `2026_07_07_000140_wgw_migrate_default_mixed_calendar_vtodos` — move VTODOs from mixed `default` → `inbox`, strip VTODO from `default`
- `2026_07_07_000150_wgw_provision_user_calendar_collections` — home/work VEVENT + tasks-home/tasks-work VTODO + group VEVENT calendars

Artisan (idempotent): `wgw:tasks:migrate-default-vtodos`, `wgw:calendars:provision-collections`, `wgw:tasks:provision-inbox`.

**Calendar app constraint (roadmap):** new calendar creation must remain VEVENT-only; do not expose VTODO-capable collections in the calendar UI.

**Synctoken / changes:** Per-collection `calendarchanges` + `synctoken` — same as Calendar ([jmap-sync-rest-mapping.md](../../packages/api/docs/contacts/jmap-sync-rest-mapping.md)). The JMAP account state that `TaskList` and `Task` share is a composite of these synctokens; per-task rows for `Task/changes` live in `jmap_task_states`. `Task/query` reads the stored per-task values in `task_query_rows` instead of the VTODOs (#3304).

---

## Known limitations

- **Apple Reminders.app** — syncs over CalDAV for non-iCloud lists; no subtasks, tags or sections there (Decision 2).
- **Kanban** — four columns max without non-interop `X-` columns (Decision 6).
- **Subtasks / checklists** — partial or non-interop (Decision 8).
- **Non-interop extensions** — custom Kanban columns, WGW checklists, and `X-WGW-*` / unmapped `icsProps` may not round-trip to third-party CalDAV clients (Decisions 6, 8).
- **Mixed default calendar** — resolved by migration `2026_07_07_000140_wgw_migrate_default_mixed_calendar_vtodos` ([#332](https://github.com/WeGotWorkspace/wegotworkspace/issues/332))
- **Recurrence UI** — may be v0.9 stretch; storage model still JMAP overrides (Decision 7).
- **Single sidebar view** — no combined state + list filter in v0.9.
- **Task threads are web-only** — comments live in a DAV-hidden pool, so CalDAV clients do not show them (Decision 18).
- **Tasks offline** — architecture committed ([#331](https://github.com/WeGotWorkspace/wegotworkspace/issues/331)); v0.9 scheduling per [#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313).
- **Tier-2 Yjs collab** — only if rich description editor ships (Decision 15).
- **JMAP deviations from -07** — `keywords` are shared on the list, not per user; `failed` reads back as `cancelled` (Decision 3).
- **Assignees from native clients** — an `ATTENDEE` a CalDAV client adds is stored and shown, but a person who is not an account here, or who cannot edit the list, is never notified (Decision 17).
- **Due time zones** — the Tasks UI has no time zone picker yet: it saves every due time as floating wall-clock time (`timeZone: null`). A due with a zone (set by another CalDAV client or the API) shows its wall time without the zone, and editing its date, time or All day makes it floating. The API and the ICS mapping still read and write zones ([#1945](https://github.com/WeGotWorkspace/wegotworkspace/issues/1945)).

---

## GitHub cross-reference

| Topic                                      | Issue                                                                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture doc (this file)               | [#330](https://github.com/WeGotWorkspace/wegotworkspace/issues/330)                                                                                                                            |
| Tasks REST API (before JMAP)               | [#134](https://github.com/WeGotWorkspace/wegotworkspace/issues/134)                                                                                                                            |
| Tasks app speaks JMAP                      | [#3170](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/3170)                                                                                                                          |
| Recurrence                                 | [#146](https://github.com/WeGotWorkspace/wegotworkspace/issues/146)                                                                                                                            |
| VALARM / alerts                            | [#147](https://github.com/WeGotWorkspace/wegotworkspace/issues/147)                                                                                                                            |
| Assignees                                  | [#148](https://github.com/WeGotWorkspace/wegotworkspace/issues/148)                                                                                                                            |
| `icsProps`                                 | [#149](https://github.com/WeGotWorkspace/wegotworkspace/issues/149)                                                                                                                            |
| TZID / all-day                             | [#150](https://github.com/WeGotWorkspace/wegotworkspace/issues/150)                                                                                                                            |
| Collection CRUD / sharing                  | [#157](https://github.com/WeGotWorkspace/wegotworkspace/issues/157)                                                                                                                            |
| Incremental sync (REST; replaced by #3170) | [#158](https://github.com/WeGotWorkspace/wegotworkspace/issues/158)                                                                                                                            |
| ETag concurrency                           | [#161](https://github.com/WeGotWorkspace/wegotworkspace/issues/161)                                                                                                                            |
| tasks-core shell                           | [#296](https://github.com/WeGotWorkspace/wegotworkspace/issues/296)                                                                                                                            |
| Task CRUD UI                               | [#297](https://github.com/WeGotWorkspace/wegotworkspace/issues/297)                                                                                                                            |
| Storybook                                  | [#298](https://github.com/WeGotWorkspace/wegotworkspace/issues/298)                                                                                                                            |
| Remind me picker                           | [#299](https://github.com/WeGotWorkspace/wegotworkspace/issues/299)                                                                                                                            |
| Offline                                    | [#331](https://github.com/WeGotWorkspace/wegotworkspace/issues/331)                                                                                                                            |
| Installer calendar split                   | [#332](https://github.com/WeGotWorkspace/wegotworkspace/issues/332)                                                                                                                            |
| v0.9 release packing                       | [milestone:v0.9](https://github.com/WeGotWorkspace/wegotworkspace/issues?q=is%3Aissue+milestone%3Av0.9) (former checklist [#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313)) |

**Execution order:** Tasks API + app before Calendar ([#313](https://github.com/WeGotWorkspace/wegotworkspace/issues/313) comment 2026-07-06).

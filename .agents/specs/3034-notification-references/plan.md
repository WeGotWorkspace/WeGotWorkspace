# Notifications point to their source instead of copying its text

Derived from [spec.md](./spec.md). Chunk layout for parallel or sequential implementation.

## Goal

Stop storing source text on `notifications` rows. Rows keep references; a per-kind resolver rebuilds the same `data` keys at read time and at push time, as the recipient may see them. Gone or hidden sources show a neutral line. See spec.md, sections 3 to 7.

## Budget

Draws from the inbox GET and the VAPID sweep run: at most 30 queries for a 100-row inbox mixing every kind (today 2), and one batched resolve per sweep run. Displaces the stored copies of titles, names, comment and message excerpts and locations in `notifications.title`, `notifications.body` and `notifications.data`.

## Non-goals

- See spec.md, Non-goals.

## What exists

- The listener stores deny-listed event data and a formatted title and body. `path: packages/api/app/Events/NotifyListener.php:144` (`factsFromEventData`), `:148` (`copyForWrite`), `:156` (supersede), `:175` (create).
- The deny-list keeps any key a producer adds. `path: packages/api/app/Services/Notify/NotificationCopyFormatter.php:79`
- Reads ignore the `title`/`body` columns when `data` is set. `path: packages/api/app/Services/Notify/NotificationCopyFormatter.php:21`
- The inbox reads the newest 100 rows and serializes each row separately. `path: packages/api/app/Services/Notify/NotificationInboxService.php:31`, `:157`
- Web Push formats at send time and also sends `data`. `path: packages/api/app/Services/Notify/VapidPushService.php:309`, `:344`
- The service worker words the OS notification from `data`, and falls back to title/body without it. `path: packages/apps/src/sw.ts:132`
- The client words the bell row from `data`, and falls back to `title`/`body` when `data` is empty. `path: packages/apps/src/notifications-core/src/format-notification-copy.ts:56`, `:61`
- The client reads `data.path` to mark a row read when its doc is open. `path: packages/apps/src/lib/notifications/notification-consume-match.ts:51`
- Someone from outside never gets `data.path`. `path: packages/api/app/Services/Notify/ExternalNotifications.php:54`
- The file access sweep selects rows by `data->path`. `path: packages/api/app/Services/Notify/NotificationAccessSweep.php:40`
- `event_id` is a fresh ULID per in-process event, not a source id. `path: packages/api/app/Events/WorkspaceEvent.php:55`
- `chat.message_posted` stores the message id only in `tag`. `path: packages/api/app/Services/Chat/ChatMessagePostedNotify.php:62`
- Task thread mentions do not pass the entry id to the notifier. `path: packages/api/app/Services/Threads/ThreadRepository.php:116`, `packages/api/app/Services/Threads/ThreadNotifier.php:53`
- Docs mentions do not pass the comment id. `path: packages/api/app/Services/Docs/DocsThreadEventEmitter.php:105`
- The Docs link falls back to `?file=<path>`. `path: packages/api/app/Services/Notify/DocsThreadActivityNotify.php:118`
- Access-aware reads exist for each source: chat channels the reader can open `path: packages/api/app/Services/Chat/ChatChannelRepository.php:536` (`accessibleChatInstances`); files `path: packages/api/app/Services/Drive/DriveShareAuthorizer.php:51`; tasks `path: packages/api/app/Services/Tasks/TaskRepository.php:184`; task threads `path: packages/api/app/Services/Tasks/Threads/TaskThreadSubject.php:49`.
- File nodes resolve by node id and in bulk by storage key. `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:94`, `:116`
- `ChatMessageRepository::getByIds` loads every message of the channel, so it is too heavy for the bell. `path: packages/api/app/Services/Chat/ChatMessageRepository.php:125`, `:476`
- `title` is `NOT NULL`. `path: packages/api/database/migrations/wgw/2026_09_12_000390_wgw_create_notifications.php:19`
- The architecture doc recommends keeping formatted facts on the row. `path: docs/architecture/suite-notify.md:152`
- No email digest, MCP tool or JMAP method reads notifications; JMAP push carries only a marker. `cmd: grep -rln "NotificationInboxService\|Notification::query" packages/api/app` lists only the model, the listener, the notify services (inbox, VAPID and urgent push, the sweeps), `NotificationsController` and the chat read-marker controller. `path: packages/api/app/Services/Jmap/Push/Sources/InboxPushSource.php:27`

## Considered

Considered: the existing `NotificationCopyFormatter` and client `formatNotificationCopy` (kept: the resolver feeds them the same `data` keys, so wording and time zones stay as they are), and moving all wording to the server and sending only `title`/`body` (rejected: the service worker and bell word times in the device's time zone from `data`, and the mentions view and chat grouping read `data` keys). Also considered: encrypting the text columns instead of removing them (rejected for this issue: Epic #3030 wants fewer copies first), hiding rows whose source is gone (rejected, see spec Decision 5), and reusing `ChatMessageRepository::getByIds` for chat (rejected: whole-channel scan).

## Affected packages

- packages/api
- packages/apps (tests only)
- docs

## Dependencies

1. Chunk A (read-time framework, #3114) first. Rows written before chunk B still carry text facts, and some of them already carry ids (`channelUri`, `threadId`, `uid`, `taskId`). A source handles a row only when it has the references that find its source (not the actor) and none of its text keys; every other row is served from its stored facts, so main keeps working.
2. Chunks B1 to B4 (write path per kind) after A, in parallel with each other.
3. Chunk C (access sweep) lands with B2, in the same PR: B2 stops storing `data.path`, so the sweep must match `data->nodeId` from that moment. Until D has rewritten the old rows, the sweep keeps its `data->path` match as well: old rows are served from their stored text without a read-time check, so a revoke must still delete them.
4. Chunk D (migration of existing rows) after all B chunks and C.
5. Chunk E (docs) after D.
6. Chunk V last.

## Open decisions

Decided on 2026-12-24, each as recommended; see spec.md, "Decisions".

- [x] Q1 Neutral line wording (decided: the kind's default title, no body). Blocks `a-resolver-read-path`.
- [x] Q2 Existing rows: rewrite, delete, or age out (decided: rewrite in place, one-way). Blocks `d-migrate-rows`.
- [x] Q3 Keep dates, statuses, counts and the external email as stored facts (decided: keep). Blocks `b3-calendar`.
- [x] Q4 Resolve display names at read time (decided: yes). Blocks `b1-chat-meet`, `b2-docs-sheets`, `b3-calendar`, `b4-tasks-collections`.
- [x] Q5 Unseen source: neutral line or hide (decided: neutral line). Blocks `a-resolver-read-path`.

## Invariants

- A live source shows the same bell text as today for every kind. A wrong resolver changes the words or loses the time zone. Proof: `path: packages/api/tests/Feature/Notify/NotificationSourceResolverTest.php` assertion `test_every_kind_resolves_to_the_same_copy_as_the_stored_facts` (new, one case per kind, compares against today's `NotificationCopyFormatter` output from the old facts), and `path: packages/apps/src/notifications-core/src/format-notification-copy.test.ts` (unchanged, must stay green).
- Web Push carries the same title, body and `data` as today for a live source. A wrong change sends the neutral line or no facts. Proof: `path: packages/api/tests/Feature/Notify/VapidPushTest.php` assertion `test_vapid_payload_formats_from_structured_data`.
- Someone from outside never receives a path. A wrong order (resolve after the external filter) leaks the folder path. Proof: `path: packages/api/tests/Feature/Notify/GuestBellTest.php` assertion `test_a_guest_reply_row_carries_no_path`.
- A recipient who lost access sees no text from the source. A resolver that reads without the recipient's access leaks it. Proof: `path: packages/api/tests/Feature/Notify/NotificationSourceResolverTest.php` assertion `test_a_source_the_reader_cannot_see_shows_the_neutral_line` (new; chat roster removal, file share revoked, task list unshared, calendar unshared).
- A Team leave still deletes that Team's rows. Proof: `path: packages/api/tests/Feature/Teams/Removal/MemberRemovalNotificationsTest.php` assertion `test_nothing_about_the_team_reaches_c_after_removal`.
- A revoked file share still deletes the rows of readers who lost the file (chunk C). A sweep still matching on `data->path` deletes nothing. Proof: `path: packages/api/tests/Feature/Notify/GuestBellTest.php` assertion `test_revoking_the_share_clears_the_rows_about_it`.
- No row holds source text after any producer runs (chunks B1 to B4). A producer that adds a text key stores it again. Proof: `path: packages/api/tests/Feature/Notify/NotificationRowsHoldNoSourceTextTest.php` assertion `test_no_row_contains_the_sentinel` (new: every producer gets a sentinel string in every text input; every column of every row is searched).
- The inbox stays within its query budget. A per-row lookup or a per-subject access check multiplies queries by 100. Proof: `path: packages/api/tests/Feature/Notify/NotificationInboxQueryBudgetTest.php` assertion `test_a_mixed_inbox_of_100_rows_stays_within_its_query_budget` (added in chunk A; each B chunk tags its real source there and uses rows about distinct subjects).
- Dedupe, supersede and clear behave as today. Proof: `path: packages/api/tests/Feature/Notify/CalendarInviteNotifyTest.php` assertions `test_reschedule_supersedes_same_dedupe_row`, `test_cancel_clears_tray_invite_row`.
- After chunk A, main works without the B chunks: rows with text facts are served as today. Proof: `cmd: pnpm test:api-done-gate`.
- A row that still holds its text facts is served from them, even when it also carries ids. A source that keys off an id alone sends old rows to the neutral line. Proof: `path: packages/api/tests/Feature/Notify/NotificationViewsTest.php` assertion `test_a_row_without_references_is_served_as_today` (chunk A); each B chunk adds a case with an old row of its kind.
- After chunk D, no existing row holds text. Proof: `path: packages/api/tests/Feature/Notify/NotificationReferencesMigrationTest.php` assertion `test_migration_leaves_only_references_and_the_neutral_title` (new).

## Chunks

### Chunk A: Read-time framework (#3114)

- **id:** `a-resolver-read-path`
- **Skill:** api, security, testing
- **Inputs:** read paths format from `data` — `path: packages/api/app/Services/Notify/NotificationInboxService.php:157`, `packages/api/app/Services/Notify/VapidPushService.php:309`, `packages/api/app/Services/Notify/UrgentPushService.php:85`; access-aware reads per source — see What exists.
- **Done when:** a `NotificationSource` contract (kinds, `handles`, batched `resolve` as the reader) and `NotificationViews`, which every serialize path uses (inbox list and ack, VAPID, urgent push); null or a missing entry resolves to `data: null`, the neutral title and `body: null`; a throwing source yields the neutral line for that row only and logs `notification_source_failed` at error level; a row no source handles is served as today; query budget test passes; OpenAPI `Notification.data` description updated. The real sources per kind come with their B chunk.
- **Verify with:** `pnpm test:api-done-gate`; `vendor/bin/phpunit tests/Feature/Notify`
- **Parallel with:** none

### Chunk B1: Chat and Meet write path

- **id:** `b1-chat-meet`
- **Skill:** api, testing
- **Inputs:** chat facts and the id in `tag` — `path: packages/api/app/Services/Chat/ChatMessagePostedNotify.php:51`, `:62`; room name added by the caller — `path: packages/api/app/Services/Meet/MeetReservationService.php:228`.
- **Done when:** per-kind allow-list stores only the references in spec.md section 2 for `chat.message_posted`, `chat.mentioned` and `meet.started`; `messageId` stored for both chat kinds; a `NotificationSource` for these kinds is tagged; `title` is the neutral line and `body` null; sentinel test covers these producers; feature tests with a real source show the same inbox and push text as before, and the neutral line after the message is deleted and after the reader leaves the channel, including a calendar attendee of `meet.started` who is not on the roster.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/ChatMessagePostedNotifyTest.php tests/Feature/Notify/ChatMentionedNotifyTest.php tests/Feature/Notify/MeetStartedNotifyTest.php tests/Feature/Notify/NotificationRowsHoldNoSourceTextTest.php`
- **Parallel with:** `b2-docs-sheets`, `b3-calendar`, `b4-tasks-collections`

### Chunk B2: Docs and Sheets write path

- **id:** `b2-docs-sheets`
- **Skill:** api, security, testing
- **Inputs:** path and snippet stored — `path: packages/api/app/Services/Notify/DocsThreadActivityNotify.php:60`; mentions without a comment id — `path: packages/api/app/Services/Docs/DocsThreadEventEmitter.php:105`; share notice without a node id — `path: packages/api/app/Services/Drive/DriveShareNotifier.php:48`; path fallback in the link — `path: packages/api/app/Services/Notify/DocsThreadActivityNotify.php:118`.
- **Done when:** `docs.shared`, `docs.thread_activity`, `docs.mentioned`, `sheets.mentioned` store `nodeId` and ids only; the producers index a live file the index has not seen yet before notifying (`liveByKey ?? recordCreate(..., WriteKind::Discovered)`, spec.md section 3), with the storage key (`StoragePaths::virtualToStorageKey`, no leading slash) and covering folders (unlike `DriveFileNodeLocator`, it does not reject a directory), so a live doc or folder never gets a row without `nodeId`; mentions carry `messageId`; `navigate` never holds a path; resolved `data.path` (current path) keeps mark-read-on-open working for colleagues; a `NotificationSource` for these kinds is tagged, with a batched `mayView`; sentinel test covers these producers; feature tests show the same text as before for a live doc (including one not yet indexed), and the neutral line after the file is deleted or the share revoked.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/DocShareNotifyTest.php tests/Feature/Notify/DocsThreadActivityNotifyTest.php tests/Feature/Notify/ThreadMentionedNotifyTest.php tests/Feature/Notify/GuestBellTest.php` (with chunk C in the same PR, so `test_revoking_the_share_clears_the_rows_about_it` stays true)
- **Parallel with:** `b1-chat-meet`, `b3-calendar`, `b4-tasks-collections`

### Chunk B3: Calendar write path

- **id:** `b3-calendar`
- **Skill:** api, testing
- **Inputs:** invite and RSVP facts — `path: packages/api/app/Services/Notify/CalendarInviteNotify.php:52`, `packages/api/app/Services/Notify/CalendarRsvpNotify.php:91`; external RSVP label — `path: packages/api/app/Services/Calendars/Imip/ImipReplyIngest.php:377`; alarm facts — `path: packages/api/app/Services/Notify/AlertDueScheduler.php:244`; calendar share — `path: packages/api/app/Services/Calendars/CalendarRepository.php:559`.
- **Done when:** `calendar.invite`, `calendar.rsvp`, `calendar.alert_due`, `calendar.shared` store `uid`, usernames or the external email, the api `calendarId` plus `internalCalendarId`, enums and dates only; a tagged `NotificationSource` reads `SUMMARY` and `LOCATION` from the recipient's own copy for an invite and from `CalendarSchedulingObjects::organizerEvent` for an RSVP (Team and write-shared calendars included), words an invite's actor from `organizerUsername`'s display name, words a local RSVP's actor from the attendee username's display name (never `CN`) and an external guest's from `CN`, else the email, and maps `ORGANIZER` to a username with `CalendarPrincipalAddresses` and emits the api ids and `actorUsername` the client reads; sentinel test covers these producers; feature tests for a live, a deleted and an unshared source, including an RSVP organized on a Team calendar and one organized on a calendar shared with write access.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/CalendarInviteNotifyTest.php tests/Feature/Notify/CalendarRsvpNotifyTest.php tests/Feature/Notify/AlertDueSchedulerTest.php tests/Feature/Notify/CalendarCalDavNotifyTest.php tests/Feature/Notify/CollectionSharedNotifyTest.php`
- **Parallel with:** `b1-chat-meet`, `b2-docs-sheets`, `b4-tasks-collections`

### Chunk B4: Tasks, Notes, collections and the security notice

- **id:** `b4-tasks-collections`
- **Skill:** api, testing
- **Inputs:** task notices — `path: packages/api/app/Services/Notify/TaskAssignedNotify.php:94`, `packages/api/app/Services/Notify/TaskStatusChangedNotify.php:43`; task mentions — `path: packages/api/app/Services/Threads/ThreadNotifier.php:53`; Notes and task list shares — `path: packages/api/app/Services/Notes/NotebookRepository.php:510`, `packages/api/app/Services/Tasks/TaskListRepository.php:416`; security notice — `path: packages/api/app/Services/Auth/Policy/SecurityPolicyAdmin.php:193`.
- **Done when:** `tasks.assigned`, `tasks.status_changed`, `tasks.mentioned` (with `entryId`), `tasks.alert_due`, `notes.shared`, `tasks.list_shared` store references only, with a tagged `NotificationSource` and a batched task access check; `security.app_password_needed` stores `deadline` and a new `NotificationCopyFormatter` case words it with today's text (its neutral line would otherwise be the generic "Notification"); sentinel test covers these producers; feature tests for a live, a deleted and an unshared source.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/TaskAssignedNotifyTest.php tests/Feature/Notify/TaskStatusChangedNotifyTest.php tests/Feature/Notify/ThreadMentionedNotifyTest.php tests/Feature/Notify/CollectionSharedNotifyTest.php`
- **Parallel with:** `b1-chat-meet`, `b2-docs-sheets`, `b3-calendar`

### Chunk C: File access sweep on node ids

- **id:** `c-access-sweep`
- **Skill:** api, security, testing
- **Inputs:** sweep by stored path — `path: packages/api/app/Services/Notify/NotificationAccessSweep.php:40`; callers on revoke — `path: packages/api/app/Services/Drive/DriveShareRevoker.php:54`, `packages/api/app/Services/Drive/DriveShareService.php:252`.
- **Done when:** lands in the same PR as B2; the sweep takes the node at the revoked path and its descendants (`liveSelfAndDescendants`), selects rows by `data->nodeId`, and also keeps today's `data->path` match until chunk D has rewritten the old rows (D removes it), and deletes those whose reader fails `mayView`; revoking a share of the file itself still clears its rows; no `LIKE … ESCAPE` that differs between SQLite and MySQL.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/GuestBellTest.php`
- **Parallel with:** none

### Chunk D: Migrate existing rows

- **id:** `d-migrate-rows`
- **Skill:** api, testing
- **Inputs:** ids recoverable from `tag`, `dedupe_key` and `navigate` — spec.md section 6; bulk node lookup — `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:116`; 90-day retention — `path: packages/api/app/Services/Notify/NotificationRetention.php:21`.
- **Done when:** a `wgw` migration rewrites rows in batches to references, the neutral title and a null body, recovering each kind's references as in spec.md section 6 (never a mention's `tag` as a message id; mentions found by body scan for docs and sheets and `mentionsOf` for tasks, the newest whose author's display name matches the stored actor or whose body starts with the still-stored snippet, with no `created_at` bound; `meet.started` keeps the `uid` when every `MEET_ROOM` copy shares one; `calendar.alert_due` and `tasks.alert_due` get the `uid` by stripping the `<domain>.alert_due:` prefix and the `:<Ymd\THis\Z>:<alarmIndex>` suffix from `tag` or `dedupe_key` (uids may be `urn:uuid:…`), and keep `start` and `end`; `calendar.rsvp` gets the attendee from `tag` by stripping `calendar.rsvp:<uid>:`, with the `CN`/`PARTSTAT` match only as a fallback; collection shares get `internalCalendarId` by matching the stored key to today's `apiIdForInstance` of the owner instance behind each of the recipient's sharee instances, exactly one match or the neutral line; node ids come from `navigate`'s `id=` or the share in `tag` before `data.path`, every path converted with `StoragePaths::virtualToStorageKey`); the migration test covers a live share of a `default` calendar (the recipient has their own `default` too), a Team collection, a notebook and a task list, and a renamed doc and a renamed shared doc, an event and a task reminder whose uid is `urn:uuid:…`, and a local RSVP whose attendee has no `CN`, which still shows the attendee's display name; `security.app_password_needed` rows are left as they are; the sweep's `data->path` match is removed; rows without a recoverable reference keep only the neutral line; `down()` is documented as one-way; the migration test passes on SQLite and MySQL.
- **Verify with:** `vendor/bin/phpunit tests/Feature/Notify/NotificationReferencesMigrationTest.php tests/Unit/Installer/WgwSchemaMigratorTest.php`
- **Parallel with:** none

### Chunk E: Docs

- **id:** `e-docs`
- **Skill:** document
- **Inputs:** the seam to reverse — `path: docs/architecture/suite-notify.md:152`; Storage section — `path: docs/architecture/suite-notify.md:57`; retention comment — `path: packages/api/app/Services/Notify/NotificationRetention.php:13`.
- **Done when:** suite-notify.md states that rows hold references and text is built at read and send time; notifications.md links this spec; the retention comment no longer says rows keep copies.
- **Verify with:** `pnpm run check:agent-docs`
- **Parallel with:** none

- **Chunk V: Cross-chunk verify** — read-only verifier subagent; prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md); `done-when`: verifier `PASS` or `PASS_WITH_NITS` and parent ran [done-checklist](../../skills/developer/done-checklist.md).

## Test plan

- [ ] API: OpenAPI description first, then the failing resolver, sentinel, query budget and migration tests, then the code; `pnpm test:api-done-gate`.
- [ ] UI: `format-notification-copy.test.ts` and `parse-notification-push-payload.test.ts` gain a case for `data: null` with a neutral title; no component change.
- [ ] Manual: post a chat message, see the bell and an OS push; delete the message; reopen the bell and see the neutral line.

## Doc updates (only if user wants)

- `docs/architecture/suite-notify.md`, `docs/architecture/notifications.md` (chunk E).

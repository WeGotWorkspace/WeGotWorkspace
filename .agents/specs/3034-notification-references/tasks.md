# Engineering tasks — Notifications point to their source instead of copying its text

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `a-resolver-read-path` (#3114) | builder | api, security, testing | `packages/api/app/Services/Notify/NotificationSource.php` (new), `NotificationViews.php` (new), `NotificationNeutralTitle.php` (new), `NotificationInboxService.php`, `VapidPushService.php`, `UrgentPushService.php`, `packages/api/openapi/schemas/notify/notifications.json`, `packages/api/tests/Feature/Notify/NotificationViewsTest.php` (new), `NotificationInboxQueryBudgetTest.php` (new), `packages/apps/src/notifications-core/src/format-notification-copy.test.ts` | `pnpm test:api-done-gate`; `pnpm --dir packages/apps exec vitest run src/notifications-core` |
| `b1-chat-meet` (#3034) | builder | api, testing | `packages/api/app/Events/NotifyListener.php`, `packages/api/app/Services/Chat/ChatMessagePostedNotify.php`, `packages/api/app/Services/Notify/ChatMentionedNotify.php`, `MeetStartedNotify.php`, `packages/api/app/Services/Meet/MeetReservationService.php`, `packages/api/tests/Feature/Notify/NotificationRowsHoldNoSourceTextTest.php` (new) | `vendor/bin/phpunit tests/Feature/Notify/ChatMessagePostedNotifyTest.php tests/Feature/Notify/ChatMentionedNotifyTest.php tests/Feature/Notify/MeetStartedNotifyTest.php tests/Feature/Notify/NotificationRowsHoldNoSourceTextTest.php` |
| `b2-docs-sheets` (#3034) | builder | api, security, testing | `DocsSharedNotify.php`, `DocsThreadActivityNotify.php`, `ThreadMentionedNotify.php`, `packages/api/app/Services/Docs/DocsThreadEventEmitter.php`, `packages/api/app/Services/Drive/DriveShareNotifier.php` | `vendor/bin/phpunit tests/Feature/Notify/DocShareNotifyTest.php tests/Feature/Notify/DocsThreadActivityNotifyTest.php tests/Feature/Notify/ThreadMentionedNotifyTest.php tests/Feature/Notify/GuestBellTest.php` |
| `b3-calendar` (#3034) | builder | api, testing | `CalendarInviteNotify.php`, `CalendarRsvpNotify.php`, `AlertDueNotify.php`, `AlertDueScheduler.php`, `CollectionSharedNotify.php`, `packages/api/app/Services/Calendars/CalendarSchedulingNotifier.php`, `packages/api/app/Services/Calendars/Imip/ImipReplyIngest.php`, `packages/api/app/Services/Calendars/CalendarRepository.php` | `vendor/bin/phpunit tests/Feature/Notify/CalendarInviteNotifyTest.php tests/Feature/Notify/CalendarRsvpNotifyTest.php tests/Feature/Notify/AlertDueSchedulerTest.php tests/Feature/Notify/CalendarCalDavNotifyTest.php tests/Feature/Notify/CollectionSharedNotifyTest.php` |
| `b4-tasks-collections` (#3034) | builder | api, testing | `TaskAssignedNotify.php`, `TaskStatusChangedNotify.php`, `packages/api/app/Services/Threads/ThreadNotifier.php`, `packages/api/app/Services/Threads/ThreadRepository.php`, `packages/api/app/Services/Tasks/TaskRepository.php`, `packages/api/app/Services/Tasks/TaskListRepository.php`, `packages/api/app/Services/Notes/NotebookRepository.php`, `packages/api/app/Services/Auth/Policy/SecurityPolicyAdmin.php`, `NotificationCopyFormatter.php` | `vendor/bin/phpunit tests/Feature/Notify/TaskAssignedNotifyTest.php tests/Feature/Notify/TaskStatusChangedNotifyTest.php tests/Feature/Notify/ThreadMentionedNotifyTest.php tests/Feature/Notify/CollectionSharedNotifyTest.php` |
| `c-access-sweep` (#3034) | builder | api, security, testing | `packages/api/app/Services/Notify/NotificationAccessSweep.php` | `vendor/bin/phpunit tests/Feature/Notify/GuestBellTest.php` |
| `d-migrate-rows` (#3034) | builder | api, testing | `packages/api/database/migrations/wgw/<date>_wgw_notifications_references.php` (new), `packages/api/tests/Feature/Notify/NotificationReferencesMigrationTest.php` (new) | `vendor/bin/phpunit tests/Feature/Notify/NotificationReferencesMigrationTest.php tests/Unit/Installer/WgwSchemaMigratorTest.php` |
| `e-docs` (#3034) | builder | document | `docs/architecture/suite-notify.md`, `docs/architecture/notifications.md`, `packages/api/app/Services/Notify/NotificationRetention.php` (comment) | `pnpm run check:agent-docs` |

Paths without a folder are in `packages/api/app/Services/Notify/`. `vendor/bin/phpunit` runs from `packages/api`.

## Notes

- Chunk ids match `plan.md`. Order: A, then B1 to B4 in parallel, with C in the same PR as B2, then D, E, V.
- Each B chunk adds its kind's `NotificationSource` (in `packages/api/app/Services/Notify/Sources/`) together with the write path, so no kind ever stores references without a source to read them. Each B chunk adds its producers to the sentinel test; B1 creates the file. If B chunks run in parallel, the others add cases after B1 lands, or each adds its own test class with the same assertion.
- Decisions Q1 to Q5 are made (spec.md, plan.md "Decisions"); no chunk is blocked.
- On scope change: update #3034 first, then re-sync these files and the body-hash in `spec.md`.

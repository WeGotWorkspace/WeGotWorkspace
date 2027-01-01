# Engineering tasks — Move a whole Google Workspace organization

**Not** a copy of the GitHub issue `- [ ]` acceptance checklist. This file tracks which chunk implements which technical piece.

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `chunk-a-import-safety` | builder | api | `packages/api/app/Services/Contacts/VCardValueParameterRepair.php`, `packages/api/app/Dav/Server/VCardRepairPlugin.php`, `packages/api/app/Services/VObject/VObjectPayloadGuard.php` | `php vendor/bin/phpunit tests/Feature/Contacts tests/Unit/Contacts tests/Feature/Calendars/CalendarsEventImportTest.php tests/Feature/Calendars/CalendarsCalDavImipTest.php` |
| `chunk-b-google-connection` | builder | api, security | `packages/api/app/Services/Google/` (credentials, token source, http client), admin controller, `packages/api/openapi/openapi.json` | `php vendor/bin/phpunit tests/Feature/Admin/GoogleConnectionTest.php` |
| `chunk-c-people-mapping` | builder | api | `packages/api/app/Services/Google/People/`, admin controller | `php vendor/bin/phpunit tests/Feature/Admin/GooglePeopleMappingTest.php` |
| `chunk-h-run-model` | builder | api | `packages/api/app/Services/Google/Migration/` (run, job, step, cursor, report), migration tables | `php vendor/bin/phpunit tests/Feature/Admin/GoogleMigrationRunTest.php` |
| `chunk-d-calendar-tasks-keep` | builder | api | `packages/api/app/Services/Google/Movers/{Calendar,Tasks,Keep}Mover.php` | `php vendor/bin/phpunit tests/Feature/Admin/GoogleCalendarMoverTest.php tests/Feature/Admin/GoogleTasksKeepMoverTest.php` |
| `chunk-e-contacts` | builder | api | `packages/api/app/Services/Google/Movers/ContactsMover.php` | `php vendor/bin/phpunit tests/Feature/Admin/GoogleContactsMoverTest.php` |
| `chunk-f-drive` | builder | api | `packages/api/app/Services/Google/Movers/DriveMover.php` | `php vendor/bin/phpunit tests/Feature/Admin/GoogleDriveMoverTest.php` |
| `chunk-g-shared-drives` | builder | api | `packages/api/app/Services/Google/Movers/SharedDriveMover.php` | `php vendor/bin/phpunit tests/Feature/Admin/GoogleSharedDriveMoverTest.php` |
| `chunk-i-admin-ui` | builder | apps-ui | `packages/apps/src/admin/google-migration/` | `pnpm --dir packages/apps exec vitest run src/admin` + Playwright in the real app |
| `chunk-v-verify` | verifier | testing | read-only | multitask verifier prompt + trial Workspace run report |

## Notes

- Fixtures: record Google responses once (ICS, vCards, People JSON, Drive listings, Keep notes) from a trial Workspace and commit them under `packages/api/tests/fixtures/Google/`. Strip Meet dial-in PINs and real addresses.
- Chunk `id` values match `plan.md` chunk IDs.
- On scope change: update #2930 first, then re-sync spec/plan/tasks and the `Source:` body-hash.

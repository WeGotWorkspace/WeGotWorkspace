# Engineering tasks — Readable copies in collaborative state and caches

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

Do not record chunk completion here. The GitHub issue and the test or file that proves the claim are the record.

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `a-copies` (#3038) | builder | api, testing, document | `packages/api/app/Services/Calendars/Availability/AvailabilityWeekCache.php`, `AvailabilityCalculator.php`, `AvailabilityPeriodFilter.php`, `AvailabilityCachePruner.php`, `packages/api/app/Support/Cache/ExpiredCacheEntryPruner.php` (new), `packages/api/routes/console.php`, `packages/api/bootstrap/app.php`, `docs/architecture/readable-copies.md` (new) | `vendor/bin/phpunit tests/Feature/Calendars/AvailabilityCacheTest.php tests/Feature/Cache/ExpiredCacheEntryPrunerTest.php tests/Feature/Rtc/RtcHousekeepingTest.php` |
| `b-yjs-state` (#3183) | builder | api, security | `packages/api/app/Services/Notes/NoteTextFields.php`, `packages/api/app/Services/Tasks/TaskTextFields.php` | after WeGotWorkspace/saas-infra#38 |
| `c-sidecars` (#3184) | infra | security | files disk encryption design | after WeGotWorkspace/saas-infra#38 |

## Notes

- On scope change: update #3038 first, then re-sync these files and the body-hash in `spec.md`.

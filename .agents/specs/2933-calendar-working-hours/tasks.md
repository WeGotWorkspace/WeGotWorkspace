# Engineering tasks — Working hours

Source spec: [spec.md](./spec.md)  
Source plan: [plan.md](./plan.md)

## Chunks

| id | owner / agent | skill | key paths | verify command |
|----|---------------|-------|-----------|----------------|
| `api` | builder | api | `packages/api/app/Services/Calendars/WorkingHours/`, `WgwSchedulePlugin.php`, `AvailabilityTeamMembers.php`, `openapi/` | `cd packages/api && php artisan test --filter 'WorkingHours\|AvailabilityCalDav\|TeamMember'` |
| `apps` | builder | apps-ui | `packages/apps/src/settings-core/src/settings-calendar-working-hours-*`, `packages/apps/src/calendar-core/src/calendar-invitee-availability*` | `pnpm --dir packages/apps exec vitest run settings-calendar-working-hours calendar-invitee-availability` |

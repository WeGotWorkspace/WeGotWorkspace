# Working hours

Derived from [spec.md](./spec.md).

## Goal

Working hours per person, stored on the server, set in Settings → Calendar, read by `TeamMember/get`, CalDAV free/busy and the invitee tag. See spec.

## Budget

Small. One table, one REST resource, one field on an existing JMAP record, one settings card, one tag state. No new JMAP method, no new push type, no change to the week cache.

## Non-goals

See [spec.md](./spec.md#non-goals).

## What exists

- Availability settings live on the server per person, with a settings stamp that feeds `version`. `path: packages/api/app/Services/Calendars/Availability/AvailabilitySettings.php:108`
- `TeamMember/get` records are built in one place. `path: packages/api/app/Services/Calendars/Availability/AvailabilityTeamMembers.php:33`
- The push state hashes one line per visible person. `path: packages/api/app/Services/Calendars/Availability/TeamAvailabilityPushState.php:82`
- CalDAV free/busy is answered by `getFreeBusyForEmail`. `path: packages/api/app/Dav/Server/WgwSchedulePlugin.php:57`
- The Availability card in Settings → Calendar is the pattern for a server-backed, self-saving card. `path: packages/apps/src/settings-core/src/settings-calendar-availability-section.tsx:46`
- The invitee tag turns `TeamMember/getAvailability` into free/busy per attendee. `path: packages/apps/src/calendar-core/src/calendar-invitee-availability.ts:252`

## Considered

- **Working hours as server-computed periods in `TeamMember/getAvailability`.** Rejected: they are a weekly rule, not events; the week cache and its fingerprint would have to include them, and every week would carry up to 14 extra periods. A rule on `TeamMember/get` is small, cached with the member list, and versioned already.
- **Fields on `/calendars/availability`.** Rejected: working hours are a person's own setting, kept while sharing is off, and later also used for grid shading. A separate resource keeps the two forms and their errors apart.
- **A column on `calendar_availability_owners`.** Rejected: that row means "switch"; a missing row means off. A separate table keeps that meaning.
- **RFC 7953 `VAVAILABILITY` in the inbox.** Rejected for now: Apple and Thunderbird do not send it on, and the reply already carries `BUSY-UNAVAILABLE`, which they read.
- **Grid shading in the same change.** Moved to a follow-up: the timeline view is baselined over the file-size limit, and Settings plus free/busy is reviewable on its own.

## Affected packages

- packages/api | packages/apps | docs

## Dependencies

1. Chunk `api` (table, service, REST, JMAP field, CalDAV, OpenAPI)
2. Chunk `apps` (types from OpenAPI, settings card, invitee tag)

## Open decisions

None — every choice for this work is made.

## Invariants

- With working hours off, the CalDAV free/busy reply is unchanged. Proof: `path: packages/api/tests/Feature/Calendars/AvailabilityCalDavFreeBusyTest.php`
- A save moves the person's `version` and the push state. Proof: `path: packages/api/tests/Feature/Calendars/WorkingHoursTest.php`
- Off-hours are computed in the owner's zone across DST. Proof: `path: packages/api/tests/Unit/Calendars/WorkingHoursScheduleTest.php`
- "Busy" wins over "Outside working hours" in the invitee tag. Proof: `path: packages/apps/src/calendar-core/src/calendar-invitee-availability.test.ts`

## Chunks

### Chunk A: server

- **id:** `api`
- **Skill:** api
- **Inputs:** `path: packages/api/app/Services/Calendars/Availability/AvailabilitySettings.php:1`
- **Done when:** REST, JMAP field and CalDAV lines work and are tested; OpenAPI and docs updated
- **Verify with:** `cmd: cd packages/api && php artisan test --filter 'WorkingHours|AvailabilityCalDav|TeamMember'`

### Chunk B: web app

- **id:** `apps`
- **Skill:** apps-ui
- **Inputs:** `path: packages/apps/src/settings-core/src/settings-calendar-availability-section.tsx:1`
- **Done when:** the card saves itself and the invitee tag shows "Outside working hours"
- **Verify with:** `cmd: pnpm --dir packages/apps exec vitest run settings-calendar-working-hours calendar-invitee-availability`

Source: #2933 (body-hash: 10ccc3e1)
Goal: WeGotWorkspace/Product#43

# Working hours

Technical translation of Task #2933 under Epic #1907 (Team availability). Written against `origin/main` on 2026-12-18.

## Goal

A person sets their working hours once, in Settings → Calendar: which weekdays they work and from when to when, in one timezone. Teammates who plan a meeting see time outside those hours as unavailable: the invitee list says "Outside working hours", and CalDAV free/busy marks that time `BUSY-UNAVAILABLE`. Busy time from events is unchanged.

## Non-goals

- Shading the user's own grid outside working hours (follow-up; touches the baselined `CalendarTimelineView`)
- Several ranges per day, or a range across midnight
- Out-of-office, vacation, holidays
- The public availability feed (#2404): unchanged
- Writing iCalendar `VAVAILABILITY` (RFC 7953) to the CalDAV inbox

## Model

```json
{
  "enabled": true,
  "timeZone": "Europe/Amsterdam",
  "days": [
    { "day": 1, "start": "09:00", "end": "17:00" },
    { "day": 2, "start": "09:00", "end": "17:00" }
  ]
}
```

- `day` is the ISO weekday, 1 (Monday) to 7 (Sunday). A day not listed is not a working day.
- `start` and `end` are `HH:MM` local wall time in `timeZone`; `end` may be `24:00`. `start` is before `end`.
- `timeZone` is an IANA id. Required when `enabled` is true; may be null while off.
- Default for someone who never saved: off, `timeZone: null`, Monday to Friday 09:00–17:00.
- Stored on the server per person (`calendar_working_hours`), independent of "Share my availability". The days are kept while off.

## Contract

### REST

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/calendars/working-hours` | The model above |
| PUT | `/calendars/working-hours` | Partial: `enabled`, `timeZone`, `days` (replaces the whole list). Returns the full model |

400 for a body that is not an object, an unknown field, or a wrong type or format. 422 for an unknown timezone, `start` not before `end`, a duplicate `day`, or `enabled: true` without a timezone (after merging with what is stored). Nothing is written unless the whole body is valid. External collaborators get the same refusal as on `/calendars/availability` (`wgw.not-external`).

### JMAP `TeamMember/get`

Each record gains `workingHours`: `null` while off, else `{ timeZone, days }`. A save moves the person's `version` (the settings stamp includes the working-hours row), the list `state` and the `TeamAvailability` push state.

### CalDAV free/busy

When the target's working hours are on, the `VFREEBUSY` reply adds `FREEBUSY;FBTYPE=BUSY-UNAVAILABLE` lines for every part of the requested window outside working hours, computed per local day in the owner's timezone, merged and clipped to the window. Plain `FREEBUSY` lines (busy) are unchanged. Off: the reply is byte-for-byte what it was.

## Client

- Settings → Calendar: a "Working hours" card under the display settings. A switch "Use working hours"; while on, a timezone select (default: the calendar display timezone, else the device zone) and one row per weekday (in week-start order) with a tick, a start and an end time (15-minute steps). Changes save themselves, like the Availability card; offline and error states match it.
- Team availability on the day/week grid (follow-up, built after the first PR): every ticked teammate with working hours gets their time off work drawn as a light hatch in their own colour, behind all events. Each person's hatch is computed in their own zone, so it lands on the viewer's grid at the right hours. Where several ticked people are off at once the hatch adds up, so time when everyone is off reads strongest and time when everyone works stays clear. Month, year and list views draw no hatch. A teammate without working hours gets none. Your own row is never hatched, even when you tick yourself.
- The invitee list in the event editor: a teammate who is free for a timed event, but whose working hours do not cover the whole event, gets the tag "Outside working hours". Busy wins over it. All-day events never get it. A teammate without working hours never gets it.

## Edge cases

- DST: a working day is computed from local wall time on that date, so 09:00–17:00 stays 09:00–17:00 local across the change. A start in a skipped hour moves forward (PHP and Temporal both do).
- `end: "24:00"` meets the next day's `00:00` start: adjacent windows merge, so an event across midnight inside both is inside working hours.
- Days are returned sorted by `day`.
- A stored timezone that the runtime no longer knows: treated as off for free/busy, shown in the select as stored.
- Deleting a person: the row is keyed on `principal_uri`, like `calendar_availability_owners`.

## Affected packages

- packages/api: migration, model, `WorkingHours` service, REST controller and payload, `AvailabilityTeamMembers`, `TeamAvailabilityPushState`, `WgwSchedulePlugin`, OpenAPI, docs
- packages/apps: openapi types, REST client + mock, settings card, invitee availability
- docs/architecture/calendar-availability.md

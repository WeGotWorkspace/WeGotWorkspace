# Team availability API

Busy periods of teammates, computed on request. Architecture and rules: [docs/architecture/calendar-availability.md](../../../../docs/architecture/calendar-availability.md). Settings over JMAP: [jmap-calendar-extras.md](jmap-calendar-extras.md).

## JMAP capability `urn:wgw:jmap:availability`

Advertised while the Calendars module is on. The session-level value is `{}`; the account capability holds the limits:

```json
{ "maxIdsPerCall": 50, "maxWeeksPerCall": 54, "maxPersonWeeksPerCall": 540 }
```

A request must list `urn:wgw:jmap:availability` in `using`.

### `TeamMember/get`

Everyone the caller may read: people who share at least one Team with the caller, have the switch on and are not disabled. The caller is listed (`isSelf: true`) while their own switch is on.

| Argument | Notes |
| --- | --- |
| `accountId` | The caller's account |
| `ids` | `null` for everyone, or a list of usernames |
| `properties` | Optional subset, as in any JMAP `/get`; `id` is always returned |

| Field | Notes |
| --- | --- |
| `id` | Username, the same string as the person's JMAP `accountId` |
| `name` | Display name, or the username |
| `isSelf` | `true` for the caller |
| `workingHours` | `{ timeZone, days }` while the person's working hours are on, else `null` (see Working hours below) |
| `version` | Hash of the name and the settings stamp (switch, calendar choices, working hours); drop that person's cached weeks when it changes |

The response `state` is a hash of every visible (id, version). There is no `TeamMember/changes`. Anyone the caller may not read is in `notFound`, whatever the reason.

### `TeamMember/getAvailability`

| Argument | Notes |
| --- | --- |
| `accountId` | The caller's account |
| `ids` | 1–50 usernames |
| `utcStart` | A Monday `00:00:00Z`, written exactly as `YYYY-MM-DDTHH:MM:SSZ` |
| `utcEnd` | A whole number of weeks after `utcStart`, at most 54 |
| `excludeEventId` | Optional. A `CalendarEvent` id the caller may edit, organizes or attends; its UID is left out of every result (for "is this person free for this event?") |

`ids × weeks` may not exceed 540. Any broken rule is `invalidArguments` before anything is read; so is an `excludeEventId` the caller can neither edit nor takes part in.

Response: `{ accountId, list: [{ id, periods, complete }], notFound }`.

| Period field | Notes |
| --- | --- |
| `start` | Read like a `CalendarEvent` start: UTC with `Z` (`timeZone: null`), local plus IANA `timeZone`, floating (local, `timeZone: null`), or a bare date when `showWithoutTime` |
| `timeZone` | IANA id or `null` |
| `duration` | ISO 8601, e.g. `PT1H`, `P1D` |
| `showWithoutTime` | `true` for all-day |
| `title`, `location` | Only for an event on a personal calendar shared with `details` that is not private or confidential. A location holding a URL is dropped; the title is cut at 200 characters. |

`complete: false` means some busy time in the range could not be worked out (an unreadable or oversized event, a recurrence over the limit, more than 2000 periods in a week). A gap is then not proof of free time.

## Settings

The `AvailabilitySettings` singleton (`urn:wgw:jmap:calendar-settings`, #3228): `AvailabilitySettings/get` returns the caller's switch, Teams and calendars; `AvailabilitySettings/set` with `update.singleton` is a partial update and returns the full settings.

```json
{
  "enabled": true,
  "teams": [{ "slug": "eng", "name": "Engineering" }],
  "calendars": [
    { "calendarId": "default", "name": "Calendar", "color": "#8b5cf6", "source": "personal", "include": true, "detail": "busy" },
    { "calendarId": "group-eng", "name": "Engineering", "color": null, "source": "team", "include": true, "detail": "busy" }
  ]
}
```

Update: `{ "enabled"?: boolean, "calendars"?: [{ "calendarId", "include"?, "detail"? }] }`, at most 200 calendars. `calendarId` is the JMAP Calendar id.

| Result | When |
| --- | --- |
| `updated` | Saved; the full settings come back |
| `invalidProperties` (was 400) | A field of the wrong type, an unknown field, or more than 200 calendars |
| `invalidProperties` (was 422) | A `calendarId` that is not one of the caller's own personal or Team event calendars, or `detail: "details"` on a Team calendar |

Nothing is written unless the whole body is valid. Choices are kept while the switch is off. A write moves the shared settings state (push source `calendarsettings`), so an open settings pane on another device reads them again.

## Working hours

#2933. A person's own setting, kept while "Share my availability" is off and independent of it. Teammates only see it through `TeamMember/get` and CalDAV, so only while the switch is on.

The `WorkingHours` singleton (`urn:wgw:jmap:calendar-settings`, #3228): `WorkingHours/get` returns `{ id, enabled, timeZone, days }`; `WorkingHours/set` with `update.singleton` is a partial update (`days` replaces the whole list) and returns the full model.

```json
{ "enabled": true, "timeZone": "Europe/Amsterdam", "days": [{ "day": 1, "start": "09:00", "end": "17:00" }] }
```

- `day` is the ISO weekday (1 = Monday). At most one range per day; a day not listed is not a working day. `start` and `end` are `HH:MM` local time in `timeZone`, `end` may be `24:00`.
- Someone who never saved gets `enabled: false`, `timeZone: null`, Monday to Friday 09:00–17:00.
- 400: not an object, an unknown field, a wrong type or time format, more than 7 days. 422: an unknown timezone, a range that does not end after it starts, a weekday listed twice, or `enabled: true` without a timezone. Over JMAP both are `invalidProperties`. Nothing is written unless the whole body is valid.
- Stored in `calendar_working_hours`; its `updated_at` is part of the settings stamp and of the `TeamAvailability` push state.

## CalDAV

The outbox free/busy report (`POST` a `VFREEBUSY` `METHOD:REQUEST` to `/calendars/{user}/outbox`) follows the same rules. A target the caller may not read, a window covered by more than 54 UTC weeks, or an incomplete result answers `3.7;Could not find principal`. Otherwise the reply holds the busy time clipped to the requested window, merged, without titles. While the target's working hours are on, the time outside them in the window follows as `FREEBUSY;FBTYPE=BUSY-UNAVAILABLE` lines, worked out per local day in their timezone.

## Operations

- Cache: file store `availability` under `storage/framework/cache/availability`, one entry per (owner, week, fingerprint), 5 minutes. Titles and locations are stored only for calendars set to "Title and location" and events that are not private (#3038).
- `php artisan wgw:availability:prune-cache` deletes expired entries; the scheduler runs it hourly.
- Logs: `calendar.availability.object_skipped` (an object that could not be read; `reason` `recurrence_limit` for a series over the instance limit), `calendar.availability.slow` (a call over 500 ms).

## Public availability link

Epic #2404. Architecture: [docs/architecture/calendar-availability.md](../../../../docs/architecture/calendar-availability.md#public-availability-link).

| Method | Path | Description |
| --- | --- | --- |
| GET | `/calendars/availability/public-link` | `{ "enabled": false }`, or `{ "enabled": true, "followDetails", "httpsUrl", "webcalUrl" }` |
| POST | `/calendars/availability/public-link` | Turn on. 201 when created, 200 with the same link when already on. 409 while "Share my availability" is off |
| PUT | `/calendars/availability/public-link` | Make a new link; the old one stops. 409 while off |
| PATCH | `/calendars/availability/public-link` | `{ "followDetails": bool }`: false is Busy only (default), true follows the per-calendar detail choices. Keeps the token. 409 while off, 422 for a non-boolean |
| DELETE | `/calendars/availability/public-link` | Turn off. 204, also when already off |
| GET | `/calendars/availability/feeds/{token}` | Public `text/calendar` feed of busy blocks. No sign-in. Optional `.ics` suffix |

Turning "Share my availability" off deletes the link. The feed returns 404 for an unknown, revoked, replaced or disabled-owner token, or an owner whose switch is off, 429 with `Retry-After` over a limit, 503 with `Retry-After` when some busy time could not be worked out, and 304 for a matching `If-None-Match`.

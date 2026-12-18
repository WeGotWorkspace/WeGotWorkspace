Source: #2934 (body-hash: 41e6705c)
Goal: WeGotWorkspace/Product#83

# Birthdays calendar and birthdays on Home

Technical translation of Task [#2934](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2934). Product context: Goal WeGotWorkspace/Product#83.

## Goal

Calendar paints a generated, read-only **Birthdays** calendar from the JSContact birth anniversaries in the Contacts offline cache, as a render-only overlay (`overlayKind: "birthday"`, key `birthday:{date}:{cardId}`) on every view. One sidebar row ("Other" → Birthdays) shows or hides it, Calendar-local. The suite Project filter narrows it to the address books of the selected scope. Home lists today's birthdays on Today and Overview from the same shared model.

## Non-goals

See the Task. In short: no CalDAV birthday collection, no reminders, no other anniversaries, no editing from Calendar, no color choice, no download of address books the browser does not have.

## Affected packages

- `packages/apps` — `lib/contacts-birthdays` (shared model + hook), `lib/jmap-client` (lean projection), calendar-core, calendar-elements (overlay kind), wegotworkspace dashboard
- `.agents/specs/2934-birthday-calendar/`

## Technical constraints

- Read the Contacts Dexie cache (`readContactsBootstrapFromCache`) and follow `subscribeContactsCacheChanged` + `useContactsLiveInbound`; never call Contacts JMAP directly.
- A cold cache starts `ensureContactsDownloaded()` only from Calendar, only while the Birthdays row is shown and online (the shared paced first download; traffic budget #2284).
- The lean projection (`CONTACT_CARD_PROPERTIES_LEAN`) adds `anniversaries` (a few bytes a card), so lean caches carry birthdays.
- Scope: reuse the Contacts rule `addressBooksHiddenByProject` (moved to `lib/projects` so Calendar and Home do not import `contacts-core`).
- Overlay rows have no `calendarId`, are merged after the calendar visibility filter, and are render-only everywhere the task overlay is (`isRenderOnlyOverlayKey/Event`, EventsAPI no-op, `locked`).
- Dates are plain dates (Temporal.PlainDate); all-day, no time zone. The overlay expands only the years the surface can show (visible range ± a margin), never a recurrence rule.
- Hide pref: `birthdaysHidden` on `CalendarViewPrefs`.
- Deep-link to a contact: `/contacts/all/{cardId}` (existing Contacts route).

## Edge cases

- No year (`PartialDate` without `year`, or legacy 1604): name only, no age.
- `Timestamp` birthdays: take the UTC calendar date.
- 29 February in a non-leap year: 28 February.
- Born later than the shown year: not shown that year. In the birth year it shows without an age: the date picker starts in the current year, so a birthday saved without changing the year must still appear.
- Same name + birth date (month/day, and the year when both copies have one) in two shown books: one item (first book in sort order wins). The same name and day with different birth years are two people; a copy without a year next to one with a year shows twice.
- Group cards (`kind: group`) and cards without a name are skipped.
- Contacts cache missing (never downloaded, offline): Birthdays empty, no error.

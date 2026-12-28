# Birthdays calendar and birthdays on Home

Derived from [spec.md](./spec.md).

## Goal

Show contact birthdays as a hideable Birthdays calendar on every Calendar view, narrowed by the Project filter, and list today's birthdays on Home.

## Budget

Draws from the Calendar overlay pattern (#790) and the Contacts cache. Displaces nothing; the only new traffic is `anniversaries` in the lean projection and a Contacts first download that Calendar can now start (same paced download Contacts and the invitee search already start).

## Non-goals

See [spec.md](./spec.md).

## What exists

- Task due overlay: model, hook, sidebar, popover, render-only keys. `path: packages/apps/src/calendar-core/src/calendar-task-due-overlay.ts:63`, `path: packages/apps/src/lib/calendar/calendar-render-overlay.ts:8`
- Calendar already reads the Contacts cache for invitees. `path: packages/apps/src/calendar-core/src/use-calendar-contact-invitees.ts:34`
- Birth anniversary lookup. `path: packages/apps/src/lib/models/contacts-display.ts:87`
- Project filter → address books rule. `path: packages/apps/src/contacts-core/src/use-contacts-hidden-ids.ts:18`
- Lean projection without anniversaries. `path: packages/apps/src/lib/jmap-client/contacts/JmapContactsClient.ts:88`
- Dashboard sections and data. `path: packages/apps/src/wegotworkspace/src/dashboard/dashboard.tsx:269`, `path: packages/apps/src/wegotworkspace/src/dashboard/use-dashboard-data.ts:200`
- Surface comment reserving "later overlays such as birthday". `path: packages/apps/src/lib/calendar-elements/wgw/wgw-calendar-surface.ts:102`

## Considered

- Sabre `BirthdayCalendarGenerator` / a server-side CalDAV birthday calendar: rejected for this Task; it would also need Team scoping on the server and a sync story for edits. CalDAV visibility is a non-goal of the Task (Goal allows it later).
- A real stored calendar with yearly events per contact: rejected; the Goal says not to require a series per contact and it would drift from the contacts.
- Per-address-book rows (one Birthdays row per book): rejected; the Goal asks for one Birthdays calendar, and the Project filter already narrows by book.
- Putting the row under "Calendars": rejected; toggle-all of my calendars would then hide or show a generated calendar. A separate "Other" section matches Apple Calendar.
- Dashboard starting the Contacts download: rejected; Home loads on every start and must stay light.

## Affected packages

- packages/apps

## Dependencies

1. A (model + shared hook + lean projection) before B and C
2. B (Calendar overlay) parallel with C (Home)
3. V after B and C

## Open decisions

None — choices are listed under "Decisions to review" in the PR for Wouter's UI review.

## Invariants

- Birthday overlay keys never reach EventsAPI create/move/resize/delete. Proof: `path: packages/apps/src/calendar-core/src/calendar-events-api.test.ts`
- Hiding every calendar keeps the Birthdays overlay; hiding Birthdays keeps every calendar. Proof: `path: packages/apps/src/calendar-core/src/use-calendar-birthdays.test.tsx`
- The Contacts app scope rule is unchanged after the move. Proof: `path: packages/apps/src/contacts-core/src/use-contacts-hidden-ids.test.tsx`

## Chunks

### Chunk A: Birthday model + shared hook

- **Skill:** workspace, testing
- **Inputs:** `findBirthAnniversary`; contacts offline store; `addressBooksHiddenByProject`
- **Done when:** `birthdayOccurrences(cards, range)` handles age, no year, 29 Feb, dedupe, groups; `useContactBirthdays` reads the cache, follows cache changes and live inbound, optional cold download; lean projection has `anniversaries`
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/contacts-birthdays`
- **Parallel with:** none

### Chunk B: Calendar overlay

- **Skill:** workspace, apps-ui, storybook
- **Inputs:** A; task overlay files
- **Done when:** overlay on all views, sidebar row, hide pref, preview with Open in Contacts, guards, stories
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/calendar-core src/lib/calendar src/lib/calendar-elements`
- **Parallel with:** C

### Chunk C: Home rows

- **Skill:** workspace
- **Inputs:** A; dashboard
- **Done when:** Today "Birthdays" and Overview "Birthdays today" sections, scoped, open the contact
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/wegotworkspace/src/dashboard`
- **Parallel with:** B

### Chunk V: Verify

- **Skill:** testing, verify-issue
- **Done when:** #2934 AC checked in the real app (own stack, real clicks), apps done gate green
- **Verify with:** `pnpm test:apps-done-gate`

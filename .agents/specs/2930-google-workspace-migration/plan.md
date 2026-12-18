# Move a whole Google Workspace organization from the admin settings

## Goal

Build a server-side Google Workspace mover in `packages/api`:

- A connection step (our hosted client ID, or an uploaded key on self-host).
- A people mapping.
- Per-person jobs that call the existing per-user import services.
- A loss report and a delta re-run.

Admin settings get a UI on top (chunk I). The spike proved every read path. This plan turns the spike script into product code and closes the gaps the spike found.

## Budget

Draws from the import work under Goal Product#154 (import queue #2388) and the Google import Goals (Product#101, #103, #111). Chunks D and E are their server half.

Displaces new import sources (iCloud, Microsoft 365) until chunk H lands.

## Non-goals

- Mail migration: slot in the job model only.
- Drive comments, revisions, Forms.
- Ongoing sync.
- Microsoft 365.

## What exists

**Per-user import services** (the movers call these, so writes take the import path rather than DAV):
- Calendar ICS import, per user and calendar. `path: packages/api/app/Services/Calendars/CalendarEventRepository.php:246`
- Tasks ICS import, per user and list. `path: packages/api/app/Services/Tasks/TaskImportService.php:52`
- vCard import, per user and address book. `path: packages/api/app/Services/Contacts/ContactCardRepository.php:142`

**Invitations and parsing:**
- A DAV PUT of an event with attendees runs the iMIP delivery plugin, which sends invitations. `path: packages/api/app/Dav/SabreServerFactory.php:164`; proof of sending: `path: packages/api/tests/Feature/Calendars/CalendarsCalDavImipTest.php:64`
- The REST import already writes no scheduling inbox for attendees. `path: packages/api/tests/Feature/Calendars/CalendarsEventImportTest.php:206`
- vCard text for imports is parsed in `VObjectPayloadGuard::readVCard`. `path: packages/api/app/Services/VObject/VObjectPayloadGuard.php:80`
- The converter already maps `X-APPLE-OMIT-YEAR` to a yearless birthday. `path: packages/api/app/Services/Contacts/Conversion/ConversionUidNameMethods.php:279`
- Notes are VJOURNAL. `path: packages/api/app/Services/Notes/Conversion/NoteJournalConverter.php:19`

**Admin and step-based import patterns:**
- Admin user and Team creation endpoints exist under the admin route group. `path: packages/api/routes/api.php:528` (users), `path: packages/api/routes/api.php:535` (groups)
- A server import that runs in prepare + step calls driven by the browser already exists (Apple archive). `path: packages/api/routes/api.php:457`, `path: packages/api/routes/api.php:458`
- The import queue's decision 1 says imports run only while a tab is open: no server worker, no cron. `path: .agents/specs/2388-import-queue/spec.md:14`
- The default install has no queue worker. `path: packages/api/.env.example:55` (`QUEUE_CONNECTION=sync`)

**Office importers live in the browser, not on the server:**
- docx → Doc. `path: packages/apps/src/docs-core/src/docx-import/docx-import-entry.ts:2`
- xlsx (exceljs) → Sheets. `path: packages/apps/src/sheets-core/src/interop/import-layout.ts:11`

**Spike evidence:**
- The spike results are quoted in [Epic #2930, Technical design](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2930); the raw output stays outside the repo.
  > Calendar: 100 % of owned UIDs moved. Contacts: 46/46, with every field except groups, `userDefined` and SIP. Tasks: 5/5, with parent links. Drive: owned binaries byte-exact. 48 iMIP sends on the DAV write path; 0 on the REST import.

## Considered

**How the customer connects:**
- *Bring-your-own key only* (email.eu style): rejected as the hosted default. A new Google organization blocks key creation by org policy, and the admin needs Cloud IAM rights first; the spike needed the product lead to step in.
- *Our client ID pasted into the admin's delegation entry* (Google's own migration tools and Microsoft's guide work this way): chosen for the hosted service.
- *Bring-your-own key*: kept for self-host.

**How we read each data type:**
- *Rebuilding vCards from People API JSON*: rejected. Google's CardDAV returns the full vCard, and the converter already handles it. We merge only the three fields CardDAV leaves out.
- *Calendar API JSON → our own ICS*: rejected. Google CalDAV returns the stored ICS with overrides and EXDATEs intact. JSON is used only for calendar name and colour, and to report `eventType`/`colorId`.

**How we write and orchestrate:**
- *Writing through DAV*: rejected. It sends invitations (see What exists).
- *Google Takeout upload*: rejected. It is per person, manual, and has no delta.
- *Reusing the Apple archive prepare + step pattern* for the run: chosen as the base of chunk H.

## Affected packages

- packages/api
- packages/apps (chunk I)
- docs (admin guide)

## Dependencies

1. A (in flight, separate PR) — no dependency.
2. B → C, D, E, F, G (all need the Google client).
3. H's job and step interface → D, E, F, G implement one step type each.
4. C → G (Teams need mapped accounts).
5. H → I.
6. V last.

## Open decisions

- [x] **H — where the run executes.** Decided (product lead, 2026-12-18): one step runner on the server, two drivers.
  - SaaS and Docker: a queue worker runs every service, Drive included.
  - Shared hosting: the admin's open tab drives the steps (Apple-archive style) for Calendar, Contacts, Tasks and Notes. Drive is excluded by default.
  - Drive on shared hosting only when small: the dry run shows the total Drive size first; under a threshold the tab may move it, above it we advise SaaS or Docker. The threshold is set in chunk H.
  - Amends import-queue decision 1 for this flow only. A cron driver on shared hosting is not in scope.
- [x] **B — self-host credentials.** Decided (product lead, 2026-12-18): self-host uploads its own key, with our step-by-step guide for domain verification, the org-policy override and enabling the APIs.
  - Rejected alternative: a hosted relay through our service, because their data would pass through us.
- [ ] **B — to verify:** Google CalDAV with `calendar.readonly` and CardDAV with `carddav` alone. The spike used the read-write `calendar` scope.
- [x] **F — Docs and Sheets conversion.** Decided (product lead, 2026-12-18): option (a). The Office importers run in the browser. The options were:
  - (a) Store `.docx`/`.xlsx` in Drive; people convert on open with the existing importers.
  - (b) Convert during the move in the driving tab.

  Chosen: (a) now, with a later "convert all" action.
- [x] **G — Projects and Groups.** Decided (product lead, 2026-12-18):
  - Default: every shared drive becomes its own Team, with the drive's members.
  - Optional per drive: the admin turns its top-level folders into Projects inside that one Team. The mapping screen warns that every Team member then sees every Project.
  - Google Groups are offered as Team suggestions, never created silently.
- [x] **C — roles.** Decided (product lead, 2026-12-18): admin is never granted silently. People who were Google super admin show "Admin in Google" with the admin box pre-ticked; the admin confirms before the run.

No chunk starts while its checkbox is open. Every chunk can start; only the B to-verify item is still open.

## Invariants

- **Imports never send iMIP.**
  - A wrong change: a mover or import path that writes through DAV mails every attendee, external guests included.
  - Proof: `path: packages/api/tests/Feature/Calendars/CalendarsEventImportTest.php` assertion `test_import_with_external_and_local_attendees_sends_no_invitation` (lands with chunk A).
- **Native CalDAV clients still send invitations.**
  - A wrong change: suppressing iMIP globally breaks real invites.
  - Proof: `path: packages/api/tests/Feature/Calendars/CalendarsCalDavImipTest.php` assertion `test_caldav_invite_to_an_external_address_sends_one_imip_request`.
- **Google's yearless birthday parses** on DAV PUT and on import.
  - A wrong change: a 500 on PUT and a dropped contact on import.
  - Proof: `path: packages/api/tests/Unit/Contacts/VCardValueParameterRepairTest.php` assertion `test_google_yearless_birthday_gets_its_own_parameter_and_parses`, and the feature tests `test_carddav_put_of_a_google_yearless_birthday_is_stored_not_a_500` and `test_import_google_yearless_birthday_creates_the_contact` (chunk A).
- **The per-user file imports keep working unchanged** for Contacts and Calendar.
  - A wrong change: a mover refactor of the import services breaks the browser import.
  - Proof: `cmd: php vendor/bin/phpunit tests/Feature/Calendars/CalendarsEventImportTest.php tests/Feature/Contacts/ContactsCardImportTest.php`.
- **The key is never exposed.**
  - A wrong change: the key or a token leaks through a log line or an API response.
  - Proof: chunk B adds `path: packages/api/tests/Feature/Admin/GoogleConnectionTest.php` assertion `test_uploaded_key_is_never_returned_or_logged`.
- **A re-run creates no duplicates.**
  - A wrong change: new UIDs or new names on each run double every item.
  - Proof: chunk H adds `path: packages/api/tests/Feature/Admin/GoogleMigrationRunTest.php` assertion `test_second_run_overwrites_and_adds_only_changes`.
- **Main still works without the next chunk.** Each chunk ships behind the admin route group, with no UI entry point before chunk I.
  - Proof: `cmd: composer done-gate` (or the CI shards) on each chunk PR.

## Chunks

### Chunk A: Import safety fixes
- **Skill:** api
- **Inputs:**
  - Yearless `BDAY` parse crash in `readVCard`. `path: packages/api/app/Services/VObject/VObjectPayloadGuard.php:80`
  - CardDAV plugin validation. `path: packages/api/app/Dav/SabreServerFactory.php:168`
- **Done when:**
  - The repair runs before the CardDAV plugin validates and in `readVCard`.
  - The three chunk A tests named under Invariants pass.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Contacts tests/Unit/Contacts tests/Feature/Calendars/CalendarsEventImportTest.php tests/Feature/Calendars/CalendarsCalDavImipTest.php`
- **Parallel with:** B, C

### Chunk B: Google connection and client
- **Skill:** api, security
- **Inputs:**
  - Admin route group. `path: packages/api/routes/api.php:528`
  - Spike client behaviour (JWT RS256, token per person and scope, retry): Epic #2930, Technical design.
- **Done when:**
  - `GoogleCredentials` holds either a hosted signer (KMS-backed, client ID only) or an uploaded key (encrypted at rest).
  - A `GoogleTokenSource` caches tokens per person and scope set.
  - A paged, retrying `GoogleHttp` client exists.
  - An admin endpoint tests access per data type, and names the missing scope on `unauthorized_client`.
  - The CalDAV and CardDAV readonly-scope question is answered and recorded in spec.md.
  - Tests use a fake token endpoint and fake Google responses.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleConnectionTest.php` and the done gate.
- **Parallel with:** A, C

### Chunk C: People mapping
- **Skill:** api
- **Inputs:**
  - Admin user creation. `path: packages/api/routes/api.php:528`
  - Directory API users list (spike: name, email, aliases, suspended, isAdmin).
- **Done when:**
  - An endpoint lists Google people with a proposed account each: existing account matched by email, or a new username from the local part.
  - Collisions are flagged.
  - Creating mapped accounts sends each person a set-password invite.
  - No admin role is granted automatically.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GooglePeopleMappingTest.php`
- **Parallel with:** A, B (after B's client interface is merged)

### Chunk H: Run model, progress, report, delta
- **Skill:** api
- **Inputs:**
  - Apple archive prepare + step routes. `path: packages/api/routes/api.php:457`
  - No queue worker by default. `path: packages/api/.env.example:55`
  - Open decision H.
- **Done when:**
  - A migration run has per-person, per-data-type jobs. Each job advances in bounded steps that fit the step budget and stores a cursor (page token, or Google sync token after the first pass).
  - Progress is readable per person.
  - The report lists moved counts and losses with reasons.
  - A second run uses the sync tokens (Calendar `syncToken`, People `syncToken`, Drive `changes`) and adds only changes.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleMigrationRunTest.php`
- **Parallel with:** C

### Chunk D: Calendar, Tasks and Keep movers
- **Skill:** api
- **Inputs:**
  - `CalendarEventRepository::importFromIcs`. `path: packages/api/app/Services/Calendars/CalendarEventRepository.php:246`
  - `TaskImportService::importFromIcs`. `path: packages/api/app/Services/Tasks/TaskImportService.php:52`
  - NoteJournalConverter. `path: packages/api/app/Services/Notes/Conversion/NoteJournalConverter.php:19`
- **Done when:**
  - Owned calendars come from Google CalDAV, with name and colour from calendarList.
  - Tasks become VTODO with `RELATED-TO` parent links.
  - Keep notes become Notes, with checklists as Markdown and the tag `google-keep`.
  - `colorId`, `eventType` and Keep attachments are reported.
  - A fixture-based test replays the spike's recorded Google responses: recurrence override, EXDATE, Meet link, external attendee, yearless birthday.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleCalendarMoverTest.php tests/Feature/Admin/GoogleTasksKeepMoverTest.php`
- **Parallel with:** E, F (after H's step interface)

### Chunk E: Contacts mover with People API merge
- **Skill:** api
- **Inputs:**
  - `ContactCardRepository::importVcards`. `path: packages/api/app/Services/Contacts/ContactCardRepository.php:142`
  - Spike finding: `addressbook-query` returns 400; multiget works; groups, userDefined and SIP are missing from the vCard.
- **Done when:**
  - Cards come via PROPFIND + multiget in batches of 100.
  - Group membership becomes contact groups.
  - `userDefined` and SIP are added from the People API.
  - The spike's rich fixture card round-trips with every field.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleContactsMoverTest.php`
- **Parallel with:** D, F

### Chunk F: Drive mover
- **Skill:** api
- **Inputs:**
  - Spike Drive rules: owned only, `/` → `∕`, ` (2)` dedupe, shortcuts skipped, 10 MB export cap, Forms not exportable.
  - Open decision F.
- **Done when:**
  - The owned folder tree and files land under a `Google Drive` folder in the person's Drive.
  - Downloads stream to a temp file and are never held as a full string.
  - Native files are exported per decision F.
  - Shares between colleagues on personal items become WGW shares; shares to outsiders are reported.
  - A 40 MB fixture file moves byte-exact.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleDriveMoverTest.php`
- **Parallel with:** D, E

### Chunk G: Shared drives → Teams
- **Skill:** api
- **Inputs:**
  - Admin groups endpoints. `path: packages/api/routes/api.php:535`
  - Mapped accounts from C.
  - Open decision G.
- **Done when:**
  - Each selected shared drive becomes a Team with mapped members, and its files land in the Team Drive.
  - Commenters and readers are listed as widened in the report.
  - The optional top-folder → Project choice works per decision G.
- **Verify with:** `cmd: php vendor/bin/phpunit tests/Feature/Admin/GoogleSharedDriveMoverTest.php`
- **Parallel with:** D, E, F (after C)

### Chunk I: Admin settings UI
- **Skill:** apps-ui
- **Inputs:**
  - Endpoints from B, C, H.
  - Admin settings layout decisions (sidebar groups, autosave rules) from the product lead.
- **Done when:**
  - The admin can connect (our client ID and scopes shown with copy buttons; self-host key upload), test access, map people, start a run, watch progress per person, read the report, run the delta pass, and see the "remove our access in Google" reminder.
  - The UI is verified in the real app with Playwright.
  - **Visible UI: waits for the product lead's review before merge.**
- **Verify with:** `cmd: pnpm --dir packages/apps exec vitest run src/admin` plus a Playwright run against a fake Google server.
- **Parallel with:** none (after H)

### Chunk V: Cross-chunk verify
- **Skill:** testing
- **Inputs:** merged chunks A–I; the spike seed script recreated as a test fixture generator against a trial Workspace.
- **Done when:**
  - A read-only verifier returns `PASS` or `PASS_WITH_NITS` ([developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md)).
  - An end-to-end run against a real trial Workspace matches the spike numbers (100 % owned UIDs, every contact field, owned files byte-exact, 0 iMIP).
- **Verify with:** the verifier prompt and the run report.
- **Parallel with:** none

## Test plan

- [ ] API: OpenAPI first for each new admin endpoint → failing feature test → implement → `composer done-gate` ([testing/test-first.md](../../skills/testing/test-first.md)).
- [ ] Recorded Google fixtures from the spike (ICS, vCards, People JSON, Drive listings) as test inputs; no live Google in CI.
- [ ] UI: Storybook mock tier for the wizard states, Vitest for mapping logic, Playwright in the real app (chunk I).
- [ ] Manual end-to-end against a trial Workspace before the Goal is marked Fulfilled (chunk V).

## Doc updates (only if user wants)

- Admin guide: hosted delegation entry (client ID and scopes); self-host key steps (domain verification, org-policy override, APIs); removing access afterwards.

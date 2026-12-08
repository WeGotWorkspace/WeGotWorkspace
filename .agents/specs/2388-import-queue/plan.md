# Imports run on the device first: one local-first import for Contacts, Notes, Tasks and Calendar

## Goal

Every import in Contacts, Notes, Tasks and Calendar is read on the device in a worker, saved locally as `pendingSync` objects in chunks, and sent to the server in batches through the offline outbox. Items are visible in about half a second and the import works offline, survives reloads and a second tab. Apple `.abbu` and `.icbu` archives are converted on the server to vCard and ICS and then imported the same way. A quality gate (golden compare with the server converter, round trip, fuzz, import report) proves nothing is lost. Details and decisions: [spec.md](./spec.md).

## Budget

The Goal (WeGotWorkspace/Product#154) is Identified, not scheduled. Once adopted, this work draws from the import and data-portability work under that Goal. It displaces nothing already Adopted. It replaces the server-queue plan of the previous revision, whose draft PRs (#2576, #2577) stay paused. #2387 (merged 2026-11-26) already covers the urgent data loss.

## Non-goals

- Server-side progress without an open tab; cross-device visibility.
- Changing or removing the REST import endpoints.
- A browser SQLite or WAL reader.
- Swapping the tokenizer for ical.js.
- A separate import view or sidebar item.

## What exists

- The spike (branch `spike-local-first-import`) measured 18,875 vCards (6.3 MB, synthetic): first cards visible in 0.54 s, all saved on the device in about 1.8 s, 18,854 on the server after 326 s with 95 `ContactCard/set` requests, a reload mid-sync and mid-save both finished without duplicates, and a second tab sent nothing. `path: .claude/reports/2026-12-04-local-first-import-spike.md` (branch `spike-local-first-import`, sections 4 and 5)
- The spike's TS reader, shared seams (`commitChunk`, `settleBatch`) and golden fixtures live on that branch and are the starting point for chunks A to C. `path: packages/apps/src/lib/local-import/commit-chunk.ts:14` (branch `spike-local-first-import`), `path: packages/apps/src/lib/contacts-import/vcard-golden.test.ts` (same branch)
- That golden test already allows only two cards the server cannot read (Latin-1 and soft-wrapped quoted-printable); everything else must be identical. `path: packages/apps/src/lib/contacts-import/vcard-golden.test.ts:21` (same branch)
- The server converter is `VCardJsContactConverter`; it seeds a missing UID from the whole card text. `path: packages/api/app/Services/Contacts/Conversion/VCardToJsContactConverter.php:44`, `path: packages/api/app/Services/Contacts/Conversion/ConversionUidNameMethods.php:29`
- The seed hash is `urn:uuid:` plus sha256 of the seed. `path: packages/api/app/Services/VObject/ICalendarUid.php:12`
- Per-object caps: 512 KiB vCard, 512 vCard properties, 64 iCalendar components, 512 KiB per ICS body. `path: packages/api/app/Services/VObject/VObjectPayloadGuard.php:20`, `path: packages/api/app/Services/VObject/VObjectPayloadGuard.php:31`, `path: packages/api/app/Services/VObject/VObjectPayloadGuard.php:33`
- JMAP set requests allow at most 200 objects and, today, 2,000,000 bytes; the 2 MiB and 4 MiB card caps need a larger request size. `path: packages/api/app/Services/Jmap/JmapCapabilities.php:103`, `path: packages/api/app/Services/Jmap/JmapCapabilities.php:118`
- A duplicate UID is thrown as `alreadyExists` and then flattened to `invalidProperties` in the JMAP answer, so the client matches the description text. `path: packages/api/app/Services/Contacts/ContactCardUidGuard.php:26`, `path: packages/api/app/Services/Jmap/JmapSetErrors.php:45`
- `ContactCardSetMethod`, `CalendarEventSetMethod` and `NoteSetMethod` are the JMAP create paths; `NoteSetMethod` maps create errors through the same `JmapSetErrors`. `path: packages/api/app/Services/Jmap/Methods/ContactCardSetMethod.php:29`, `path: packages/api/app/Services/Jmap/Methods/NoteSetMethod.php:57`
- Tasks create one task per request; the only bulk path is the ICS import. There is no `Task/set`. `path: packages/api/routes/api.php:354`
- Task ICS import is online-only in the app. `path: packages/apps/src/tasks-core/src/use-tasks-ics-import.ts:54`
- The Contacts client refuses to import offline today. `path: packages/apps/src/lib/offline/contacts/contacts-hybrid-operations.ts:350`
- Contact rows already carry `pendingSync`. `path: packages/apps/src/lib/offline/contacts/contacts-schema.ts:40`
- Background traffic goes through one browser-wide pacer at 20 requests per minute. `path: packages/apps/src/lib/offline/core/background-sync-pacer.ts:19`
- One tab at a time can hold a cross-tab lock. `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:321`
- The Calendar client posts the whole file text in one call; the server import takes one request with the 512 KiB cap. `path: packages/apps/src/lib/api/wgw/calendar.ts:279`, `path: packages/api/app/Services/Calendars/CalendarEventRepository.php:246`
- ICS files are split into UID groups (master plus overrides) by `ICalendarUidGroupSplitter`. `path: packages/api/app/Services/VObject/ICalendarUidGroupSplitter.php:22`
- Notes import converts in the browser with a client `uid`; a 409 for that uid counts as already created. `path: packages/apps/src/notes-core/src/notes-markdown-import-wgw.ts:44`
- vCard import persists contacts before groups so member uids resolve. `path: packages/api/app/Services/Contacts/ContactCardRepository.php:143`
- Group cards are recognised by `X-ADDRESSBOOKSERVER-KIND` and member lines; member URIs use `urn:uuid:`. `path: packages/api/app/Services/Contacts/ContactCardKindFilter.php:15`, `path: packages/api/app/Services/Contacts/MemberUriSanitizer.php:20`
- The Contacts import dialog takes files plus a target `addressBookId`. `path: packages/apps/src/contacts-core/src/contacts-import-dialog.tsx:51`
- The installer checks `pdo_sqlite` only when the database driver is sqlite. `path: packages/api/app/Services/Installer/InstallerEnvChecker.php:28`
- The server queue ([#2577](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/2577)) and client queue core ([#2576](https://github.com/WeGotWorkspace/WeGotWorkspace/pull/2576)) are open drafts. `cmd: gh pr view 2577 --json isDraft,state`
- Apple archive facts from the earlier spike: `.abbu` is a zip of SQLite files in WAL mode; the Calendar archive is `Calendar.sqlitedb` plus `Info.plist`. `path: .claude/reports/2026-12-03-abbu-import-spike.md` (spike branch of the lead; not on main). sql.js read 100 of 150 rows from a WAL database in the local-first spike. `path: .claude/reports/2026-12-04-local-first-import-spike.md` (branch `spike-local-first-import`, section 8)

## Considered

Considered: the server queue (#2577 job tables, `Import/step`, #2576 client core) as the default path — rejected by the product lead on 2026-12-07 because it gives no local objects until they are pulled back (about 472 `ContactCard/get` pages, 24 min at the pacer rate), cannot start offline, and keeps cursor state on the server; kept paused, and only the conversion-step idea is reused for Apple archives. Considered: `ical.js` as tokenizer — rejected because it throws on bare type parameters, leaves quoted-printable undecoded, garbles an extended-form `REV`, and changes property ids on 424 of 18,875 cards, for 23 KB gzip (spike addendum). Considered: `sql.js` and the official `sqlite-wasm` for `.abbu` in the browser — rejected because neither replays the WAL (silent loss of newest rows, measured 100 of 150) and a hand-written WAL merge is a component of its own; the server reads the database natively. Considered: the existing offline outbox and `pendingSync` rows — chosen, extended with one batched kind (`createBatch`) instead of a new queue. Considered: Drive's upload queue — rejected for imports (rows and handoff are Drive-specific); its chunked upload is reused only to carry an archive to the server.

## Affected packages

- packages/apps
- packages/api
- docs

## Dependencies

1. Chunk A (foundation), chunk B (reader), chunk D (server Contacts follow-ups), chunk G (server Tasks, Notes, Calendar follow-ups) and chunk K (archive layer) can start together.
2. Chunk C (quality gate) needs B; its golden compare shrinks to zero exceptions when D lands.
3. Chunk E (Contacts UI) needs A, B, C and D.
4. Chunk F (hidden-tab behaviour) needs E and its open decision.
5. Chunk H (Notes) needs A, D and G. Chunk I (Tasks) needs A and G. Chunk J (Calendar) needs A, D and G.
6. Chunk L (`.abbu` adapter) needs K and, for the larger caps, the separate server change named under Open decisions. Chunk M (`.abbu` dialog) needs L and E. Chunk N (`.icbu` adapter) needs K and J.
7. Chunk V runs last.

## Open decisions

- [ ] **Hidden tab (chunk F).** If every tab of the app is hidden, the browser slows the sync to about one batch a minute (spike: 18,179 of 18,854 synced after 30 minutes). Chunk E ships the visible-tab takeover only. Whether chunk F adds a notice in the status chip, or something more, is for the product lead. Chunk F does not start until this is answered.

- [ ] **To verify (chunks D and L).** The separate server change that raises the card caps to 2 MiB (normal) and 4 MiB (group, members not counted in the 512-property cap) is reported as in progress by the product lead on 2026-12-08; its number and landing are not cited here. Until it lands, the device pre-check, fixtures and tests use today's caps and read them from the server.

Decided, not open: external photos are embedded and photos are downscaled, never dropped; big groups are imported and only an exact all-contacts group is skipped; every converter escapes every property value; the dialog has a per-source target and an overlap note (spec decisions 9 to 13). All BDAY-like fields convert on the device immediately, proven by the golden gate (chunk C). The `Note/set` and every `*/set` duplicate answer is `alreadyExists` with `properties: ["uid"]` (chunks D and G). With local-first there is no separate import view; the app stays on its list with the chip (spec decision 8).

## Invariants

- No data loss in conversion: the TS reader equals the server converter on every committed fixture card, with zero allowed differences once chunk D lands. A wrong change drops or alters a vCard field silently. Proof: `path: packages/apps/src/lib/local-import/vcard/vcard-golden.test.ts` assertion `matches the PHP converter on every fixture card`.
- vCard to JSContact to vCard keeps every original property. A wrong change loses a property that has no mapping. Proof: `path: packages/apps/src/lib/local-import/vcard/vcard-roundtrip.test.ts` assertion `round trip keeps every original property`.
- A bad line never drops a card, and an unreadable card stays visible. A wrong change loses a card in a broken file. Proof: `path: packages/apps/src/lib/local-import/vcard/vcard-fuzz.test.ts` assertion `a bad line never drops a card`.
- Unknown properties survive. A wrong change turns an `X-` property into nothing. Proof: `path: packages/apps/src/lib/local-import/vcard/vcard-unknown-props.test.ts` assertion `keeps unknown properties in vCardProps`.
- The report adds up. A wrong change shows "done" while cards are missing. Proof: `path: packages/apps/src/lib/local-import/import-report.test.ts` assertion `never reports done unless in file equals saved plus duplicates plus failed`.
- The source text stays until the server confirmed everything. A wrong change deletes the only copy of a failed card. Proof: `path: packages/apps/src/lib/local-import/import-source.test.ts` assertion `keeps the source text until every object is confirmed`.
- Resume after reload: a reload mid-save and mid-sync finishes the import with no duplicate and no missing card. Proof: `path: packages/apps/src/lib/local-import/local-import-resume.test.ts` assertion `finishes after a reload mid-save and mid-sync`.
- Second tab sends nothing while the first holds the lock, and a visible tab takes the lock over from a hidden one. A wrong change sends every batch twice or stalls in a hidden tab. Proof: `path: packages/apps/src/lib/local-import/import-sender-lock.test.ts` assertions `second tab sends nothing` and `visible tab takes over from a hidden tab`.
- Offline start: an import started with no network saves every object locally, shows "Waiting for connection" and syncs when online, including after a reload on the production build. A wrong change leaves the import silently doing nothing (the worker script cannot load). Proof: `cmd: pnpm --dir packages/apps exec playwright test e2e/local-import-offline.spec.ts` (production build, service worker active).
- Re-import adds nothing, on the same device and on a fresh device that asks the server which UIDs exist. A wrong change uploads a whole book to learn it is a duplicate, or creates duplicates. Proof: `path: packages/apps/src/lib/local-import/local-import-reimport.test.ts` assertions `same device sends nothing` and `fresh device sends only unknown UIDs`; `path: packages/api/tests/Feature/Jmap/JmapContactUidsExistTest.php` assertion `answers which uids exist`.
- The client and the server give the same UID to a card without `UID`. A wrong change makes a re-import add duplicates. Proof: `path: packages/api/tests/Feature/Contacts/ContactUidSeedParityTest.php` assertion `client seed fixtures equal server seeds`.
- A duplicate answer is typed for every `*/set` that creates by UID. A wrong change makes the client count a duplicate as a failure. Proof: `path: packages/api/tests/Feature/Jmap/JmapSetDuplicateAnswerTest.php` assertion `contact card, event and note creates answer alreadyExists with properties uid`.
- The sync stays below the request budget, also across a reload. A wrong change gets the user's IP banned on a shared host. Proof: `cmd: pnpm --dir packages/apps exec playwright test e2e/local-import-request-budget.spec.ts` assertion `never exceeds 55 requests in any minute`.
- A batch never exceeds the server's request size, and a card above it is a visible typed error. A wrong change gets a whole batch refused or drops a large card silently. Proof: `path: packages/apps/src/lib/local-import/batch-sizing.test.ts` assertions `chunks by serialized bytes and count from the capability value` and `an oversized card goes alone and a card above the host limit becomes a typed error`; `path: packages/api/tests/Feature/Jmap/JmapSessionRequestSizeTest.php` assertion `max size request is the smaller of 5000000 and post_max_size`.
- The server stays the truth for per-object limits. A wrong change lets an oversize object through because the device checked. Proof: `path: packages/api/tests/Feature/Jmap/JmapContactsPayloadBoundsTest.php` assertion `test_contact_import_body_over_configured_cap_returns_payload_too_large`.
- The REST import endpoints keep their behaviour and limits. A wrong change lets an API client post an unbounded `.ics`, or breaks multi-card and multi-group imports. Proof: `path: packages/api/tests/Feature/Calendars/CalendarsEventImportTest.php` assertion `test_import_body_over_max_ics_bytes_returns_payload_too_large`; `path: packages/api/tests/Feature/Contacts/ContactsCardImportTest.php` assertion `test_import_multi_vcard_file_creates_all_contacts`; `path: packages/api/tests/Feature/Tasks/TasksImportTest.php` assertion `test_vtodo_only_file_imports_every_uid_group`.
- A calendar import never sends invitations. A wrong change emails every attendee of an old event. Proof: `path: packages/api/tests/Feature/Calendars/CalendarEventImportNoSchedulingTest.php` assertion `import create sends no scheduling messages`.
- A UID group (master plus overrides) is never split across requests. A wrong change loses overrides. Proof: `path: packages/apps/src/lib/local-import/ics/ics-chunking.test.ts` assertion `keeps a master and its overrides in one batch`.
- A pending imported note keeps its alt text when the person edited it before images upload. A wrong change overwrites their edit. Proof: `path: packages/apps/src/lib/local-import/notes/note-image-job.test.ts` assertion `does not swap images into an edited note`.
- Photos are never dropped by the archive adapter: an external photo is embedded, an over-cap card gets its photo downscaled, and the report lists "photo reduced". A wrong change loses photos silently. Proof: `path: packages/api/tests/Feature/AppleArchiveContactsPhotoTest.php` assertions `embeds an external photo` and `downscales only the photo of an over-cap card and reports it`.
- A big group is imported and only an exact all-contacts group is skipped. A wrong change drops a large real group, or imports the catch-all. Proof: `path: packages/api/tests/Feature/AppleArchiveContactsGroupTest.php` assertions `imports a group of many thousand members` and `skips only a group equal to every contact and reports it`.
- A raw line break or control character in any property value cannot break a card. A wrong change produces a card the parser rejects. Proof: `path: packages/api/tests/Feature/AppleArchiveEscapingTest.php` assertion `an email value with a raw newline yields one valid card`; `path: packages/apps/src/lib/local-import/vcard/vcard-fuzz.test.ts` assertion `a bad line never drops a card`.
- A zip entry with `..`, an absolute path or a symlink never writes outside the temp directory. A wrong change is an arbitrary file write. Proof: `path: packages/api/tests/Feature/AppleArchiveExtractionTest.php` assertion `rejects_path_traversal`.
- Data that lives only in the `-wal` file is converted. A wrong change silently drops recent edits. Proof: `path: packages/api/tests/Feature/AppleArchiveWalTest.php` assertion `reads_wal_only_contact`.
- After chunk A, main still works without chunk B: the foundation has no caller and the apps done gate passes. Proof: `cmd: pnpm test:apps-done-gate`.
- After chunk D, main still works without chunk E: the new answers are additive; clients that match the old text still work. Proof: `cmd: pnpm test:api-done-gate`.
- After chunk K, main still works without chunk L: the archive layer has no caller. Proof: `cmd: pnpm test:api-done-gate`.

## Chunks

### Chunk A: local-import-foundation
- **Skill:** workspace, testing
- **Inputs:** spike seams — `path: packages/apps/src/lib/local-import/commit-chunk.ts:14` (branch `spike-local-first-import`); pacer — `path: packages/apps/src/lib/offline/core/background-sync-pacer.ts:19`; lock — `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:321`; pendingSync rows — `path: packages/apps/src/lib/offline/contacts/contacts-schema.ts:40`
- **Done when:** `lib/local-import` holds the format-agnostic seams: record and source store, chunked writer (objects, one `createBatch` outbox row and record bump in one transaction), batched sender through the pacer with 429 back-off that sizes chunks from the capability's request size by serialized bytes and count (a single oversized card goes alone; a card above the host limit becomes a typed per-card error in the report), settle (created re-keyed, duplicate dropped, refusal kept with `syncError`), import report, worker transport with main-thread fallback, status model for the chip and the filter, sender lock with visible-tab takeover. Live `/changes` pulls pause while this tab sends; created ids this device already owns are not fetched back; the list refreshes from the local cache while offline. The account is passed explicitly, not through a module-level holder. A pending object can be edited locally. Nothing calls it yet.
- **Verify with:** Vitest with fake-indexeddb and a fake set method: reload mid-save and mid-sync, second tab, hidden-tab takeover, offline start, edit of a pending object; `pnpm test:apps-done-gate`.
- **Parallel with:** B, D, G, K

### Chunk B: vcard-reader
- **Skill:** workspace, testing
- **Inputs:** spike reader and extra fields — `path: packages/apps/src/lib/contacts-import/vcard-to-jscontact.ts` and `vcard-extra-fields.ts` (branch `spike-local-first-import`); server converter — `path: packages/api/app/Services/Contacts/Conversion/VCardToJsContactConverter.php:44`
- **Done when:** `lib/local-import/vcard/` holds our own tokenizer (folding, quoted-printable with CHARSET and soft breaks, bare and quoted parameters, per-line tolerance), the JSContact mapping including the whole extra-fields family, the same UID seed as the server, per-object cap pre-checks, and the worker entry. ical.js is not a dependency. Unknown properties are kept in `vCardProps`.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/local-import/vcard`; `pnpm test:apps-done-gate`.
- **Parallel with:** A, D, G, K

### Chunk C: vcard-quality-gate
- **Skill:** testing, workspace
- **Inputs:** golden fixtures and test — `path: packages/apps/src/lib/contacts-import/vcard-golden.test.ts:21` (branch `spike-local-first-import`); spike compare tooling — `path: .claude/spike-local-first-import/convert.php` (same branch)
- **Done when:** the fixtures include a card whose value breaks across a raw line (as the escaping bug produced) and the reader keeps that card; CI runs the golden compare (PHP converter output committed as NDJSON next to synthetic fixtures, regenerated by a script and checked for drift in CI), the round trip, the fuzz and garbage test, the unknown-property test, and the import report test; any difference fails; the only exceptions are the two Apple shapes the server cannot read, each named in the test. A local-only script runs the reader on real Apple, Google and Outlook exports, prints the report, never writes the data anywhere in the repo, and the run is recorded in the PR as numbers only.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/lib/local-import/vcard`; `pnpm test:apps-done-gate`; the local run on real exports, reported as counts.
- **Parallel with:** none (after B)

### Chunk D: server-contacts-followups
- **Skill:** api, security
- **Inputs:** duplicate flattening — `path: packages/api/app/Services/Jmap/JmapSetErrors.php:45`; UID guard — `path: packages/api/app/Services/Contacts/ContactCardUidGuard.php:26`; seed — `path: packages/api/app/Services/Contacts/Conversion/ConversionUidNameMethods.php:29`; vCard importer — `path: packages/api/app/Services/Contacts/ContactCardRepository.php:143`
- **Done when:** `maxSizeRequest` is 5,000,000 bytes, capped by the host's `post_max_size`, and exposed in the JMAP session capabilities (OpenAPI updated); `JmapSetErrors` answers a duplicate with `alreadyExists` and `properties: ["uid"]` for `ContactCardSetMethod`, `CalendarEventSetMethod` and `NoteSetMethod` (insertion point named per method); a vendor query answers which of up to 200 UIDs exist in an address book and is documented in OpenAPI; the seed removes `PRODID` and `REV` and normalises line endings, in the converter, the REST importer and the parity fixtures shared with chunk B; Latin-1 quoted-printable and soft-wrapped quoted-printable cards convert; the two named exceptions in chunk C's golden test are removed. Cards imported before keep their UID.
- **Verify with:** feature tests for each invariant row above that names chunk D; the Apple card shapes import through the REST importer; `pnpm test:api-done-gate`.
- **Parallel with:** A, B, G, K

### Chunk E: contacts-local-first-ui
- **Skill:** apps-ui, workspace, accessibility
- **Inputs:** import dialog — `path: packages/apps/src/contacts-core/src/contacts-import-dialog.tsx:51`; offline refusal to replace — `path: packages/apps/src/lib/offline/contacts/contacts-hybrid-operations.ts:350`; chip and filter spike — `path: packages/apps/src/contacts-core/src/contacts-import-chip.tsx` (branch `spike-local-first-import`)
- **Done when:** the import dialog keeps the address-book choice, closes after Start and works offline; the Contacts header shows the status chip ("Syncing 12,000 of 18,875", "Waiting for connection", "N synced, M failed"); a "Not synced yet" filter lists `pendingSync` contacts; a failed card shows its error in the list row and in the detail; a visible tab takes over the sender lock; the header count no longer double-counts pending cards; the report is shown at the end and never says done unless it adds up; the sign-out confirm counts unsynced import objects. REST batching stays only for API clients.
- **Verify with:** RTL for chip, filter and error state; browser e2e with the 18,875-card synthetic fixture class on the production build: reload mid-save and mid-sync, close and reopen the tab, offline start and back online, second tab, re-import; request budget spec; screenshots for the product lead (UI waits for review).
- **Parallel with:** none (after A, B, C, D)

### Chunk F: hidden-tab-behaviour
- **Skill:** apps-ui, workspace
- **Inputs:** spike run — `path: .claude/reports/2026-12-04-local-first-import-spike.md` (branch `spike-local-first-import`, section 4, second tab)
- **Done when:** the behaviour chosen under Open decisions is built in the shared chip; every app inherits it.
- **Verify with:** browser e2e with a hidden importing tab and no visible tab.
- **Parallel with:** H, I, J (after E and the answer)

### Chunk G: server-set-followups
- **Skill:** api
- **Inputs:** Tasks routes — `path: packages/api/routes/api.php:354`; Note create — `path: packages/api/app/Services/Jmap/Methods/NoteSetMethod.php:57`; Calendar import — `path: packages/api/app/Services/Calendars/CalendarEventRepository.php:246`; Calendar set — `path: packages/api/app/Services/Jmap/Methods/CalendarEventSetMethod.php`
- **Done when:** a batch create for Tasks (one request, up to 200 tasks, per-task result, typed duplicate, per-object caps) with OpenAPI; `Note/set` answers the typed duplicate and `tooLarge` per note; `CalendarEvent/set` create accepts a documented `import` flag that suppresses every scheduling message (iMIP and iTIP) for that create; REST endpoints unchanged.
- **Verify with:** feature tests incl. the no-scheduling invariant; `pnpm test:api-done-gate`.
- **Parallel with:** A, B, D, K

### Chunk H: notes-local-first
- **Skill:** workspace, testing
- **Inputs:** Notes uid idempotency — `path: packages/apps/src/notes-core/src/notes-markdown-import-wgw.ts:44`; spike prototype — `path: packages/apps/src/lib/local-import/notes/notes-import.ts` (branch `spike-local-first-import`)
- **Done when:** the Markdown parser lives in `lib` (no lib to notes-core import); Notes import writes pending notes with a deterministic UID, chunks by count and bytes, creates with alt text and queues `uploadNoteImages` in the same transaction, swaps images by compare-and-swap, notifies when an edited note kept its alt text, and seeds the local collab room for a pending note opened offline; chip and filter as in chunk E; skip reasons, dropped tags and images-not-imported counts are kept in the report.
- **Verify with:** Vitest for each behaviour; browser e2e: multi-file import offline, going online, image upload, reload mid-import.
- **Parallel with:** I, J, F (after A, D, G; UI waits for review)

### Chunk I: tasks-local-first
- **Skill:** workspace, testing
- **Inputs:** Tasks offline message — `path: packages/apps/src/tasks-core/src/use-tasks-ics-import.ts:54`; batch create from chunk G
- **Done when:** a VTODO reader in `lib/local-import/ics/` (UID grouping with RELATED-TO subtasks) feeds the shared writer and a Tasks `createBatch` sender; Tasks import works offline; chip and filter as in chunk E.
- **Verify with:** Vitest; golden compare of the reader against the server importer on synthetic VTODO fixtures; browser e2e with reload and offline.
- **Parallel with:** H, J (after A, G; UI waits for review)

### Chunk J: calendar-local-first
- **Skill:** workspace, testing
- **Inputs:** UID grouping — `path: packages/api/app/Services/VObject/ICalendarUidGroupSplitter.php:22`; whole-file call — `path: packages/apps/src/lib/api/wgw/calendar.ts:279`
- **Done when:** an ICS to JSCalendar converter in the browser (UID groups, VTIMEZONE, RRULE, EXDATE, RDATE, VALARM, ATTENDEE, ORGANIZER) feeds the shared writer and a `CalendarEvent/set` sender with the import switch; files over 512 KiB import because the cap applies per object; chip and filter as in chunk E; the golden compare is repeated against the server's ICS path with ICS fixtures.
- **Verify with:** Vitest incl. the chunking invariant and the golden compare; a multi-year fixture of several MB; browser e2e; the no-invitations check.
- **Parallel with:** H, I (after A, D, G; UI waits for review)

### Chunk K: apple-archive-layer
- **Skill:** api, security
- **Inputs:** installer check — `path: packages/api/app/Services/Installer/InstallerEnvChecker.php:28`; archive facts — spike reports named under What exists
- **Done when:** `AppleArchive` has zip-safe extraction (traversal, symlinks, total size), `openWithWal`, Apple epoch conversion, `listSources()` for `.abbu` (several sources, root fallback) and a folder-shaped `.icbu`, and the mapper interface; temp directory cleanup; the security checklist passes for the caller-supplied archive.
- **Verify with:** feature tests with archives generated in the test (no real data), including traversal and a WAL-only row; `pnpm test:api-done-gate`.
- **Parallel with:** A, B, D, G

### Chunk L: abbu-contacts-adapter
- **Skill:** api
- **Inputs:** vCard import order — `path: packages/api/app/Services/Contacts/ContactCardRepository.php:143`; group recognition — `path: packages/api/app/Services/Contacts/ContactCardKindFilter.php:15`; member URIs — `path: packages/api/app/Services/Contacts/MemberUriSanitizer.php:20`
- **Done when:** a JMAP vendor capability lists the sources of an uploaded archive blob (name, contact count) and converts one source in budgeted steps to vCard text plus a cursor: contacts first, then groups as real group cards of any size (only a group equal to every contact of its source is skipped, and reported), photos inline and external (external ones embedded), a photo downscaled to 2048 px long side only when its card would exceed the cap and listed as "photo reduced", every property value escaped (a test with a raw newline in an email value), `FN` fallback, year-less birthdays, Apple labels, UID from `ZUNIQUEID`; OpenAPI; `pdo_sqlite`, `zip` and an image library (GD or Imagick) show as optional installer checks on mysql installs and the calls answer a clear error when missing; the blob must belong to the caller.
- **Verify with:** feature test with a generated fixture `.abcddb`; converted output passes the golden gate of chunk C when read by the TS reader; a re-import counts every card as a duplicate; `pnpm test:api-done-gate`.
- **Parallel with:** none (after K)

### Chunk M: abbu-import-dialog
- **Skill:** apps-ui, storybook
- **Inputs:** dialog — `path: packages/apps/src/contacts-core/src/contacts-import-dialog.tsx:51`; chunked upload — `path: packages/apps/src/lib/offline/drive/upload/drive-upload-chunked.ts:87`
- **Done when:** the dialog accepts a `.zip` / `.abbu` archive, uploads it with the chunked upload, lists non-empty sources with counts and a target address-book dropdown per source (default: the top choice), notes that contacts present in two sources import twice, notes a skipped catch-all group, runs the conversion steps with the cursor in the import record, and feeds each converted chunk to the local reader and writer; a missing-SQLite error points to Contacts' own vCard export. A story and tests cover one and several sources.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/contacts-core`; browser e2e with a generated archive, a reload mid-conversion and a re-import; screenshots for the product lead (UI waits for review).
- **Parallel with:** N (after L and E)

### Chunk N: icbu-calendar-adapter
- **Skill:** api
- **Inputs:** layer from chunk K; Calendar import path from chunk J
- **Done when:** a mapper from `Calendar.sqlitedb` (`CalendarItem`, `Recurrence`, `ExceptionDate`, `Participant`, `Alarm`) emits ICS with UID groups kept whole, listed as one source; the Calendar import dialog accepts the archive the same way as chunk M.
- **Verify with:** feature test with a generated fixture; output read by the chunk J converter passes the golden gate; browser e2e.
- **Parallel with:** M (after K and J)

### Chunk V: cross-chunk-verify
- **Skill:** testing
- **Inputs:** all chunks above
- **Done when:** a read-only verifier subagent (prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md)) returns `PASS` or `PASS_WITH_NITS` and the parent ran [done-checklist](../../skills/developer/done-checklist.md); the real-export report numbers and the request-budget spec are attached to the Epic.
- **Verify with:** `pnpm test:apps-done-gate`, `pnpm test:api-done-gate`.
- **Parallel with:** none

## Test plan

- [ ] Reader: failing golden, round-trip, fuzz and unknown-property tests first (chunk C), then the reader (chunk B) until zero differences.
- [ ] API: OpenAPI for the UID-exists query, Tasks batch create, import switch and archive calls → failing feature tests → implement → `pnpm test:api-done-gate`.
- [ ] UI: mock-tier Storybook stories for the chip (syncing, waiting for connection, failures), the filter, the error state, and the archive source rows; Vitest for logic; RTL for the chip and filter.
- [ ] Browser e2e per app on the production build with a service worker: full import, reload mid-save and mid-sync, offline start, second tab, hidden importing tab, re-import on the same and on a fresh device, request count per minute.
- [ ] Local-only run on real Apple, Google and Outlook exports; counts only in the PR.

## Doc updates (only if user wants)

- `docs/architecture/local-first-import.md` once chunk A lands, linking this spec folder.

## Removed since previous revision

- Chunk A: server-import-job-vcard — removed. The server job store and `Import/set`, `Import/get`, `Import/step` stay in paused draft #2577; only the conversion-step idea lives on in chunk L.
- Chunk B: server-ics-adapters — removed with the server queue.
- Chunk C: client-import-queue-core — removed. The client queue core stays in paused draft #2576; the shared seams are now chunk A.
- renamed Chunk D: import-ui-contacts → Chunk E: contacts-local-first-ui — the shared Import sidebar item and view are removed
- Chunk E: calendar-tasks-client — split into Chunk I: tasks-local-first and Chunk J: calendar-local-first.
- renamed Chunk F: notes-on-queue → Chunk H: notes-local-first — Notes no longer runs on a queue
- Chunk G: vcard-uid-seed — merged into Chunk D: server-contacts-followups.
- Invariants about Drive upload resume, Drive's uploader lock and Drive's `Uploads` sidebar rule — removed because this work no longer shares Drive's runner or sidebar; chunk M reuses the chunked upload read-only.
- Invariant "Notes import does not create a second note for the same file" — kept in effect by `Re-import adds nothing` and chunk H.

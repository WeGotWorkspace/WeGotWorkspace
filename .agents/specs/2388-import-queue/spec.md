Source: #2388 (body-hash: 4c8f9e84)
Goal: WeGotWorkspace/Product#154

# Imports run on the device first: one local-first import for Contacts, Notes, Tasks and Calendar

Technical translation of Epic [#2388](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2388), rewritten on 2026-12-07 from a server-side resumable queue to a hybrid local-first design. The folder keeps its name (`2388-import-queue`) so links stay valid. The measured spike behind the change is `.claude/reports/2026-12-04-local-first-import-spike.md` on branch `spike-local-first-import` (synthetic fixtures only). It also holds the ical.js addendum.

## Goal

A person imports a file into Contacts (`.vcf`), Notes (`.md`, `.markdown`, `.txt`), Tasks (`.ics`, VTODO) or Calendar (`.ics`, VEVENT). The browser reads the file in a worker, turns each item into a local object marked `pendingSync`, writes the objects to the account's IndexedDB in chunks, and queues them for the server in batches through the existing offline outbox (one new outbox kind, `createBatch`). The items are in the list within seconds and the import works offline. The list shows a status chip and a "Not synced yet" filter. There is no separate import view or sidebar item.

Sources the browser cannot or should not read (Apple `.abbu` contacts archive, `.icbu` calendar archive) are converted on the server to vCard or ICS in budgeted steps. The browser feeds the converted text to the same reader and writer as a plain file.

## Decisions

Product lead, 2026-12-07 (this revision):

1. **Hybrid.** Text formats are read on the device. Non-text archives are converted on the server and then imported on the device.
2. **Offline.** Once the data is vCard or ICS, the whole import works offline and syncs when the browser is online.
3. **Hidden tab.** A visible tab takes over the sync lock from a hidden tab, if technically possible.
4. **Per-card errors.** A card that fails shows its error in the list and in the detail.
5. **Lossless reader.** No data loss. Our own tokenizer is kept; ical.js was tested and rejected because it drops or alters data (spike addendum: bare type parameters throw, quoted-printable is not decoded, a REV in extended form is garbled, one bad line fails the whole card).
6. **Notes offline.** The note is created with the image's alt text; images upload when online and replace the placeholders.
7. **All BDAY-like fields convert on the device at once** (anniversaries, places, online services, languages, keys, related people, directories, personal info, localizations). The golden compare is what proves it.
8. **Same behaviour in every app.** After you start an import the dialog closes and the app stays on its list. Nothing opens a queue view, because none exists: the new items are in the list, the status chip shows progress, and the "Not synced yet" filter lists the rest. This replaces the Import sidebar item and view of the previous revision.

Product lead, 2026-11-26, kept: **resume on an open tab only** (an import continues while a tab of the app is open and resumes when one opens again; no server worker or cron).

Product lead, 2026-12-03 (Apple archives, moved here from the ad-hoc spec `000-apple-archive-import`): entry point is the existing Contacts import dialog with the target address book chosen per source; groups become real group cards, not categories; the catch-all rule is refined on 2026-12-08 below; output is vCard through the normal import, with no second write path; no `pdo_sqlite` means a clear message that points to Contacts' own vCard export, with no browser SQLite fallback; archive reading is shared with Calendar.

Product lead, 2026-12-08 (from counts on a real 18k-contact `.abbu`; no data is quoted here):

9. **External photos are embedded.** Photos stored as files next to the database (`ZIMAGEDATA` first byte `0x02` plus a uuid, files in `.AddressBook-v22_SUPPORT/_EXTERNAL_DATA`) are read and written into the vCard. The earlier spike skipped them; skipping is data loss. Some are several MB.
10. **Card size caps.** A normal card may be up to 2 MiB; a group card up to 4 MiB, and group members do not count toward the 512-property cap. If a card would still exceed its cap, only its photo is downscaled (long side 2048 px, high JPEG quality). A photo is never dropped. Each downscaled photo is listed in the import report as "photo reduced". The original stays in the person's archive.
11. **Big groups are imported.** A group with many thousands of members is imported, never silently skipped. A group is skipped only when its member set equals every contact of its source exactly (the catch-all); "nearly everyone" is imported. A skipped group is listed in the import report and shown as a note on the source row in the dialog.
12. **Every property value is escaped.** The converters escape and sanitize values in every property. A raw line break inside one email value broke one real card; that is a test case.
13. **Overlapping sources.** An archive can hold several large sources that overlap (for example iCloud and Google). The dialog chooses the target address book per source and shows a note that contacts present in two sources import twice.

## Non-goals

- A server worker, cron, or any import progress without an open tab.
- Showing an import on a device other than the one that started it.
- Direct import from Google or iCloud accounts (WeGotWorkspace/Product#101–#104, #111).
- Removing or changing the REST import endpoints (`POST contacts/cards/import`, `calendars/events/import`, `tasks/items/import`). API clients keep them with their current limits.
- Reading `.abbu` or `.icbu` in the browser (a WAL SQLite file cannot be read there without silent loss, see the spike report section 8).
- Replacing our tokenizer with ical.js.
- Word, Pages or OpenDocument import (Docs).
- Auto-created address books; Memoji, wallpaper and sync metadata in Apple archives.
- Cleaning up duplicates created before the UID seed change.

## Affected packages

- `packages/apps`: `src/lib/local-import/` (foundation, readers, writer, report), small edits to the Contacts, Notes, Tasks and Calendar offline stores and import dialogs, the status chip and the filter per app.
- `packages/api`: typed duplicate answer in `JmapSetErrors`, a UID-exists query, one UID seed, vCard quoted-printable fixes, Tasks batch create, `Note/set` answers, `AppleArchive` layer with `.abbu` and `.icbu` mappers, OpenAPI.
- `docs`: an architecture page for local-first import once the foundation lands.

## Technical constraints

- **Reader runs off the main thread.** vCard (and later ICS and Markdown) parsing runs in a module worker in chunks of at most 200 objects with an acknowledgement per chunk, so memory stays bounded. When the worker script cannot load (offline first visit, blocked worker) the same loop runs on the main thread in chunks. The worker chunk must be precached by the service worker in the production build; this is verified, not assumed.
- **One chunked writer.** One IndexedDB transaction per chunk writes the objects, one outbox row `createBatch` that names them, and the import record bump. A chunk is limited by the server's request size (see Batched sync), by serialized bytes and by count (at most 200 objects). A single object larger than a chunk goes alone in its own batch.
- **Batched sync.** Each domain sends its `createBatch` rows through its JMAP set method, one request at a time through the browser-wide pacer (`BACKGROUND_SYNC_REQUESTS_PER_MINUTE`, 20) with the 429 back-off. Batches stay within `maxObjectsInSet` (200) and `maxSizeRequest`. The server raises `maxSizeRequest` from 2,000,000 to 5,000,000 bytes so a 4 MiB group card fits; the effective value is the smaller of that and the host's `post_max_size`, and the JMAP session capabilities expose it. Clients size `createBatch` chunks from the capability value, by serialized bytes and by count, never from a constant. A card larger than the host limit becomes a typed per-card error in the import report (kept on the device with its original text), never a silent drop. Created ids are re-keyed to the server id; a duplicate drops the local copy; a refusal keeps the object with `syncError`. A UID group of events (master plus overrides) is never split across chunks or requests.
- **Server stays the truth for limits.** The device pre-checks the per-object caps and shows the card as failed; the server enforces them again and answers per object. Today the caps are 512 KiB and 512 vCard properties per card and 64 components per iCalendar object. Decision 10 raises the card caps to 2 MiB (normal) and 4 MiB (group, members not counted in the property cap) in a separate server change; the reader and the archive adapter read the cap values from the server rather than hard-coding them.
- **Lossless.** Every vCard property the reader does not map is kept in `vCardProps`, never dropped. A line the reader cannot parse is kept raw on the card and the card stays; a card that cannot be turned into an object at all is stored as a visible error card with its original text. The original source text is kept in the account database until the server has confirmed every object of the import.
- **Quality gate.** Four checks run in CI and must pass before any UI chunk merges: golden compare of the PHP `VCardJsContactConverter` against the TS reader on committed synthetic fixtures with zero allowed differences; a round trip vCard to JSContact to vCard compared with the original; a fuzz and garbage-input test; an import report that adds up. A local-only run on real exports (Apple, Google, Outlook) is part of the gate; the data stays on the machine and is never committed.
- **Import report.** Per import: in file, saved, duplicates, failed, unconverted fields. The import is never shown as done unless in file equals saved plus duplicates plus failed.
- **One UID seed.** A vCard without `UID` gets `urn:uuid:` plus the sha256 of the card text with `PRODID` and `REV` removed and line endings normalised, computed identically in the client reader, `ContactCardVcfImportSupport` / the REST importer and any server path. A test feeds the same cards to both and compares UIDs. Cards imported before this change keep their stored UID (changing a UID would break DAV clients that synced it); the one-time duplicate this can cause is accepted.
- **One typed duplicate answer.** Every `*/set` that creates by UID answers a duplicate with the same SetError: type `alreadyExists`, `properties: ["uid"]`. Today `JmapSetErrors` flattens `alreadyExists` to `invalidProperties` and the client has to match the description text. The client keeps the text match as a fallback for older servers.
- **UID-exists query.** A cheap vendor query answers which of up to 200 UIDs already exist in a collection, so a fresh device does not upload a whole book to learn that every card is a duplicate (spike: 95 requests and about 390 s wasted).
- **Request budget.** Sync of one import stays below 60 requests per minute per IP, including page loads, live pulls and a reload mid-import. While this tab sends batches, live `/changes` pulls pause and the list re-read notice is throttled to once per 15 s. The one spike run that reached 70 requests in a minute (reload, resume and page start together) is a defect to fix, not to accept.
- **One sender per account.** One tab sends at a time under a cross-tab lock. A visible tab takes the lock over from a hidden one (hidden tabs throttle timers to about one batch a minute). Other tabs show the same status live and send nothing.
- **Offline.** An import started offline writes everything locally and the status shows "Waiting for connection". Nothing is sent while `navigator.onLine` is false. The list must refresh from the local cache while offline (the spike found it did not).
- **Tasks.** Tasks have REST only: `POST tasks/items` creates one task per request and there is no `Task/set`. A batch create (one request, up to 200 tasks) is added before Tasks can be local-first. The ICS reader groups a VTODO and its subtasks by UID.
- **Calendar.** The browser needs an ICS to JSCalendar converter: whole-file UID grouping (master plus `RECURRENCE-ID` overrides in one object), VTIMEZONE mapped to IANA ids or carried as `timeZones`, RRULE / EXDATE / RDATE, VALARM, ATTENDEE and ORGANIZER. A local import **never sends invitations**: the create path used by import carries a "no scheduling side effects" switch that the server enforces. The golden compare is repeated for ICS.
- **Notes.** Markdown is parsed on the device with the existing parser; the UID is deterministic from file name and text, so a second import adds nothing. Chunks are limited by count and by bytes (bodies travel inline within the capability's request size). Offline, the note is created with the alt text and an `uploadNoteImages` outbox job is queued in the same transaction; the swap to the Drive image only happens while the note still has the body it was created with (compare-and-swap); an edited note keeps its alt text and the person gets a notice. A pending imported note opened offline needs its local-only collab room seeded with the body.
- **Apple archives (server).** One `AppleArchive` layer: zip-safe extraction (only `AddressBook-v22.abcddb`, `-wal`, `-shm` per `Sources/<uuid>/` and `.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/*`; for `.icbu` `Calendar.sqlitedb`, `-wal`, `-shm`, `Info.plist`), to a temp directory under the data directory, never the web root; no `..`, no absolute paths, no symlinks, a total uncompressed size cap; the temp directory is removed when the work ends or is swept. Database, `-wal` and `-shm` are copied together and opened from the copy so SQLite replays the WAL; a database opened without its WAL silently misses recent edits. Also in the layer: Apple epoch conversion, `listSources()` (`.abbu` several sources with a root fallback; `.icbu` one source), and a mapper interface `(db, cursor, limit) -> {text, nextCursor}`.
- **Archive transport and steps.** The archive uploads with Drive's chunked upload (`sendDriveUploadBytes`) and returns a `blobId`. Two server calls follow: list the sources with counts, then convert one source in budgeted steps (`wgw.jmap.step_max_seconds`) that return vCard or ICS text and a cursor. The cursor lives in the local import record, so a reload resumes the conversion. The converted text goes through the normal reader and writer. Memory per step does not grow with the archive. A job-less design: the server keeps no import tables.
- **`.abbu` mapping.** Contacts are emitted before groups so member UIDs resolve. UIDs come from Apple's `ZUNIQUEID` with the `:ABPerson` / `:ABGroup` suffix removed, so a re-import adds nothing. Groups become `X-ADDRESSBOOKSERVER-KIND:group` with `X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:<uid>`, whatever their size (decision 11). Only a group whose member set equals every contact of its source is skipped (the catch-all, iCloud's `card`), and it is reported. A group whose members are all missing is skipped and reported. `_$!<Home>!$_` labels map to `TYPE`; free labels use `itemN.X-ABLabel`. Year-less birthdays map to `--MMDD`. The target address book is chosen per source in the import dialog, defaulting to the book chosen at the top.
- **Photos in `.abbu`.** Inline images (first byte `0x01`) become `PHOTO`. External images (`0x02` plus uuid) are read from `_EXTERNAL_DATA` and embedded (decision 9). If a card would exceed its cap, the adapter downscales only that photo (long side 2048 px, high JPEG quality) and never drops it; the report counts "photo reduced". This needs an image library on the server (GD or Imagick); the installer lists it as an optional check next to `pdo_sqlite` and `zip`, and a missing library answers a clear error instead of dropping photos. A plain `.vcf` import is unchanged: an over-cap card stays a visible error card.
- **Value escaping.** Every converter (`.abbu`, `.icbu`) escapes backslash, semicolon, comma and line breaks per property type and strips control characters, so no value can end a line or start a new property. Test case: an email value with a raw newline produces one valid card whose value is kept.
- **Authorization.** Existing set methods already check write access per collection; the archive calls check that the blob belongs to the caller and that the caller can write to the chosen target.

## Edge cases

- Reload during parse or save: the import record and the stored source text resume the run; objects already saved are skipped by UID; a batch whose answer was lost comes back as "already exists" and counts as a duplicate.
- Reload during sync: the outbox rows are in IndexedDB and the sender continues.
- Two tabs: only the lock holder sends; the other shows the chip and takes over when the holder closes or when it is the visible one.
- All tabs hidden: the sync slows to the browser's timer throttling. The product behaviour is an open decision (plan, Open decisions).
- A file with duplicate UIDs inside it: the second counts as a duplicate, not as failed.
- A card over its cap (512 KiB or 512 properties today; 2 MiB / 4 MiB after decision 10): stays on the device as a failed card with its original text; the server's per-object answer is the same. Archive cards are the exception: the adapter downscales the photo first (decision 10).
- Unreadable card (garbage bytes, broken folding): stays as a visible error card; the rest of the file imports.
- The device runs out of room: the import stops with a clear reason, keeps what is saved, and the report says how many cards were not saved.
- Sign out with unsynced import objects: sign-out deletes the account's offline databases (`wipeOfflineAccountData`) and the confirm already asks when queued uploads would be discarded; it counts objects that are still `pendingSync` the same way.
- The target collection is deleted or unshared mid-sync: the batch is refused per object; objects stay with `syncError` and the chip names the reason.
- Editing a card that is still `pendingSync`: the edit applies to the local object; the batch carries the current text. Not covered by the spike; chunk A adds a test.
- Archive with several overlapping sources: each is listed with a count and its own target book; the dialog warns that shared contacts import twice, and the report counts them separately.
- Archive with several sources, some empty: empty ones are hidden; zero importable items overall is an error and nothing is converted. No `Sources/` folder: fall back to the root `AddressBook-v22.abcddb`. Unknown schema (not `v22`): refuse with a clear message. Contact without a name: `FN` falls back to organization; fully empty contacts are skipped and counted. A corrupt or non-SQLite entry fails that source; the others continue.
- No `pdo_sqlite` or `zip`: the archive call answers a clear error and the dialog points to Contacts' own vCard export.

## Removed since previous revision

- renamed Decisions (product lead, 2026-11-26) → Decisions — the 2026-11-26 decisions are now one block inside the single Decisions section; resume on an open tab is kept, the other two are replaced.
- Decision "Sidebar item lifetime" (2026-11-26) and decision "Notes on the same queue": replaced by decisions 8 and 6 above. There is no Import sidebar item or view.
- Technical constraints "One upload path", "Bounded steps", "Index once, as byte ranges", "Exactly once per item", "Blob lifetime", "One importer per account" (`wgw-importer` lock), "Already there for ICS": removed with the server queue (paused drafts #2577 and #2576). The per-item limits, idempotent re-import and traffic constraints are kept in new form above. The upload, step budget and blob reference pieces are kept only for archive conversion.
- Edge cases for reload during upload, job sweep, blob TTL, zero-item `Import/set` and the Notes image failure note: removed with the queue; the Notes image rule is kept under Technical constraints.

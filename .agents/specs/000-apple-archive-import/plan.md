# Apple archive import (Contacts first, Calendar-ready)

## Goal

Import an Apple Contacts archive through the existing Contacts import dialog: the server extracts it safely, converts each chosen source to vCards (contacts, then groups) and writes them with the existing vCard import. A shared layer is built so the Calendar archive can reuse everything except the mapper. Details: [spec.md](./spec.md).

## Budget

Draws from the import and data-portability work (#2388 queue, WeGotWorkspace/Product#154); displaces nothing Adopted. Not scheduled yet.

## Non-goals

- Auto-created address books, browser SQLite, the Calendar mapper, live account import.

## What exists

- vCard import persists contacts before groups so member uids resolve. `path: packages/api/app/Services/Contacts/ContactCardRepository.php:139`
- Group cards are recognised by `KIND` / `X-ADDRESSBOOKSERVER-KIND` / member lines. `path: packages/api/app/Services/Contacts/ContactCardKindFilter.php:15`
- `X-ADDRESSBOOKSERVER-MEMBER` values are handled with `urn:uuid:` prefixes. `path: packages/api/app/Services/Contacts/MemberUriSanitizer.php:20`
- The Contacts import dialog already takes files plus a target `addressBookId`. `path: packages/apps/src/contacts-core/src/contacts-import-dialog.tsx:51`
- The #2388 spec defines the chunked upload, budgeted `Import/step` and format adapters this plugs into. `path: .agents/specs/2388-import-queue/spec.md`
- The installer checks `pdo_sqlite` only when the DB driver is sqlite. `path: packages/api/app/Services/Installer/InstallerEnvChecker.php:28`
- PHP on the dev machine has `pdo_sqlite`, `sqlite3`, `zip`. `cmd: php -m | grep -i "sqlite\|zip"`
- Prototype: 7031 generated cards parse in sabre/vobject with no errors. `cmd: php .claude/spikes/abbu/validate.php packages/api <file.vcf>`
- The Calendar archive is `Calendar.sqlitedb` + `Info.plist`, WAL mode, tables `CalendarItem`, `Recurrence`, `ExceptionDate`, `Participant`, `Alarm`. `cmd: sqlite3 -readonly Calendar.sqlitedb ".tables"` (spike session, 2026-12-03)

## Considered

Considered: browser `sql.js` + `fflate` — rejected, cannot replay the WAL and holds the whole DB in memory. Considered: a Contacts-only converter with the zip logic inline — rejected by the product lead (DRY with Calendar). Considered: categories instead of group cards — rejected by the product lead. Considered: `sqlite3` CLI — rejected, not on shared hosts. Chosen: PHP `pdo_sqlite` behind a shared `AppleArchive` layer with per-app mappers.

## Affected packages

- packages/api, packages/apps, docs

## Dependencies

A → B → C. D can start with A. The #2388 queue is the transport; until it lands, B uses the REST import with batches.

## Open decisions

None.

## Invariants

- The existing `.vcf` import keeps working unchanged. A wrong change breaks plain vCard imports. Proof: `path: packages/apps/src/contacts-core/src/contacts-import-dialog.test.tsx`
- A zip entry with `..` or an absolute path never writes outside the temp dir. A wrong change is arbitrary file write. Proof: `path: packages/api/tests/Feature/AppleArchiveExtractionTest.php` assertion `rejects_path_traversal`
- Data that lives only in the `-wal` file is imported. A wrong change silently drops recent edits. Proof: `path: packages/api/tests/Feature/AppleArchiveWalTest.php` assertion `reads_wal_only_contact`
- After chunk A, main works without B: the shared layer has no caller. Proof: `cmd: composer done-gate`

## Chunks

### Chunk A: shared AppleArchive layer
- **Skill:** api, security
- **Inputs:** zip-safe extraction, WAL copy, Apple epoch, source listing — spec constraints
- **Done when:** extraction rejects traversal, symlinks and oversize; `openWithWal` reads WAL-only rows; `listSources()` works for `.abbu` (several sources, root fallback) and a folder-shaped `.icbu`
- **Verify with:** `composer done-gate`
- **Parallel with:** D

### Chunk B: contacts mapper + adapter
- **Skill:** api
- **Inputs:** prototype `.claude/spikes/abbu/abbu-to-vcf.mjs` ported to PHP; vCard import `ContactCardRepository.php:139`
- **Done when:** contacts then groups are emitted per source with a cursor; catch-all group skipped; photos inline and external; year-less birthdays; fixture archive (synthetic, no real contacts) imports and a re-import counts all as already there
- **Verify with:** `composer done-gate`; feature test with a generated fixture `.abcddb`
- **Parallel with:** none (needs A)

### Chunk C: installer check
- **Skill:** api
- **Inputs:** `InstallerEnvChecker.php:28`
- **Done when:** `pdo_sqlite` and `zip` appear as optional checks ("needed for Apple archive import") on mysql installs; the import answers a clear error when missing
- **Verify with:** `composer done-gate`
- **Parallel with:** B

### Chunk D: dialog
- **Skill:** apps-ui, storybook
- **Inputs:** `contacts-import-dialog.tsx:51`
- **Done when:** `.zip` / `.abbu.zip` accepted; source rows with count and per-source target dropdown; error state for missing SQLite support; story and test
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/contacts-core`
- **Parallel with:** A

## Test plan

- [ ] API: fixture archives generated in the test (no real personal data), failing test first
- [ ] UI: mock-tier story for one and for several sources; Vitest for the source rows
- [ ] Manual: the real sample archive on a local stack, WAL case included

## Doc updates (only if user wants)
- Architecture page for the shared Apple-archive layer once A lands.

# Spike: Apple Contacts archive (.abbu) import

Sample: `Contacten - 01-12-2026.abbu.zip` (75 MB unzipped, 7095 files). Prototype: `.claude/spikes/abbu/abbu-to-vcf.mjs` (+ `validate.php`).

## What an .abbu is

A zip of a folder, not a vCard container:

- `AddressBook-v22.abcddb` (+ `-wal`, `-shm`): Core Data SQLite. Root one is the (almost empty) local book.
- `Sources/<UUID>/AddressBook-v22.abcddb`: **one database per account** (iCloud, Google, local…). Here 4 sources: two real (3846 and 3185 contacts), two empty.
- `Sources/<UUID>/Metadata/*.abcdp`: one binary plist per person. Sync metadata, redundant with SQLite.
- `Sources/<UUID>/.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/<uuid>`: large photos (hidden dir!).
- `Metadata/*.abcdg|abcdi`, `SyncAnchor`, `migration.log`: not needed.

Tables that matter: `ZABCDRECORD` (Z_ENT 22 = contact, 19 = group), `ZABCDEMAILADDRESS`, `ZABCDPHONENUMBER`, `ZABCDPOSTALADDRESS`, `ZABCDURLADDRESS`, `ZABCDRELATEDNAME`, `ZABCDSOCIALPROFILE`, `ZABCDMESSAGINGADDRESS`, `ZABCDNOTE`, `ZABCDCONTACTDATE`, `Z_22PARENTGROUPS` (contact↔group). Schema is private to Apple (`v22`), but stable for years.

## Libraries

No maintained library reads `.abcddb` or `.abbu` (checked: nothing in npm/Packagist/PyPI worth depending on; the few repos are one-off scripts on old schema versions). Building it ourselves is small: ~130 lines for SQLite → vCard. Reusable parts we already have:

- Zip: `fflate` (already in apps), `ZipArchive` (PHP, in the API).
- SQLite: PHP `pdo_sqlite` (present here); in the browser it needs a WASM build (`sql.js` / `wa-sqlite`, ~1 MB, loads the DB into memory).
- vCard validation and the import path: sabre/vobject, `POST contacts/cards/import`, queue from #2388.

## Result of the prototype

SQLite → **vCard 3.0** per source database. 3846 cards (7.8 MB, 0.6 s) and 3185 cards (1.1 MB). All 7031 cards parse in sabre/vobject without errors or warnings; largest card 180 KB (cap is 512 KiB). Mapped: N/FN, nickname, org+department, job title, birthday, email, phone, postal address, URL, related names, social profiles, notes, groups as `CATEGORIES`, inline photos (341 of 344).

## Gotchas found

1. **WAL file.** The sample has a 2.7 MB `-wal` newer than the main file. Read the `.abcddb` alone and you silently miss recent edits. Copy db + `-wal` + `-shm` together to a temp dir and open that (PHP/sqlite does this by itself when the files sit next to each other and the dir is writable).
2. **Multiple accounts.** One archive = several address books. The import dialog needs a source picker (name from the account, e.g. iCloud vs Google), default = non-empty ones, or merge with duplicate check on UID.
3. **Labels.** Built-in labels are `_$!<Home>!$_`; custom ones are free text → `itemN.X-ABLabel` (what Apple's own vCard export does).
4. **Photos.** Inline images start with byte `0x01` + JPEG. Byte `0x02` + UUID means external file in `_EXTERNAL_DATA/` (3 in the sample). Big ones need size limits.
5. **Groups.** In the iCloud source *every* contact sits in the group `card` (3846/3846): drop groups containing everyone. Groups map to `CATEGORIES`; whether they should become WGW lists/labels is a product choice.
6. **Dates.** Apple epoch = 2001-01-01. Year-less birthdays (`ZBIRTHDAYYEARLESS`) are not handled yet → `--MMDD`.
7. **Nameless contacts**: 21 in the iCloud source (organization-only; FN falls back to org). 1 truly empty in the other.
8. Not mapped yet: instant messaging addresses (`ZABCDMESSAGINGADDRESS`), `ZABCDCONTACTDATE` (anniversaries), phonetic names, `ZIMAGEDATA` external files, `ZMEMOJI`/wallpaper (skip).

## Options

| | Where the SQLite is read | Pro | Con |
|---|---|---|---|
| **A. Browser** | `sql.js` WASM + `fflate` in a worker, output = vCard text into the #2388 queue | No big upload of 75 MB; queue, progress and idempotent re-import already exist; works on shared hosting | Ships ~1 MB WASM (lazy-loaded); the whole DB (22 MB here) in memory; needs the WAL replay in sql.js (not supported → checkpoint is not possible in-memory; would need our own WAL merge or read-only fallback) |
| **B. Server** | PHP `pdo_sqlite` on an uploaded zip | Real SQLite incl. WAL; no WASM | Upload a 75 MB zip (chunked upload exists); extraction + conversion must fit step budget; `pdo_sqlite` missing on some hosts |
| **C. Mac helper (not recommended)** | Contacts.app File → Export → vCard | No code | Loses nothing important but the user must know; the archive they have is what Apple suggests for backups |

**Recommendation: B, as a new format adapter in the #2388 import queue** (`abbu-contacts`): the zip goes up with the existing chunked upload; `Import/set` extracts only the `Sources/*/AddressBook-v22.abcddb` + `-wal` + `-shm` + `_EXTERNAL_DATA` entries to a temp dir, lists the sources (name + count) for the picker, and `Import/step` converts N contacts per step into vCards and feeds the existing card writer (UID kept, so re-import is idempotent). Reason: only a real SQLite handles the WAL correctly, and the queue already solves resume, progress and the step budget. A is viable only if we accept stale data or write a WAL merger.

## Open questions for the product lead

1. Several accounts in one archive: ask which one, or import all into separate address books?
2. Groups: just categories/labels, or Team/List objects?
3. Is a missing `pdo_sqlite` on a host acceptable (message "use vCard export instead")?

## Next

Spec via plan-feature (extends #2388 with an `abbu-contacts` adapter); keep `.claude/spikes/abbu/` as the reference mapping.

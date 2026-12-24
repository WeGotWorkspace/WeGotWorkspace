Source: ad-hoc

# Apple archive import (Contacts `.abbu` first, Calendar `.icbu` next)

Spike: `.claude/reports/2026-12-03-abbu-import-spike.md`; prototype `.claude/spikes/abbu/`. Delivery issue not filed yet; `Source: ad-hoc` until the Task/Epic exists, then re-sync to its body-hash.

## Goal

A person picks an Apple Contacts archive (`.abbu`, zipped) in the existing Contacts import dialog. The server reads the archive's SQLite databases, turns each chosen source into vCards (contacts first, then Apple groups as group cards) and writes them through the existing vCard import. The same adapter layer later serves the Calendar archive (`.icbu`: `Calendar.sqlitedb`) with an ICS output, so everything that is not format-specific lives in one shared place.

## Decisions (product lead, 2026-12-03)

1. **Entry point.** The existing import dialog in Contacts; no new place, no automatic address book creation. The person chooses the target address book.
2. **Several accounts in one archive.** The dialog lists each non-empty source (name, contact count). Each source gets its own target-address-book dropdown; default is the book chosen at the top of the dialog.
3. **Groups.** Apple groups become real group cards (`X-ADDRESSBOOKSERVER-KIND:group` with `X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:<uid>`), not categories. A group that contains every contact (iCloud's `card`) is skipped.
4. **Output is vCard.** Conversion yields vCard text that goes through the existing vCard import. No second write path.
5. **No `pdo_sqlite`.** The dialog says so and points to Contacts' own vCard export. No browser WASM fallback.
6. **DRY with Calendar.** Archive reading, WAL handling, Apple epoch, source listing and the step loop are shared; only the SQLite-to-vCard (and later SQLite-to-ICS) mapper is per app.

## Non-goals

- Creating address books automatically.
- A browser-side SQLite reader.
- The Calendar mapper itself (only the shared layer is built so it fits).
- Importing from a live iCloud/Google account.
- Memoji, wallpaper, sync metadata (`Metadata/*.abcdp`, `SyncAnchor`).

## Affected packages

- packages/api: shared `AppleArchive` reader, `abbu-contacts` format adapter on the #2388 import queue (or the REST import until that lands), OpenAPI, installer check.
- packages/apps: import dialog (file type, source rows with target dropdown).
- docs: an architecture page once the shared layer lands.

## Technical constraints

- **Transport.** The zip uploads with Drive's chunked upload; an archive is tens of MB. The REST body cap (8 MiB, `wgw.contacts.import_max_bytes`) does not apply to the archive; it applies per vCard batch.
- **Extraction.** Only `AddressBook-v22.abcddb`, `-wal`, `-shm` per `Sources/<uuid>/` and `.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/*` are extracted, to a temp dir under the data dir, never the web root. Entries are checked against zip-slip (no `..`, no absolute paths, no symlinks) and a total uncompressed size cap. The temp dir is removed when the job ends or is swept.
- **WAL.** Database, `-wal` and `-shm` are copied together and opened from the temp copy so SQLite replays the WAL. A database opened without its WAL silently misses recent edits.
- **Bounded steps.** Conversion runs N contacts per step inside `wgw.jmap.step_max_seconds`, with a stored cursor. Memory per step does not grow with the archive.
- **Order.** Contacts are written before groups so member UIDs resolve (`ContactCardRepository::importVcards` already persists groups after contacts).
- **Idempotent.** UIDs come from Apple's `ZUNIQUEID` (`:ABPerson` / `:ABGroup` suffix removed); a re-import counts cards as already there.
- **Per-card limits.** Normal cards use `VObjectPayloadGuard::MAX_VCARD_BYTES` (2 MiB once #2672 is on main), group cards `MAX_GROUP_VCARD_BYTES` (4 MiB). A card over its cap gets ONLY its photo reduced (long side 2048 px, high JPEG quality, then stepwise smaller) and the reduction is counted; a photo is never dropped. A card that still cannot fit fails with a typed reason (`photo_too_large`, `photo_unreadable`, `photo_needs_gd`, `too_large`) and is counted. A group over its cap is split into numbered group cards so no member is lost.
- **Photos.** Inline images (first byte `0x01`) become `PHOTO`; external images (`0x02` + uuid) are read from `.AddressBook-v22_SUPPORT/_EXTERNAL_DATA/<uuid>`; a contact that has only a thumbnail (`ZTHUMBNAILIMAGEDATA`, the full image lives remotely) gets the thumbnail. A missing external file is counted as `photosMissing` (the card is still converted).
- **Every value is escaped.** Control characters and invalid UTF-8 are removed, line breaks are escaped, lines are folded at 75 octets on a character boundary; one value can never break a card.
- **Entities by name.** Core Data numbers entities per database (Contact is 21 in one source and 22 in another); entities and the group join table are resolved from `Z_PRIMARYKEY` and `PRAGMA table_info`.
- **Report.** Per source: contacts in file / converted / skipped empty / failed by reason, groups in file / converted / skipped catch-all / empty, photos embedded / from thumbnail / reduced / missing, unconverted fields by kind, cards sent / imported / already there / failed by code, and `balanced` (true only when the source is finished and every number adds up).
- **Endpoints (REST, until the #2388 queue lands).** `POST contacts/imports/apple-archive` {blobId} unpacks and lists sources; `POST contacts/imports/apple-archive/{archiveId}/steps` {sourceId, addressBookId, cursor} converts and imports for at most the step budget (server keeps cursor and report; a repeated cursor returns the stored answer); `DELETE …/{archiveId}` discards. Source names are not stored in the archive; they are derived from the folder id.
- **Labels.** `_$!<Home>!$_` style labels map to `TYPE`; free text labels use `itemN.X-ABLabel`.
- **Calendar overlap.** The shared layer exposes: zip-safe extraction, `openWithWal(path)`, Apple-epoch conversion, `listSources()`, and a mapper interface `(db, cursor, limit) -> {text, nextCursor}`. `.icbu` is a plain folder with one `Calendar.sqlitedb` (WAL mode, no `-wal` in the sample) plus `Info.plist`; it has no per-account sources, so `listSources()` returns one entry for it.

## Edge cases

- Archive with several sources, some empty: empty ones are hidden; zero importable contacts overall is an error and no job is created.
- Archive with no `Sources/` folder (older or exported single book): fall back to the root `AddressBook-v22.abcddb`.
- Unknown schema (not `v22`): refuse with a clear message rather than guess.
- Contact without a name: `FN` falls back to organization; fully empty contacts are skipped and counted.
- Year-less birthdays map to `--MMDD` (Apple's year 1604 means no year; the existing import stores them as `1604-MM-DD` with `X-APPLE-OMIT-YEAR`).
- A group whose members are all missing: skipped.
- Corrupt or non-SQLite entry: that source fails, the others continue.

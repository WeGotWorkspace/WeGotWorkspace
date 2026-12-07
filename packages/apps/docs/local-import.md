# Local-first import (Epic #2388)

A file is read, parsed and saved **on the device** (in a worker), then synced in paced batches through the offline outbox. Direction and measurements: [spike report](../../../.claude/reports/2026-12-04-local-first-import-spike.md).

## Layout

| Where                                                      | What                                                                                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`lib/local-import/`](../src/lib/local-import)             | Format-agnostic seams: record store, `commitChunk` (one IndexedDB transaction per chunk), `sendPaced` + `settleBatch`, status label, report, resume hook |
| [`lib/local-import/vcard/`](../src/lib/local-import/vcard) | The lossless vCard reader: splitter (`splitVcardSegments`), tokenizer (`vcard-text`), JSContact mapping, byte decoder, worker + main-thread parse loop   |
| [`lib/contacts-import/`](../src/lib/contacts-import)       | Contacts' use of the seams: local writer (`startLocalImport`), the `createBatch` outbox sender, resume                                                   |
| `packages/api/tests/fixtures/contacts-import/`             | Synthetic fixtures + the golden files + `golden-allowlist.json`, shared with the PHP suite                                                               |

UI is not part of this layer (slice 2 wires the chip, report and error cards).

## The rule: no data loss

Every piece of a file ends up as a saved card, a counted empty card, a counted duplicate, or a **visible error card that keeps its source text** (`importSource`). A line the tokenizer cannot split is kept in `vCardProps` as `X-WGW-UNPARSED-LINE`. Bytes that are not UTF-8 are read as windows-1252, never replaced. The status says `done` only when `importReport(record).addsUp` and the server answered every card; otherwise `incomplete`. The saved source text is deleted only when the server confirmed every card and nothing failed.

## The quality gate: run these after ANY change to the reader

```bash
pnpm --dir packages/apps exec vitest run --project unit src/lib/local-import src/lib/contacts-import
```

```bash
cd packages/api && vendor/bin/phpunit tests/Unit/Contacts/VCardImportGoldenTest.php tests/Unit/Contacts/VCardImportRoundTripTest.php
```

Both run in CI (Vitest unit, PHPUnit shards), so a failing difference blocks the merge.

1. **Golden compare** — `vcard-golden.test.ts` (client) and `VCardImportGoldenTest` (server). The PHP `VCardJsContactConverter` output for every fixture is committed as `*.golden.ndjson`; the PHP test fails when the server stops matching it, the TS test fails when the client reader differs from it by even one byte. The only allowed differences are the `serverRejects` entries of `golden-allowlist.json` (each with a reason; an entry for a difference that is gone fails too). After an intended **server** change: `WGW_UPDATE_GOLDEN=1 vendor/bin/phpunit --filter VCardImportGoldenTest`, review the diff, then port it to `vcard-to-jscontact.ts` / `vcard-extra-fields.ts` until the TS test passes. The size and property limits are checked against `VObjectPayloadGuard` by the same PHP test.
2. **Round trip** — `VCardImportRoundTripTest`: vCard → JSContact → vCard, every property of the original must come back (canonical form: parameter order and case, `TYPE=INTERNET|VOICE`, folding, trailing empty components are not data). A property that does not come back fails unless it is listed under `roundTripLoss` with a level (`reader`: the data is not in JSContact either, fix both converters; `writer`: JSContact keeps it) and a reason. Properties the converter does not map are kept in `vCardProps` and come back verbatim.
3. **Garbage in** — `vcard-lossless.test.ts`: broken line, truncated card (also before another card), text between cards, empty card, 540 KB photo, 600 extra properties, multi-byte card over the byte limit, Latin-1 and UTF-16 files, and seeded random damage to the real fixtures (the splitter must hand back every non-blank line in order).
4. **Report** — `contacts-import/local-import.test.ts`: counts in file / saved / duplicates / failed / empty / kept unconverted, `done` vs `incomplete`, source retention, second import.
5. **Apple vCard 3.0** — `vcard-apple.test.ts` plus the `apple-cases` fixture (labels, `_$!<Home>!$_`, quoted-printable incl. Latin-1 and soft breaks, CHARSET, folding, escapes, base64 PHOTO, bare TYPE).

The UID of a card without UID follows one rule (`.agents/specs/2388-import-queue/uid-seed.md`, `vcard-uid-seed.ts`, test vector included); the `apple-cases` fixture holds UID-less cards that differ only in PRODID/REV, line endings and folding, so the golden compare proves both sides seed alike.

Fixtures are synthetic only. Real exports are a local check; never commit them.

## Adding a format (Notes, Tasks, Calendar)

Write the parser (worker friendly, pure), the chunked writer on `commitChunk`, one batched outbox sender on `sendPaced` + `settleBatch`, and the same golden / round-trip / garbage tests against the server converter of that format. Do not import a `*-core` package from `lib`: move shared code down.

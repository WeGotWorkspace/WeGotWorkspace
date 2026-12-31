# Suite search on the device: Drive, Docs, Sheets, Notes and Tasks on the shared search engine

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation, one app at a time, after Mail search's engine has landed.

## Goal

Move each app's search box onto the device search engine that Mail search builds (#3290, #3319, #3320), one adapter per app, and then remove document text from the server's unified index (#3030). Per-app search first; one database underneath, so a box across apps is a later UI step. See spec.md, Goal and Today, per app.

## Budget

Draws from the shared-hosting request budget (Epic #2284): each adapter's text pass is new background traffic per device, per member of a Team (spec decision C). Draws from device storage under #2642: each app's rows add to the engine's OPFS pool, with a line per app in Settings. Draws from the apps bundle only if decision B adds `pdf.js` (lazy). Displaces the server's `body_text` column and body `search_terms` rows, the server `LIKE` scans for Docs and Sheets queries, and the main-thread substring filters in Notes, Tasks and Drive.

## Non-goals

See spec.md. In short: nothing is built now; no change to the Mail search plan or to the server index until the last chunk; no box across apps in the first round; no Contacts, Calendar or chat adapters (decision G).

## What exists

Server unified index:

- `search_documents` holds `title`, `body_text` (long text) and `metadata_json` per item; `search_terms` holds one row per word and field. `path: packages/api/database/migrations/wgw/2026_06_06_000080_wgw_create_search_tables.php:21`, `:28`, `:29`, `:44`, `:45`; `path: packages/api/app/Models/SearchDocument.php:29`; `path: packages/api/app/Models/SearchTerm.php:16`
- The indexer reads the body of md, txt, csv and wtc files up to 512 KB; other files (PDF, Office, ycsv) get no body. `path: packages/api/app/Services/Search/SearchIndexerService.php:17`, `:19`, `:342`, `:345`
- It writes title, meta (category, extension, path, frontmatter) and body words, and the body text, per file. `path: packages/api/app/Services/Search/SearchIndexerService.php:142`, `:155`, `:159`, `:160`, `:163`
- Contacts are indexed as `carddav` rows with name, organisation, title, note, emails, phones and address as body text. `path: packages/api/app/Services/Search/SearchIndexerService.php:213`, `:233`, `:250`
- Calendar objects are no longer indexed (#3035). `path: packages/api/app/Services/Search/SearchIndexerService.php:280`
- Notes are indexed only as files under a `.notes` folder on Drive. `path: packages/api/app/Storage/StorageKeyClass.php:26`, `:48`; `path: packages/api/app/Services/Search/SearchIndexerService.php:120`
- WebDAV writes and FileNode changes keep the index current. `path: packages/api/app/Dav/Server/SearchIndexPlugin.php:22`, `:65`; `path: packages/api/app/Services/Jmap/FileNodes/FileNodeIndexService.php:82`
- A query matches `title` and `body_text` with `LIKE '%word%'` and term rows by prefix, inside the reader's access scope. `path: packages/api/app/Services/Search/SearchDocumentStore.php:169`, `:201`, `:202`, `:207`
- Sources are `file`, `note` and `carddav`; results carry a snippet cut from `body_text`. `path: packages/api/app/Services/Search/UnifiedSearchService.php:58`, `:100`, `:101`, `:348`
- The endpoint is `GET /search/results`, with browse mode (no query). `path: packages/api/routes/api.php:268`; `path: packages/api/app/Http/Controllers/Api/V1/Search/UnifiedSearchController.php:36`
- The admin Search pane rebuilds the index through `admin/search/jobs`. `path: packages/apps/src/admin-core/src/admin-search-pane.tsx:60`, `:80`; `path: packages/api/routes/api.php:557`; `path: packages/api/app/Services/Search/SearchIndexerService.php:263`

Other server search paths:

- `ContactCard/query` `text` matches `card_search_text`, a separate copy of card text (#3087). `path: packages/api/app/Services/Contacts/CardTextIndex.php:58`, `:63`; `path: packages/api/database/migrations/wgw/2026_12_25_001100_wgw_create_card_search_text.php:23`
- `Task/query` with `title` or `text` reads the tasks; no index holds task text. `path: packages/api/app/Services/Jmap/Methods/TaskQueryMethod.php:61`, `:62`
- `CalendarEvent/query` filters by `title` only; `Note/query` by notebook only. `path: packages/api/app/Services/Jmap/Methods/CalendarEventQueryMethod.php:35`; `path: packages/api/app/Services/Jmap/Methods/NoteQueryMethod.php:48`
- Mail's provider search stops after 20 seconds and keeps its hits for 120 seconds for paging. `path: packages/api/app/Services/Mail/Search/MailProviderTextSearch.php:30`, `:38`
- A query with words counts against a per-user search rate limit. `path: packages/api/app/Services/Search/UnifiedSearchService.php:77`
- Drive checks read access per path. `path: packages/api/app/Services/Drive/DriveService.php:254`
- `FileNode/query` `nameMatch` matches names with `fnmatch`. `path: packages/api/app/Services/Jmap/Methods/FileNodeQueryMethod.php:330`, `:331`
- MCP Drive, Docs and Sheets search walk the disk by name, not the index. `path: packages/api/app/Mcp/Tools/DriveDocumentSearchTool.php:55`; `path: packages/api/app/Services/Drive/DriveService.php:86`, `:493`, `:589`
- MCP notes search asks source `note`; MCP contacts search asks source `carddav`. `path: packages/api/app/Mcp/Tools/NotesSearchTool.php:63`, `:67`; `path: packages/api/app/Mcp/Tools/ContactsSearchTool.php:63`, `:67`

Apps:

- Only two callers use the unified index: Drive's All Files listing and the Docs/Sheets home rows. `path: packages/apps/src/lib/api/wgw/search.ts:61`, `:88`; `path: packages/apps/src/lib/api/wgw/drive.ts:66`, `:73`; `path: packages/apps/src/docs-core/src/use-docs-home-rows.ts:84`
- Docs and Sheets send a query to the server index for a content search, and read the device tree by name otherwise. `path: packages/apps/src/docs-core/src/use-docs-home-rows.ts:93`, `:95`; `path: packages/apps/src/docs-core/src/use-docs-home-server-rows.ts:36`, `:109`
- Sheets uses the Docs home component with extensions ycsv and csv. `path: packages/apps/src/lib/files/file-home-kind.ts:43`, `:46`; `path: packages/apps/src/sheets-core/src/sheets-app.tsx:212`
- Drive's search box asks `FileNode/query` `nameMatch` online and filters the tree by name offline. `path: packages/apps/src/drive-core/src/use-drive-shell.tsx:218`; `path: packages/apps/src/lib/api/wgw/drive-jmap-stars.ts:109`, `:113`; `path: packages/apps/src/drive-core/src/use-drive-tree-rows.ts:98`
- The dashboard lists files through the index's browse mode. `path: packages/apps/src/wegotworkspace/src/dashboard/use-dashboard-data.ts:79`; `path: packages/apps/src/lib/api/wgw/drive.ts:383`
- Notes, Tasks, Contacts and Calendar filter loaded data in the browser by substring. `path: packages/apps/src/notes-core/src/notes-note-utils.ts:418`; `path: packages/apps/src/tasks-core/src/tasks-task-utils.ts:310`; `path: packages/apps/src/contacts-core/src/contacts-display-utils.ts:492`; `path: packages/apps/src/calendar-core/src/calendar-search.ts:124`
- Calendar loads 12 months back and 24 ahead. `path: packages/apps/src/lib/calendar-load-window.ts:18`, `:19`
- There is no search box across apps (no command palette or global search):

  ```text
  $ grep -rliE "CommandPalette|GlobalSearch|QuickOpen|command-palette" packages/apps/src
  (no output)
  ```

Device storage:

- Drive keeps file bytes as blobs, up to 8 MB per file by default, and puts collab text files into collab rooms. `path: packages/apps/src/lib/offline/drive/drive-schema.ts:76`, `:108`; `path: packages/apps/src/lib/offline/core/storage-policy.ts:82`; `path: packages/apps/src/lib/offline/drive/drive-content-sync.ts:225`, `:276`
- Collab text extensions include md, txt, csv, ycsv and json. `path: packages/apps/src/lib/files/docs-collab-text-files.ts:4`, `:15`
- Docs body sync keeps Markdown and plain-text bodies of every file in the local tree, newest first. `path: packages/apps/src/lib/offline/docs/docs-body-sync.ts:56`, `:66`
- Notes and Tasks keep rows with a JSON `data` field. `path: packages/apps/src/lib/offline/notes/notes-schema.ts:13`; `path: packages/apps/src/lib/offline/tasks/tasks-schema.ts:14`
- Storage apps and lean windows: Drive 14 days; Docs, Notes, Tasks, Calendar 30 days; Contacts 200 cards. `path: packages/apps/src/lib/offline/core/storage-policy.ts:16`; `path: packages/apps/src/lib/offline/core/lean-sync.ts:31`, `:32`, `:35`
- A shared device, or one whose device question is still open, defaults every app to `off`. `path: packages/apps/src/lib/offline/core/storage-policy.ts:344`, `:349`
- In `off` no sync pass runs and a domain reads and writes an in-memory twin of its database. `path: packages/apps/src/lib/offline/core/lean-sync.ts:7`, `:85`, `:123`; `path: packages/apps/src/lib/offline/core/offline-db.ts:198`, `:200`
- Notes load with their bodies inline, so the in-memory filter searches text on a shared device too. `path: packages/apps/src/lib/api/wgw/notes-vjournal.ts:466`
- The storage-gate test detects IndexedDB, y-indexeddb, Dexie and Cache openers, not OPFS. `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts:200`, `:201`
- A Web Locks leader helper exists. `path: packages/apps/src/lib/jmap-client/push/web-locks-leader.ts:28`
- Word and Excel parsers already ship for import; no PDF library does. `path: packages/apps/src/docs-core/src/docx-import/docx-to-markdown.ts:10`; `path: packages/apps/src/sheets-core/src/interop/import.ts:144`

  ```text
  $ grep -ci pdf packages/apps/package.json
  0
  ```

Engine and decisions:

- `packages/apps/src/lib/search/` does not exist on `main`, and the Mail search spec is not on `main` yet (PR #3291 is open). The engine is designed in that spec: SQLite WASM + FTS5 in OPFS, one leader tab, a worker, one shared match-cases file. Excerpt from `git show origin/claude/trusting-davinci-hk3tvy:.agents/specs/3290-mail-search/spec.md`:

  > **Local index.** `@sqlite.org/sqlite-wasm` with the `opfs-sahpool` VFS in one dedicated worker per origin, loaded lazily (about 0.5 MB brotli). FTS5 table contentless with `contentless_delete=1`, `tokenize='unicode61 remove_diacritics 2'`, columns `subject, people, preview, body`, plus a `messages` table (id, thread id, account, received date).

- The Mail engine Tasks are open:

  ```text
  $ gh api -X GET search/issues -f q='repo:WeGotWorkspace/wegotworkspace is:issue is:open search'
  3319 Mail search: search in a worker, one meaning of match
  3320 Mail search: a local search index on the device
  ```

- Epic #401, Decisions:

  > **2026-12-29:** Mail search keeps no index of message text on our server, in line with #3030 (less readable customer content on our servers). Full-text search runs on the device (a local index, as measured on branch `spike/mail-search-bench`).
  >
  > **2026-12-31:** A shared device or `off` mode keeps no local index. There, text search goes through our server straight to the provider's IMAP search, and slow is acceptable. Good search needs the local index.

## Considered

Considered: the existing server unified index (`search_documents`, `search_terms`) — kept for names and metadata only; its body text is what #3030 removes.
Considered: a second, suite-only device engine (MiniSearch or FlexSearch in IndexedDB) — rejected; the Mail spike measured both as too heavy at 100k items on phones, and two engines would mean two meanings of "match".
Considered: one OPFS database per app — rejected in favour of one per user per browser: `opfs-sahpool` allows one connection per pool, so per-app pools would need one leader per app. Rows carry their app instead.
Considered: a box across apps first (decision F2) — rejected for the first round; no app has one today and Mail ships per app.
Considered: extending Mail's adapter list inside #3290 — rejected; the product lead asked that nothing lands for other apps now and that the Mail plan stays as it is.

## Affected packages

- packages/apps
- packages/api (last server chunk only)
- docs

## Dependencies

1. Mail search Tasks #3319 (worker, shared match cases) and #3320 (local index, leader tab, storage gate for OPFS) have landed on `main`. No chunk here starts before that.
2. Chunk 1 (server search that stores nothing, for shared devices, building indexes and MCP) after 1 and after decisions D and E. It must land before any app's text leaves the server, so nobody loses content search on the way.
3. Chunk 2 (engine check and the first adapter, Docs) after chunk 1. It also adds the server's per-source stop-writing switch.
4. Chunks 3 to 6 (Sheets, Drive, Notes, Tasks) one after another, each after the one before.
5. Chunk 7 (server: no document text) after chunk 6 and after decision A.
6. Chunk 8 (PDF and Office text on the device) only if decision B picks B2 or B3; after chunk 4.
7. V last.

## Open decisions

- [ ] A — server index: what stays and when. Blocks `suite-search-docs` (the stop-writing switch) and `suite-search-server-no-text`.
- [ ] B — reach of each app's device index; PDF and Office on the device. Blocks `suite-search-docs`, `suite-search-drive`, `suite-search-office-text`.
- [ ] C — Team-shared content on every member's device. Blocks `suite-search-drive`.
- [ ] D — shared device and `off` mode without a provider, and the fallback while an index builds (including D2's time budget, search order and load limits). Blocks `suite-search-server-scan`.
- [ ] E — MCP and the AI assistant. Blocks `suite-search-server-scan`.
- [ ] F — per-app search first or one box across apps. Blocks `suite-search-docs`.
- [ ] G — Contacts and Calendar adapters. Blocks no chunk here; a later chunk if G2.
- [ ] To verify when #3320 lands: the engine's schema and query API take an app (kind) per row and per query, and coverage per container. Blocks `suite-search-docs`.

Options and advice for A to G are in spec.md, Open product decisions.

## Invariants

- The server keeps answering name search and browse mode for every file, also after body text is gone. A wrong change breaks Drive All Files, the dashboard and Docs home on a shared device. Proof: `path: packages/api/tests/Feature/Search/UnifiedSearchEndpointsTest.php` assertions `test_unified_search_browse_lists_every_file_across_drives_without_extensions` and `test_unified_search_browse_mode_respects_auth_scope`.
- Losing access removes results. A wrong change keeps a left Team's files in search. Proof: `path: packages/api/tests/Feature/Search/SearchAccessEndsTest.php` assertion `test_leaving_a_group_drops_every_group_source_from_results` (server); each adapter chunk adds the device twin.
- Every live file has a row after a reindex. A wrong change makes the admin rebuild lose files. Proof: `path: packages/api/tests/Feature/Search/DriveSearchParityTest.php` assertion `test_every_live_file_node_has_a_search_document_after_reindex`.
- A shared device keeps nothing, OPFS included once #3320 lands. A wrong change leaves a document index on a shared computer. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertions `keeps nothing in IndexedDB or the wgw.offline. localStorage keys` and `lists each registered domain in the per-domain wipe`.
- A word that is only inside a document's text stays findable on a shared device after the text leaves the index. A wrong change silently drops content search for shared devices and for own devices still building their index. Proof: `path: packages/api/tests/Feature/Search/UnifiedSearchEndpointsTest.php` assertion `test_unified_search_indexes_markdown_body_as_plain_text` (today, through the index); chunk 1 adds its twin through the search that stores nothing, and chunk 7 keeps only the twin.
- On a shared device, Notes, Tasks, Contacts and Calendar keep searching what the tab has loaded. A wrong change ties their search box to a device index a shared device never has. Proof: `path: packages/apps/src/notes-core/src/notes-note-utils.test.ts` assertion `filters notes by view and search query`.
- Notes search keeps finding a title-only note after the move to the engine. A wrong change drops notes without a body. Proof: `path: packages/apps/src/notes-core/src/notes-note-utils.test.ts` assertion `search matches a title-only note`.
- After chunk 6, no server table holds document text. A wrong change brings back the copy #3030 removes. Proof: `cmd: git diff origin/main -- packages/api/database/migrations | grep -iE "body_text|fulltext|fts5" | grep -v "dropColumn" && exit 1 || exit 0`.
- After each chunk, main works without the next one: an app without its adapter searches as it does today. Proof: `cmd: pnpm test:api-done-gate && pnpm test:apps-done-gate`.

## Chunks

### Chunk 1: server search that stores nothing (shared devices, building indexes, MCP)

- **id:** `suite-search-server-scan`
- **Skill:** api, security, testing
- **Inputs:** `off` mode keeps no data and runs no sync pass. `path: packages/apps/src/lib/offline/core/lean-sync.ts:85`; the index matches body text today. `path: packages/api/app/Services/Search/SearchDocumentStore.php:202`; Mail's bounded provider search is the pattern. `path: packages/api/app/Services/Mail/Search/MailProviderTextSearch.php:30`; per-path read checks. `path: packages/api/app/Services/Drive/DriveService.php:254`
- **Done when:** per decision D: a query reads the user's readable text files (md, txt, csv, ycsv cells) newest first, starting in the given drive or folder, checks them with the shared match cases, and returns hits as it finds them; it stops at the time budget with "search incomplete" and a cursor to continue; one scan per user at a time, a new query cancels the old one, counted in the search rate limit; files over 512 KB and vault folders are skipped; no text, no query and no text-derived value is stored or logged (only hit ids for paging, for a short time); the Docs and Sheets search boxes use it on a shared device, in `off` mode, and for containers the device index does not cover yet; the MCP Docs, Sheets, Drive and notes tools use it (decision E), and the notes tool searches Notes app notes; feature tests: a word only in a file's text is found, a file the user cannot read is never read, the time budget yields "search incomplete", and no table changed after a scan.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 2: engine check and the Docs adapter

- **id:** `suite-search-docs`
- **Skill:** workspace, api, testing
- **Inputs:** Docs content search asks the server index. `path: packages/apps/src/docs-core/src/use-docs-home-rows.ts:93`; Docs bodies live in collab rooms on the device. `path: packages/apps/src/lib/offline/docs/docs-body-sync.ts:56`; the indexer writes body text per file. `path: packages/api/app/Services/Search/SearchIndexerService.php:155`
- **Done when:** the engine from #3320 takes rows with an app and a container, and queries by app (or the gap is closed in the engine with Mail's tests still green); a Docs adapter indexes title, path and body of md, markdown and txt from the collab rooms, plus a text pass for files the device does not keep (reach per decision B), through the pacer; the Docs search box asks the device first and chunk 1's search for containers not yet covered, newest first, with a "still building" state; the server indexer has a per-source switch to stop writing body text and body words, off by default; Docs rows go with the docs domain wipe and `off`; Settings shows the Docs index size; shared match cases run on the adapter.
- **Verify with:** `pnpm test:apps-done-gate`; `cd packages/api && php scripts/done-gate.php`
- **Parallel with:** none

### Chunk 3: Sheets adapter

- **id:** `suite-search-sheets`
- **Skill:** workspace, testing
- **Inputs:** Sheets uses the Docs home component with ycsv and csv. `path: packages/apps/src/lib/files/file-home-kind.ts:43`; ycsv bodies are not on the server index. `path: packages/api/app/Services/Search/SearchIndexerService.php:19`
- **Done when:** a Sheets adapter indexes cell text from ycsv rooms and csv text, capped per sheet; the Sheets search box finds a word in a cell on the device; the change in results (cells are now searchable) is in the PR summary.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 4: Drive adapter

- **id:** `suite-search-drive`
- **Skill:** workspace, testing
- **Inputs:** Drive search is name-only on the server. `path: packages/apps/src/lib/api/wgw/drive-jmap-stars.ts:113`; Drive entries and blobs on the device. `path: packages/apps/src/lib/offline/drive/drive-schema.ts:76`
- **Done when:** a Drive adapter indexes name, path, extension and tags of every entry in the local tree, and reuses the Docs and Sheets rows for text; the Drive search box finds a file by a word in its text on the device, and still asks `FileNode/query` `nameMatch` (and chunk 1's search for text files) for drives not yet covered; Team drives follow decision C; the text pass is measured on the largest hosted Team drive and the numbers are in the PR; renames and moves update rows at once.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 5: Notes adapter

- **id:** `suite-search-notes`
- **Skill:** workspace, testing
- **Inputs:** Notes filter loaded notes by substring. `path: packages/apps/src/notes-core/src/notes-note-utils.ts:418`; Notes rows on the device. `path: packages/apps/src/lib/offline/notes/notes-schema.ts:13`
- **Done when:** a Notes adapter indexes title, body, notebook and tags; notes outside the lean window are reached per decision B; the Notes search box uses the engine with word-start matching (change in the PR summary) and keeps the loaded-data filter where there is no index.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 6: Tasks adapter

- **id:** `suite-search-tasks`
- **Skill:** workspace, testing
- **Inputs:** Tasks filter loaded tasks by substring. `path: packages/apps/src/tasks-core/src/tasks-task-utils.ts:310`; Tasks rows on the device. `path: packages/apps/src/lib/offline/tasks/tasks-schema.ts:14`
- **Done when:** a Tasks adapter indexes title, description and categories; completed tasks outside the lean window are reached per decision B; the Tasks search box uses the engine and keeps the loaded-data filter where there is no index.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 7: server keeps no document text

- **id:** `suite-search-server-no-text`
- **Skill:** api, security, testing
- **Inputs:** body text and frontmatter in the index. `path: packages/api/app/Services/Search/SearchIndexerService.php:142`, `:155`, `:163`; snippet from body. `path: packages/api/app/Services/Search/UnifiedSearchService.php:101`; MCP notes and contacts read the index. `path: packages/api/app/Mcp/Tools/NotesSearchTool.php:67`, `path: packages/api/app/Mcp/Tools/ContactsSearchTool.php:67`
- **Done when:** the indexer writes no body text, no body words and no frontmatter for any source; `carddav` rows keep the display name only (decision A); a migration clears `body_text` and body words in batches and then drops the column; results have no snippet (OpenAPI updated, one release of `snippet: null`); the admin Search pane text says the index holds names only; feature tests show a word only inside a file's text is not found through the index and is still found through chunk 1's search.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 8: PDF and Office text on the device

- **id:** `suite-search-office-text`
- **Skill:** workspace, testing
- **Inputs:** Word and Excel parsers already ship. `path: packages/apps/src/docs-core/src/docx-import/docx-to-markdown.ts:10`, `path: packages/apps/src/sheets-core/src/interop/import.ts:144`; Drive blobs on the device. `path: packages/apps/src/lib/offline/drive/drive-schema.ts:76`
- **Done when:** only if decision B picks B2 or B3: text from docx, xlsx and PDF files on the device is extracted in the search worker, capped per file, with `pdf.js` in a lazy chunk; the bundle-size ratchet shows it lazy; extraction pauses like the text pass on phones.
- **Verify with:** `pnpm test:apps-done-gate`; `node tools/bundle-size-ratchet.mjs check`
- **Parallel with:** none

### Chunk V: cross-chunk verify

- **id:** `suite-search-verify`
- **Skill:** testing
- **Inputs:** the shared match cases from #3319 are the contract for every adapter.
- **Done when:** a read-only verifier subagent with the prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md) returns `PASS` or `PASS_WITH_NITS`, checking that every adapter and chunk 1's server search run the shared match cases, that every app's rows are wiped with its domain, and that no server table holds document text after chunk 6; the parent ran [done-checklist](../../skills/developer/done-checklist.md) and [verify-issue](../../skills/verify-issue/SKILL.md) on each chunk's Task.
- **Verify with:** verifier report
- **Parallel with:** none

## Test plan

- [ ] Shared match cases (#3319) run on every adapter in Vitest.
- [ ] Per adapter: Vitest for row mapping, change feed and wipe; RTL for the search box (device hits first, server for what is not covered, "still building").
- [ ] Chunk 6: OpenAPI change for `snippet` → failing feature tests → implement → `composer done-gate`.
- [ ] Traffic harness for each text pass against Epic #2284; one Team drive measurement in chunk 3.

## Doc updates (only if user wants)

- `packages/api/docs/`: a search section stating that the server index holds names and metadata only, and how shared devices and MCP search.

## Removed since previous revision

- renamed **Chunk 1: engine check and the Docs adapter** → **Chunk 2: engine check and the Docs adapter**: the server search for shared devices now comes first.
- renamed **Chunk 2: Sheets adapter** → **Chunk 3: Sheets adapter**.
- renamed **Chunk 3: Drive adapter** → **Chunk 4: Drive adapter**.
- renamed **Chunk 4: Notes adapter** → **Chunk 5: Notes adapter**.
- renamed **Chunk 5: Tasks adapter** → **Chunk 6: Tasks adapter**.
- renamed **Chunk 6: server keeps no document text** → **Chunk 7: server keeps no document text**; its shared-device and MCP search moved to chunk 1.
- renamed **Chunk 7: PDF and Office text on the device** → **Chunk 8: PDF and Office text on the device**.

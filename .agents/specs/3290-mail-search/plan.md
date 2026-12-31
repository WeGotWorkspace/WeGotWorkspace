# Mail search: a full-text index on the device, the provider for the rest

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation.

## Goal

Fast Mail search that skips nothing and keeps no message text on the server (decision of 2026-12-29, Epic #401): a client worker with streamed results, then a local SQLite WASM + FTS5 index in OPFS owned by a leader tab and built newest first from body text the client fetches, then the provider's own search for what the local index does not cover, then fallbacks wherever the browser cannot hold an index. The device search engine is built shareable in `lib/search/` for other apps later; Mail is its only source now, through an adapter. One meaning of "match" between the local index and the server's header and preview filter. See spec.md, Shared search engine, Goal and "One meaning of match".

## Budget

Draws from the shared-hosting request budget (Epic #2284): the body-text pass is new background traffic, about 1,000 `Email/get` calls (one IMAP session each) for a first build of 100k messages per device, paced by the background sync pacer. Draws from device storage under #2642 (about 210 MB per 100k messages for the index). Adds a lazy 0.5 MB brotli download to the apps bundle. Displaces the per-query provider search for covered mail (a fully covered account sends no text search to the server) and the main-thread search over every thread. Server disk: unchanged.

## Non-goals

See spec.md. In short: no index or copy of message text on the server, no ranking or snippets, no attachment contents, no other app wired into the engine, no change to the server's unified search (`search_documents`, `search_terms`), no native phone app, nothing extra on the server for shared devices.

## What exists

- A `text` condition asks the provider: IMAP `SEARCH TEXT` per folder, 20 seconds for all folders, hits not yet indexed are indexed first (at most 200 per folder). `path: packages/api/app/Services/Mail/Search/MailProviderTextSearch.php:30`, `:117`, `:146`
- The IMAP search takes only the text, no date bounds. `path: packages/api/app/Services/Imap/ImapClient.php:450`
- `Email/query` matches `text` with `LIKE '%…%'` on `search_text` or the provider's hits, and flags `searchIncomplete` when the provider search could not finish. `path: packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php:253`, `:257`, `:113`
- The index has no bodies: `preview` (1024) and `search_text` (text) per message. `path: packages/api/database/migrations/wgw/2026_12_23_000200_wgw_create_mail_index.php:70`, `:71`
- `search_text` is lowercased subject, names and addresses and preview, cut at 4000 characters, not split into words. `path: packages/api/app/Services/Mail/Index/MailMessageIndexer.php:105`
- `Email/get` reads the whole raw message per Email for body properties, at most 50 per call. `path: packages/api/app/Services/Jmap/Methods/EmailGetMethod.php:25`, `:35`, `:79`; `path: packages/api/app/Services/Imap/ImapClient.php:388`
- `Email/get` honours `maxBodyValueBytes`. `path: packages/api/app/Services/Mail/Jmap/MailEmailView.php:114`
- The device fetches bodies for the full-message window in batches of 25, up to 256 KB each. `path: packages/apps/src/lib/offline/mail/mail-sync.ts:43`, `:45`, `:488`
- The device keeps bodies in a `mail_bodies` table, by account and date. `path: packages/apps/src/lib/offline/mail/mail-schema.ts:59`
- A background sync pacer keeps one browser-wide request rate and backs off on 429. `path: packages/apps/src/lib/offline/core/background-sync-pacer.ts:2`
- The client matcher matches inside words (`includes`) on the main thread. `path: packages/apps/src/mail-core/src/mail-search.ts:93`, `:154`
- The client parses `from:`, `to:`, `subject:`, `tag:`, `is:`, `has:` and quoted phrases. `path: packages/apps/src/mail-core/src/mail-search.ts:37`, `:49`
- The server search starts 400 ms after typing stops; Body words are sent as `text`. `path: packages/apps/src/mail-core/src/use-mail-server-search.ts:10`, `:33`
- The shell unions device hits and server hits, newest first. `path: packages/apps/src/mail-core/src/use-mail-shell.ts:147`
- A Web Locks leader helper exists. `path: packages/apps/src/lib/jmap-client/push/web-locks-leader.ts:28`
- The cross-tab lock notes that plain `http://` installs exist and have no Web Locks. `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:4`
- `mail` is a storage-policy app. `path: packages/apps/src/lib/offline/core/storage-policy.ts:24`
- Measurements (spike, not on main):

  ```text
  $ git show origin/spike/mail-search-bench:spikes/mail-search/RESULTS.md
  OPFS worker, 100k: 4 MB JS heap + 25 MB WASM heap; disk 211 MB; cold start 36–61 ms
  100k 1 common: OPFS worker 17.5 / 23.1 ms; every-mail word 36.6 / 43.3 ms; prefix3 38.6 / 68.6 ms
  Two tabs: tab 2's installOpfsSAHPoolVfs failed ("Access Handles cannot be created if there is another open Access Handle")
  ```
- The product lead decided where full-text search runs:

  > **2026-12-29:** Mail search keeps no index of message text on our server, in line with #3030 (less readable customer content on our servers). Full-text search runs on the device (a local index, as measured on branch `spike/mail-search-bench`). Mail that is not on the device is searched through the provider's own search. The server index keeps only what it has today: headers and the preview.

## Considered

Considered: a server full-text index (SQLite FTS5 contentless, InnoDB `FULLTEXT`), the spike's first recommendation — rejected by the product lead on 2026-12-29 (#3030): even a contentless index lets the word order of each body be rebuilt, and `FULLTEXT` must store the text.
Considered: a background body-text pass in the server indexer — dropped with the server index; body text is read on the server only to stream it to the client.
Considered: the suite's unified search (`search_documents` and `search_terms`) — rejected; it stores `body_text` on the server.
Considered: keeping only the provider's IMAP `SEARCH TEXT` — kept for mail the local index does not cover, not as the main path, because it costs up to 20 s per query on a large mailbox.
Considered: MiniSearch and FlexSearch in a worker — rejected; 150 MB heap with a 0.4–1.7 s phone p95 (MiniSearch), 600 MB heap and a 49 s phone build (FlexSearch) at 100k (spike section 2).
Considered: the `opfs` VFS — rejected; it needs COOP/COEP headers for SharedArrayBuffer, which the app does not send. `opfs-sahpool` works without them.
Considered: a SharedWorker owning the database — rejected; sync access handles exist only in dedicated workers, so it would still proxy to one tab.
Considered: the existing `runWhileLeader` (Web Locks) for the leader tab, and the existing background sync pacer for the body-text pass — both chosen.
Considered: the engine inside `mail-core` or `lib/offline/mail` — rejected by the product lead on 2026-12-31: the engine must be shareable by Drive, Docs, Sheets, Notes and Tasks later, so it lives in `lib/search/` and Mail plugs in through an adapter.
Considered: one FTS table for all sources with a `source` column — rejected for one database file per source: a contentless FTS5 table cannot filter on a stored column, so every posting list would span every app; sources declare different fields; and a per-source wipe, size line and budget become a file delete, a file size and a check against it (spec.md, Shared search engine).
Considered: indexing only bodies the device already keeps (full-message window) — rejected by the product lead on 2026-12-29 (decision (e)): it adds no traffic but leaves older bodies to the slow provider search.

## Affected packages

- packages/apps
- packages/api
- docs

## Dependencies

1. Chunk 1 (client worker and shared match rules) first.
2. Chunk 2 (local index) after chunk 1, on desktop and phone browsers alike.
3. Chunk 3 (provider search for what is not local) after chunk 2: it needs the coverage window.
4. Chunk 4 (fallbacks) after chunk 3.
5. V last.

## Open decisions

None — every choice for this work is made. Decisions (a) to (e) and the shared-device rule are recorded in spec.md, "Open product decisions", under Decided, and in Epic #401.

## Invariants

- A word deep in an old body is still found, by the local index or the provider. A wrong change makes search skip mail, against the Epic decision of 2026-12-27. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_word_deep_in_an_old_body_is_found`.
- A folder not indexed on the server yet is still searched by the provider. A wrong change hides mail the server index has not reached. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_folder_that_is_not_indexed_yet_is_searched_and_its_hits_indexed`.
- A failed or partial provider search says so and still answers from the index. A wrong change shows partial results as complete. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_failed_provider_search_is_flagged_and_the_index_still_answers`.
- Conditions other than `text` never reach the provider. A wrong change spends IMAP time on every filter. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_conditions_other_than_text_never_ask_the_provider`.
- The server stores no message text beyond headers and the preview. A wrong change puts body text in a table, against the decision of 2026-12-29. Proof: `cmd: git diff origin/main -- packages/api/database/migrations | grep -iE "body|fulltext|fts5" && exit 1 || exit 0`.
- Device hits show at once, server hits join after, newest first. A wrong change makes typing wait on the network or the worker. Proof: `path: packages/apps/src/mail-core/src/use-mail-shell-search.test.tsx` assertion `shows what this device finds at once, then what the server found too, newest first`.
- The server is asked once per typing pause, not per key. A wrong change multiplies requests against Epic #2284. Proof: `path: packages/apps/src/mail-core/src/use-mail-server-search.test.tsx` assertion `searches the server once typing stops, not on every key`.
- Mail data reaches device storage only through the gate, and a shared device keeps nothing (chunk 2 extends this to OPFS). A wrong change leaves a mail index on a shared computer. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertions `keeps nothing in IndexedDB or the wgw.offline. localStorage keys` and `opens y-indexeddb, raw IndexedDB and Dexie databases only in allowlisted modules`.
- Every registered offline domain is wipeable (chunk 2 adds the OPFS pool to the mail domain). A wrong change keeps the index after sign-out. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertion `lists each registered domain in the per-domain wipe`.
- The engine in `lib/search/` imports nothing from an app or from `lib/offline/mail`. A wrong change ties the engine to Mail, so other apps cannot share it. Proof: `cmd: ! grep -rnE "from ['\"]@/(mail-core|[a-z-]+-core|lib/offline/mail)" packages/apps/src/lib/search`.
- After each chunk, main works without the next one: without a local index the worker filter and the provider search answer as today. Proof: `cmd: pnpm test:api-done-gate && pnpm test:apps-done-gate`.

## Chunks

### Chunk 1: client worker with streamed results, and one meaning of match

- **id:** `mail-search-client-worker`
- **Skill:** workspace, api, testing
- **Inputs:** matcher runs on the main thread and matches inside words. `path: packages/apps/src/mail-core/src/mail-search.ts:93`, `:154`; server `text` uses `LIKE '%…%'` on `search_text`. `path: packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php:257`; shell unions device and server hits. `path: packages/apps/src/mail-core/src/use-mail-shell.ts:147`
- **Done when:** `lib/search/` exists with the `SearchDoc` and `SearchSource` types, the tokenizer, matcher and query builder (`search-query.ts`), and the engine's worker entry fed by `lib/offline/search-sources.ts`; the shared match cases live at `lib/search/match-cases.json`, Vitest runs every case and PHPUnit reads the same file; the Mail adapter in `lib/offline/mail/` provides `scan`, and Mail's operators map to the engine's fields; `threadMatchesSearch` uses the engine's matcher (the change from inside-word to word-start matching is in the PR's summary); the server stores `search_text` normalized (a migration rewrites existing rows in batches, no new text) and matches `text` words with `LIKE '% word%'` through `MailSearchQueryBuilder`; `Email/query` gains the RFC 8621 `body` condition, which goes only to the provider; the engine's worker runs the matcher over the Mail adapter's `scan` (Mail tables read through the storage gate allowlist), debounces 150 ms, cancels on a new query, and streams hits newest first in batches; the shell shows the first batch before the server answers; Body words go as `body`.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm --dir packages/apps exec vitest run src/mail-core src/lib/offline`; `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 2: local SQLite WASM index with the leader tab

- **id:** `mail-search-local-index`
- **Skill:** workspace, api, security
- **Inputs:** leader election helper. `path: packages/apps/src/lib/jmap-client/push/web-locks-leader.ts:28`; body fetch batches and pacer. `path: packages/apps/src/lib/offline/mail/mail-sync.ts:488`, `path: packages/apps/src/lib/offline/core/background-sync-pacer.ts:2`; `Email/get` reads whole messages, 50 per call. `path: packages/api/app/Services/Jmap/Methods/EmailGetMethod.php:35`
- **Done when:** in `lib/search/`, with no import from an app: a lazy `@sqlite.org/sqlite-wasm` worker with `opfs-sahpool`, a pool named per user and one database file per source (`mail.db`); one tab leads through `runWhileLeader`, others query over a `BroadcastChannel` and resend open queries on a leader change; FTS5 contentless with `contentless_delete=1`, columns from the source's fields, and the shared `MATCH` strings; the indexer loop on the leader tab, inserts in the worker; the Mail adapter in `lib/offline/mail/` provides `owners`, `list` (envelopes and previews from the Mail tables), `changes` (from `/changes`) and `fetchText`; a body-text pass, newest first, resumable, through the pacer, reusing `mail_bodies` where present, covering all mail the device lists (decision (e)); `Email/get` reads only the text part for a text-only call, up to `maxBodyValueBytes`, 100 Emails per call, and stores nothing (feature test against `FakeImapServer` with multipart, HTML-only, quoted-printable and base64 bodies); the coverage window per source and owner is kept with the index; the storage gate covers OPFS (shared device and `off` keep nothing, the per-domain wipe deletes the source's file, sign-out deletes the pool); the index size has its own line in Settings → Mail; the bundle-size ratchet shows the WASM only in a lazy chunk; the body-text pass runs only while a Mail tab is visible, pauses on `saveData` and below 20 % battery when not charging where the browser reports it, and keeps each insert batch at about 50 ms of CPU with an adaptive batch size (Vitest with fake clock and fake APIs); the traffic harness reports calls, IMAP time per call and hours to fill 10k and 100k messages, inside Epic #2284; the real-phone check (one Safari, one Android Chrome, 10k and 100k) is run and its table added to this spec folder as `RESULTS.md`, tuning pacing and batch sizes; a Playwright check with two tabs shows one pool owner and answers in both.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm test:apps-done-gate`; `node tools/bundle-size-ratchet.mjs check`; traffic harness report, Playwright two-tab check and the real-phone `RESULTS.md` named in the chunk's PR
- **Parallel with:** none

### Chunk 3: provider search for what is not local

- **id:** `mail-search-provider-rest`
- **Skill:** api, workspace
- **Inputs:** the provider search takes text only and searches every folder whole. `path: packages/api/app/Services/Mail/Search/MailProviderTextSearch.php:117`, `path: packages/api/app/Services/Imap/ImapClient.php:450`; the server search hook. `path: packages/apps/src/mail-core/src/use-mail-server-search.ts:33`
- **Done when:** the client sends `text` and `body` words to the server only outside each account's coverage window (`before: coveredFrom` OR `after: coveredTo`) and not at all for a fully covered account; `MailProviderTextSearch` passes those bounds to IMAP as `SEARCH BEFORE` and `SINCE`; provider hits inside the index's reach are fetched, indexed and checked with the shared meaning; `searchIncomplete` still flags an unfinished provider search; feature tests cover a bounded search, a fully covered account, and a provider that refuses date keys (falls back to an unbounded search).
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk 4: fallbacks — plain http, private windows, an index still building

- **id:** `mail-search-fallbacks`
- **Skill:** workspace, testing
- **Inputs:** plain `http://` installs exist and have no Web Locks. `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:4`; the server-search hook reports `offline` and `incomplete`. `path: packages/apps/src/mail-core/src/use-mail-server-search.ts:16`
- **Done when:** one capability check in `lib/search/` (secure context, OPFS, sync access handles, Worker, IndexedDB, the source's storage-policy mode) picks local index, worker filter or in-memory filter; without a local index, or while it builds, search is the worker filter plus the provider search and the server's header and preview filter for everything outside the coverage window (all of it without an index); a shared device and `off` mode keep no index and no Mail data, and their text search goes through the server straight to the provider's IMAP search over the in-memory list plus the existing header and preview filter, with no new server code for this path; phone browsers take the same paths as desktop; the UI says when the device index is still building; plain `http://`, a private window without OPFS, a shared device, and a failed WASM install each have a Vitest case that shows complete results; offline without a local index shows the existing "only mail on this device" state; UI copy goes through the product lead's UI review.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk V: cross-chunk verify

- **id:** `mail-search-verify`
- **Skill:** testing
- **Inputs:** the shared match cases file from chunk 1 is the contract between the server filter, the worker matcher and the local index.
- **Done when:** a read-only verifier subagent with the prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md) returns `PASS` or `PASS_WITH_NITS`, checking that the server filter, the worker and the local index give the same hits for every shared case on subject, people and preview, and that no server table gained message text; the parent ran [done-checklist](../../skills/developer/done-checklist.md) and [verify-issue](../../skills/verify-issue/SKILL.md) on each chunk's Task.
- **Verify with:** verifier report
- **Parallel with:** none

## Test plan

- [ ] Shared match cases: one JSON file at `lib/search/match-cases.json`, run by Vitest (engine matcher and local index) and read by PHPUnit (server filter).
- [ ] Engine: Vitest with a fake source adapter, so the engine is tested without Mail.
- [ ] API: OpenAPI (`body` condition, text-only `Email/get` limits) → failing feature test → implement → `composer done-gate`, per chunks 1 to 3.
- [ ] UI: Vitest for the matcher, worker protocol, coverage window and capability check; RTL for streamed results in the shell; Playwright two-tab check for chunk 2 outside the done gate.
- [ ] Traffic harness for the body-text pass against Epic #2284.

## Doc updates (only if user wants)

- `packages/api/docs/mail/`: a search section with the match rules, the 64 KB limit, the coverage window, and the statement that the server keeps no message text.

## Removed since previous revision

- **Chunk 1: server full-text index behind `Email/query` `text`** — removed: the product lead decided on 2026-12-29 that the server keeps no index of message text (#3030).
- **Chunk 2: background, resumable body-text fetch in the indexer** — removed for the same reason; body text is read on the server only to stream it to the client (now part of chunk 2, local index).
- renamed **Chunk 3: client search worker with streamed results** → **Chunk 1: client worker with streamed results, and one meaning of match**.
- renamed **Chunk 4: local SQLite WASM index with the leader tab** → **Chunk 2: local SQLite WASM index with the leader tab**.
- renamed **Chunk 5: fallbacks — plain http, private windows, an index still building** → **Chunk 4: fallbacks — plain http, private windows, an index still building**.

# Mail search: a full-text index on the server, then on the device

Derived from [spec.md](./spec.md). Chunk layout for sequential implementation, with the client worker in parallel to the server body pass.

## Goal

Fast Mail search that still skips nothing: a full-text index on the server behind `Email/query` `text`, filled in the background with body text, then a client worker with streamed results, then a local SQLite WASM index owned by a leader tab, with fallbacks wherever the browser cannot hold one. One query builder and one meaning of "match" on both sides. See spec.md, Goal and "One meaning of match".

## Budget

Draws from the shared-hosting request budget (Epic #2284) through the body-text pass in scheduler runs that already exist (IMAP bytes and run time, no new client requests). Draws from server disk (about 1.5 KB per message for FTS5 at 100k; MariaDB depends on decision (a)) and from device storage under #2642 (about 210 MB per 100k messages for the local index, chunk 4 only). Adds a lazy 0.5 MB brotli download to the apps bundle (chunk 4). Displaces the per-query IMAP `SEARCH TEXT` round trip for mailboxes whose body text is indexed, and the main-thread search over every thread.

## Non-goals

See spec.md. In short: no ranking or snippets, no attachment contents, no unified cross-app search, no phone build, and no change to the server-copy non-goal without decision (a).

## What exists

- A `text` condition asks the provider: IMAP `SEARCH TEXT` per folder, 20 seconds for all folders, hits not yet indexed are indexed first (at most 200 per folder). `path: packages/api/app/Services/Mail/Search/MailProviderTextSearch.php:30`, `:117`, `:146`
- `Email/query` matches `text` with `LIKE` on `search_text` or the provider's hits, and flags `searchIncomplete` when the provider search could not finish. `path: packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php:257`, `:113`
- `Email/query` loads every matching id and thread id, newest first, up to `MAX_SCAN` 500,000. `path: packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php:37`, `:192`
- The index has no bodies: `preview` (1024) and `search_text` (text) per message, index on `(account_id, received_at)`. `path: packages/api/database/migrations/wgw/2026_12_23_000200_wgw_create_mail_index.php:70`, `:71`, `:73`
- `search_text` is lowercased subject, names and addresses and preview, cut at 4000 characters. `path: packages/api/app/Services/Mail/Index/MailMessageIndexer.php:105`
- The indexer reads only the first 6144 bytes of each body for the preview. `path: packages/api/app/Services/Mail/Index/MailMessageIndexer.php:31`, `:51`
- The IMAP client can fetch the first bytes of a body text, capped at 64 KB, but `BODY.PEEK[TEXT]` of a multipart message includes MIME parts. `path: packages/api/app/Services/Imap/ImapClient.php:497`, `:503`
- The scheduler fetch has a 45 s run budget, a 20 s slice per account, and brings back accounts with index work after 15 s. `path: packages/api/app/Services/Mail/Sync/MailFetcher.php:37`, `:40`, `:43`, `:124`
- Message rows are deleted one by one on expunge, and in bulk by `account_id` on account removal. `path: packages/api/app/Services/Mail/Sync/MailSyncer.php:404`; `path: packages/api/app/Services/Mail/MailAccountStore.php:29`, `:150`
- The client matcher matches inside words (`includes`) over subject, people, message text and attachment names, on the main thread. `path: packages/apps/src/mail-core/src/mail-search.ts:93`, `:154`
- The client parses `from:`, `to:`, `subject:`, `tag:`, `is:`, `has:` and quoted phrases. `path: packages/apps/src/mail-core/src/mail-search.ts:37`, `:49`
- The server search starts 400 ms after typing stops; Body words are sent as `text`. `path: packages/apps/src/mail-core/src/use-mail-server-search.ts:10`, `:33`
- The shell unions device hits and server hits, newest first. `path: packages/apps/src/mail-core/src/use-mail-shell.ts:147`
- A Web Locks leader helper exists. `path: packages/apps/src/lib/jmap-client/push/web-locks-leader.ts:28`
- The cross-tab lock notes that plain `http://` installs exist and have no Web Locks. `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:4`
- The device keeps message bodies in a `mail_bodies` table, by account and date. `path: packages/apps/src/lib/offline/mail/mail-schema.ts:59`
- `mail` is a storage-policy app. `path: packages/apps/src/lib/offline/core/storage-policy.ts:24`
- The suite's unified search stores `body_text` in `search_documents` and one row per word in `search_terms`. `path: packages/api/database/migrations/wgw/2026_06_06_000080_wgw_create_search_tables.php:28`, `:41`
- Measurements (spike, not on main):

  ```text
  $ git show origin/spike/mail-search-bench:spikes/mail-search/RESULTS.md
  100k 1 common | SQLite LIKE + body 304 / 405 | SQLite FTS5 14 / 24 | MariaDB LIKE + body 2290 / 3021 | MariaDB FULLTEXT 48 / 87
  SQLite FTS5 153 MB (41 % of the text) | MariaDB FULLTEXT 160 MB, plus 583 MB for the text it must keep
  OPFS worker, 100k: 4 MB JS heap + 25 MB WASM heap; disk 211 MB; cold start 36–61 ms
  Two tabs: tab 2's installOpfsSAHPoolVfs failed ("Access Handles cannot be created if there is another open Access Handle")
  ```
- The Epic accepted slower search for v1 as long as it skips nothing, and deferred the index until measured:

  > **2026-12-27:** Search may be slower in v1 but must not skip mail: the server joins its index with the provider's own search. A full-text index comes later, after measuring.

## Considered

Considered: the suite's unified search (`search_documents` and `search_terms`) — rejected because it stores `body_text` as a column (a readable copy) and one row per word per document, which at 100k messages is tens of millions of rows; Mail stays out of it.
Considered: `LIKE` over stored bodies — rejected; 0.3–0.8 s on SQLite and 2.3–4 s on MariaDB at 100k (spike section 1).
Considered: keeping only the provider's IMAP `SEARCH TEXT` — kept as the path for mailboxes not fully indexed and as decision (a) option A1, not as the main path, because it costs up to 20 s per query on a large mailbox.
Considered: MiniSearch and FlexSearch in a worker — rejected; 150 MB heap with a 0.4–1.7 s phone p95 (MiniSearch), 600 MB heap and a 49 s phone build (FlexSearch) at 100k (spike section 2).
Considered: the `opfs` VFS — rejected; it needs COOP/COEP headers for SharedArrayBuffer, which the app does not send. `opfs-sahpool` works without them.
Considered: a SharedWorker owning the database — rejected; sync access handles exist only in dedicated workers, so it would still proxy to one tab.
Considered: the existing `runWhileLeader` (Web Locks) for the leader tab — chosen; it already elects the push leader.
Considered: one FTS table per account from the start — left to decision (b), after a multi-account bench.

## Affected packages

- packages/api
- packages/apps
- docs

## Dependencies

1. Decisions (b) before chunk 1, (a) before chunk 2, (c) and (d) before chunk 4.
2. Chunk 1 (server FTS) first: it adds the shared match cases both sides use.
3. Chunk 2 (body-text pass) after chunk 1. Chunk 3 (client worker) after chunk 1, in parallel with chunk 2.
4. Chunk 4 (local index) after chunk 3.
5. Chunk 5 (fallbacks) after chunk 4; if decision (c) defers chunk 4, the http and private-window rows of chunk 5 are already met by chunk 3 and only the building-index row waits.
6. V last.

## Open decisions

Options and advice for each are in spec.md, "Open product decisions". The product lead decides; no chunk starts while its box is open.

- [ ] (a) Body text on the server against the "no copy of messages" non-goal — blocks `mail-search-body-fetch` and the MariaDB table shape in `mail-search-server-fts`.
- [ ] (b) Partitioning the index per account on shared databases — blocks `mail-search-server-fts`.
- [ ] (c) Local index in Mail v1 or later — blocks `mail-search-local-index`.
- [ ] (d) Phone budgets — blocks `mail-search-local-index` on phones and the phone rows of `mail-search-fallbacks`.

## Invariants

- A word deep in an old body is still found, whether the body index or the provider finds it. A wrong change makes search skip mail, against the Epic decision of 2026-12-27. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_word_deep_in_an_old_body_is_found`.
- A folder not indexed yet is still searched. A wrong change hides mail that the body pass has not reached. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_folder_that_is_not_indexed_yet_is_searched_and_its_hits_indexed`.
- A failed or partial search says so and still answers from the index. A wrong change shows partial results as complete. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_a_failed_provider_search_is_flagged_and_the_index_still_answers`.
- Conditions other than `text` never reach the provider. A wrong change spends IMAP time on every filter. Proof: `path: packages/api/tests/Feature/Mail/MailSearchTest.php` assertion `test_conditions_other_than_text_never_ask_the_provider`.
- Removing an account or user removes every index row, FTS rows included (chunk 1 extends this test). A wrong change leaves a removed user's words on the server. Proof: `path: packages/api/tests/Feature/Mail/MailAccountApiTest.php` assertion `test_deleting_the_user_removes_their_account_and_its_index`.
- The scheduled fetch still indexes every message of every folder with the body pass in the same run. A wrong change lets the body pass starve envelope sync. Proof: `path: packages/api/tests/Feature/Mail/MailFullIndexTest.php` assertion `test_the_scheduled_fetch_indexes_every_message_of_every_folder`.
- A crash in the fill reschedules the account (the body pass is part of the fill). A wrong change stops all fetching for that account. Proof: `path: packages/api/tests/Feature/Mail/MailFetchTest.php` assertion `test_a_crash_while_filling_the_index_reschedules_the_account`.
- Device hits show at once, server hits join after, newest first. A wrong change makes typing wait on the network or the worker. Proof: `path: packages/apps/src/mail-core/src/use-mail-shell-search.test.tsx` assertion `shows what this device finds at once, then what the server found too, newest first`.
- The server is asked once per typing pause, not per key. A wrong change multiplies requests against Epic #2284. Proof: `path: packages/apps/src/mail-core/src/use-mail-server-search.test.tsx` assertion `searches the server once typing stops, not on every key`.
- Mail data reaches device storage only through the gate, and a shared device keeps nothing (chunk 4 extends this to OPFS). A wrong change leaves a mail index on a shared computer. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertions `keeps nothing in IndexedDB or the wgw.offline. localStorage keys` and `opens y-indexeddb, raw IndexedDB and Dexie databases only in allowlisted modules`.
- Every registered offline domain is wipeable (chunk 4 adds the OPFS pool to the mail domain). A wrong change keeps the index after sign-out. Proof: `path: packages/apps/src/lib/offline/core/offline-storage-gate.test.ts` assertion `lists each registered domain in the per-domain wipe`.
- After each chunk, main works without the next one: the API answers `text` with today's path when the FTS table is missing or the driver lacks FTS5, and the client works without a worker. Proof: `cmd: pnpm test:api-done-gate && pnpm test:apps-done-gate`.

## Chunks

### Chunk 1: server full-text index behind `Email/query` `text`

- **id:** `mail-search-server-fts`
- **Skill:** api, security
- **Inputs:** `text` uses `LIKE` on `search_text` plus provider hits. `path: packages/api/app/Services/Jmap/Methods/EmailQueryMethod.php:257`; rows deleted per message and per account. `path: packages/api/app/Services/Mail/Sync/MailSyncer.php:404`, `path: packages/api/app/Services/Mail/MailAccountStore.php:150`
- **Done when:** migration adds `mail_message_text` (FTS5 contentless with `contentless_delete=1` on SQLite; InnoDB `FULLTEXT` table on MariaDB and MySQL, shaped per decision (a)), filled from subject, people and preview for existing rows by a resumable backfill; `MailSearchQueryBuilder` turns parsed words into a bound FTS5 `MATCH` or boolean-mode string plus the short-word `LIKE`; `Email/query` `text` uses it, and gains the RFC 8621 `body` condition; the shared match cases file exists and a PHPUnit test runs every case on both drivers; every delete path removes FTS rows first; a driver without FTS5 or older than SQLite 3.43 keeps today's path; the multi-account bench (decision (b), option B4) is run and its table added to this spec folder as `RESULTS.md`; OpenAPI and `packages/api/docs/mail/` describe `body` and the match rules.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; `pnpm run check:agent-docs`
- **Parallel with:** none

### Chunk 2: background, resumable body-text fetch in the indexer

- **id:** `mail-search-body-fetch`
- **Skill:** api
- **Inputs:** fill runs in the fetch slice. `path: packages/api/app/Services/Mail/Sync/MailFetcher.php:124`; body text fetch capped at 64 KB but MIME-blind. `path: packages/api/app/Services/Imap/ImapClient.php:497`
- **Done when:** a per-message text state (not fetched, indexed, no text part) and a body pass in the fill, after envelopes, newest first per mailbox, bounded by the slice and by bytes per run; it fetches `BODYSTRUCTURE`, then the first 64 KB of the best text part, decodes it, turns HTML into text and writes the FTS row; a mailbox with every message indexed stops sending `text` and `body` to IMAP `SEARCH TEXT`; a feature test against `FakeImapServer` covers multipart, HTML-only, quoted-printable and base64 bodies, a crash mid-batch, and a UIDVALIDITY reset; the traffic harness reports run time per account and hours to fill 10k and 100k messages, inside Epic #2284.
- **Verify with:** `cd packages/api && php scripts/done-gate.php`; traffic harness report attached to the chunk's PR
- **Parallel with:** `mail-search-client-worker`

### Chunk 3: client search worker with streamed results

- **id:** `mail-search-client-worker`
- **Skill:** workspace, testing
- **Inputs:** matcher runs on the main thread over every thread. `path: packages/apps/src/mail-core/src/mail-search.ts:154`; shell unions device and server hits. `path: packages/apps/src/mail-core/src/use-mail-shell.ts:147`; bodies kept in `mail_bodies`. `path: packages/apps/src/lib/offline/mail/mail-schema.ts:59`
- **Done when:** `mail-search-query.ts` implements the shared tokens and word-start matching and passes every shared match case in Vitest; `threadMatchesSearch` uses it (the change from inside-word to word-start matching is in the PR's summary); a dedicated module worker reads the Mail tables through the storage gate allowlist, debounces 150 ms, cancels on a new query, and streams hits newest first in batches; the shell shows the first batch before the server answers; Body words go as `body`, not `text`; the main thread does no per-thread scan while typing.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/mail-core src/lib/offline`; `pnpm test:apps-done-gate`
- **Parallel with:** `mail-search-body-fetch`

### Chunk 4: local SQLite WASM index with the leader tab

- **id:** `mail-search-local-index`
- **Skill:** workspace, security
- **Inputs:** leader election helper. `path: packages/apps/src/lib/jmap-client/push/web-locks-leader.ts:28`; mail is a storage-policy app. `path: packages/apps/src/lib/offline/core/storage-policy.ts:24`
- **Done when:** a lazy `@sqlite.org/sqlite-wasm` worker with `opfs-sahpool` and a pool named per user; one tab leads through `runWhileLeader`, others query over a `BroadcastChannel` and resend open queries on a leader change; the same FTS5 schema and `MATCH` strings as the server; fed from `mail-sync` writes in batches of 1,000 per transaction, newest first, resumable, rebuilt from IndexedDB when lost; indexes only what the storage policy keeps; the storage gate covers OPFS (shared device and `off` keep nothing, the per-domain wipe deletes the pool); the bundle-size ratchet shows the WASM only in a lazy chunk; a Playwright check with two tabs shows one pool owner and answers in both.
- **Verify with:** `pnpm test:apps-done-gate`; `node tools/bundle-size-ratchet.mjs check`; Playwright two-tab check named in the chunk's PR
- **Parallel with:** none

### Chunk 5: fallbacks — plain http, private windows, an index still building

- **id:** `mail-search-fallbacks`
- **Skill:** workspace, testing
- **Inputs:** plain `http://` installs exist and have no Web Locks. `path: packages/apps/src/lib/cross-tab/cross-tab-lock.ts:4`; the server-search hook reports `offline` and `incomplete`. `path: packages/apps/src/mail-core/src/use-mail-server-search.ts:16`
- **Done when:** one capability check (secure context, OPFS, sync access handles, Worker, IndexedDB) picks local index, worker filter or in-memory filter; while the local index builds, search uses the worker filter for the unindexed part and the UI says the device index is still building; plain `http://`, a private window without OPFS and a failed WASM install each have a Vitest case that shows complete results from worker filter plus server; offline without a local index shows the existing "only mail on this device" state; UI copy goes through the product lead's UI review.
- **Verify with:** `pnpm test:apps-done-gate`
- **Parallel with:** none

### Chunk V: cross-chunk verify

- **id:** `mail-search-verify`
- **Skill:** testing
- **Inputs:** the shared match cases file from chunk 1 is the contract between chunks 1, 3 and 4.
- **Done when:** a read-only verifier subagent with the prompt from [developer/multitask-verifier.md](../../skills/developer/multitask-verifier.md) returns `PASS` or `PASS_WITH_NITS`, checking that PHP, the worker and the local index give the same hits for every shared case; the parent ran [done-checklist](../../skills/developer/done-checklist.md) and [verify-issue](../../skills/verify-issue/SKILL.md) on each chunk's Task.
- **Verify with:** verifier report
- **Parallel with:** none

## Test plan

- [ ] Shared match cases: one JSON file, run by PHPUnit (both drivers) and Vitest (worker matcher and local index).
- [ ] API: OpenAPI (`body` condition) → failing feature test → implement → `composer done-gate`, per chunk 1 and 2.
- [ ] API: the spike's bench at 10 accounts × 100k on SQLite and MariaDB (decision (b)), results in this folder.
- [ ] UI: Vitest for the matcher, worker protocol and capability check; RTL for streamed results in the shell; Playwright two-tab check for chunk 4 outside the done gate.
- [ ] Traffic harness for chunk 2 against Epic #2284.

## Doc updates (only if user wants)

- `packages/api/docs/mail/`: a search section with the match rules, the 64 KB limit, and what the server stores per decision (a).
- The Mail spec's non-goal line, after decision (a), with a link to this folder.

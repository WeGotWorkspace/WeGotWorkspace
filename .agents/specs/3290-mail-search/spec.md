Source: #3290 (body-hash: 5a64d1a8)
Goal: WeGotWorkspace/Product#18

# Mail search: a full-text index on the device, the provider for the rest

Technical translation of Task #3290 under Epic #401. Measurements: `spikes/mail-search/RESULTS.md` on branch `spike/mail-search-bench` (2026-12-27, 10k and 100k messages). The Mail spec this builds on: [401-mail-client/spec.md](../401-mail-client/spec.md).

Decided by the product lead on 2026-12-29 (Epic #401, Decisions): Mail search keeps no index of message text on our server, in line with #3030 (less readable customer content on our servers). Full-text search runs on the device. Mail that is not on the device is searched through the provider's own search. The server index keeps only what it has today: headers and the preview.

## Goal

A Mail search that is fast, works offline for mail on the device, and still skips nothing. Today a `text` condition in `Email/query` joins the server index (subject, people, a 256-character preview), the device cache and the provider's IMAP `SEARCH TEXT` per folder, bounded to 20 seconds. This work moves the device search into a worker with streamed results, then adds a local SQLite WASM + FTS5 index in OPFS, owned by one leader tab and built newest first from body text the client fetches. The provider search then covers only what the local index does not, and fallbacks keep search complete where the browser cannot hold an index. The local index and the server's header and preview filter share one meaning of "match".

## Non-goals

- Any index of message text on the server: no FTS5 word list, no `FULLTEXT` on bodies, no admin switch for one (decision of 2026-12-29).
- Storing body text on the server or keeping it longer than one request. The server reads body text from the provider and streams it to the client, as `Email/get` does today.
- Relevance ranking, `SearchSnippet`, highlighting inside bodies. Results stay newest first.
- Wiring any other app into the device search engine. The engine is shared (see Shared search engine), but only Mail uses it now.
- The server's unified search (`search_documents`, `search_terms`). It is not touched, and Mail stays out of it. A separate plan covers it.
- Indexing attachments' contents. Attachment names stay searchable on the device as today.
- A native phone app. Phone browsers get the same search as desktop (decision (d)).
- A smarter server path for shared devices and `off` mode. There, text search goes through our server straight to the provider's IMAP search, and slow is accepted (decision of 2026-12-31).

## Affected packages

- packages/apps: the shared device search engine in `lib/search/` (SQLite WASM in OPFS, worker, leader tab, FTS5 schema, tokenizer, matcher and query builder, paced indexer loop, coverage window, storage-gate and wipe hooks); the Mail adapter in `lib/offline/mail/`; `mail-core` search (thread mapping in the shell, server search hook); the storage gate and per-domain wipe.
- packages/api: `Email/query` `text` matching on `search_text` (word starts), a date-bounded provider search, a text-only body read in `Email/get`. No new table holds message text.
- docs: `packages/api/docs/mail/` (search section), this spec folder.

## One meaning of "match"

One definition, written once as shared test cases that live with the engine (`packages/apps/src/lib/search/match-cases.json`). Vitest runs them for the engine; PHPUnit reads the same file for the server's header and preview filter. Each case is an input string, the tokens it yields, the FTS5 `MATCH` string for the local index, the `LIKE` patterns for the server's header and preview filter, and a few texts that must and must not match.

- **Tokens.** Lowercase, diacritics removed, split on anything that is not a letter or a digit (the FTS5 `unicode61 remove_diacritics 2` rules). The engine tokenizes words and phrases; Mail's operators (`from:`, `to:`, `subject:`, `tag:`, `is:`, `has:`) stay in Mail and are parsed as today in `parseMailSearch`, which maps them to the engine's named fields or to filters.
- **A word matches a word start.** `meet` matches "meeting", not "dismeet". This is a change: today the client and the server's `LIKE` match inside words. Every word is a prefix, not only the last one.
- **Implicit AND.** Every word must occur somewhere in the message (subject, people, preview or body). A thread matches when one of its messages does, as today.
- **Quoted phrases** match the words in that order (FTS5 phrase on the device; on the server, the normalized phrase as one `LIKE` pattern).
- **Server header and preview filter.** `search_text` is stored normalized: the same tokens joined by single spaces, with a leading space. A word matches with `LIKE '% word%'`, which is a word start. This is the only server-side matching of text; it covers subject, people and preview, as today.
- **Scopes.** The Body scope is the RFC 8621 `body` condition. On the device it searches the body column of the local index; on the server it goes to the provider only (the server has no body text). `text` covers subject, people, preview and body.
- **The provider's own search does not share this meaning.** IMAP `SEARCH TEXT` matches substrings, and providers differ in case and diacritics handling. Provider hits for messages the local index can reach are fetched, indexed and checked again on the device, so they follow the shared meaning. Hits beyond that reach are shown as the provider found them.
- **Query builder.** `lib/search/search-query.ts` (TS) turns words, phrases and field scopes into an FTS5 `MATCH` string and into the matcher used before an index exists; Mail adds the server filter from the same tokens. `MailSearchQueryBuilder` (PHP) turns `text` words into the `LIKE` patterns. Both are pure functions over the shared cases. User input is never concatenated into SQL: FTS5 words are quoted (`"…"*`) and every value is a bound parameter.

## Shared search engine

The device search engine lives in `packages/apps/src/lib/search/`, not in `mail-core` or `lib/offline/mail`, because it is meant for suite-wide local search later (Drive, Docs, Sheets, Notes, Tasks), under #3030: less readable customer content on our servers means good search must run on the device for every app. Only Mail plugs in now.

- **What the engine owns.** The SQLite WASM + OPFS worker, the leader tab (Web Locks and `BroadcastChannel`), FTS5 schema handling, the tokenizer, matcher and query builder, the paced and resumable indexer loop (battery, network and CPU rules below), the coverage window, the capability check, and the hooks into the storage gate and the per-domain wipe. It imports nothing from an app: `src/lib` is the base layer of the import-direction rule.
- **Document shape.** Every record is a `SearchDoc`: `source` (`"mail"`), `id` (unique within the source), `owner` (for Mail, the JMAP account id), `date` (epoch ms; newest first and the coverage window use it), and `fields`, named text fields the source declares once (Mail: `subject`, `people`, `preview`, `body`). Results come back as `(source, id)` pairs, newest first.
- **One database file per source.** One OPFS pool per signed-in user; inside it one SQLite file per source (`mail.db`), each with its own contentless FTS5 table, whose columns are the source's fields, and a `docs` table (id, owner, date). Chosen over one shared FTS table with a `source` column because:
  - a contentless FTS5 table cannot filter on a stored column, so a shared table would need a source token in every query, and every posting list would span every app's documents (Mail's 100k messages would slow a Notes search);
  - each source declares different text fields, so a shared table would need generic columns and lose field scopes such as Mail's Body;
  - a per-source wipe is deleting one file, a per-source size line is that file's size, and a per-source budget is a check against it. In a shared table, a wipe is a row-by-row delete of up to 100k rows, and the size per source can only be estimated.
  The cost: a query across sources later is one query per file, merged by date in the worker. That merge is cheap next to the queries themselves.
- **The source adapter.** A source plugs in through `SearchSource`, a small interface:
  - `source`, `fields`, and the storage-policy app that governs it (Mail: `mail`), for the gate, the wipe, the size line and the budget;
  - `owners()`: the owners on this device (Mail: the accounts in the session);
  - `list(owner, cursor)`: documents newest first with their cheap fields, from what the app already keeps, plus the next cursor;
  - `fetchText(owner, ids)`: the expensive fields for a batch (Mail: body text through a text-only `Email/get`), through the pacer;
  - `scan(owner)`: documents newest first for the matcher, used before an index exists (Mail: the Mail tables in IndexedDB);
  - `changes`: a subscription to added and removed ids (Mail: the writes `mail-sync` makes from `/changes`).
  Hits are mapped back to app objects outside the engine: Mail maps message ids to threads in `mail-core`.
- **What stays in Mail.** The operators and their parsing, the provider's IMAP search for uncovered mail, mapping hits to threads, merging local and server hits in the shell, the text-only `Email/get` and the server's header and preview filter.
- **Worker composition.** The engine's worker entry takes its adapters from one composition module, `lib/offline/search-sources.ts`, which lists the sources (only Mail now). The engine never imports a source.

## Technical constraints

- **Client worker.** The engine's dedicated module worker runs the search. Before the local index exists it runs the shared matcher over the Mail adapter's `scan`, which reads the Mail tables in IndexedDB through the storage gate's allowlist. It debounces 150 ms, cancels on a new query, and streams hits newest first in batches of about 200. The main thread never scans every thread.
- **Local index.** `@sqlite.org/sqlite-wasm` with the `opfs-sahpool` VFS in one dedicated worker per origin, loaded lazily (about 0.5 MB brotli). In `mail.db`, an FTS5 table contentless with `contentless_delete=1`, `tokenize='unicode61 remove_diacritics 2'`, columns `subject, people, preview, body`, plus the engine's `docs` table (id, owner, date). Thread ids are not stored in the engine; Mail maps message ids to threads. No readable body is stored in the index.
- **Leader tab.** `opfs-sahpool` allows one connection per pool, so one tab leads through `runWhileLeader` (Web Locks) and other tabs send queries and writes over a `BroadcastChannel`. On a leader change, open queries are sent again and the build resumes from its last committed batch.
- **Building the index.** The engine's indexer loop runs on the leader tab (network, pacer and battery APIs are there) and posts batches to the worker, which does the inserts. Envelopes and previews come from the Mail adapter's `list`, over the Mail tables the device already keeps. Body text comes from its `fetchText`: newest first per account, in batches, resumable from a cursor stored with the index. It asks `Email/get` for the text body only, capped at 64 KB per message. The text is indexed and then dropped. A body already kept in `mail_bodies` (the full-message window) is indexed from there and not fetched again. New mail from `/changes` is indexed as it arrives.
- **Text-only body read on the server.** Today `Email/get` reads the whole raw message per Email, attachments included, at most 50 per call. For a call that asks only for `textBody` and `bodyValues` with `fetchTextBodyValues`, the server reads `BODYSTRUCTURE` and only the text part, up to `maxBodyValueBytes`, and allows up to 100 Emails per call. Nothing is stored. HTML-only mail is turned into text with `HtmlText`.
- **Request budget (Epic #2284).** The body-text pass is background traffic and goes through the background sync pacer, which keeps one browser-wide request rate, backs off on 429 and pauses while the user acts. Its cost is real: a first build of a 100k mailbox is about 1,000 `Email/get` calls of 100 messages, each one IMAP session on the server, spread over hours. Every device builds its own index, so the cost is per device. The chunk measures the calls, the IMAP time per call and the hours to fill 10k and 100k messages, and the traffic harness shows the per-user rates stay inside the budget.
- **Provider search for what is not local.** The local index keeps a coverage window per account: every message received between `coveredFrom` and `coveredTo` is indexed with its body text. The client sends `text` and `body` words to the server only for the rest: `before: coveredFrom` OR `after: coveredTo`. `MailProviderTextSearch` passes those bounds to IMAP as `SEARCH BEFORE` and `SINCE`, so the provider searches only the uncovered part. When an account is fully covered, the client sends no text search to the server for it. A search with only operators (`from:`, `is:unread`) still uses the server index as today.
- **Skipping nothing.** Until the local index covers an account, the provider search covers the rest, with `searchIncomplete` when it could not finish, as today. The Epic decision of 2026-12-27 ("does not skip things") holds at every step.
- **Storage gate (#2642).** Each source's database file is data of that source's storage-policy app (`mail.db` is mail data): a shared device and `off` mode keep none, the per-domain wipe deletes that file, sign-out deletes the pool, and the storage-gate test learns about OPFS. The pool name is per signed-in user, so two users of one browser never share an index. The index covers all mail the device lists (the preview window, all mail by default), not only the 3-month window of whole messages (decision (e)). Its size counts against the Mail budget and has its own line in Settings → Mail.
- **Phones.** Phone browsers run the same local index over all mail as desktop (decision (d)): about 200 MB per 100k messages. The build is made for phones:
  - **Battery and network.** The body-text pass runs only while a Mail tab is visible. It pauses on `saveData` and slows on a slow `effectiveType` (Network Information API), and pauses below 20 % battery when not charging (Battery Status API). Where a browser lacks these APIs (Safari has neither), it uses the pacer's base rate and the visibility rule.
  - **Bounded CPU per batch.** Each insert transaction is sized so it takes at most about 50 ms on the device: the batch size adapts to the measured time of the last batch, starting at 100. The worker yields between batches, so queries never wait more than one batch.
  - **Resumable.** The cursor and the coverage window are committed with each batch; a closed tab, a killed browser or an evicted pool resumes or rebuilds from there.
  - **Real-phone check.** One Safari (iOS) and one Android Chrome device run the build at 10k and 100k messages. The check records cold start, p95 for the spike's query set, build time, data downloaded and battery drop. It tunes the pacing and batch sizes; it does not reopen the choice.
- **Fallbacks.** No OPFS or no sync access handles (plain `http://`, private windows, Safari before 16.4, a failed install), or a local index still building: the worker filter over what the device keeps, plus the provider search and the server's header and preview filter. No IndexedDB either: the in-memory filter plus the server.
- **Shared device and `off` mode.** They keep no local index and no Mail data. Text search goes through our server straight to the provider's IMAP search, over the mail list already in memory plus the server's existing header and preview filter. Slow is accepted: good search needs the local index. Nothing is added on the server for this path. Offline without a local index: the worker filter, and the UI says only mail on this device was searched (the existing `offline` state).
- **File size and hooks.** No counted source file over 800 lines; no hook over the hook-size limits. The leader, worker and index plumbing live in `lib/`, not in `mail-core` hooks.

## Edge cases

- A word in an old body outside the coverage window: found by the provider search, with `searchIncomplete` if the provider gave up.
- A message larger than 64 KB of text: words after 64 KB are not in the local index. Inside the coverage window the provider is not asked, so such words are missed. The docs state this limit.
- A provider hit inside the coverage window but not in the local index (a body fetch failed): it is fetched and indexed again, then checked with the shared meaning.
- New mail arrives while a search is open: `/changes` indexes it, and the next keystroke includes it.
- A message moved with `MOVE` and `UIDPLUS` keeps its id and its index row. A move without them is a destroy and a create: the new id is indexed on the next pass, and until then lies outside `coveredTo`, so the provider covers it.
- UIDVALIDITY change: the server answers `cannotCalculateChanges`; the device drops that account's index rows and the coverage window restarts.
- HTML-only mail: indexed through `HtmlText::toText` on the server read, so tags and CSS are not words.
- Encrypted or binary-only mail (S/MIME, PGP): no text part, so only the envelope and preview are indexed.
- Two tabs: only the leader opens the pool. A tab that starts while another leads sends its queries to the leader; a tab that cannot reach a leader uses the worker filter.
- Leader tab closes mid-build: the next leader resumes from the last committed batch.
- Browser evicts OPFS (no `persist()` grant, Safari's 7-day rule): the index and its coverage window are gone, so the provider covers everything until the rebuild catches up. It is never the only copy of anything.
- Sign-out on a shared device, or switching to `off`: the pool is deleted with the rest of the Mail domain.
- A Team mailbox: one index per signed-in user per browser covers their personal and Team accounts; losing Team membership wipes that account's rows and its coverage window.
- Provider rate limits on IMAP logins: the pacer's 429 back-off and the server's account lock (`MailFreshness`) keep one IMAP session per account at a time; a refused login pauses the pass for that account.

## Open product decisions

Every decision for this work is made. None is open.

### Decided

- **(a) Body text on the server.** Decided 2026-12-29: no index of message text on the server, in any form. See the decision at the top.
- **(b) Partitioning per account on shared databases.** Moot: no full-text index on the server.
- **(c) Local index in v1 or later.** Decided 2026-12-29: the local index is the core of Mail search, not a later step.
- **(d) Phone budgets.** Decided 2026-12-31: phones get the same search as desktop, the same local index over all mail (D3). About 200 MB per 100k messages is accepted: this is a real mail app, not webmail. The build must run well on phones (see Phones under Technical constraints); a real-phone measurement checks the build and does not reopen the choice.
- **Shared device and `off` mode.** Decided 2026-12-31: no local index; text search goes through our server straight to the provider's IMAP search, and slow is accepted.
- **(e) How far back the device index reaches.** Decided 2026-12-29: all mail, not only the 3-month window of whole messages. The body-text pass fetches text for every message the device lists and drops it after indexing; the index size gets its own line in Settings → Mail. Cost: about 210 MB per 100k messages on the device, and the first-build traffic under Request budget.

## Removed since previous revision

- **(a) Body text on the server, against the non-goal …** → renamed to the item (a) under Decided: decided 2026-12-29, no server text index.
- **(b) Partitioning per account on shared databases** → moved under Decided as moot: there is no server full-text index to partition.
- **(c) Does the local index ship with Mail v1 or later?** → moved under Decided: the local index is the core.
- **(e) How far back the device index reaches** → moved under Decided: all mail, decided 2026-12-29.
- **(d) Phone budgets** → moved under Decided: the same local index as desktop (D3), decided 2026-12-31. Options D1 and D2 and the advice for D2 are dropped.

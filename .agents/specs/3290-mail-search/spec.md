Source: #3290 (body-hash: b5c4d387)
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
- Search across apps (the suite's unified search). Mail stays out of `search_documents`.
- Indexing attachments' contents. Attachment names stay searchable on the device as today.
- A phone build. Phones get a budget decision (d) only.

## Affected packages

- packages/apps: `mail-core` search (matcher, server search hook), a search worker, the local index (SQLite WASM in OPFS), leader-tab plumbing, the body-text pass in `lib/offline/mail`, the storage gate and per-domain wipe.
- packages/api: `Email/query` `text` matching on `search_text` (word starts), a date-bounded provider search, a text-only body read in `Email/get`. No new table holds message text.
- docs: `packages/api/docs/mail/` (search section), this spec folder.

## One meaning of "match"

One definition, written once as shared test cases (`packages/api/tests/Fixtures/mail-search/match-cases.json`) that PHPUnit and Vitest both run. Each case is an input string, the tokens it yields, the FTS5 `MATCH` string for the local index, the `LIKE` patterns for the server's header and preview filter, and a few texts that must and must not match.

- **Tokens.** Lowercase, diacritics removed, split on anything that is not a letter or a digit (the FTS5 `unicode61 remove_diacritics 2` rules). Operators (`from:`, `to:`, `subject:`, `tag:`, `is:`, `has:`) are parsed as today in `parseMailSearch`.
- **A word matches a word start.** `meet` matches "meeting", not "dismeet". This is a change: today the client and the server's `LIKE` match inside words. Every word is a prefix, not only the last one.
- **Implicit AND.** Every word must occur somewhere in the message (subject, people, preview or body). A thread matches when one of its messages does, as today.
- **Quoted phrases** match the words in that order (FTS5 phrase on the device; on the server, the normalized phrase as one `LIKE` pattern).
- **Server header and preview filter.** `search_text` is stored normalized: the same tokens joined by single spaces, with a leading space. A word matches with `LIKE '% word%'`, which is a word start. This is the only server-side matching of text; it covers subject, people and preview, as today.
- **Scopes.** The Body scope is the RFC 8621 `body` condition. On the device it searches the body column of the local index; on the server it goes to the provider only (the server has no body text). `text` covers subject, people, preview and body.
- **The provider's own search does not share this meaning.** IMAP `SEARCH TEXT` matches substrings, and providers differ in case and diacritics handling. Provider hits for messages the local index can reach are fetched, indexed and checked again on the device, so they follow the shared meaning. Hits beyond that reach are shown as the provider found them.
- **Query builder.** `mail-search-query.ts` (TS) turns a parsed query into an FTS5 `MATCH` string and into the server filter; `MailSearchQueryBuilder` (PHP) turns `text` words into the `LIKE` patterns. Both are pure functions over the shared cases. User input is never concatenated into SQL: FTS5 words are quoted (`"…"*`) and every value is a bound parameter.

## Technical constraints

- **Client worker.** A dedicated module worker runs the search. Before the local index exists it reads the Mail tables in IndexedDB through the storage gate's allowlist and runs the shared matcher. It debounces 150 ms, cancels on a new query, and streams hits newest first in batches of about 200. The main thread never scans every thread.
- **Local index.** `@sqlite.org/sqlite-wasm` with the `opfs-sahpool` VFS in one dedicated worker per origin, loaded lazily (about 0.5 MB brotli). FTS5 table contentless with `contentless_delete=1`, `tokenize='unicode61 remove_diacritics 2'`, columns `subject, people, preview, body`, plus a `messages` table (id, thread id, account, received date). No readable body is stored in the index.
- **Leader tab.** `opfs-sahpool` allows one connection per pool, so one tab leads through `runWhileLeader` (Web Locks) and other tabs send queries and writes over a `BroadcastChannel`. On a leader change, open queries are sent again and the build resumes from its last committed batch.
- **Building the index.** Envelopes and previews come from the Mail tables the device already keeps. Body text comes from a body-text pass in `lib/offline/mail`: newest first per account, in batches, resumable from a cursor stored with the index. It asks `Email/get` for the text body only, capped at 64 KB per message. The text is indexed and then dropped. A body already kept in `mail_bodies` (the full-message window) is indexed from there and not fetched again. New mail from `/changes` is indexed as it arrives.
- **Text-only body read on the server.** Today `Email/get` reads the whole raw message per Email, attachments included, at most 50 per call. For a call that asks only for `textBody` and `bodyValues` with `fetchTextBodyValues`, the server reads `BODYSTRUCTURE` and only the text part, up to `maxBodyValueBytes`, and allows up to 100 Emails per call. Nothing is stored. HTML-only mail is turned into text with `HtmlText`.
- **Request budget (Epic #2284).** The body-text pass is background traffic and goes through the background sync pacer, which keeps one browser-wide request rate, backs off on 429 and pauses while the user acts. Its cost is real: a first build of a 100k mailbox is about 1,000 `Email/get` calls of 100 messages, each one IMAP session on the server, spread over hours. Every device builds its own index, so the cost is per device. The chunk measures the calls, the IMAP time per call and the hours to fill 10k and 100k messages, and the traffic harness shows the per-user rates stay inside the budget.
- **Provider search for what is not local.** The local index keeps a coverage window per account: every message received between `coveredFrom` and `coveredTo` is indexed with its body text. The client sends `text` and `body` words to the server only for the rest: `before: coveredFrom` OR `after: coveredTo`. `MailProviderTextSearch` passes those bounds to IMAP as `SEARCH BEFORE` and `SINCE`, so the provider searches only the uncovered part. When an account is fully covered, the client sends no text search to the server for it. A search with only operators (`from:`, `is:unread`) still uses the server index as today.
- **Skipping nothing.** Until the local index covers an account, the provider search covers the rest, with `searchIncomplete` when it could not finish, as today. The Epic decision of 2026-12-27 ("does not skip things") holds at every step.
- **Storage gate (#2642).** The OPFS pool is mail data: a shared device and `off` mode keep none, the per-domain wipe and sign-out delete the pool, and the storage-gate test learns about OPFS. The pool name is per signed-in user, so two users of one browser never share an index. The index size counts against the Mail budget and shows in Settings → Mail. How far back the index reaches is decision (e).
- **Fallbacks.** No OPFS or no sync access handles (plain `http://`, private windows, Safari before 16.4, a failed install), a shared device or `off` mode, or a local index still building: the worker filter over what the device keeps, plus the provider search and the server's header and preview filter. No IndexedDB either: the in-memory filter plus the server. Offline without a local index: the worker filter, and the UI says only mail on this device was searched (the existing `offline` state).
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

The product lead decides open items. The plan does not start a chunk whose decision is open.

### Decided

- **(a) Body text on the server.** Decided 2026-12-29: no index of message text on the server, in any form. See the decision at the top.
- **(b) Partitioning per account on shared databases.** Moot: no full-text index on the server.
- **(c) Local index in v1 or later.** Decided 2026-12-29: the local index is the core of Mail search, not a later step.

### (d) Phone budgets

Open. Blocks the local index on phones (`mail-search-local-index`) and the phone rows of `mail-search-fallbacks`. Nothing was measured on a phone; all phone figures are 4× CPU-throttle estimates on a laptop. With the decision of 2026-12-29, a phone without a local index searches bodies only through the provider.

- **D1. No local index on phones.** Phones use the worker filter plus the provider search. Cost: body search on a phone is as slow as the provider, and offline search covers only cached mail.
- **D2. A smaller index on phones.** Index previews of all mail, plus bodies of the full-message window (3 months by default), with a disk cap (for example 100 MB) inside the Mail budget of #2642; run the body-text pass only on Wi-Fi and while charging where the browser says so.
- **D3. Same as desktop.** About 210 MB at 100k and an estimated 45–60 s of CPU for the first build, plus the body downloads.

**Advice: D2, measured first.** With no server index, D1 leaves phones with the slowest search. D3 is too much disk and data for a phone without one real measurement. Measure one Safari and one Android Chrome device at 10k before choosing the cap.

### (e) How far back the device index reaches

Open. Sets only the default reach in `mail-search-local-index`; the chunk builds with the reach as a setting and can start. Today an own device keeps previews of all mail and full messages of the last 3 months (#2642 defaults). The index needs body text to search bodies.

- **E1. The preview window (default all mail).** The body-text pass fetches text for every message and drops it after indexing. Body search is local for all mail. Cost: about 210 MB per 100k messages on the device, and the first-build traffic above.
- **E2. The full-message window (default 3 months).** No extra body downloads: the index uses the bodies the device already keeps. Cost: body search for older mail always goes to the provider, which is the slow path the decision of 2026-12-29 wants to leave.
- **E3. A separate "search index" window** in Settings → Mail, next to the two windows of #2642, defaulting to all mail on own devices.

**Advice: E1 as the default, shown as its own line in Settings → Mail (E3's display without a third window).** Fast, complete body search was the point of the 2026-12-29 decision, and the index holds no readable text. The person still sees the disk it costs, and lowering the preview window lowers it.

## Removed since previous revision

- **(a) Body text on the server, against the non-goal …** → renamed to the item (a) under Decided: decided 2026-12-29, no server text index.
- **(b) Partitioning per account on shared databases** → moved under Decided as moot: there is no server full-text index to partition.
- **(c) Does the local index ship with Mail v1 or later?** → moved under Decided: the local index is the core.

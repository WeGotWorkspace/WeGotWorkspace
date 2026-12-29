Source: #3290 (body-hash: 7294d9ff)
Goal: WeGotWorkspace/Product#18

# Mail search: a full-text index on the server, then on the device

Technical translation of Task #3290 under Epic #401. Measurements: `spikes/mail-search/RESULTS.md` on branch `spike/mail-search-bench` (2026-12-27, 10k and 100k messages). The Mail spec this builds on: [401-mail-client/spec.md](../401-mail-client/spec.md).

## Goal

A Mail search that is fast and still skips nothing. Today a `text` condition in `Email/query` joins the server index (subject, people, a 256-character preview), the device cache and the provider's IMAP `SEARCH TEXT` per folder, bounded to 20 seconds. This work replaces the provider round trip with a full-text index on the server over subject, people and the first 64 KB of body text, filled in the background. On the client it first moves today's filter into a worker with streamed results, then adds a local SQLite WASM + FTS5 index in OPFS, owned by one leader tab, for instant and offline search. Server and client use one query builder and one meaning of "match".

## Non-goals

- Building any chunk under this Task. Each build chunk gets its own Task once the decisions below are made.
- Relevance ranking, `SearchSnippet`, highlighting inside bodies. Results stay newest first.
- Search across apps (the suite's unified search). Mail stays out of `search_documents`.
- Indexing attachments' contents. Attachment names stay searchable on the client as today.
- A phone build. Phones get a budget decision (d) only.
- Changing the non-goal "Storing a copy of messages on the server" of the Mail spec. That is decision (a), for the product lead.

## Affected packages

- packages/api: index migration (FTS table per driver), `Email/query` `text` and `body` conditions, indexer body-text pass in the scheduler fetch, the PHP query builder.
- packages/apps: `mail-core` search (matcher, server search hook), a search worker, the local index (SQLite WASM in OPFS), leader-tab plumbing, the storage gate and per-domain wipe.
- docs: `packages/api/docs/mail/` (search section), this spec folder.

## One meaning of "match"

One definition, written once as shared test cases (`packages/api/tests/Fixtures/mail-search/match-cases.json`) that PHPUnit and Vitest both run. Each case is an input string, the tokens it yields, the FTS5 `MATCH` string, the MariaDB boolean-mode string, and a few texts that must and must not match.

- **Tokens.** Lowercase, diacritics removed, split on anything that is not a letter or a digit (the FTS5 `unicode61 remove_diacritics 2` rules). Operators (`from:`, `to:`, `subject:`, `tag:`, `is:`, `has:`) are parsed as today in `parseMailSearch`.
- **A word matches a word start.** `meet` matches "meeting", not "dismeet". This is a change: today the client matches inside words (`includes`). Every word is a prefix, not only the last one, so a half-typed or shortened word in the middle still finds mail.
- **Implicit AND.** Every word must occur somewhere in the message (subject, people, preview or body). A thread matches when one of its messages does, as today.
- **Quoted phrases** match the words in that order (FTS5 phrase, MariaDB `"…"`). If decision (a) picks an index without positions, a phrase falls back to AND of its words, on both sides alike.
- **Short words.** A word of 1 or 2 characters matches only subject, people and preview, on every side. Reason: InnoDB's `innodb_ft_min_token_size` is 3 by default and is a global, non-dynamic setting that shared hosts do not let us change. The same rule on SQLite and the client keeps one meaning.
- **Stopwords.** None. The MariaDB FTS table is created with `innodb_ft_enable_stopword=OFF` in the creating session; when the host refuses that, the migration logs it and the shared cases mark which words a host with stopwords would miss.
- **Scopes.** The Body scope becomes the RFC 8621 `body` condition (body text only). `text` covers subject, people, preview and body. The client today sends Body words as `text` (`serverSearchOf`); that changes with chunk 1.
- **Query builder.** `MailSearchQueryBuilder` (PHP) and `mail-search-query.ts` (TS) each turn a parsed query into an FTS5 `MATCH` string; the PHP one also into a MariaDB boolean-mode string plus the `LIKE` part for short words. Both are pure functions over the shared cases. User input is never concatenated into SQL: words are quoted as FTS5 strings (`"…"*`) and bound as parameters.

## Technical constraints

- **Server FTS, SQLite.** FTS5 virtual table `mail_message_text`, `content=''`, `contentless_delete=1`, `tokenize='unicode61 remove_diacritics 2'`, columns `subject, people, preview, body`, `rowid` = `mail_messages.id`. `contentless_delete` needs SQLite 3.43 or newer; the API probes FTS5 and the version at boot of the search code, and without them `Email/query` keeps today's path (index `LIKE` plus provider search).
- **Server FTS, MariaDB and MySQL.** InnoDB `FULLTEXT` cannot be contentless: the indexed text must sit in a table. One table `mail_message_text (message_id PK, account_id, people, body)` with `FULLTEXT(subject_people_preview, body)`; no second copy of the body anywhere. What exactly is stored there depends on decision (a).
- **Query shape.** `Email/query` keeps its contract: every matching id, newest first, `MAX_SCAN` 500,000, `limit` up to 500. The FTS part yields message ids; the existing `received_at` sort and thread collapse stay. Sorting all matches is the worst-case cost (45–72 ms FTS5, 145–470 ms FULLTEXT at 100k, spike section 1), accepted with the 400 ms client debounce.
- **Provider search.** Once a mailbox's body text is fully indexed (chunk 2), its `text` and `body` conditions no longer go to IMAP `SEARCH TEXT`. A mailbox still filling keeps the provider search for its unindexed part, and the answer keeps `searchIncomplete` when that search could not finish. "Does not skip things" (Epic #401, 2026-12-27) holds at every step.
- **Body-text fetch.** Part of the scheduler fetch (`wgw:mail:fetch`), after INBOX and the envelope fill, inside the existing per-run and per-account time slices. Newest mail first, per mailbox, resumable from a per-message state, so a killed run loses at most one batch. It fetches `BODYSTRUCTURE`, then the first 64 KB of the best text part (`text/plain`, else `text/html` through `HtmlText`), decodes transfer encoding and charset, and never fetches attachments. A user's search never waits on this pass.
- **Request budget (Epic #2284).** No new HTTP requests from the client: one server query per typing pause, as today. Server work is IMAP bytes inside scheduler runs that already exist; chunk 2 measures the extra time per run and the hours to fill 10k and 100k messages, and the traffic harness shows the per-user rates stay inside the budget.
- **Deletes.** Every path that deletes `mail_messages` rows (expunge in `MailSyncer::destroyMessages`, account removal in `MailAccountStore::dropIndex`, UIDVALIDITY reset) deletes the FTS rows first, by id. Bulk deletes by account select ids in batches first, because a contentless FTS5 table cannot filter on `account_id`.
- **Client worker (chunk 3).** A dedicated module worker reads the Mail tables in IndexedDB through the storage gate's allowlist, runs the shared matcher, and streams hits newest first in batches of about 200 with a 150 ms debounce. A new query cancels the old one. The main thread never scans every thread.
- **Local index (chunk 4).** `@sqlite.org/sqlite-wasm` with the `opfs-sahpool` VFS in one dedicated worker per origin, loaded lazily (about 0.5 MB brotli). `opfs-sahpool` allows one connection per pool, so one tab leads through `runWhileLeader` (Web Locks) and other tabs send queries and writes over a `BroadcastChannel`; on a leader change, open queries are sent again. Same FTS5 schema and `MATCH` strings as the server. It indexes what the device already keeps under the storage policy (#2642): previews of every message in the preview window, bodies in the full-message window. It does not download extra bodies for the index. It is fed by the same writes that `mail-sync` makes from `/changes`, newest first, in batches of 1,000 per transaction, and rebuilds from the IndexedDB tables when lost.
- **Storage gate (#2642).** The OPFS pool is mail data: a shared device and `off` mode keep none, the per-domain wipe and sign-out delete the pool, and the storage-gate test learns about OPFS. The pool name is per signed-in user, so two users of one browser never share an index. The index size is counted against the Mail budget.
- **Merging results.** The client shows local hits at once, then adds server hits (as today in `use-mail-shell.ts`). With a local index, local hits cover mail on the device; the server query still runs online for mail that is not on the device or not indexed yet.
- **Fallbacks (chunk 5).** No OPFS or no sync access handles (plain `http://`, private windows, Safari before 16.4, a failed install), or a local index still building: the chunk 3 worker filter over IndexedDB plus the server. No IndexedDB either: today's in-memory filter plus the server. Offline without a local index: the worker filter, and the UI says only mail on this device was searched (the existing `offline` state).
- **File size and hooks.** No counted source file over 800 lines; no hook over the hook-size limits. The leader and worker plumbing live in `lib/`, not in `mail-core` hooks.

## Edge cases

- A word in an old body of a mailbox whose body pass has not reached it yet: found through the provider search, as today, with `searchIncomplete` if the provider gave up.
- A message moved with `MOVE` and `UIDPLUS` keeps its id, so it keeps its FTS row. A move without them is a destroy and a create: the new row has no body text until the body pass reaches it, and the provider search covers it until then.
- UIDVALIDITY change: the mailbox's rows and their FTS rows go; the body pass starts again for that mailbox.
- A message larger than 64 KB of text: words after 64 KB are not in the index. The provider search no longer covers a fully indexed mailbox, so such words are missed. The spike's body generator caps at 64 KB too; the docs state this limit.
- HTML-only mail: indexed through `HtmlText::toText`, so tags and CSS are not words.
- Encrypted or binary-only mail (S/MIME, PGP): no text part, nothing indexed beyond the envelope.
- SQLite without FTS5 or older than 3.43: today's path stays, and the API logs once why.
- A MariaDB host with stopwords on: the shared cases name the affected words; the provider search is not used to paper over them.
- Two tabs: only the leader opens the pool. A second tab that starts while the leader is busy waits for the lock and uses the worker filter until then.
- Leader tab closes mid-build: the next leader resumes from the last committed batch.
- Browser evicts OPFS (no `persist()` grant, Safari's 7-day rule): the index is rebuilt from IndexedDB; it is never the only copy of anything.
- Sign-out on a shared device, or switching to `off`: the pool is deleted with the rest of the Mail domain.
- A Team mailbox: one index per signed-in user per browser covers their personal and Team accounts; losing Team membership wipes that account's rows with the rest of its local copy.

## Open product decisions

The product lead decides these. Each lists the options, what each costs, and the advice. The plan does not start a chunk whose decision is open.

### (a) Body text on the server, against the non-goal "Storing a copy of messages on the server. Only the index is stored."

Blocks chunk 2, and the MariaDB table shape in chunk 1.

The facts. SQLite FTS5 can be contentless: it keeps no text column, 153 MB at 100k messages for 372 MB of text. But with the default `detail=full` it keeps every word with its position, so the word sequence of each body (lowercased, without punctuation) can be rebuilt from the index. It is not the text, but it is close to a copy. InnoDB `FULLTEXT` on MariaDB and MySQL must index a stored column: 160 MB of index plus about 583 MB of text at 100k.

- **A1. Keep the non-goal as it is.** The server index covers subject, people and preview only (chunk 1 without body). Body words keep going to the provider's `SEARCH TEXT`, as today: complete, slow on large mailboxes. Fast body search comes only from the device index (chunk 4), and only for bodies the device keeps. Cost: no server disk for bodies; body search stays seconds-slow online; chunk 2 is dropped.
- **A2. Allow a word index, not text.** Change the non-goal to "no readable copy of messages on the server; a word index of the first 64 KB of each body is kept and removed with the account". SQLite: contentless FTS5 with `detail=column` (no positions, so word order cannot be rebuilt; phrases become AND of words). MariaDB: `FULLTEXT` over a stored column that holds each body's distinct words, sorted, not the text. Cost: both indexes become bags of words; phrase search is lost on both sides; MariaDB disk is smaller than 583 MB but not measured yet (chunk 1 measures it).
- **A3. Allow the text where the database needs it.** SQLite contentless (`detail=full`), MariaDB keeps the first 64 KB of text, about 583 MB per 100k messages. Cost: the privacy promise differs per database, and MariaDB installs hold a readable copy of mail.
- **A4. Let the admin choose.** An install setting "Index message text on the server", off by default; off behaves as A1, on as A2.

**Advice: A2, with the A4 switch.** It keeps the promise that the server holds no readable mail, says plainly that it holds a word list, and makes the same promise on both databases. The switch costs little because A1's path (provider search) must stay anyway for mailboxes still filling. A3 is not advised: it breaks the non-goal on exactly the installs (MariaDB, shared hosting) where the admin is often not the mail owner.

### (b) Partitioning per account on shared databases

Blocks chunk 1.

The facts. The spike measured one account. An FTS5 or `FULLTEXT` index covers every account in the database. A common word's posting list then covers every account on the host before the `account_id` filter, so the cost of a common word grows with the host's total mail, not the user's. At 100k messages a word in every mail costs 45 ms (FTS5) and 395 ms (`FULLTEXT`); ten such mailboxes on one host would be roughly ten times that.

- **B1. One shared index, filter by account after the match.** Simplest; one migration. Cost grows with the host's total mail; fine for a family or small office, risky for a shared host with many large mailboxes.
- **B2. An account token in the index.** Each row also holds a token such as `acct123x`, and every query ANDs it. One table. It narrows the result but not the posting-list read, so the gain is small for common words.
- **B3. One FTS table per account.** Cost stays per mailbox at any host size. Cost: tables are created and dropped with accounts, migrations touch many tables, and some shared hosts cap the number of tables.
- **B4. B1 now, a measured switch to B3.** Chunk 1 runs the spike's bench at 10 accounts × 100k on both databases. If a common word stays under 250 ms p95 there, keep B1; else build B3 for that database.

**Advice: B4.** The data to decide does not exist yet, and one more bench run in chunk 1 produces it. Keep the FTS row id equal to `mail_messages.id` so moving to B3 later is a copy, not a re-fetch from the provider.

### (c) Does the local index ship with Mail v1 or later?

Blocks chunk 4.

- **C1. In v1.** Instant search and offline search across everything the device keeps. Cost: a 0.5 MB lazy download, about 210 MB of disk per 100k messages (index only), a background build of about 15 s on a laptop and an estimated 45–60 s of CPU on a phone at 100k, the leader-tab plumbing, and new failure modes (eviction, a second tab, private windows).
- **C2. After v1.** v1 ships chunks 1 to 3: server FTS plus the worker filter. Offline search covers what the worker filter finds in cached previews and bodies, which at 10k is fast enough (15 ms per keystroke on a laptop, spike section 2) and at 100k no longer blocks typing because it runs in a worker.
- **C3. In v1 behind a setting.** Ship chunk 4 off by default, on in Settings → Mail per device.

**Advice: C2.** Chunks 1 to 3 already give fast and complete online search and keep typing smooth. The local index's main win is offline search across a very large mailbox, which matters more once phones come. Ship it after v1, once the server index has run on real mailboxes and chunk 3's worker shows how much cached mail people actually keep.

### (d) Phone budgets

Blocks chunk 4 on phones and the phone rows of chunk 5. Nothing was measured on a phone; all phone figures are 4× CPU-throttle estimates on a laptop.

- **D1. No local index on phones.** Phones use the worker filter plus the server. Cost: offline search on a phone covers only cached mail through the filter, about 600 ms per keystroke at 100k cached threads (estimate) but off the UI thread.
- **D2. A smaller index on phones.** Index only previews, plus bodies of the last 3 months, with a disk cap (for example 100 MB) inside the Mail budget of #2642; build only while charging or on Wi-Fi where the browser says so.
- **D3. Same as desktop.** About 210 MB at 100k and 45–60 s of CPU for the first build.

**Advice: D1 now, D2 when phones are in scope.** Without one measurement on a real phone (Safari and Android Chrome), any budget is a guess. When phones come, add the phone index as a line in the #2642 storage policy with its own cap, and measure first.

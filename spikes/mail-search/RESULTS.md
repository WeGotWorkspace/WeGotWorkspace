# Mail search spike: cost at 10k and 100k messages

Date 2026-12-27. Measured on its own (no product code). Mac M-series, 24 GB, on AC power, other sessions running. Scripts: `spikes/mail-search/` on local branch `spike/mail-search-bench`, which is cut from `integration/401-mail`.

## Data

- **Server:** rows shaped like the ones `MailMessageIndexer` writes. The schema comes from `2026_12_23_000200_wgw_create_mail_index.php`. `search_text` is the lowercased subject, names and emails, and the 256-character preview, capped at 4000 characters. Body text is the first 64 KB of the message, lowercased: lognormal sizes, median 2 KB, mean 3.7 KB. Words come from a Zipf distribution over 60k dictionary words, so both rare and common words exist. One account with 5 mailboxes, about 2 messages per thread.
- **Search terms:** taken from real rows, so every query has at least one hit.
  - **rare:** one word in 0.05–0.2 % of mails, plus k−1 common words.
  - **common:** k words that each appear in 8–35 % of mails.
  - **every-mail:** `polyergic`, which is in 99.6 % of mails.
  - **prefix3:** a 3-letter prefix (`ade`, `con`, …).
- **Each cell:** 6 term sets × 5 warm runs. The table shows median / p95 in ms. The query is the same as `Email/query`: every matching `id, thread_id`, newest first, with no LIMIT, the way `ids()` works today.
- **Client:** 10,000 and 100,000 thread rows in IndexedDB, in the `MailThread` shape, about 2 messages per thread. Each message `body` holds only its preview, which is what the client holds without opening a mail. Typing is simulated one character at a time for 6 queries of 1, 2 and 3 words (120–136 keystrokes). Run in Chrome for Testing 161, headless, in a bare page.

## 1. Server: `text` condition

| Query | SQLite LIKE today (no body) | SQLite LIKE + body | **SQLite FTS5** | MariaDB LIKE today | MariaDB LIKE + body | **MariaDB FULLTEXT** |
|---|---|---|---|---|---|---|
| **10k** 1 rare | 7.8 / 8.5 | 51 / 58 | **0.01 / 0.01** | 21 / 22 | 180 / 199 | **0.3 / 0.4** |
| 10k 1 common | 6.5 / 8.9 | 36 / 50 | **1.0 / 2.0** | 19 / 24 | 137 / 169 | **3.8 / 8.5** |
| 10k 2 rare | 7.7 / 8.5 | 53 / 63 | **0.04 / 0.06** | 23 / 31 | 183 / 199 | **0.4 / 0.5** |
| 10k 2 common | 6.0 / 8.3 | 45 / 62 | **0.2 / 0.5** | 21 / 24 | 175 / 205 | **1.8 / 3.1** |
| 10k 3 rare | 6.7 / 7.7 | 45 / 51 | **0.08 / 0.09** | 20 / 25 | 170 / 196 | **0.5 / 0.6** |
| 10k 3 common | 7.3 / 8.6 | 57 / 70 | **0.3 / 0.3** | 20 / 24 | 201 / 264 | **2.2 / 2.5** |
| 10k prefix3 | – | 22 / 27 | **3.7 / 7.6** | – | 58 / 70 | **12 / 20** |
| **100k** 1 rare | 73 / 87 | 457 / 729 | **0.04 / 0.06** | 252 / 349 | 2630 / 3534 | **0.6 / 0.9** |
| 100k 1 common | 63 / 96 | 304 / 405 | **14 / 24** | 232 / 313 | 2290 / 3021 | **48 / 87** |
| 100k 2 rare | 88 / 99 | 600 / 762 | **0.4 / 0.6** | 221 / 355 | 2751 / 3401 | **2.8 / 4.9** |
| 100k 2 common | 76 / 127 | 489 / 648 | **5.6 / 9.3** | 207 / 251 | 2670 / 3979 | **28 / 42** |
| 100k 3 rare | 79 / 102 | 380 / 525 | **0.6 / 0.8** | 183 / 234 | 2261 / 3267 | **4.2 / 4.5** |
| 100k 3 common | 60 / 597* | 463 / 707 | **3.9 / 5.4** | 177 / 238 | 2664 / 3784 | **22 / 31** |
| 100k every-mail word | – | 431 / 660 | **45 / 50** | – | 772 / 939 | **395 / 469** |
| 100k prefix3 | – | 209 / 261 | **42 / 72** | – | 1190 / 1568 | **144 / 246** |

\* One spike in 30 runs. "LIKE today" leaves out bodies, so it misses most hits: at 100k it found 12 matches for "1 rare", where a body search finds 122.

How the setups were built:
- **SQLite:** 3.54.1 through PHP PDO, the same driver the API uses. The FTS5 table is contentless (`content=''`) with `unicode61 remove_diacritics 2`. Queries use `"term"*` with an implicit AND.
- **MariaDB:** 11.8 in a throwaway container with a 1.5 GB limit and a 768 MB buffer pool. InnoDB `FULLTEXT(search_text, body)` in boolean mode: `+term*`.
- **Why MariaDB is slower:** part of the gap is Docker's VM on macOS, and the 100k data (about 1.2 GB) doesn't fit in the buffer pool, so the LIKE runs read from disk.

**Index size and build time (100k messages, 372 MB of body text):**

| | Size | Build time |
|---|---|---|
| SQLite FTS5 | 153 MB (41 % of the text) | 12.7 s, including optimize |
| MariaDB FULLTEXT | 160 MB, plus 583 MB for the text it must keep in its table | 23 s |
| Message rows (no bodies) | 116 MB | – |

At 10k everything is roughly a tenth of that: FTS5 is 16 MB, FULLTEXT is 20 MB.

## 2. Client: typing in the search box

The heap figure is for the page with the current filter (all threads in memory) and for the worker with an index. The keystroke figure is milliseconds per keystroke, as median / p95 / max.

| Size | Profile | Mode | First load ms (IDB read) | Heap MB | Keystroke ms |
|---|---|---|---|---|---|
| 10k | laptop | current filter (main thread) | 41 (41) | 17 | 15 / 16 / 18 |
| 10k | laptop | MiniSearch worker, built from rows | 592 (41) | 28 | 3 / 19 / 38 |
| 10k | laptop | MiniSearch worker, loaded from saved JSON (6.6 MB) | 92 (6) | 28 | 2.4 / 16 / 55 |
| 10k | laptop | FlexSearch worker (`forward`) | 1,332 (41) | 118 | 0.1 / 0.3 / 0.5 |
| 10k | phone 4× | current filter | 84 | 17 | 59 / 65 / 72 |
| 10k | phone 4× | MiniSearch, built | 2,662 | – | 11 / 77 / 172 |
| 10k | phone 4× | MiniSearch, saved JSON | 371 | – | 10 / 71 / 203 |
| 10k | phone 4× | FlexSearch | 5,882 | – | 0.1 / 1 / 2 |
| 100k | laptop | current filter | 831 (831) | 168 | 153 / 180 / 202 |
| 100k | laptop | MiniSearch, built | 7,852 (619) | 154 | 16 / 196 / 893 |
| 100k | laptop | MiniSearch, saved JSON (62 MB; saving took 1.0 s) | 801 (162) | 148 | 16 / 159 / 581 |
| 100k | laptop | MiniSearch, prefix on last word only, ≥ 2 letters | 7,540 | 154 | 17 / 84 / 155 |
| 100k | laptop | FlexSearch | 12,000 (560) | **598** | 0.5 / 2.5 / 3.5 |
| 100k | phone 4× | current filter | 852 | 168 | **597 / 682 / 994** |
| 100k | phone 4× | MiniSearch, built | 41,857 | – | 108 / 1008 / 4463 |
| 100k | phone 4× | MiniSearch, saved JSON | 3,366 | – | 70 / 1697 / 7978 |
| 100k | phone 4× | MiniSearch, last word ≥ 2 letters | 31,171 | – | 98 / 404 / 580 |
| 100k | phone 4× | FlexSearch | 49,439 | – | 2.9 / 11 / 18 |

How to read the client table:
- **Phone 4×:** Chrome cannot throttle a worker (`Emulation.setCPUThrottlingRate`: "Operation is only supported for pages, not workers"). So the index code ran on the 4×-throttled main thread. The CPU cost is the same; a worker only moves it off the UI thread. The worker round trip measured 0 ms (it rounds to below 0.1 ms).
- **Same results:** all modes found the same threads. The filter found one more thread on one query, because it matches inside words and the indexes match word starts.
- **Where MiniSearch is slow:** its long tail comes from short prefixes and from words that match tens of thousands of threads. Scoring and merging large result sets is what costs the time.

## 3. Client: SQLite WASM + FTS5, stored on disk (OPFS), in a worker

Setup: `@sqlite.org/sqlite-wasm` 3.54.1 with the `opfs-sahpool` VFS in a dedicated module worker, in a bare page without COOP/COEP headers. Chrome for Testing 161 on a laptop, no phone ("Android later").

What the rows hold:
- **Search index (FTS5):** subject, people, preview and body (the first 64 KB, same generator and vocabulary as the server seed; 35.7 MB of text at 10k, 353 MB at 100k). The index is contentless with `contentless_delete=1`.
- **`messages` table:** id, thread_id, received_at, subject, people and preview.
- **Bodies themselves are not stored.** If local-first keeps bodies too, add roughly the text size to the disk figures.

The query is the same as on the server: every match, newest first.

**Build, memory, disk and startup** (laptop; build in batches of 1000 rows per transaction):

| | 10k | 100k |
|---|---|---|
| Build: SQL insert time (excluding text generation) + optimize | 0.9 s + 0.19 s | 12.3 s + 2.2 s |
| Build at 4×, estimated (same code on the throttled main thread, in-memory DB) | 3.1 s + 0.4 s | 39.8 s + 4.6 s |
| Insert 100 new mails, one transaction | 16 ms (4× in memory: 25 ms) | 28 ms (4× in memory: 34 ms) |
| Worker memory while querying | 4 MB JS heap + 14 MB WASM heap | **4 MB JS heap + 25 MB WASM heap** |
| Disk use in OPFS (index + rows) | 26 MB | 211 MB |
| Cold start: new page + worker, load WASM, install VFS, open DB, first query | 41 ms total (first query 7–12 ms) | 36–61 ms total (first query 7 ms rare, 33 ms common) |
| Download (fetched only when the worker starts) | `sqlite3.wasm` 879 KB (353 KB brotli) + `index.mjs` 657 KB (144 KB brotli) ≈ **0.5 MB brotli** | same |

The in-memory build reaches 374 MB of WASM heap at 100k, the whole DB in RAM; the OPFS build keeps 25 MB. The SQLite page cache is 8 MB (`cache_size=-8000`).

**Queries** (median / p95 in ms; hits are averages):

| Query | OPFS worker, laptop | In memory, main thread 1× | In memory, main thread **4×** | Hits |
|---|---|---|---|---|
| 10k 1 rare | 0.1 / 0.1 | 0 / 0.1 | 0.1 / 0.8 | 10 |
| 10k 1 common | 0.5 / 0.8 | 0.4 / 0.6 | 2.2 / 3.2 | 1,227 |
| 10k 3 common | 0.5 / 0.7 | 0.5 / 0.7 | 2.0 / 3.0 | 385 |
| 10k every-mail word | 2.5 / 2.6 | 2.7 / 3.0 | 10.7 / 10.9 | 10,062 |
| 10k prefix3 | 2.7 / 6.2 | 3.0 / 6.5 | 11.5 / 24.9 | 5,296 |
| 100k 1 rare | 0.2 / 0.9 | 0.1 / 0.8 | 1.7 / 9.3 | 331 |
| 100k 1 common | 17.5 / 23.1 | 8.4 / 11.5 | 44.6 / 57.4 | 19,728 |
| 100k 2 rare | 1.0 / 1.1 | 0.9 / 1.1 | 4.5 / 6.1 | 50 |
| 100k 2 common | 11.0 / 16.8 | 4.8 / 9.3 | 28.7 / 45.7 | 8,371 |
| 100k 3 rare | 1.9 / 11.4 | 1.8 / 7.9 | 8.2 / 39.3 | 684 |
| 100k 3 common | 5.5 / 10.6 | 3.2 / 7.1 | 14.9 / 37.6 | 2,957 |
| 100k every-mail word | 36.6 / 43.3 | 28.7 / 30.2 | 143 / 203 | 99,760 |
| 100k every-mail word, LIMIT 200 | 35.5 | – | – | 200 |
| 100k prefix3 | 38.6 / 68.6 | 29.4 / 64.4 | 155 / 339 | 52,279 |

How the 4× column was measured, and what it means for the OPFS worker on a phone:
- **Why the main thread:** Chrome cannot throttle workers, as in section 2, so the 4× numbers are CPU cost on the throttled main thread with an in-memory DB.
- **OPFS on a phone, estimated:** about 4 × the OPFS laptop column. At 100k that is roughly 70–90 ms p95 for a common word, about 200 ms for a word in every mail, and up to about 340 ms for a 3-letter prefix. Cold start would be about 150–250 ms.
- **A LIMIT doesn't help yet:** the expensive part is collecting and sorting every match. To go faster, either sort by `rowid` (rows are inserted roughly in date order), or page through FTS results in rowid order with a LIMIT.

**What was checked:**
- **The `opfs` VFS (the non-pool one):** it was not even installed on this page (`sqlite3_vfs_find('opfs')` returned null, `crossOriginIsolated` was false). That VFS needs SharedArrayBuffer and Atomics, so it requires COOP/COEP headers. `opfs-sahpool` works without them.
- **Two tabs:** while tab 1's worker held the pool, tab 2's `installOpfsSAHPoolVfs` failed after 38–45 ms. Chrome's error: "Access Handles cannot be created if there is another open Access Handle…". So sahpool allows exactly one connection per origin and pool.
- **`navigator.storage.persist()`:** returned `false` in headless Chrome, and `persisted` was false.
- **Not tested:** wa-sqlite (optional, skipped: the official build already answers the question), and Safari/iOS (no device, and phones are deferred).

**Risks:**
- **Two tabs:** only one tab (one dedicated worker) can hold the DB at a time.
  - **Recommended:** a leader tab elected with Web Locks owns the worker. Other tabs send queries and writes over a BroadcastChannel or MessagePort. When the leader closes, the lock passes on and the next tab opens the pool. sahpool has `pauseVfs()`/`unpauseVfs()` to release handles without unloading. The suite already has this kind of code: `lib/cross-tab/cross-tab-lock.ts` and `lib/jmap-client/push/web-locks-leader.ts`.
  - **SharedWorker is not a fix:** sync access handles exist only in dedicated workers, so a SharedWorker would still need to proxy to one tab's worker. SharedWorker support on Android Chrome is also recent.
- **Secure context:** OPFS needs HTTPS (or localhost). `cross-tab-lock.ts` notes that plain `http://` self-hosted installs exist; those get no OPFS at all, so they need a fallback (server-only search).
- **Eviction:**
  - Without `persist()` granted, storage is best-effort and the browser can clear it under storage pressure.
  - Safari also deletes script-written storage after 7 days without a visit for sites not added to the Home Screen.
  - So the index must be rebuildable (from server sync) and never the only copy of anything.
- **Safari:** `createSyncAccessHandle` in workers exists since Safari 16.4 and is what sahpool needs. Not measured here. Before relying on it, check Safari storage quotas and private-mode behaviour (OPFS can be unavailable or temporary).
- **Disk quota:** a 100k mailbox needs about 210 MB for the index plus whatever body storage local-first adds. That is fine against Chrome's quota (11 GB on this profile), but not trivial on phones.
- **Build cost:** the first build on a phone takes about 45–60 s of CPU at 100k, plus downloading the bodies. Build it in the worker in the background, in batches, resumable, and newest mail first, so search works early.

## Recommendation: what to build after Mail lands

1. **Server first: a real full-text index behind `Email/query` `text`.**
   - **What to build:** SQLite FTS5 (contentless, with `contentless_delete=1` so rows can be removed), and InnoDB FULLTEXT on MariaDB.
   - **Why:** both stay under 100 ms p95 at 100k for normal queries. The naive way to "skip nothing", LIKE over bodies, takes 0.3–0.8 s on SQLite and 2.3–4 s on MariaDB at 100k, so it doesn't scale.
   - **What it costs:**
     - Disk: about 1.5 KB per message for FTS5. MariaDB needs about 1.6 KB plus the text itself, because InnoDB FULLTEXT can't be contentless. Keep it to one text table and don't add a second body copy.
     - The indexer must fetch body text (up to 64 KB per message) when it syncs. Today it reads only the head. That is the real design work: fetch in the background, resumable, per mailbox.
   - **Worst case:** a word that is in nearly every mail, or a 3-letter prefix. FTS5 handles it in 45–72 ms. MariaDB FULLTEXT takes 145–470 ms. Both are fine with a typing debounce. The cost is in sorting all matches by date, because `ids()` returns every id. A LIMIT barely helps until `ids()` stops loading everything.
   - **Query rules:** split the input into words with an implicit AND, and add a prefix `*` to the last word. MariaDB ignores tokens shorter than 3 letters and has its own stopword list, so for terms under 3 letters fall back to LIKE on `search_text`.
   - **Bridge until then:** the "local + server + IMAP SEARCH TEXT" fix.

2. **Client, local-first: SQLite WASM + FTS5 in OPFS (`opfs-sahpool`), in one dedicated worker per origin, owned by a leader tab.** This replaces the earlier "no local index" advice below, which was written when only in-RAM indexes had been tested.
   - **Why:** it is the only local option that stays small at 100k: about 30 MB in the worker, against 150 MB for MiniSearch, 600 MB for FlexSearch and 168 MB for today's filter.
   - **Speed:** cold start under about 60 ms on a laptop (about 250 ms estimated on a phone). Every common query stays under 25 ms p95 on a laptop, and under 100 ms estimated at 4×. The worst cases are about 70 ms on a laptop and about 340 ms on a phone.
   - **Cost:** 210 MB of disk per 100k mails, a 0.5 MB lazy download, and a background build.
   - **Use the same FTS5 schema and query on server and client** (contentless, `contentless_delete=1`, `"term"*` with AND). One query builder, one meaning of "match".
   - **Order of work:**
     1. Server FTS (item 1).
     2. The leader-tab worker plus the sahpool DB, built incrementally from `/changes`, newest first.
     3. Local search first, then server FTS for mail not yet indexed or not on the device.
   - **Fallbacks:** without OPFS (plain `http://`, a private window, or a failed install), and while the index is still building, search the server only.

   *(Earlier advice, kept for the record:)* **Client: no full local index now.**
   - **At 10k the current filter is fine:** 15 ms per keystroke on a laptop and 59 ms on a 4× phone.
   - **At 100k it blocks typing:** 150 ms per keystroke on a laptop, 600 ms (up to 1 s) on a phone, and 168 MB of heap, because every thread has to be in memory.
   - **FlexSearch is ruled out:** queries are instant, but it needs 600 MB of heap and a 12 s laptop / 49 s phone build at 100k.
   - **MiniSearch is possible but not worth it yet:** 150 MB of heap, about 0.8 s / 3.4 s to load from a saved 62 MB JSON, and a phone p95 of 0.4–1.7 s on common words. It also adds a second index to keep in sync with `/changes`.
   - **Next client step (small):**
     - Run the existing `threadMatchesSearch` in a worker over the threads in IndexedDB, with about a 150 ms debounce and results streamed newest first, so the UI never blocks.
     - Search only the loaded or cached threads locally, and send the query to the server FTS in parallel.
   - **Later:** a local index is only worth building for offline search across everything. If that comes, use MiniSearch with a saved index, prefix only on the last word of at least 2 letters, and incremental updates.

## Caveats

- Text is synthetic: dictionary words, Zipf-distributed. Real mail has more repeated boilerplate and HTML-derived text, so real indexes are likely a bit smaller and common words more common.
- One account. On a shared database, an FTS5 or FULLTEXT index covers every account, so a common word matches other people's mail too before the `account_id` filter. If one host serves many large mailboxes, partition the index per account (for example one FTS table per account DB) or add `account_id` as the first FTS column and match on it.
- Server timings are warm-cache. The MariaDB numbers are pessimistic because of the Docker-on-macOS I/O.
- The client indexes only previews. Indexing full bodies on the client would multiply heap use, which is another reason to keep body search on the server.
- In the FTS5 build, the people column held the address JSON, so the JSON keys `email` and `name` became tokens. Those two words were left out of the every-mail row.

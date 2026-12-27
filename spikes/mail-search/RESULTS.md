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

2. **Client: no full local index now.**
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

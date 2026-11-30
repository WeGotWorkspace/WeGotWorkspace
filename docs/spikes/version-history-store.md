# Spike: version history store

Epic: #2399 (first slice: diff + reverse-delta store, benchmarks, coalescing rule).
Code: [`spikes/version-history-store/`](../../spikes/version-history-store/) on branch `spike/version-history-store`. Not wired into the API; no migrations.

## Result in short

- **No library fits; our own diff does.** A ~250-line linear-space Myers line diff (middle snake, divide and conquer) with an edit cap and a time budget handles every realistic Docs and Sheets edit in **under 160 ms**, up to Sheets' 8 MB save cap, within **memory_limit 128M** (peak 64 MB on an 8 MB sheet). Sorting a whole sheet goes over the cap and becomes a full keyframe after ~1 s.
- **Storage is 18–48× smaller than full gzip copies** with a keyframe every 50 versions (100–350× without keyframes). Median delta is ~210–260 bytes per version. A 500-version, 50k-row sheet takes ~9–11 MB instead of ~425 MB of full copies; the keyframes are most of that.
- **Reading the oldest of 500 versions** takes ~80 ms on a 4 MB / 50k-row sheet with a keyframe every 50 (0.6 s with no keyframes at all, 7 s if every step is hash-checked).
- **Correct by construction and by test:** sha256 per version, every delta is checked before it is stored. 5,000 fuzz runs (~99k versions rebuilt) and 20,000 brute-force checks: 0 mismatches. 300 corrupted blobs: every affected read failed loudly, 0 returned wrong content.
- **Recommended values:** edit cap **4,000 lines** + time budget **2 s**, keyframe **every 50 versions**, coalescing **10 min window, 5 min idle, 60 s hand-over**, plus forced versions before overwrite and restore. Diff only files up to **8 MB**; larger text files get full copies.

## Environment

PHP 8.5.6 CLI (NTS, no OPcache JIT), Apple laptop, one PHP process per measurement. `memory_limit` set per run with `-d`; peak = `memory_get_peak_usage()` of the whole process, both versions of the file included. Some runs shared the machine with other benchmark processes, so single timings carry ±30 % noise; the orders of magnitude are stable. Shared hosting CPUs are slower: budget 2–3× these times.

Test data (generator in `bench/gen.php`):

- **Docs Markdown** 5 KB–2 MB: headings, paragraphs (one line per paragraph, as Docs writes it), lists, small tables.
- **Sheets `.ycsv`** 1k / 10k / 50k / 95k / 200k rows: YAML frontmatter, header, 8 columns (id, date, client, product, qty, price, `=@aantal*@prijs`, note), ~86 bytes per row. 95k rows ≈ 8 MB = `IMPORT_MAX_TEXT`, the largest file Sheets saves.
- **Edit patterns:** `few` (3 lines), `scattered` (50 cells / 20 paragraphs), `insert` (20 rows in, 5 out), `move` (cut and paste a 200-row block), `sort` (whole sheet by client), `paste` (overwrite 10 % up to 500 rows).

## Diff: library survey

| Library | Licence | Algorithm | Cap / time budget | Verdict |
|---|---|---|---|---|
| `sebastian/diff` 6 | BSD-3 | full LCS table | no | 9 s – 5 min on 10k–50k rows (measured before this spike) |
| `ergebnis/differ` 1.1 | MIT | linear-space Myers | **no** | fast on small edits, >30 s on a sort; returns one PHP array per line |
| `php-forge/diff` 0.1 | BSD-3 | port of git xdiff, without git's cost limits | **no** | 0.1.0 from Oct 2026, one maintainer; >30 s on a sort |
| `yetanotherape/diff-match-patch` 1.1 | Apache-2.0 | char-level Myers + line pre-pass, `mb_*` | timeout | 5–10× slower; 25 s on a sort |
| ours (`LineDiff`) | ours | linear-space Myers, lines interned to ints | **yes** | used below |

None of the libraries can stop early, which is the property shared hosting needs: an expensive diff must turn into a keyframe, not into a 30 s timeout. Wrapping one in a fork would be more code than ours. Our applier is 20 lines.

### Diff per edit pattern (our LineDiff, cap 4000, budget 2 s)

Time is the diff only; peak is the whole process (both versions in memory). Delta is the deflated reverse delta; full gz is one deflated full copy.

| File | Pattern | Diff time | Edits | Delta | Full gz | Peak (256M) | 128M |
|---|---|--:|--:|--:|--:|--:|---|
| Markdown 5 KB | few | 0.1 ms | 6 | 221 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 5 KB | scattered | 0.3 ms | 36 | 688 B | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | insert | 0.3 ms | 23 | 108 B | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | move | 0.1 ms | 30 | 334 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 5 KB | sort | 0.5 ms | 54 | 1.2 KB | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | paste | 0.1 ms | 10 | 272 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 50 KB | few | 0.2 ms | 6 | 290 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | scattered | 0.6 ms | 40 | 727 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | insert | 0.6 ms | 25 | 389 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | move | 0.5 ms | 66 | 1.1 KB | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | sort | 46.9 ms | 632 | 11 KB | 10.4 KB | 1.5 MB | ok (1.5 MB) |
| Markdown 50 KB | paste | 0.8 ms | 100 | 1.7 KB | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 500 KB | few | 2.8 ms | 6 | 270 B | 96.2 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | scattered | 3.5 ms | 40 | 431 B | 95.6 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | insert | 3 ms | 25 | 465 B | 95.8 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | move | 11.9 ms | 400 | 4.2 KB | 95.8 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | sort | 1058.7 ms | keyframe (over cap) | — | 95.9 KB | 3.5 MB | ok (3.5 MB) |
| Markdown 500 KB | paste | 63.3 ms | 1000 | 9.9 KB | 95.6 KB | 4.4 MB | ok (4.4 MB) |
| Markdown 2 MB | few | 10.9 ms | 6 | 199 B | 379.3 KB | 15.4 MB | ok (15.4 MB) |
| Markdown 2 MB | scattered | 14.3 ms | 40 | 826 B | 380 KB | 15.3 MB | ok (15.3 MB) |
| Markdown 2 MB | insert | 14.2 ms | 25 | 224 B | 379.7 KB | 15.4 MB | ok (15.4 MB) |
| Markdown 2 MB | move | 21.3 ms | 400 | 4.6 KB | 379.1 KB | 15.3 MB | ok (15.3 MB) |
| Markdown 2 MB | sort | 959.4 ms | keyframe (over cap) | — | 380.3 KB | 11.9 MB | ok (11.9 MB) |
| Markdown 2 MB | paste | 65.2 ms | 1000 | 10 KB | 380.7 KB | 15.4 MB | ok (15.4 MB) |
| .ycsv 1k rows (0.1 MB) | few | 0.4 ms | 6 | 175 B | 18.3 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | scattered | 2 ms | 96 | 1.4 KB | 18.3 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | insert | 0.7 ms | 25 | 345 B | 18.2 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | move | 10 ms | 378 | 3.9 KB | 18.1 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | sort | 303.2 ms | 1672 | 15.7 KB | 18 KB | 1.8 MB | ok (1.8 MB) |
| .ycsv 1k rows (0.1 MB) | paste | 2.5 ms | 200 | 2.2 KB | 18.2 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 10k rows (0.9 MB) | few | 4.6 ms | 6 | 169 B | 171.9 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | scattered | 8.8 ms | 100 | 1.5 KB | 172.1 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | insert | 5.9 ms | 25 | 324 B | 172.4 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | move | 12.6 ms | 400 | 4.1 KB | 172.4 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | sort | 892.6 ms | keyframe (over cap) | — | 171.9 KB | 6.2 MB | ok (6.2 MB) |
| .ycsv 10k rows (0.9 MB) | paste | 59.1 ms | 1000 | 9.4 KB | 172 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 50k rows (4.3 MB) | few | 16.8 ms | 6 | 195 B | 856.4 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | scattered | 33.4 ms | 100 | 1.5 KB | 857.1 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | insert | 27.8 ms | 25 | 385 B | 857.3 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | move | 26.3 ms | 400 | 4.1 KB | 857 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | sort | 920 ms | keyframe (over cap) | — | 856 KB | 27 MB | ok (27 MB) |
| .ycsv 50k rows (4.3 MB) | paste | 69.6 ms | 1000 | 9.4 KB | 857.2 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 95k rows (8.2 MB) | few | 33.9 ms | 6 | 208 B | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | scattered | 66 ms | 100 | 1.6 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | insert | 54.8 ms | 25 | 363 B | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | move | 40.7 ms | 400 | 4.1 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | sort | 822.3 ms | keyframe (over cap) | — | 1.6 MB | 51.3 MB | ok (51.3 MB) |
| .ycsv 95k rows (8.2 MB) | paste | 77.1 ms | 1000 | 9.5 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 200k rows (17.2 MB) | few | 107.3 ms | 6 | 211 B | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | scattered | 144.8 ms | 100 | 1.6 KB | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | insert | 119.3 ms | 25 | 385 B | 3.3 MB | 133 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | move | 100.6 ms | 400 | 4 KB | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | sort | 878.4 ms | keyframe (over cap) | — | 3.3 MB | 105.9 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | paste | 155.4 ms | 1000 | 9.5 KB | 3.3 MB | 133.1 MB | **OOM** |


### Libraries (256M, 30 s limit)

| File | Pattern | ours | ergebnis/differ 1.1 | php-forge/diff 0.1 | diff-match-patch 1.1 |
|---|---|--:|--:|--:|--:|
| .ycsv 10k rows (0.9 MB) | few | 6 ms / 7.4 MB | 14 ms / 10.5 MB | 23.3 ms / 13.1 MB | 49.4 ms / 15.9 MB |
| .ycsv 10k rows (0.9 MB) | scattered | 9.1 ms / 7.4 MB | 14.9 ms / 10.6 MB | 18.7 ms / 13.1 MB | 60.3 ms / 17.1 MB |
| .ycsv 10k rows (0.9 MB) | move | 12.3 ms / 7.4 MB | 16.5 ms / 10.6 MB | 22.6 ms / 13.1 MB | 44.7 ms / 14 MB |
| .ycsv 10k rows (0.9 MB) | sort | keyframe after 977.7 ms | **TIMEOUT** | **TIMEOUT** | 25089.7 ms / 49.6 MB |
| .ycsv 50k rows (4.3 MB) | few | 37.2 ms / 33.8 MB | 44.4 ms / 48.1 MB | 120 ms / 58.8 MB | 246.7 ms / 56 MB |
| .ycsv 50k rows (4.3 MB) | scattered | 73.3 ms / 33.8 MB | 130.7 ms / 48.3 MB | 170.5 ms / 58.8 MB | 526.1 ms / 78.4 MB |
| .ycsv 50k rows (4.3 MB) | move | 53 ms / 33.8 MB | 76.5 ms / 48.1 MB | 187.9 ms / 58.9 MB | 264.7 ms / 70.1 MB |
| .ycsv 50k rows (4.3 MB) | sort | keyframe after 1227.7 ms | **TIMEOUT** | **TIMEOUT** | **OOM** |
| Markdown 500 KB | few | 3.5 ms / 4.3 MB | 17.4 ms / 5.9 MB | 25.6 ms / 7.1 MB | 41 ms / 10.7 MB |
| Markdown 500 KB | scattered | 3.2 ms / 4.3 MB | 5.9 ms / 5.9 MB | 10.7 ms / 7.1 MB | 32.7 ms / 9.3 MB |
| Markdown 500 KB | move | 11.9 ms / 4.3 MB | 15.2 ms / 6 MB | 15.7 ms / 7.1 MB | 24.7 ms / 8.5 MB |
| Markdown 500 KB | sort | keyframe after 973.3 ms | 3469.3 ms / 8.3 MB | 3006.5 ms / 8 MB | 25028.6 ms / 42.4 MB |


**Memory.** The diff peaks at about 8× the file size: two copies of the text, two line arrays, the line-to-id map and two int arrays. That fits 128M up to ~12 MB and 256M up to ~25 MB. A 200k-row sheet (17 MB) runs out of memory at 128M and peaks at 133 MB at 256M. Sheets never saves more than 8 MB, so this only matters for large text files written over WebDAV or uploads. **Rule: diff a file only when it is at most 8 MB (or `memory_limit / 16`, whichever is smaller); store larger files as full copies.**

**Fuzz and correctness** (`bench/fuzz.php`, `bench/smoke.php`, `bench/corrupt.php`):

| Test | Runs | Result |
|---|--:|---|
| Diff vs brute-force edit distance, random short files with many duplicate lines | 20,000 | 0 wrong reconstructions, 0 non-minimal scripts |
| Store fuzz: random files (CRLF, no final newline, empty lines, unicode, duplicates), 1–60 random edits (replace, insert, delete, move, duplicate, sort, reverse, clear, char edits), random keyframe interval 2–12, random tiny edit caps to force keyframes, half through the coalescing write path | 5,300 runs, 105,206 versions | every version rebuilt and sha256-checked: **0 mismatches**; 5,605 diffs fell back to full copies as intended |
| Corruption: flip a byte, truncate, or swap one stored blob, then read every version | 300 | 1,688 reads failed with an error, 7,300 unaffected reads correct, **0 wrong content returned** |

## Store prototype

`src/VersionStore.php`. SQLite in the spike; the production tables go in the normal migrations.

```sql
file_versions (
  id, file_id,            -- FileNode id, so moves and renames keep history
  seq,                    -- 1, 2, 3 … per file; UNIQUE (file_id, seq)
  saved_at,               -- time of the last write in this version
  authors,                -- JSON list of everyone who wrote since the previous version
  reason,                 -- first | interval | idle | handover | overwrite | restore
  size, sha256,           -- of the full content
  format,                 -- 'full' | 'delta'
  stored_bytes
)
file_version_state (file_id, last_write_at, last_version_at, pending_authors)
```

**Blobs:** `<versions>/<file_id>/<seq>.full` or `.delta`, deflated (`gzdeflate` level 6), written to a temp name and renamed. A delta holds hunks as text: `start,delete,insertCount\n` followed by the inserted lines.

**Write path.** Drive calls `beforeWrite(file, currentContent, newContent, writer, now, reason)` just before it replaces the live file. The live file is always the current version, so the store only needs to keep the content that is about to be overwritten:

1. Decide whether the current content becomes a version: forced (`overwrite` by upload or external write, `restore`), the first write, the file was idle for 5 min (the previous burst has ended), the last version is 10 min old, or a new author writes after 60 s of quiet (hand-over). Otherwise only the state row is updated (authors since the last version, last write time). Identical content (same sha256 as the newest version) is never stored twice.
2. Store it as the new head: a full deflated copy.
3. Turn the previous head into a delta back from the new head, unless its seq is a keyframe (`seq % 50 === 0`), the diff goes over the cap or the time budget, or the delta is not smaller than the full copy. The delta is applied to the new head and its sha256 compared **before** it replaces the full copy. A crash between steps leaves an extra full copy, never a broken chain.

This rule also covers "when a collab session ends" without a separate signal: the last state of a session is the live file, and it becomes a version on the next write after 5 idle minutes (or before any overwrite or restore).

**Read path.** Find the nearest full copy at or above the wanted seq (a keyframe or the head), apply the deltas downwards on the line array, and check the sha256 of the result. On a mismatch the read fails; re-reading with `verifyEveryStep` finds the bad blob. Checking every step costs 4–8× more and is not needed in normal reads.

**List** is one indexed query on `(file_id, seq)`.

### 500-version chains

`bench/chain.php`, memory_limit 128M. Default edit mix: 60 % few, 20 % scattered, 10 % insert, 5 % move, 3 % paste, 2 % sort; "no sort/paste" leaves out the edits that force full copies, so the chain is as long as the keyframe interval allows. "500 full gz copies" is sampled every 25 versions.


| File (final size) | Mix | Keyframe every | Full rows | Stored total | 500 full gz copies | Ratio | Delta median / p95 | Write median / p95 / max | Read oldest | Read oldest, verify each step | Peak write / read |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| Markdown 48.8 KB (139.7 KB) | default | 25 | 21 | 789.6 KB | 10.3 MB | 13.4× | 233 B / 3 KB | 5.8 / 11 / 183.9 ms | 0.6 ms | 0.8 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 25 | 22 | 2.8 MB | 52.6 MB | 19× | 224 B / 4.8 KB | 26 / 49.9 / 921.5 ms | 9.2 ms | 38.6 ms | 5.5 / 3.9 MB |
| .ycsv 10k rows (887.5 KB) | default | 25 | 23 | 4.7 MB | 90.2 MB | 19.3× | 208 B / 4.2 KB | 106 / 374.7 / 2484.4 ms | 100.5 ms | 241.8 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | 50 | 11 | 586.2 KB | 10.3 MB | 18× | 233 B / 3 KB | 38.7 / 211.8 / 1153 ms | 3.8 ms | 7.7 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 50 | 16 | 2.1 MB | 52.6 MB | 25.5× | 223 B / 3 KB | 140.7 / 833.5 / 2612.4 ms | 53.4 ms | 216.8 ms | 5.4 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | 50 | 13 | 2.9 MB | 90.2 MB | 31.3× | 208 B / 4.2 KB | 66 / 145.4 / 2292.2 ms | 57 ms | 271 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | 100 | 6 | 485.3 KB | 10.3 MB | 21.8× | 233 B / 3 KB | 17 / 35 / 487 ms | 6 ms | 3 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 100 | 8 | 1.3 MB | 52.6 MB | 41× | 223 B / 4.7 KB | 78.4 / 172.8 / 2279 ms | 115.9 ms | 437.6 ms | 5.4 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | 100 | 8 | 2 MB | 90.2 MB | 45.4× | 208 B / 4.2 KB | 79.5 / 181.9 / 2203.4 ms | 87.9 ms | 353.4 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | none | 2 | 405 KB | 10.3 MB | 26.1× | 234 B / 3 KB | 17.1 / 35.1 / 468.5 ms | 5.8 ms | 2.7 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | none | 3 | 813.6 KB | 52.6 MB | 66.2× | 223 B / 4.8 KB | 39.9 / 152.9 / 2291.6 ms | 29.1 ms | 161.4 ms | 5.5 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | none | 4 | 1.3 MB | 90.2 MB | 71.1× | 208 B / 4.2 KB | 40.3 / 98.5 / 2063.5 ms | 55.8 ms | 180 ms | 9.8 / 7.2 MB |
| Markdown 1.9 MB (2.2 MB) | default | 50 | 13 | 5.4 MB | 188.3 MB | 35.1× | 257 B / 4.5 KB | 140.2 / 270.3 / 1752.1 ms | 38.8 ms | 262.5 ms | 17.9 / 11.9 MB |
| .ycsv 50k rows (4.2 MB) | default | 50 | 12 | 10.8 MB | 424.5 MB | 39.3× | 208 B / 9.1 KB | 146.2 / 370.7 / 1709.8 ms | 79.1 ms | 635.8 ms | 44.1 / 32.7 MB |
| .ycsv 50k rows (4.2 MB) | default | none | 4 | 4 MB | 424.5 MB | 106.3× | 208 B / 4.3 KB | 151.6 / 341.1 / 2138.9 ms | 181.6 ms | 1773.2 ms | 44.1 / 32.7 MB |
| .ycsv 50k rows (4.2 MB) | no sort/paste | 50 | 10 | 8.8 MB | 425.5 MB | 48.2× | 209 B / 4.1 KB | 166.7 / 275.6 / 658 ms | 82.2 ms | 643.9 ms | 44.1 / 32.5 MB |
| Markdown 1.9 MB (2.1 MB) | no sort/paste | 50 | 10 | 4.2 MB | 196.4 MB | 47.2× | 243 B / 1 KB | 80.7 / 98.1 / 134.1 ms | 40.5 ms | 321.3 ms | 16.3 / 11.6 MB |
| .ycsv 50k rows (4.2 MB) | no sort/paste | none | 1 | 1.2 MB | 425.5 MB | 356.1× | 209 B / 4.1 KB | 118.9 / 288.9 / 744.9 ms | 604.9 ms | 7187.5 ms | 44.1 / 32.9 MB |
| Markdown 1.9 MB (2.1 MB) | no sort/paste | none | 1 | 654.1 KB | 196.4 MB | 307.4× | 243 B / 1 KB | 80.6 / 109.6 / 185.9 ms | 306.7 ms | 3034 ms | 16.3 / 12.2 MB |

Write times include deflating the new head, inflating the previous one, the diff, and the check before a delta replaces a full copy. The 1–2.5 s maxima are whole-sheet sorts running into the edit cap before falling back to a keyframe. Timings in this table were taken while other processes ran; read them as orders of magnitude.

Reading: keyframes cost storage (each is a full gzip copy) and buy read speed. With 50 the chain is at most 49 deltas and the oldest of 500 versions of the largest sheet reads in well under a second, even on slower hosting. 100 halves the keyframe storage and roughly doubles the worst read. Sorts and big pastes add full copies on their own (the cap fallback), which shortens chains further.

### Coalescing simulation

A simulated working day (09:00–17:00) with a save every 2–3 s while someone types, short thinking pauses inside bursts, and pauses between bursts (`bench/coalesce.php`). Versions per day:


| Scenario | Saves | 5 / 2 | 10 / 2 | **10 / 5** | 15 / 5 | 30 / 5 | 30 / 10 |
|---|--:|--:|--:|--:|--:|--:|--:|
| Solo writer (5–45 min bursts) | 901 | 41 | 22 | **22** | 17 | 12 | 12 |
| Two people co-editing at once | 1,162 | 53 | 32 | **32** | 21 | 13 | 12 |
| Hand-over (A edits, B continues 1–4 min later) | 882 | 38 | 23 | **23** | 17 | 16 | 16 |
| Sheet, small edits by three people | 135 | 21 | 21 | **19** | 19 | 19 | 18 |

Columns are window / idle in minutes; hand-over gap 60 s. In the co-editing case 25 of the 32 versions list both authors, which is correct: both typed in that window.

## Recommendation

| Setting | Value | Why |
|---|---|---|
| Diff | our `LineDiff` (linear-space Myers, ints, prefix/suffix trim) | fastest measured, linear memory, can stop early; no dependency |
| Edit cap | 4,000 changed lines | covers a 1,000-row paste-over (2,000 edits) and a 200-row move (400) with room; a whole-sheet sort is far above it. Costs ~1 s on a sort before it falls back. A lower cap (2,000) cuts that to ~0.25 s; fine either way within 30 s |
| Time budget | 2 s per diff | shared-hosting CPUs are 2–3× slower than this laptop; still far below 30 s |
| Diff size limit | 8 MB (or `memory_limit / 16`) | peak is ~8× file size; above it store full copies |
| Keyframe | every 50 versions | oldest of 500 reads in <0.5 s at the Sheets size cap; ~20 KB per version on a 50k-row sheet |
| Coalescing | 10 min window, 5 min idle, 60 s hand-over; forced before overwrite (upload / external write) and restore | ~20–30 versions per busy file per day; a burst always ends in a version; no session-end signal needed |
| Verification | sha256 of the result on every read; every delta verified before it is stored | corruption is detected, never returned |

At ~20–30 versions a day and ~20 KB each (keyframes included) a busy 50k-row sheet grows by well under 1 MB a day, versus ~100 MB a month for full copies (the Epic's estimate).

## Open for the next slices

- Where blobs live in production: next to Drive's file storage (same backend and backups) or as a DB blob column. Files keep the database small; a DB column avoids orphan blobs. Spec decision.
- `beforeWrite` must sit in the one Drive write path that collab saves, WebDAV, JMAP and uploads share, inside the same lock as the write.
- Retention and quota (still open in the Epic). Thinning old versions means rebuilding one delta across a removed version (diff of its neighbours) — the same code.
- Large text files above 8 MB: full copies only, or no history; product call.
- Restore as ordinary Yjs edits is the next spike; this store only gives back the old text.

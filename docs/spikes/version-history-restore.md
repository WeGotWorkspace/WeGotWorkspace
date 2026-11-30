# Spike: restoring an old text version into a live Doc or Sheet (#2399, slice 2)

Branch `spike/version-history-restore` (never main). Code and fuzz:
`packages/apps/src/spikes/version-history-restore/`. Date: 2026-11-30.

## Question

Version history stores plain text (Markdown, `.ycsv`, …), never Yjs. Docs and Sheets are live
Yjs documents with offline copies. When someone restores an old version, can it land as ordinary
edits on the live document so that people who are offline with unsynced edits lose nothing when
they come back, and does the result equal "old version + their edits" where that is defined?

## Answer in short

- **Yes, with an identity-preserving restore (b).** The restorer's browser parses the old text with the app's own codec and applies one minimal-edit transaction to the live Y.Doc. Unchanged blocks, words, rows and cells keep their Yjs items, so offline peers' edits to them merge normally.
- **15,000 seeded fuzz runs** (5,000 each for Docs, Sheets and plain text; 4 peers, up to 3 offline with unsynced edits, a random old version restored): the restore alone always reads back exactly as the old version (100 %), and with no offline edits the synced result is exactly the old version (100 %). Where "old version + offline edits" is well defined, (b) produces it in **555/557 Docs, 694/695 (b′: 693/695) Sheets and 620/621 text runs**. Today's rebuild (a) manages 282/557, 365/695 and 330/621.
- **Offline typing lost:** rebuild (a) loses some in **91 % of Docs runs, 91 % of Sheets runs, 77 % of text runs**, and brings back text offline peers deleted in a similar share. (b) loses some in 17 % of Docs runs (two thirds of those are list items the old version does not have), 9 % of Sheets runs (b′) and 9 % of text runs; every remaining loss is in a block or row the restore removed because it could not tell, from text alone, which old block or row it was.
- **Storing ids with each version closes that gap:** with the row ids a Sheets version had, losses drop to 1 run in 5,000 and resurrected deletes to 0; text to 7 runs. Cheap for Sheets (one id per row), optional for Docs.
- The simplest option, `setContent(old)` in the live editor / the Sheets Source view (c), is better than rebuild but garbles words (character-level prefix/suffix diff lands offline typing inside restored words) and loses offline typing even in blocks that survive (Sheets Source view: in 62 % of runs, because it rewrites rows by position).
- **Recommendation:** restore = (b) in the client, as an ordinary edit with its own origin, one undo step. Nothing is needed from #2446 to ship it; the same function should replace the rebuild in the outside-write path (#1349) instead of turning that path into an epoch switch.

## 1. Approaches compared

| | What it does | Code |
|---|---|---|
| **(a) rebuild** | Today's outside-write path (#1349): delete every item the server state holds, seed the text again under a salt. Called as `replaceDocumentWithExternalText`. | `restore-docs.ts`, `restore-sheets.ts` |
| **(c) reconcile** | The simplest thing the app can already do. Docs/text: `setContent(old)` in the live editor, i.e. y-tiptap's `updateYFragment` (left/right trim, then update blocks in place by position, prefix/suffix diff of characters). Sheets: the Source view's `applySourceText` (rows by position, order array replaced). | same |
| **(b) identity** (this spike) | One transaction on the live Y.Doc that turns its content into the old version's content with minimal edits, so every block, word, row and cell that did not change keeps its Yjs item. | same |
| (b′) identity, similar only | (b), but a changed block/row is only edited in place when it shares enough content with the old one; otherwise it is deleted and the old one inserted. | same |
| what-if: (b) + ids | (b), but the restore also knows the Yjs block ids / row ids the version had (as if each version stored them). Shows what storing ids with versions would buy. | same |

### (b) for Docs and plain text

1. Parse the old text with the editor's own codec into a scratch Y.Doc (`applyContentSeedToYDoc`, the same path the seed uses), so the target tree has exactly the shape the live editor writes.
2. For each container (the root fragment, a list, a list item), compare children by a canonical content key (node name, attributes, children, text delta). Myers diff: equal children keep their items untouched.
3. In each changed gap, pair current and old blocks with an order-preserving alignment that maximises word overlap (Jaccard); every pair of the same node type is allowed, so a rewritten paragraph is edited in place rather than replaced. Paired blocks: set attributes, recurse. Unpaired current blocks are deleted, unpaired old blocks inserted (a deep clone of the scratch node).
4. Text: word-level Myers diff (words and whitespace as tokens). Unchanged words keep their items; a word whose only change is a mark gets a `format`, not a delete + insert.
5. Origin `version-restore`, one transaction.

### (b) for Sheets

`.ycsv` has no row ids, so the matching rule is **content first, then position**:

1. Sheets by ref, columns by ref (as the Source view does).
2. Rows: Myers diff over whole-row content (in the old version's columns). Equal rows keep their id.
3. In each changed gap: pair rows in order that share at least one equal non-empty cell in the same column (an edited row).
4. Rows anywhere whose content is identical: a move (keep the id, move it in the order array the spike 9 way).
5. Then rows that are at least half equal (non-empty cells, same column): moved and edited.
6. Everything else is a new row (new id) or a deleted row.
7. Order edits are minimal: rows that stay in relative order keep their order items; only moved and new rows are (re)inserted. Cells are written only where they differ.

(b′) for Sheets drops "pair by position when a gap has as many old as new rows" in step 3. It is the better Sheets variant (see §3).

## 2. Fuzz

`fuzz.ts` / `fuzz.test.ts`, in the style of spike 10. Per seeded run:

- 4 peers; online peers sync through a server doc after every step. 30–70 steps of 1–3 edits.
- Peers 1–3 each go offline at a random step with probability 0.6 and keep editing, also "after" the restore (which they cannot see).
- Versions of the server text are recorded at random steps. Peer 0 (always online) restores a random recorded version, from the very first one to the latest.
- Then everyone syncs. Every strategy restores on its own copy of the same live state and is merged with the same offline states, so strategies are compared on identical inputs. A control run merges the same offline states without a restore.
- Edits (Docs): type a word, delete/replace a word, bold/unbold, new paragraph, delete block or list item, split, join, paragraph ↔ heading, add a list item, written as the Yjs operations y-prosemirror produces (a split/join/retype re-inserts the moved text as new items). Plain text: the same without marks, headings and lists. Sheets: the app's own `writeCells`, `insertRows`, `deleteRows`, `moveRows` on the real workbook layout; restore and rebuild use the app's real parser, seed and Source-view code.
- Every word or cell value is a unique token, so each one can be traced.

What is checked, per strategy:

- **restore alone** reads back exactly as the old version (before any sync).
- **no offline edits:** the final document reads back exactly as the old version.
- **"old + offline", where defined:** a unit-level three-way merge (units = top-level blocks or rows, by Yjs identity): base = the live document when the restore ran, ours = the old version, theirs = live + offline edits (control). If both sides changed or removed the same unit, or changed the same gap, the expectation is not defined and the run only gets the token checks. Otherwise the final document must equal the merge, unit by unit.
- Token checks: offline typing **lost** (and whether its block/row still exists), text **duplicated** by the restore, offline deletes **resurrected**, old-version text **missing**, text the old version does not have **left over**, and replicas that **diverge**.
- Conflicts are counted apart: both sides changed the same cell; the restore changed a block or row that an offline peer deleted; text an offline peer moved with split/join that the restore puts back where it was; an offline delete of text that sits in another block in the old version. Offline typing in a block or row that the old version does not have is **dropped** with that block, which is what "old version + offline edits" means.

### Results (15,000 runs)

Token counts in brackets are words or cell values. "Runs" columns count runs with at least one such problem.

#### Docs: 5000 runs, 4700 with offline edits, 557 with a defined "old + offline" result, 360 codec round-trip mismatches (excluded from the exact check)

| strategy | restore alone = old version | no offline edits: final = old | final = old + offline (defined runs) | runs losing offline typing | …of which block/row survived | runs duplicating text | runs resurrecting offline deletes | runs missing old-version text | runs keeping text the old version lacks | median ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 100.0 % | 300/300 | 282/557 | 4568 (37459 words) | 0 | 0 | 4089 | 0 | 25 | 15.1 | 100.4 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 100.0 % | 300/300 | 542/557 | 3062 (13653 words) | 930 | 181 | 2895 | 1987 | 899 | 7.2 | 86.6 |
| (b') identity, similar blocks/rows only | 100.0 % | 300/300 | 555/557 | 2073 (6900 words) | 518 | 0 | 1000 | 220 | 42 | 15.0 | 107.7 |
| (b) identity, minimal edits | 100.0 % | 300/300 | 555/557 | 871 (1539 words) | 554 | 1 | 314 | 588 | 51 | 15.2 | 108.1 |
| what-if: identity + ids stored with each version | 100.0 % | 300/300 | 555/557 | 576 (929 words) | 554 | 0 | 86 | 526 | 51 | 14.9 | 105.7 |

Conflicts (both sides changed the same thing; Yjs picks one, no strategy can be right for everyone):

| strategy | offline cell write lost to a restored cell | old text in a block/row deleted offline | text moved offline (split/join) and restored | offline delete of text the old version has elsewhere | offline typing in blocks/rows the old version does not have (dropped as expected) | diverged |
|---|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 0 | 0 | 2356 | 517 | 1307 | 0 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 0 | 582 | 1626 | 398 | 898 | 0 |
| (b') identity, similar blocks/rows only | 0 | 885 | 991 | 350 | 1239 | 0 |
| (b) identity, minimal edits | 0 | 1029 | 886 | 300 | 1070 | 0 |
| what-if: identity + ids stored with each version | 0 | 1124 | 831 | 416 | 1121 | 0 |

#### Sheets: 5000 runs, 4635 with offline edits, 695 with a defined "old + offline" result, 10 codec round-trip mismatches (excluded from the exact check)

| strategy | restore alone = old version | no offline edits: final = old | final = old + offline (defined runs) | runs losing offline typing | …of which block/row survived | runs duplicating text | runs resurrecting offline deletes | runs missing old-version text | runs keeping text the old version lacks | median ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 100.0 % | 365/365 | 365/695 | 4564 (109884 words) | 0 | 0 | 4362 | 0 | 0 | 0.8 | 2.0 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 100.0 % | 365/365 | 604/695 | 3575 (12339 words) | 3078 | 0 | 3890 | 3110 | 0 | 0.2 | 0.6 |
| (b') identity, similar blocks/rows only | 100.0 % | 365/365 | 693/695 | 464 (562 words) | 0 | 0 | 442 | 2 | 0 | 0.3 | 0.7 |
| (b) identity, minimal edits | 100.0 % | 365/365 | 694/695 | 746 (1077 words) | 221 | 0 | 826 | 243 | 0 | 0.3 | 0.8 |
| what-if: identity + ids stored with each version | 100.0 % | 365/365 | 694/695 | 1 (1 words) | 0 | 0 | 0 | 3 | 0 | 0.2 | 0.7 |

Conflicts (both sides changed the same thing; Yjs picks one, no strategy can be right for everyone):

| strategy | offline cell write lost to a restored cell | old text in a block/row deleted offline | text moved offline (split/join) and restored | offline delete of text the old version has elsewhere | offline typing in blocks/rows the old version does not have (dropped as expected) | diverged |
|---|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 2571 | 0 | 0 | 0 | 1651 | 0 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 1529 | 1373 | 0 | 0 | 1507 | 0 |
| (b') identity, similar blocks/rows only | 1392 | 2740 | 0 | 0 | 1651 | 0 |
| (b) identity, minimal edits | 1387 | 2679 | 0 | 0 | 1638 | 0 |
| what-if: identity + ids stored with each version | 1083 | 2931 | 0 | 0 | 1651 | 0 |

#### Plain text: 5000 runs, 4672 with offline edits, 621 with a defined "old + offline" result, 0 codec round-trip mismatches (excluded from the exact check)

| strategy | restore alone = old version | no offline edits: final = old | final = old + offline (defined runs) | runs losing offline typing | …of which block/row survived | runs duplicating text | runs resurrecting offline deletes | runs missing old-version text | runs keeping text the old version lacks | median ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 100.0 % | 328/328 | 330/621 | 3849 (23038 words) | 0 | 0 | 3490 | 0 | 28 | 3.4 | 9.1 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 100.0 % | 328/328 | 595/621 | 1755 (4150 words) | 856 | 111 | 2513 | 2299 | 1163 | 0.9 | 2.8 |
| (b') identity, similar blocks/rows only | 100.0 % | 328/328 | 619/621 | 1448 (3960 words) | 0 | 3 | 941 | 126 | 62 | 3.4 | 9.2 |
| (b) identity, minimal edits | 100.0 % | 328/328 | 620/621 | 467 (1105 words) | 0 | 4 | 476 | 475 | 98 | 3.4 | 9.1 |
| what-if: identity + ids stored with each version | 100.0 % | 328/328 | 621/621 | 7 (14 words) | 0 | 4 | 44 | 313 | 99 | 3.4 | 9.0 |

Conflicts (both sides changed the same thing; Yjs picks one, no strategy can be right for everyone):

| strategy | offline cell write lost to a restored cell | old text in a block/row deleted offline | text moved offline (split/join) and restored | offline delete of text the old version has elsewhere | offline typing in blocks/rows the old version does not have (dropped as expected) | diverged |
|---|---:|---:|---:|---:|---:|---:|
| (a) rebuild (today's outside write) | 0 | 0 | 2082 | 724 | 1539 | 0 |
| (c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view) | 0 | 733 | 1904 | 575 | 857 | 0 |
| (b') identity, similar blocks/rows only | 0 | 1061 | 1254 | 485 | 1440 | 0 |
| (b) identity, minimal edits | 0 | 1348 | 1150 | 347 | 1072 | 0 |
| what-if: identity + ids stored with each version | 0 | 1597 | 1120 | 561 | 1158 | 0 |

Raw aggregate: `packages/apps/src/spikes/version-history-restore/results-summary.json`. Reproduce: `src/spikes/version-history-restore/run-fuzz.sh 5000 <dir>` then `node src/spikes/version-history-restore/aggregate.mjs <dir>` (about 11 minutes on a laptop, 5 shards in parallel).

## 3. Reading the numbers

- **Rebuild (a) is not a restore strategy for live documents.** It deletes every item and seeds new ones, so every offline edit to existing content is aimed at deleted items: typing disappears with its block or row (Sheets: the rebuild seeds new sheet and row ids, so an offline peer's whole row edits vanish) and offline deletes come back, because the restore re-created that text under new ids. Duplicates appear when an offline split/join re-inserts text the rebuild also re-created.
- **Reconcile (c) is position-based.** y-tiptap's `updateYFragment` updates blocks in place left to right, so an inserted or removed block shifts every following block onto the wrong neighbour, and inside a block it replaces the changed middle character by character. Example from seed 1 (text): an offline peer typed `cx74` while the restore rewrote the same span; the result reads `sx2cx90cx744`. The Sheets Source view keeps rows by position and replaces the whole order array, so after any inserted or deleted row every following row's cells are rewritten into the wrong record, and offline row inserts/moves meet a rebuilt order.
- **Identity (b): what is left is structural, not a bug of the diff.**
  - *Block or row removed because text cannot identify it.* When a block was rewritten or two blocks were merged between the old version and now, the restore must remove one block; offline typing inside it goes with it (a Yjs tree cannot keep children of a deleted element). The same for a list item the old version does not have (554 of the 871 Docs runs). Sheets: a row changed beyond 50 % since the old version is not recognised and is replaced.
  - *Pairing policy.* For Docs and text, editing any same-type block in place (b) beats pairing only similar blocks (b′): 871 vs 2,073 Docs runs with lost typing, and fewer offline deletes coming back (314 vs 1,000 runs). For Sheets the opposite: pairing rows by position puts an offline cell edit into an unrelated record (221 runs where typing vanished from a row that still exists), so (b′) — rows paired only when they share content — is the Sheets choice.
  - *Ids remove most of the rest.* With the version's row ids (what-if), Sheets loses offline typing in 1 run of 5,000 and resurrects nothing; plain text in 7 runs. Docs stays at 576 runs because the what-if only knows top-level block ids, not list items, and merges still remove a block.
- **Conflicts are expected and the same for every approach:** a cell both the restore and an offline peer changed is decided by Yjs (by client id, not by time) — the restore wins about half the time; text the restore puts into a block an offline peer deleted is gone; text an offline peer moved with split/join and the restore puts back appears twice. These are counted separately and are not losses of the strategy.
- **Never diverged.** Two merge orders converge in every run once both replicas exchanged their updates (Yjs's text-format cleanup writes local deletes while merging, so compare after a sync).
- Two Docs runs and one Sheets run where the expectation is defined still differ from it under (b); not investigated (seeds are in the JSONL files).

## 4. Large documents

`undo-bench.test.ts` with `RESTORE_BENCH=1`, laptop, Node, jsdom:

| document | strategy | restore time | update sent | state after |
|---|---|---:|---:|---:|
| Docs, 1,000 blocks; old version differs in 100 blocks, 11 blocks removed | (b) identity | 106 ms | **1.7 KiB** | 82 KiB |
| | (c) reconcile | 95 ms | 46.9 KiB | 104 KiB |
| | (a) rebuild | 94 ms | 80.5 KiB | 92 KiB |
| Sheets, 10,000 rows; old version differs in 200 cells, 50 moved rows | (b) identity | 98 ms | **5.6 KiB** | 1,202 KiB |
| | (c) Source view | 48 ms | 652 KiB | 1,582 KiB |
| | (a) rebuild | 292 ms | 1,145 KiB | 1,145 KiB |

(b) sends a small update (fits the traffic budget and the per-request cap planned in #2446) and does not grow the state; (a) and (c) roughly double what a save carries and grow the state that #2446 will later have to compact. The Myers diff is O((N+M)·D); a restore of a very old version of a 10k-row sheet with most rows changed is the worst case (not measured; cap D and fall back to (b′)-style replace above it).

## 5. UX consequences

- **Undo.** (b) is one transaction with origin `version-restore`. With that origin tracked, one undo brings the version before the restore back and keeps a peer's later typing (`undo-bench.test.ts`: identity and reconcile give `Peer Gamma five six`; rebuild gives the old text but the peer's typing is gone). Docs: pass `yUndoOptions: { trackedOrigins: ["version-restore"] }` to the Collaboration extension (y-tiptap tracks only its own sync origin by default). Sheets: run the restore under the per-user UndoManager's `LOCAL` origin or add the origin. Other people's undo stacks are unaffected; their own earlier steps still undo on the restored document.
- **What offline peers see.** Nothing until they sync; then the restored document with their edits merged in: typing in blocks/rows the old version has stays; typing in a block or row the old version does not have disappears with it; a cell both sides changed may show either value. Proposal: the restore transaction also writes a small root map (`collab-restore: {version, by, at}`); a peer that receives it after being offline shows a one-time notice "Restored to the version of <date> by <name> while you were offline" with a link to history, where the version before the restore (which still has the state they knew) is one click away.
- **History and attribution.** The server records the current text as a version before the restore (the Epic already says so), then the restore arrives as an ordinary save by the restorer's browser and becomes a version attributed to the restorer, labelled "Restored from <date>" (the save carries the source version id in a header, so the coalescing rule never merges it with neighbouring edits). Offline peers' edits arrive later as their own saves and become versions attributed to them.
- **Comments and suggestions (Docs).** Text versions have no comment threads or suggestion metadata. (b) keeps the anchors of unchanged text; threads anchored to text the restore removes lose their anchor. Not fuzzed.

## 6. Recommendation

1. **Restore with (b) in the client**: parse the old text with the app's codec, one minimal-edit transaction on the live Y.Doc (Docs/text: Myers over blocks, then best-overlap alignment of same-type blocks in each gap, word-level text diff, marks as formats; Sheets: columns by ref, rows by content, then shared cells, then moves, minimal order edits, cells only where they differ). Origin `version-restore`, undoable as one step. Then save as usual.
2. **Use the same function for outside writes (#1349)** instead of the salted rebuild: an outside write is "restore to this text". It keeps offline peers' edits for the same reasons, and it removes the reason spike 10 gave for turning the outside write into an epoch switch.
3. **Sheets: store row ids with each version** (later, not for v1): one id per data row next to the text, delta-stored like the text. It takes Sheets from 9 % of runs with lost offline typing to 1 in 5,000. The server stays Yjs-blind: the client sends the id list, it is not Yjs. For Docs, block ids buy less (list items and merges remain); not worth it now.
4. **From #2446 (epochs) nothing is required to ship restore.** It is an ordinary edit in the current epoch. Rules to write into the spec: the restorer must be on the current epoch (a `409 epoch_changed` means rebase, re-read the live document and recompute the diff); a restore never runs as or together with a compaction; offline peers on an older epoch rebase as #2446 designs (by identity), and their replayed edits meet the restore like any other edit. Spike 10's plan to make the outside write an epoch switch can be dropped in favour of point 2.

## 7. Not verified

- Peers' edits are written as the Yjs operations y-prosemirror produces, not through a live editor binding per peer; the restore uses the real codec, the real y-tiptap reconcile and the real outside-write code; Sheets uses the app's real ops, parser and Source-view code.
- Not fuzzed: tables, images, nested lists deeper than one level, links and other marks than bold, comments and suggestions, Sheets column inserts/deletes/renames, formulas (formula cells are compared in id form vs file form, so a formula row never matches by content), several sheets per workbook.
- 360 Docs runs (7 %) where the sim's text does not survive a Markdown round trip unchanged (double spaces, a leading space after a concurrent edit) are excluded from the exact check only.
- Restoring while other peers are online and typing at the same moment (they are synced before the restore in this fuzz; the restore is a normal concurrent edit for them).
- Very large diffs (whole sheet sorted) and the D-cap fallback.

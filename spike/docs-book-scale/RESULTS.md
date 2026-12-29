# Book-sized Docs: results

Can a person write a book of 500–1,000 pages in Docs, alone and with several people at once,
without slowness? This spike measured it (track 4, milestone 29, Epic #2780). The fixes are in
[RECOMMENDATION.md](RECOMMENDATION.md). It is measurement only: no product code changed.

## Answer

**No. Today a Docs document feels fine up to about 50 pages.** There a key shows in about 0.1 s.
At 100 pages every key waits about 1.5 s, at 250 pages about 12 s, at 500 pages about 45 s, and at 1,000
pages about 3 minutes. Opening a 1,000-page book takes 3 minutes warm and 10 minutes cold.

Co-editing multiplies the cost, because each client does the same work for every remote edit as for its own
key. Two people at 500 pages waited 86–91 s per key.

Beyond about 650 pages a book cannot be saved at all: its Markdown is over the server's 2 MiB cap.

Nearly all the time goes to one thing: turning the whole document into Markdown, about nine times per
keystroke, with a serialiser that is O(n²) in document length. Opening, undo, paste, version preview and
replace all pay the same cost. The time does not go to the network, the server or React renders.

<!-- growth:start -->
## Growth by size

| Pages | Markdown | One `getMarkdown()` | Key until on screen (p50) | Long-task time per key | Cold open: editable | Warm open: editable | Cold open: pages done | Save request |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 80 KB | 5 ms | 45 ms | 0 ms | 1.9 s | 1.3 s | 2.2 s | 345 KB |
| 50 | 159 KB | 14 ms | 107 ms | 89 ms | 2.5 s | 1.9 s | 3.4 s | 546 KB |
| 100 | 317 KB | 147 ms | 1.5 s | 825 ms | 8.6 s | 6.5 s | 11 s | 934 KB |
| 250 ¹ | 789 KB | 1.4 s | 12 s | 6.4 s | 60 s | 26 s | 60 s | 2.1 MB |
| 500 ¹ | 1.5 MB | 4.4 s | 44 s | 27 s | 79 s | 61 s | 217 s | 4.0 MB |
| 1000 | 3.1 MB | 13 s | 177 s | 117 s | 604 s | 182 s | 604 s | 7.3 MB |

¹ Background offline sync of the other books was on (as shipped); the other rows ran with it off.

```mermaid
xychart-beta
  title "Key until on screen, p50 (seconds)"
  x-axis "Pages" [25, 50, 100, 250, 500, 1000]
  y-axis "Seconds"
  line [0.04, 0.11, 1.48, 11.69, 44.13, 177.26]
```

```mermaid
xychart-beta
  title "One whole-document serialisation in Chrome (seconds)"
  x-axis "Pages" [25, 50, 100, 250, 500, 1000]
  y-axis "Seconds"
  line [0.01, 0.01, 0.15, 1.37, 4.36, 13.31]
```
<!-- growth:end -->

## Method

Everything ran in one cloud container (4 cores, 15 GB) against the local dev stack. Numbers are relative:
compare sizes and before/after within this run, not against production.

- **App**: a production build of `packages/apps` without minification and with source maps, so CPU profiles
  map to source files:
  `VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 npx vite build --minify false --sourcemap --outDir <dist>`.
  It was served with `vite preview`, proxying `/api` to the PHP server.
- **Server**: the dev PHP server with five workers like the reference PHP-FPM pool, plus a request log
  (`stack/`, from `spike/collab-mesh-scaling`). `stack/count-requests.php` also logs the request body size.
  Ten extra team members, `spike01`…`spike10`, were added by `stack/seed-users.php`.
- **Browser**: headless Chromium through Playwright, one context per person.
- **Probes** (`probe.js`, from `perf/remeasure-3263:tools/perf-spike`): long tasks and event timing.
  Key latency runs from `keydown` to the next paint. CPU profiles are sampled every 250 µs over CDP and
  attributed to source files through the source maps (`cpu.mjs`). Heap is read after a forced GC.
- **Library bench** (`bench/`): the same editor extensions in jsdom, without the app around them. It runs
  parse, serialise and Yjs encode/load, plus the save body. jsdom is slower than Chrome, so read the growth,
  not the absolute values.
- **Copies**: every run worked on a fresh copy of a seeded master (`copyBook` in `lib.mjs`). The copy has the
  same Markdown, the same Yjs sidecar through `PUT files/collaboration`, and the comment threads under new
  ids. The masters were never edited.
- **Timing passes ran alone**, except the 500-page timing pass, which overlapped the 1,000-page seed.
  The first runs had several jobs in parallel and gave cold opens at 250 pages anywhere from 18 s to 60 s.
  Those runs were thrown away.

### Seed recipe

`seed/book-md.mjs` writes deterministic book-like Markdown (same pages, same bytes), about 500 words a page:

- a chapter (H1) every 20 pages, sections (H2) every ~3 pages, subsections (H3);
- paragraphs with bold, italic and links;
- a bullet list every 2 pages and a numbered list every 4;
- a 5-row table every 10 pages;
- a figure every 20 pages, as `![Figure n](drive:fn-…)` with an italic caption, pointing at a real
  uploaded image.

`seed/seed.mjs` stores each book the way production does, through the real API and editor:

1. Upload 4 PNG figures to `Team/Book Spike/figures/` (WebDAV PUT) and read their FileNode ids over JMAP.
2. PUT the book's Markdown to `Team/Book Spike/book-<pages>.md`, as a person's upload would.
3. Open it in the real app as admin. The editor builds the Y.Doc from the Markdown.
4. Create one comment thread per ~5 pages through `POST /api/v1/files/threads`. Then put the comment marks
   on their anchors in one editor transaction and mirror them into the Yjs `comments` map.
5. The editor's own save writes the Markdown and the Yjs sidecar through `PUT files/collaboration`. The seed
   then checks the sidecar with `GET …&format=yjs`.

```
node spike/docs-book-scale/seed/seed.mjs 25 50 100 250 500 1000
```

The 1,000-page book is 3.1 MB of Markdown, over the API's 2 MiB cap. To seed it, the cap was raised in the
local working tree only (`experiments/raise-docs-markdown-cap.patch`). The change is not on this branch.

### Scripts

| Script | What it measures |
| --- | --- |
| `single.mjs` (`PASS=timing\|profile\|renders`) | One person per size: import, cold and warm open, serialisation, typing at start/middle/end, scroll, outline jump, replace all, select all and copy, paste a chapter, undo/redo, version history, saves |
| `soak.mjs` | 10 minutes of typing, moving chapter every minute: heap and DOM nodes every minute, saves and bytes |
| `count-serialize.mjs` | How many whole-document Markdown serialisations an open, a caret move and a key cause, and which code called them |
| `remote-cost.mjs` | What one remote edit costs a person who is only watching (no CPU contention between browsers) |
| `collab.mjs <peers> <pages>` | Part 2: N people join one by one, then type in different chapters (two in the same paragraph); then one more person joins the busy document |
| `bench/run-bench.sh [test]` | jsdom library bench; `serializer-patch-bench.test.tsx` is the negative patch experiment |
| `make-tables.mjs` | The tables below, from `results/*.json` |

Set `WGW_SPIKE_REQLOG` to the request log so request counts come out. Set `SPIKE_BODY_SYNC=0` to turn off
background offline sync of other documents.

## What was found

### 1. The editor serialises the whole document about nine times per key

`count-serialize.mjs` wraps the Markdown serialiser in the running app and records who called it. At 100
pages, one key causes 9.4 whole-document serialisations:

- three from the Docs shell's `transaction` listener, which feeds the word count, character count and outline;
- two from the editor's `onUpdate`, the save dirty check;
- the rest from the save body, which builds a second copy of the document from the Y.Doc in a headless editor.

Moving the caret alone causes three.

### 2. One serialisation is O(n²)

In jsdom, serialising takes 16 ms at 25 pages, 282 ms at 100, 5.2 s at 500 and 25 s at 1,000. The CPU
profiles of typing are almost all in two functions:

- at 100 pages: `atBlank` (`prosemirror-markdown`) 4.7 s and `normalizeInline` / `trimInline` (`tiptap-markdown`)
  1.8 s, of 9.3 s busy;
- at 250 pages: 25 s and 10 s of 46 s.

Both read the growing output string after every block or mark, and V8 flattens the string each time.
Patching the two functions gives identical bytes and no gain: the reads are the cost, wherever they happen.
Serialising per top-level block keeps each string short. It gives identical bytes, 1.3 s instead of 25 s for
a full pass at 1,000 pages, and 16 ms instead of 27 s after one key.

### 3. Every action that changes the document pays it

At 500 pages, from the key to the next paint:

| Action | Time |
| --- | --- |
| Replace all | 49 s |
| Select all | 33 s |
| Paste 20 pages | 53 s |
| Undo | 49 s |
| Redo | 54 s |
| Open version history | 32 s |
| Version preview | 20 s |

Restore could not be timed at 250 and 500 pages: its button was not there yet when the script looked,
because the preview was still loading. Things that do not touch the document stay fast at every size:
scrolling (p95 frame 17 ms), jumping to the end, and copy.

### 4. Opening is the same cost plus pagination

- Cold open at 500 pages: editable after 79 s, pages done after 217 s (753 pages drawn).
- At 1,000 pages: editable after 604 s cold and 182 s warm. Pages are done 547 s into the warm open.
- Warm open is hardly faster at 500 pages (61 s), because the serialiser runs on open either way.
- Yjs itself is cheap: loading a 4.2 MB state takes 0.27 s in jsdom.
- Besides the serialiser, the open profile shows layout reads (`getBoundingClientRect`) from pagination and
  fit-scale: 2 s at 100 pages, 14 s at 250.

### 5. Saves send the whole document every time

Each save carries the full Markdown and the full Yjs state: 934 KB at 100 pages, 4.0 MB at 500, 7.3 MB at
1,000. In the 10-minute soak at 100 pages, one person typing steadily (774 keys) caused 127 saves and
uploaded 93 MB: about 13 saves and 9 MB a minute, for a few hundred characters of new text.

The server needs 0.06–0.7 s per save, which is small next to the client. The client spends seconds
building the save body before it sends.

With co-authors the saves collide. With two people at 100 pages there were 412s while typing. With five,
half of the saves after typing got 412, and each retry sends the full body again.

### 6. Opening a document also serialises other documents

Background offline body sync downloads changed documents near the one you open. For each one it builds the
text with a headless editor on the main thread (`noteSidecarBase` → `readContentFromYDoc`). At 100 pages that
was 3 whole serialisations of other books in the first 20 s after editable. The collaboration runs below
switch it off (`SPIKE_BODY_SYNC=0`) to measure one book alone. One 2-person run with it on is kept in
`results/bodysync-on-collab-2-100.json`.

### 7. With co-authors, each client pays for everyone's typing

`remote-cost.mjs` measures one person typing and one watching, with no other browsers competing for CPU.
Each remote keystroke cost the watcher:

| Pages | Main-thread work | Whole-document serialisations | Typist's own key |
| --- | --- | --- | --- |
| 100 | 611 ms | 3 | 965 ms |
| 500 | 16 s | 3 | 28 s |

The watcher's three serialisations come from the Docs shell's `transaction` listener, which runs for remote
transactions too. So with N people typing one key a second each, every client needs about
1 + 0.6 × (N − 1) seconds of main-thread work per second at 100 pages. Two people are already over budget.

In the real runs at 100 pages:

- two people saw their own keys take 2.3–6.9 s (p50), against about 1.5 s alone;
- with five and ten people every client's main thread was busy 97% of the time;
- saves only went out once typing stopped, and then collided: 3 of 6 saves per minute got 412 with five
  people.

The 5- and 10-person runs also share 4 CPU cores between all the browsers, so their absolute latencies
overstate what a person on their own computer would see. The remote edit cost is measured without that
contention.

Joining a busy document costs about the same as a cold open, because the open is client-bound: 11 s with
two people typing and 16 s with five, at 100 pages. At 500 pages each join took 155–190 s. The server's part
is small, at 0.2–0.45 of one CPU during the joins.

Requests are not the problem either. An open document that is left alone makes about 40–46 requests a
minute per person: presence and document room polling plus the push stream. That is a track 3 number, the
same at every document size.

### 8. Memory is not the limit

JS heap after open is 25 MB at 100 pages, 40 MB at 250 and 59 MB at 500. It is 104 MB at 500 pages after
all the actions. Over 10 minutes of typing at 100 pages the heap stayed between 26 and 36 MB, ending at
34 MB, and the DOM went back to its starting size: no leak. In the collaboration runs a client's heap grew
2–16 MB over the typing phase.

<!-- tables:start -->

## Tables

All from `results/*.json` by `make-tables.mjs`. The 1,000-page saves returned 200 only because the
Markdown cap was raised locally; on `main` they return 413.

### Seeded books (master copies)

| Pages | Words | Chapters | Figures | Links | Comment threads | Markdown | First open (import) until saved | First save request | Stored Yjs sidecar |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 12,527 | 2 | 1 | 16 | 5 | 79 KB | 2.5 s | 185 KB | 106 KB |
| 50 | 25,052 | 3 | 3 | 43 | 10 | 158 KB | 3.7 s | 373 KB | 214 KB |
| 100 | 50,044 | 5 | 5 | 87 | 20 | 315 KB | 8.2 s | 746 KB | 429 KB |
| 250 | 125,002 | 13 | 13 | 168 | 50 | 783 KB | 33 s | 1.8 MB | 1.0 MB |
| 500 | 250,001 | 25 | 25 | 335 | 100 | 1.5 MB | 162 s | 3.6 MB | 2.1 MB |
| 1000 | 500,040 | 50 | 50 | 654 | 200 | 3.1 MB | 690 s | 7.3 MB | 4.2 MB |

### Library costs (jsdom, `bench/`)

| Pages | Markdown | Yjs state | Parse MD | Serialize MD | Seed Y.Doc from MD | Y encode | Y load | Re-read Y.Doc to MD (per save) | Save body (per save) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 79 KB | 105 KB | 512 ms | 16 ms | 445 ms | 4 ms | 36 ms | 195 ms | 120 ms |
| 50 | 157 KB | 212 KB | 475 ms | 38 ms | 541 ms | 3 ms | 26 ms | 161 ms | 201 ms |
| 100 | 314 KB | 419 KB | 1.1 s | 282 ms | 788 ms | 9 ms | 24 ms | 437 ms | 336 ms |
| 250 | 783 KB | 1.0 MB | 1.2 s | 1.1 s | 2.0 s | 16 ms | 60 ms | 1.5 s | 1.5 s |
| 500 | 1.5 MB | 2.1 MB | 2.8 s | 5.2 s | 4.6 s | 33 ms | 122 ms | 6.7 s | 8.8 s |
| 1000 | 3.1 MB | 4.2 MB | 6.7 s | 25 s | 9.3 s | 84 ms | 269 ms | 30 s | 32 s |

### Experiment: patch the two hot serializer functions (jsdom)

| Pages | Serialize as shipped | With atBlank + trimInline patched | Same bytes | After one key: shipped / patched |
| --- | --- | --- | --- | --- |
| 25 | 12 ms | 11 ms | yes | 15 ms / 14 ms |
| 100 | 198 ms | 209 ms | yes | 190 ms / 210 ms |

### Whole-document Markdown serialisations, 100 pages (real app)

| When | Count | Caller chain |
| --- | --- | --- |
| First 20 s after editable, no input | 1 | `getTextEditorContent < getAcceptedTextEditorContent` |
| First 20 s after editable, no input | 1 | `getTextEditorContent < getAcceptedTextEditorContent < readContentFromYDoc < markdownForSave` |
| First 20 s after editable, no input | 3 | `getTextEditorContent < getAcceptedTextEditorContent < Module.readContentFromYDoc < noteSidecarBase` |
| Move the caret once | 3 | `getTextEditorContent < getAcceptedTextEditorContent < Editor.updateFromEditor < Editor.emit` |
| Type 5 keys | 15 | `getTextEditorContent < getAcceptedTextEditorContent < Editor.updateFromEditor < Editor.emit` |
| Type 5 keys | 10 | `getTextEditorContent < getAcceptedTextEditorContent < Editor.onUpdate` |
| Type 5 keys | 5 | `getTextEditorContent < getAcceptedTextEditorContent < current < collabSaveBody` |
| Type 5 keys | 10 | `getTextEditorContent < getAcceptedTextEditorContent < readContentFromYDoc < markdownForSave` |
| Type 5 keys | 5 | `getTextEditorContent < getAcceptedTextEditorContent` |
| Type 5 keys | 2 | `getTextEditorContent < getAcceptedTextEditorContent < Module.readContentFromYDoc < noteSidecarBase` |

Per key: 9.4 whole-document serialisations.

¹ Background offline sync was on, as shipped: the client also read the other books in the folder. Rows without ¹ ran with it off (`SPIKE_BODY_SYNC=0`).

### Open (real app)

| Pages | Import open: editable | Import: pages done | Cold: text/editable | Cold: pages done | Warm: editable | Warm: pages done | Pages drawn | Long tasks while opening (cold) | Longest task | Heap after open |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 1.8 s | 2.2 s | 1.9 s | 2.2 s | 1.3 s | 1.6 s | 38 | 1.3 s | 490 ms | 20.4 MB |
| 50 | 2.4 s | 3.3 s | 2.5 s | 3.4 s | 1.9 s | 2.7 s | 76 | 2.7 s | 791 ms | 21.6 MB |
| 100 | 6.8 s | 8.4 s | 8.6 s | 11 s | 6.5 s | 8.5 s | 151 | 10 s | 2.7 s | 24.7 MB |
| 100 ¹ | 12 s | 13 s | 11 s | 14 s | 7.5 s | 9.6 s | 151 | 13 s | 3.4 s | 24.7 MB |
| 250 ¹ | 19 s | 46 s | 60 s | 60 s | 26 s | 51 s | 377 | 63 s | 19 s | 40 MB |
| 500 ¹ | 117 s | 168 s | 79 s | 217 s | 61 s | 172 s | 753 | 225 s | 67 s | 59.3 MB |
| 1000 | 382 s | 582 s | 604 s | 604 s | 182 s | 547 s | 1505 | 662 s | 193 s | 99 MB |

### Typing (real app, ~9 keys a second)

| Pages | Where | Keys | p50 | p95 | Long-task time per key | Saves while typing |
| --- | --- | --- | --- | --- | --- | --- |
| 25 | start | 20 | 47 ms | 72 ms | 3 ms | 3 |
| 25 | middle | 20 | 45 ms | 53 ms | 0 ms |  |
| 25 | end | 20 | 47 ms | 59 ms | 0 ms |  |
| 50 | start | 20 | 102 ms | 156 ms | 85 ms | 6 |
| 50 | middle | 20 | 107 ms | 177 ms | 89 ms |  |
| 50 | end | 20 | 108 ms | 145 ms | 95 ms |  |
| 100 | start | 20 | 1.4 s | 1.5 s | 801 ms | 3 |
| 100 | middle | 20 | 1.5 s | 1.6 s | 825 ms |  |
| 100 | end | 20 | 1.4 s | 1.5 s | 769 ms |  |
| 100 ¹ | start | 20 | 1.4 s | 1.7 s | 745 ms | 5 |
| 100 ¹ | middle | 20 | 1.2 s | 2.2 s | 666 ms |  |
| 100 ¹ | end | 20 | 1.2 s | 2.1 s | 679 ms |  |
| 250 ¹ | start | 12 | 12 s | 18 s | 6.1 s | 3 |
| 250 ¹ | middle | 12 | 12 s | 18 s | 6.4 s |  |
| 250 ¹ | end | 12 | 11 s | 12 s | 5.9 s |  |
| 500 ¹ | start | 6 | 46 s | 49 s | 24 s | 3 |
| 500 ¹ | middle | 6 | 44 s | 46 s | 27 s |  |
| 500 ¹ | end | 6 | 46 s | 48 s | 27 s |  |
| 1000 | start | 2 | 134 s | 134 s | 89 s | 3 |
| 1000 | middle | 2 | 177 s | 177 s | 117 s |  |
| 1000 | end | 2 | 122 s | 122 s | 96 s |  |

### Other actions (real app; time until the next paint)

| Pages | getMarkdown() | Scroll 80 wheel steps: p95 frame | Jump to end | Outline jump | Replace all (`lantern`) | Select all | Copy | Paste 20 pages | Undo | Redo | Version history: open | Preview | Restore | Heap after edits |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 5 ms | 17 ms | 20 ms | 165 ms | 65 ms (94 hits) | 148 ms | 24 ms | 247 ms | 183 ms | 237 ms | 984 ms | 4.6 s | 5.1 s | 25.2 MB |
| 50 | 14 ms | 17 ms | 20 ms | 311 ms | 164 ms (177 hits) | 276 ms | 18 ms | 528 ms | 342 ms | 509 ms | 1.0 s | 8.8 s | 6.3 s | 27.3 MB |
| 100 | 147 ms | 17 ms | 22 ms | 1.1 s | 1.4 s (339 hits) | 1.3 s | 77 ms | 1.7 s | 1.6 s | 2.2 s | 1.2 s | 12 s | 12 s | 31.3 MB |
| 100 ¹ | 168 ms | 17 ms | 19 ms | 708 ms | 1.1 s (339 hits) | 1.1 s | 70 ms | 1.5 s | 1.5 s | 2.0 s | 1.2 s | 12 s | 14 s | 32 MB |
| 250 ¹ | 1.4 s | 17 ms | 34 ms | 7.8 s | 13 s (844 hits) | 9.4 s | 34 ms | 15 s | 14 s | 13 s | 3.9 s | 6.0 s | – | 41.2 MB |
| 500 ¹ | 4.4 s | 17 ms | 17 ms | 27 s | 49 s (1713 hits) | 33 s | 42 ms | 53 s | 49 s | 54 s | 32 s | 20 s | – | 103.7 MB |
| 1000 | 13 s | – | – | – | – (– hits) | – | – | – | – | – | – | – | – | – |

### Saves (real app)

| Pages | Saves | Request size (Markdown + Yjs) | Markdown part | Yjs part | Client round trip | Server time (PHP) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 7 | 345 KB | 80 KB | 265 KB | 89 ms | 60 ms | 200 |
| 50 | 10 | 546 KB | 159 KB | 387 KB | 121 ms | 85 ms | 200 |
| 100 | 8 | 934 KB | 317 KB | 617 KB | 163 ms | 140 ms | 200 |
| 100 ¹ | 10 | 934 KB | 317 KB | 617 KB | 163 ms | 149 ms | 200 |
| 250 ¹ | 7 | 2.1 MB | 849 KB | 1.2 MB | 560 ms | 534 ms | 200 |
| 500 ¹ | 7 | 4.0 MB | 1.6 MB | 2.4 MB | 789 ms | 603 ms | 200 |
| 1000 | 3 | 7.3 MB | 3.1 MB | 4.2 MB | 846 ms | 670 ms | 200 |

### CPU profile, 100 pages (self time by source)

**Import open** (busy 15 s): npm:prosemirror-markdown 3.8 s, (native) 2.6 s, npm:prosemirror-view 1.6 s, npm:tiptap-markdown 1.4 s, (garbage collector) 1.1 s, (program) 946 ms, npm:react-dom 483 ms, npm:prosemirror-model 397 ms, npm:tiptap-pagination-plus 330 ms, text-editor-core/src/use-text-editor-fit-scale.ts 269 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 3.5 s, `getBoundingClientRect @ (native)` 2.2 s, `from @ npm:prosemirror-view` 1.4 s, `normalizeInline @ npm:tiptap-markdown` 1.2 s, `(garbage collector) @ (garbage collector)` 1.1 s, `(program) @ (program)` 946 ms, `apply @ text-editor-core/src/use-text-editor-fit-scale.ts` 268 ms, `refreshPage @ npm:tiptap-pagination-plus` 202 ms

**Cold open** (busy 16 s): npm:prosemirror-markdown 4.6 s, (native) 2.4 s, npm:tiptap-markdown 1.7 s, npm:prosemirror-view 1.5 s, (garbage collector) 1.2 s, (program) 1.1 s, npm:react-dom 438 ms, npm:prosemirror-model 382 ms, npm:tiptap-pagination-plus 343 ms, npm:@tiptap/core 261 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 4.2 s, `getBoundingClientRect @ (native)` 2.0 s, `normalizeInline @ npm:tiptap-markdown` 1.6 s, `from @ npm:prosemirror-view` 1.3 s, `(garbage collector) @ (garbage collector)` 1.2 s, `(program) @ (program)` 1.1 s, `text @ npm:prosemirror-markdown` 263 ms, `apply @ text-editor-core/src/use-text-editor-fit-scale.ts` 246 ms

**Warm open** (busy 10 s): npm:prosemirror-markdown 3.2 s, (native) 1.8 s, npm:tiptap-markdown 1.2 s, npm:prosemirror-view 879 ms, (garbage collector) 789 ms, (program) 603 ms, npm:tiptap-pagination-plus 213 ms, npm:prosemirror-model 195 ms, npm:react-dom 180 ms, text-editor-core/src/use-text-editor-fit-scale.ts 138 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 3.0 s, `getBoundingClientRect @ (native)` 1.5 s, `normalizeInline @ npm:tiptap-markdown` 1.1 s, `from @ npm:prosemirror-view` 791 ms, `(garbage collector) @ (garbage collector)` 789 ms, `(program) @ (program)` 603 ms, `text @ npm:prosemirror-markdown` 182 ms, `apply @ text-editor-core/src/use-text-editor-fit-scale.ts` 138 ms

**Typing (middle)** (busy 9.3 s): npm:prosemirror-markdown 5.1 s, npm:tiptap-markdown 1.9 s, (garbage collector) 1.3 s, npm:prosemirror-model 271 ms, (native) 184 ms, (program) 164 ms, npm:react-dom 97 ms, npm:@tiptap/core 49 ms, npm:tiptap-track-changes 28 ms, docs-core/src/collab/docs-collab-workspace-utils.ts 24 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 4.7 s, `normalizeInline @ npm:tiptap-markdown` 1.8 s, `(garbage collector) @ (garbage collector)` 1.3 s, `text @ npm:prosemirror-markdown` 311 ms, `(program) @ (program)` 164 ms, `nodesBetween @ npm:prosemirror-model` 96 ms, `forEach @ npm:prosemirror-model` 85 ms, `escapeHTML @ npm:tiptap-markdown` 63 ms

### CPU profile, 250 pages (self time by source)

**Import open** (busy 50 s): npm:prosemirror-markdown 20 s, npm:tiptap-markdown 9.0 s, (native) 6.7 s, (garbage collector) 4.7 s, npm:prosemirror-view 2.7 s, (program) 1.6 s, npm:tiptap-pagination-plus 695 ms, npm:prosemirror-model 656 ms, text-editor-core/src/use-text-editor-fit-scale.ts 506 ms, npm:react-dom 469 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 19 s, `normalizeInline @ npm:tiptap-markdown` 8.4 s, `getBoundingClientRect @ (native)` 6.2 s, `(garbage collector) @ (garbage collector)` 4.7 s, `from @ npm:prosemirror-view` 2.4 s, `(program) @ (program)` 1.6 s, `text @ npm:prosemirror-markdown` 738 ms, `apply @ text-editor-core/src/use-text-editor-fit-scale.ts` 506 ms

**Cold open** (busy 90 s): npm:prosemirror-markdown 37 s, npm:tiptap-markdown 15 s, (native) 15 s, (garbage collector) 9.2 s, npm:prosemirror-view 4.2 s, (program) 1.9 s, npm:prosemirror-model 1.2 s, npm:tiptap-pagination-plus 1.1 s, text-editor-core/src/use-text-editor-fit-scale.ts 759 ms, npm:@tiptap/core 688 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 35 s, `normalizeInline @ npm:tiptap-markdown` 14 s, `getBoundingClientRect @ (native)` 14 s, `(garbage collector) @ (garbage collector)` 9.2 s, `from @ npm:prosemirror-view` 3.7 s, `(program) @ (program)` 1.9 s, `text @ npm:prosemirror-markdown` 1.4 s, `apply @ text-editor-core/src/use-text-editor-fit-scale.ts` 759 ms

**Warm open** (busy 71 s): npm:prosemirror-markdown 30 s, npm:tiptap-markdown 12 s, (native) 10 s, (garbage collector) 7.3 s, npm:prosemirror-view 3.6 s, (program) 2.1 s, npm:tiptap-pagination-plus 1.1 s, npm:prosemirror-model 918 ms, text-editor-core/src/use-text-editor-fit-scale.ts 570 ms, npm:react-dom 548 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 28 s, `normalizeInline @ npm:tiptap-markdown` 11 s, `getBoundingClientRect @ (native)` 9.1 s, `(garbage collector) @ (garbage collector)` 7.3 s, `from @ npm:prosemirror-view` 3.2 s, `(program) @ (program)` 2.1 s, `text @ npm:prosemirror-markdown` 1.1 s, `refreshPage @ npm:tiptap-pagination-plus` 802 ms

**Typing (middle)** (busy 46 s): npm:prosemirror-markdown 27 s, npm:tiptap-markdown 11 s, (garbage collector) 6.3 s, (native) 498 ms, npm:prosemirror-model 470 ms, (program) 343 ms, npm:yjs 147 ms, npm:react-dom 131 ms, npm:@tiptap/core 83 ms, npm:@tiptap/y-tiptap 58 ms

Top functions: `atBlank @ npm:prosemirror-markdown` 25 s, `normalizeInline @ npm:tiptap-markdown` 10 s, `(garbage collector) @ (garbage collector)` 6.3 s, `text @ npm:prosemirror-markdown` 945 ms, `(program) @ (program)` 343 ms, `nodesBetween @ npm:prosemirror-model` 195 ms, `escapeHTML @ npm:tiptap-markdown` 177 ms, `createHTMLDocument @ (native)` 134 ms

### Component renders per key

| Pages | Where | Renders per key | Commits per key | Top components (renders over the burst) |
| --- | --- | --- | --- | --- |
| 50 | start | 922 | 3 | ? 6216, Presence 1011, Popper 759, PopperProvider 759, PopperAnchor 759, ReviewMarkerDot 610 |
| 50 | middle | 984 | 3.1 | ? 6647, Presence 1084, Popper 814, PopperProvider 814, PopperAnchor 814, ReviewMarkerDot 620 |
| 50 | end | 984 | 3.1 | ? 6647, Presence 1084, Popper 814, PopperProvider 814, PopperAnchor 814, ReviewMarkerDot 620 |

### Memory over 10 minutes of editing

| Pages | Keys typed | Saves | Uploaded | Heap at start | Heap after 10 min | DOM nodes start → end |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 774 | 127 | 92.9 MB | 25.9 MB | 33.6 MB | 8166 → 8177 |

### Remote edit cost (two people, one types, one watches; real app, no contention)

| Pages | Keys typed | Typist: main-thread work per key | Watcher: work per remote key | Watcher: whole-document serialisations per remote key |
| --- | --- | --- | --- | --- |
| 100 | 20 | 965 ms | 611 ms | 3.0 |
| 500 | 4 | 28 s | 16 s | 3.3 |

### 2 collaborators, 100 pages

| Peer | Join: editable | Keys | Key p50 | Key p95 | Remote edit seen p50 | p95 | CPU share | Heap before → after typing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| spike01 | 9.1 s | 76 | 2.3 s | 3.2 s | 95 ms | 95 ms | 0.89 | 26.1 → 28.3 MB |
| spike02 | 8.5 s | 68 | 6.9 s | 9.4 s | 4.1 s | 7.4 s | 0.89 | 24.6 → 27.4 MB |

Late join into the busy room: editable after 11 s, heap 25.7 MB.

| Phase | Requests / min / person | Saves (PUT) / min | of which 412 | PHP s / min | Bytes up / min |
| --- | --- | --- | --- | --- | --- |
| join | 190 | 3.3 | 0 | 17.5 | 2.4 MB |
| settle | 46 | 0 | 0 | 2.5 | 0 KB |
| typing | 9.3 | 1.9 | 0.9 | 0.8 | 1.4 MB |
| rest | 15 | 0 | 0 | 0.9 | 0 KB |
| late join | 67 | 0 | 0 | 10.9 | 0 KB |

### 5 collaborators, 100 pages

| Peer | Join: editable | Keys | Key p50 | Key p95 | Remote edit seen p50 | p95 | CPU share | Heap before → after typing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| spike01 | 10 s | 50 | 48 s | 53 s | 47 s | 49 s | 0.97 | 27.3 → 31.7 MB |
| spike02 | 8.6 s | 50 | 54 s | 55 s | 53 s | 53 s | 0.97 | 26 → 32.2 MB |
| spike03 | 9.4 s | 50 | 47 s | 52 s | 45 s | 50 s | 0.97 | 25.7 → 35.4 MB |
| spike04 | 12 s | 43 | 62 s | 69 s | 65 s | 67 s | 0.97 | 25.6 → 31.4 MB |
| spike05 | 9.6 s | 50 | 58 s | 66 s | 56 s | 64 s | 0.98 | 25.4 → 31.2 MB |

Late join into the busy room: editable after 16 s, heap 26.2 MB.

| Phase | Requests / min / person | Saves (PUT) / min | of which 412 | PHP s / min | Bytes up / min |
| --- | --- | --- | --- | --- | --- |
| join | 96.7 | 1.2 | 0 | 25.1 | 880 KB |
| settle | 43.2 | 0 | 0 | 7.4 | 0 KB |
| typing | 0.9 | 0 | 0 | 0.1 | 0 KB |
| rest | 79.8 | 6 | 3 | 17.2 | 4.4 MB |
| late join | 59.4 | 0 | 0 | 19.5 | 0 KB |

### 10 collaborators, 100 pages

| Peer | Join: editable | Keys | Key p50 | Key p95 | Remote edit seen p50 | p95 | CPU share | Heap before → after typing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| spike01 | 11 s | 25 | 122 s | 152 s | 147 s | 147 s | 0.97 | 26.2 → 31.3 MB |
| spike02 | 9.2 s | 25 | 113 s | 135 s | 130 s | 131 s | 0.97 | 26.1 → 30.7 MB |
| spike03 | 9.5 s | 25 | 120 s | 157 s | 152 s | 155 s | 0.97 | 26 → 35.3 MB |
| spike04 | 9.5 s | 25 | 135 s | 176 s | 171 s | 171 s | 0.97 | 26 → 31.3 MB |
| spike05 | 9.8 s | 25 | 108 s | 154 s | 154 s | 156 s | 0.97 | 26 → 30.8 MB |
| spike06 | 10 s | 25 | 153 s | 195 s | 189 s | 191 s | 0.96 | 25.9 → 32.7 MB |
| spike07 | 11 s | 25 | 116 s | 167 s | 168 s | 169 s | 0.97 | 25.9 → 31 MB |
| spike08 | 11 s | 25 | 140 s | 189 s | 185 s | 186 s | 0.96 | 25.9 → 31.2 MB |
| spike09 | 12 s | 25 | 159 s | 208 s | 202 s | 203 s | 0.97 | 26 → 31.8 MB |
| spike10 | 11 s | 18 | 157 s | 215 s | 209 s | 210 s | 0.97 | 25.7 → 30.8 MB |

| Phase | Requests / min / person | Saves (PUT) / min | of which 412 | PHP s / min | Bytes up / min |
| --- | --- | --- | --- | --- | --- |
| join | 70.8 | 0.6 | 0 | 35.9 | 420 KB |
| settle | 40.6 | 0 | 0 | 19.8 | 0 KB |
| typing | 0.7 | 0 | 0 | 0.1 | 0 KB |
| rest | 61.5 | 3 | 0 | 26.1 | 2.2 MB |

### 2 collaborators, 500 pages

| Peer | Join: editable | Keys | Key p50 | Key p95 | Remote edit seen p50 | p95 | CPU share | Heap before → after typing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| spike01 | 188 s | 7 | 91 s | 117 s | 47 s | 47 s | 0.98 | 49.1 → 65.1 MB |
| spike02 | 156 s | 7 | 86 s | 107 s | 19 s | 19 s | 0.97 | 47.4 → 63.8 MB |

Late join into the busy room: editable after 181 s, heap 46.4 MB.

| Phase | Requests / min / person | Saves (PUT) / min | of which 412 | PHP s / min | Bytes up / min |
| --- | --- | --- | --- | --- | --- |
| join | 26.3 | 0.2 | 0 | 2.7 | 647 KB |
| settle | 38 | 0 | 0 | 2.5 | 0 KB |
| typing | 0.3 | 0 | 0 | 0 | 0 KB |
| rest | 198 | 3 | 0 | 24.2 | 10.9 MB |
| late join | 11.5 | 0 | 0 | 2.5 | 0 KB |
<!-- tables:end -->

## Caveats

- One container, 4 cores. Absolute numbers are not production numbers. With 5 and 10 people, the browsers
  compete for the same cores.
- The app build is unminified (for readable profiles). Minified code is somewhat faster per call; the growth
  curves do not change.
- A copy's comment threads get new ids. The editor re-anchors them on the first open, which costs one mark
  transaction and one save on top of a production open.
- The 1,000-page book needs the local cap patch to be saved at all.
- The 1,000-page timing pass skipped the actions (`SPIKE_ACTIONS=0`) and typed 2 keys per position. One key
  there costs minutes.
- The memory soak ran at 100 pages only. Memory was not near a limit at any size, so 250+ was not soaked.
- The 10-person run has no late join: there were only ten extra users.
- `results/bodysync-on-collab-2-100.json` comes from a run before the marker fix: "x" between digits
  becomes "×", so it has no remote-edit timings. Its key latencies are valid.
- Key latency counts from `keydown` to the next paint. When keys queue behind long tasks, later keys include
  the wait for earlier ones, as they do for a person typing.
- Version history times include fixed waits in the script: 0.5 s after open, 1.5 s after preview, and
  3.3 s after restore.
- "Long-task time per key" counts only tasks over 50 ms, so it reads 0 when keys are cheap.
- Docs has no find and replace. "Replace all" here is one editor transaction through the editor API,
  `lantern` → `lamp`.

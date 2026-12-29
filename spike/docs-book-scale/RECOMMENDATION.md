# Book-sized Docs: what to change

Spike for track 4 (fast apps, milestone 29, Epic #2780). Numbers are in [RESULTS.md](RESULTS.md).
They come from one cloud container, so read them as relative: compare sizes and before/after within one run.
Sizes: S = small, M = medium, L = large. The "Track" column names the owner, not who measured it.

## The short version

Docs turns the whole document into Markdown again and again. The editor does it on every
transaction: each keystroke, each caret move, and each edit that arrives from a collaborator.
The save does it more times on top. One serialisation is O(n²) in document length, and a keystroke
causes about nine of them. So the cost of a key grows with the square of the book:

| Pages | One whole serialisation (Chrome) | Long-task time per key | Key until on screen (p50) |
| --- | --- | --- | --- |
| 25 | 5 ms | ~0 | 45 ms |
| 50 | 14 ms | ~90 ms | 0.1 s |
| 100 | 147 ms | ~0.8 s | 1.5 s |
| 250 | 1.4 s | ~6 s | 12 s |
| 500 | 4.4 s | ~27 s | 44 s |
| 1,000 | 13 s | ~2 min | ~3 min |

Today a document feels fine up to about **50 pages**. From 100 pages typing lags by over a second,
and from 250 pages Docs cannot be used. With co-authors it is worse, because every remote edit costs
each client the same work as its own key. Two hard walls come on top: the server refuses Markdown
over 2 MiB (about 650 pages of prose), and pagination keeps measuring the whole document.

Fixes 1 and 2 take most of the cost away and need no server change. Fix 3 is on the save path, which track 1 owns.

## Ranked fixes

| # | What | Part of the stack | Expected gain | Size | Track | Notes benefits? |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Stop serialising the whole document on every transaction | Docs editor shell (`docs-collab-workspace.tsx`), editor `onUpdate`, save trigger (`use-docs-collab-save.ts`) | Per key, from ~9 whole-document serialisations to none. At 100 pages ~0.8 s → tens of ms; at 500 pages ~25 s → well under a second. Each remote keystroke costs a watching client 611 ms at 100 pages and 16 s at 500 today; that goes too. | M | 4 (save trigger with 1) | Yes, partly |
| 2 | Serialise Markdown per top-level block, cached by node | Markdown serialiser (`text-editor-core`, around `tiptap-markdown`) | One whole pass: 1,000 pages 25 s → 1.3 s, 500 pages 5.2 s → 0.6 s. After one key: 27 s → 16 ms at 1,000 pages. Bytes identical in the bench at every size. | M | 4 | Yes |
| 3 | Drop the second read of the Y.Doc in every save | Save body (`docs-collab-save-body.ts`: `markdownForSave`, `editedSince`) | Removes a headless editor build and 2–3 whole serialisations per save: 6.7 s at 500 pages and 30 s at 1,000 (jsdom). | S | 1 (recommend only) | Yes |
| 4 | Do not compute text for other documents during background offline sync | Offline body sync (`docs-pin-hydrate.ts`: `noteSidecarBase`) | Opening one book no longer serialises the other books in its folder on the main thread: 3 whole serialisations in the first 20 s at 100 pages, a 1,000-page neighbour costs over 13 s for the serialisation alone. | S | 4 with 3 | No (Docs only) |
| 5 | Send Yjs updates, not the whole state, and write Markdown less often | Save path client + `files/collaboration` (the incremental route from #2446 exists) | Save request 4 MB → kilobytes at 500 pages (7.3 MB at 1,000). One typist at 100 pages uploads ~9 MB a minute today. Fewer 412 retries carrying full bodies with co-authors. Server writes less. | L | 1 (bytes budget: 3) | Yes |
| 6 | Raise or remove the 2 MiB Markdown cap for Docs | API (`DocCollabDocumentService::MAX_MARKDOWN_BYTES`) | Books over ~650 pages can be saved at all. Today the save returns 413 and the work stays local. | S | 1 | No (Notes has its own 5 MiB cap) |
| 7 | Make pagination incremental | Page layout (`tiptap-pagination-plus` use, `text-editor-page-*.ts`, `use-text-editor-fit-scale.ts`) | Pages drawn after open: 14 s / 60 s / 217 s at 100 / 250 / 500 pages. Layout reads (`getBoundingClientRect`) are 2 s of a 100-page open and 14 s of a 250-page open. | L | 4 | No (Notes has no pages) |
| 8 | Derive the comment marks once per open, not once per thread | Comments (`text-editor-comment-commands.ts`: `syncPersistedCommentMarks`) | Today's walk is O(threads × document). Not a top cost at 1 thread per 5 pages; becomes one with heavily reviewed books. | S | 4 | Yes (Notes comments use the same commands) |
| 9 | Find and replace in Docs | Docs UI (Sheets has a find bar) | A book author needs it. The spike did replace-all through the editor API: 1.1 s at 100 pages, 49 s at 500 (fix 1 makes it cheap). | M | 4 | Could share it |
| 10 | Cheaper version preview and restore | Version history | Preview 12 s at 100 pages, 20 s at 500. Restore 12–14 s at 100 pages. At 250+ pages the restore button had not appeared when the script looked. Mostly fixes 1–2. | S after 1–2 | 4 | Yes |

### 1. Stop serialising the whole document on every transaction

What happens now, counted in the real app at 100 pages (`count-serialize.mjs`):

- `docs-collab-workspace.tsx` listens to every editor `transaction` and calls
  `getAcceptedTextEditorContent(editor)`, which serialises the whole document. The Markdown feeds the word
  count, the character count and the outline. About 3 serialisations per key, and 3 for one caret move.
- The editor's `onUpdate` serialises twice more per key (`onMarkdownChange` → `getMarkdown()` for the save
  dirty check, and `handleMarkdownChange`).
- Each save adds 3 more (`collabSaveBody` → `markdownForSave` → `readContentFromYDoc`, and `editedSince`).
- Total: 9.4 whole-document serialisations per key.

Remote transactions run the same shell listener. With co-authors, every keystroke anywhere in the book
costs every open client 3 whole serialisations: 611 ms at 100 pages and 16 s at 500 (`remote-cost.mjs`).
That is why two people at 100 pages already slow each other down, and five saturate every client.

Change:

- Word count, character count and outline: compute them from the ProseMirror document, which is cheap
  (`doc.textContent`, a walk over headings). Better, update only the changed blocks. Throttle to idle.
- Save dirty check: mark dirty on `docChanged` and serialise only when the save runs. The save is debounced
  already, so at most once per save.
- Caret moves (`selectionSet` without `docChanged`) need no Markdown at all.

Track 4 owns the editor shell. The dirty-check part touches `use-docs-collab-save.ts`, so agree it with
track 1 (PR #3213, then #3266).

Notes: the Notes body uses the same `DocsCollabEditor` and `useDocsCollab` save hook, so the save-trigger part
helps long notes too. The word count and outline part is Docs only.

### 2. Serialise Markdown per top-level block, with a cache

Why serialisation is O(n²): `prosemirror-markdown` and `tiptap-markdown` build the output by appending to
one string. Then they read it back after every block and every inline mark (`atBlank()` runs a regular
expression over `this.out`; `trimInline` builds a markdown-it state over the whole output). V8 has to flatten
the growing string for each of those reads. A patch of those two functions alone gives the same bytes and
no speed-up (`bench/serializer-patch-bench.test.tsx`): the cost is in reading the growing string, wherever
the read happens.

What works is keeping each output string short. Serialise each top-level block on its own, keep the
result in a `WeakMap` keyed by the block node, and join the parts with a blank line. ProseMirror keeps
unchanged blocks as the same objects across edits, so after a keystroke only the edited block is serialised
again. In the jsdom bench (`bench/book-scale-bench.test.tsx`) the output is byte-identical at 25–1,000 pages:

| Pages | Whole document as shipped | Per block, first pass | After one key, as shipped | After one key, per block |
| --- | --- | --- | --- | --- |
| 100 | 282 ms | 144 ms | 217 ms | 1 ms |
| 500 | 5.2 s | 588 ms | 5.9 s | 6 ms |
| 1,000 | 25 s | 1.3 s | 27 s | 16 ms |

Before shipping it, run it against the golden Markdown fixtures, and check:

- the joins between lists (tight and loose);
- the joins next to tables and code blocks;
- `trimInline` across a block edge.

Every reader of `getTextEditorContent` gains: the editor, the save body, version previews and the
offline text.

Notes: yes, the same serialiser writes note bodies.

### 3. Drop the second read of the Y.Doc in every save (track 1; recommend only)

`markdownForSave(ydoc, editorMarkdown)` calls `readContentFromYDoc`. That copies the Y.Doc, builds a headless
editor, and serialises it again to compare with the editor's text. `editedSince` calls `markdownForSave` again
after the request. In jsdom that costs 0.4 s / 1.5 s / 6.7 s / 30 s per save at 100 / 250 / 500 / 1,000 pages,
on the main thread.

The editor is bound to the same Y.Doc, so its text already is the Y.Doc's text. Compare signatures, or keep
the check for tests only. The save path is track 1's (milestone 28), so this is a recommendation, not a change.

Notes: yes, Notes saves through the same body.

### 4. No text from other documents during background offline sync

When a person opens Docs, background body sync downloads documents that changed for offline use. For each
one it reads the sidecar, and `noteSidecarBase` builds the text with `readContentFromYDoc`. That is a
headless editor plus a whole serialisation, on the main thread, while the person types in another document.
It runs again each time a co-author changes one of those documents.

At 100 pages it did 3 whole serialisations of neighbouring books in the first 20 s after editable. The
collaboration runs here had to switch body sync off (`SPIKE_BODY_SYNC=0`) to measure the open book alone.

Change: store the sidecar and compute the text only when the person opens the offline version, or do it in a worker.

Notes: no, this path is Docs only.

### 5. Incremental saves (track 1, with track 3 for the bytes budget)

Every save sends the full Markdown and the full Yjs state:

| Pages | Save request | Markdown part | Yjs part |
| --- | --- | --- | --- |
| 100 | 934 KB | 317 KB | 617 KB |
| 500 | 4.0 MB | 1.6 MB | 2.4 MB |
| 1,000 | 7.3 MB | 3.2 MB | 4.4 MB |

One person typing steadily in a 100-page book made 127 saves and uploaded 93 MB in 10 minutes (soak).
That is about 9 MB a minute for a few hundred characters of new text.

With co-authors, saves start to collide: 412s appear with two people at 100 pages, and with five half of the
saves after typing got 412. Each retry sends the full body again. The server already has an incremental
route (`POST files/collaboration/updates`, #2446) that the client does not use.

Change: send Yjs updates as they happen. Write the Markdown file on idle, on close, or on the server from the
Yjs state. That also makes fix 3 moot.

Notes: yes, same save path.

### 6. The 2 MiB Markdown cap (track 1)

`DocCollabDocumentService::MAX_MARKDOWN_BYTES = 2 MiB` is about 650 pages of this text. The 1,000-page book
could only be seeded with the cap raised locally (`experiments/raise-docs-markdown-cap.patch`, 8 MiB;
not on `main`). Above the cap the save returns 413 and the edits stay in the browser.

Raising it is a one-line change, with `MAX_BASE_BYTES = 8 MiB` and request size limits to check alongside.
With fix 5 the Markdown is written less often, so a higher cap costs less.

Notes: no, Notes has its own 5 MiB limit.

### 7. Incremental pagination (track 4)

The pagination library and the page-break, column and row helpers measure the whole document per update or
per frame. Fit-scale (`use-text-editor-fit-scale.ts`) reads layout too. During an open, `getBoundingClientRect`
takes 2 s at 100 pages and 14 s at 250, and pages are done only 217 s after a 500-page cold open (753 pages).

Change: start measuring from the first changed page, stop when page breaks stop moving, and skip
off-screen pages until they come into view. This is the large one, and it matters only after fixes 1 and 2
have removed the serialiser cost.

Notes: no, Notes is not paginated.

### 8–10

- Comment marks (8): `documentHasCommentMark` walks the whole document once per thread on open.
  Collect the marks in one walk.
- Find and replace (9): Docs has none; Sheets has a find bar.
- Version preview and restore (10): they build an editor from a snapshot and serialise it, so fixes 1–2
  carry most of it. At 250 and 500 pages the preview was still loading when the script looked for the restore button.

## Also seen

- **Warm open helps less than it should**: 6.5 s against 8.6 s cold at 100 pages, and 61 s against 79 s at
  500. The serialiser runs on open either way. Fixes 1–2.
- **First open of an imported Markdown file** takes 8 s / 33 s / 162 s / 690 s at 100 / 250 / 500 / 1,000
  pages. It is the same serialiser cost, run while the Y.Doc is seeded. Fixes 1–2.
- **Memory** is not the limit: JS heap after open is 25 / 40 / 59 MB at 100 / 250 / 500 pages, and 104 MB at
  500 after all the edits.
- **Scrolling** is smooth at every size (p95 frame 17 ms). Jumping to the end is instant. Copy is instant.
- **Renders**: about 1,000 React component renders and 3 commits per key at 50 pages
  (`results/single-renders-50.json`). Earlier runs at 100 and 250 pages, whose files were not kept, gave about
  the same. Not a scale problem, but worth a look on its own: Presence and Popper are high.

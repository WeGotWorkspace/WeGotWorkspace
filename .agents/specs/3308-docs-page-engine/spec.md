Source: #3308 (body-hash: 074d822a)
Goal: Epic #2780 (Performance budget for the web apps)

# Docs page engine: page breaks as data, measured incrementally

Technical translation of #3308. Replaces `tiptap-pagination-plus` and the helper plugins around it with our own page engine. Built on the design spike on branch `spike/docs-pagination-rebuild` (`spike/docs-pagination-rebuild/REPORT.md`, head `6ac7e49a2`).

## Goal

Docs shows a document on separate pages (paper A4, A3, A5, Letter or Legal, portrait or landscape). Today the browser makes the page breaks: the library puts one full-width float per page end at the top of the document, and every line or box that would overlap a page end is pushed below it. That needs a whole-document layout on every change. On the 1,000-page A4 book at 4x CPU it costs about 215 ms per key (about 75 ms of pagination JS plus about 140 ms of browser work for the floats), and an open at 1x takes 13–15 s, with 246 forced layouts.

The new engine works out the page breaks in JS, from one measurement of the document laid out **without pages**:

- each top-level block is measured once into **atoms**: its line boxes, or one whole box when the block keeps its own layout (table row, image, rule, code block line);
- a pure placement step walks the atoms and pushes any atom that overlaps a page-end band to the top of the next page's content. This is exactly what the floats do;
- the result is a list "atom k of block X starts page N". The screen, print and the page count all come from that one list;
- after an edit only the changed blocks are measured again, and placement restarts at the first changed block and stops as soon as a later block starts where it did before.

The spike showed that this list matches today's breaks block for block (0 differing blocks at 144, 720 and 1,440 A4 pages, and on a document with lists, quotes, code, empty paragraphs, a 70-row table, a row taller than a page and forced breaks), at about 2 ms per key at 4x CPU on 1,000 pages.

## Non-goals

- Changing how pages look. Page size, margins, gap, shadow, the page-break line, justified text and headings at page ends stay exactly as the old engine draws them at full width. This is a speed rebuild (Decisions).
- Headers, footers, page numbers and per-document margins. They do not exist today (`headerLeft: ""` and the rest, `text-editor-pagination.ts:50`) and this work does not add them, but the page model takes them as inputs (see "Later: margins, headers, footers").
- Print layout options (paper choice in the print dialog, scaling).
- The per-key cost outside pagination (Yjs, y-prosemirror, ProseMirror, React, Docs plugins). See Acceptance: the typing target depends on it.
- Notes and Mail, which have no pages.
- The save path (`use-docs-collab-save.ts`, `docs-collab-save-body.ts`, the save queue). It belongs to another track and the engine never touches it: page breaks are decorations, never document content.

## Decisions (Wouter, 2026-12-31)

- **A page is a printed page (Q1).** Page count and breaks do not depend on the window width. The page is laid out at its fixed width with the print text size, and a narrow window or phone only scales it (Fit to width). Reference: the old engine at full width (1,280 px). Parity: identical to it at full width, and every narrower window identical to full width.
- **No improvements (Q3).** Justified text and headings at page ends look as they do with the old engine. Nothing is fixed or changed on the way.
- **Typing (Q2).** Not a product choice. The engine is held to its own per-key cost; the rest of the typing cost (Yjs, ProseMirror, React, Docs plugins) is measured and reported separately, after #3354.
- **One PR.** Everything lands in one PR (spec, engine, rendering, tables, print, switch and removal of `tiptap-pagination-plus`), as small commits that can be reviewed one by one. Separate PRs only pay off when a step brings a speed gain on its own; flagged-off steps do not. It is visible UI, so it waits for Wouter's review.
- **Later: margins, headers and footers.** Users will set print margins and add headers and footers. Not built now; the engine must allow them without a rewrite (section below). Defaults stay today's margins and no header or footer.

## Affected packages

- `packages/apps` (`src/text-editor-core/src`, `src/docs-core/src`, `text-editor.css`, e2e, stories)
- root `package.json` and `patches/` (removing the library and its patch in the last step)
- `tools/perf` (the bench harness, moved from the spike)

## What a page break is

Geometry, in layout px (CSS px at 96 dpi, before any screen scale):

- **Page box**: from `textEditorPageBox` (`lib/page-format.ts`): paper width and height by format and orientation, a fixed 96 px margin on every side. No header or footer, so the content area of a page is `height - 2 × margin`.
- **Page period**: page height plus the 24 px gap plus its two 1 px borders. The band between two pages' content areas is bottom margin + gap + top margin.
- **Paper None** (layout `continuous`): no pages. The engine is not loaded at all, so it costs nothing (this answers the open question in the #3308 comment of 2026-12-29 for the new engine).

Placement rules (the spike's `page-flow.ts`, all reproduced by the float layout today):

| Content | Atom | Rule |
|---|---|---|
| Paragraph, heading, list item, quote, task item | each line box | a line that overlaps a page-end band moves to the top of the next page; the rest of the block moves with it |
| Code block | each line (with `white-space: pre-wrap`, as today) | as a paragraph line |
| Empty paragraph | one box (its line) | as a line |
| Image, horizontal rule | one whole box | moves whole; an image is capped at one page of content by `max-height` as today, so it always fits |
| Table row | one whole box per row | a row moves to the next page whole; rows are boxes of their own in page view, as today |
| Table row taller than a page | the row is **stacked** (cells as blocks, `text-editor-row--stacked`) | its cells' lines become line atoms and flow across pages. Decided from data: an atom taller than the content area. A stacked row stays stacked until its stacked height fits, as today (no flip-flop) |
| Any atom taller than one page's content area | | stays where it is (the float layout cannot place it either) |
| Page break node (`<!-- pagebreak -->`) | forced break | what follows starts on the next page. Two breaks in a row leave an empty page. A break at the very end adds no page. The rules of `pageEndForBreak` / `breakFillEnd` (`text-editor-page-break-fill.ts:41`, `:63`) are ported as they are |

**Table columns.** In page view each row is its own `display: table` box, so the columns would size per row. `page-columns` lays out a hidden copy of each table as a real table at its width, reads the column widths and hands them to every cell through `--text-editor-cell-width`. The engine keeps `page-columns` and `page-rows` as they are, so tables lay out exactly as before, and measures the blocks holding tables again when either plugin changes its decorations. Batching all tables into one write and one read pass is a later step: it changes no break.

## Measuring

- **Unpaginated measure.** The document is laid out once without page bands. Each top-level block's atoms are read from its DOM: `Range.getClientRects()` on text for line boxes, `getBoundingClientRect()` for whole boxes. A line box starts where its text starts, less the same offset the first line's text has from the block's content top: the half-leading is not split evenly (about 2.0 px above and 2.6 px below at 16/25.6 px), so the spike's midpoint between two lines put a few boundaries on the wrong side of a page end. Only a real box (a table, an image, a flex or flow-root box) moves as a whole: a one-line paragraph is a line, and a page end inside its block grows the block. All values are divided by the page column's scale (`--text-editor-fit-scale`, `textEditorScreenScale`), never by `offsetWidth`, which is rounded and drifted the spike by one page near page 890.
- **Cache.** Atoms are cached per block **node identity** (ProseMirror nodes are immutable, so an unchanged node keeps its entry) plus the text width and a layout generation. The generation goes up when a web font loads, when the paper or orientation changes, or when the text width changes (a `ResizeObserver` on the editor root: the first frame can come before the page width applies). A block holding an image is watched on its own and measured again when it changes height without an edit (the image loads, fails or is blocked).
- **Page geometry in layout units.** Browsers snap a page's content height to 1/64 px (930.5197 px of A4 content lays out as 930.515625). The period and the first page end use the snapped value; otherwise the error adds up over hundreds of pages.
- **One read pass, one write pass per change.** In the view's `update`: collect the changed top-level blocks from the transaction's step map, read their atoms in one batch, run placement (arithmetic only), then write only the decorations of the pages whose breaks changed. No layout read after a write in the same pass.
- **Before measuring, spacers are neutral.** Atoms are measured relative to their own block's top, with any spacer inside the block taken out of the result (a spacer's height is known, so it is subtracted, not removed from the DOM). Forced breaks are measured with fill and pull at 0, as the spike found.

## Incremental: only changed and visible pages

- **Changed.** An edit re-measures only the top-level blocks the transaction touched. Placement restarts at the first of them and stops as soon as the cursor (bottom of the previous block) before a later block equals its old value: everything after it is then unchanged. When a key adds or removes a line, the shift runs on until a slack point absorbs it (a box pushed to a page top, a forced break). That is still arithmetic: all 1,440 pages from scratch take 7.5 ms at 1x and 66 ms at 4x in the spike.
- **Visible (later step, not in this PR).** Today one transaction draws every changed block after the reflow, and ProseMirror only touches the decorations that changed; at 4x on the 1,000-page book that costs a few ms per key. The design for when it is needed: writes follow the visible pages first. Spacers for pages within the viewport plus a margin (one screen above and below) are written in the same frame. Spacers further away are written in idle time (`requestIdleCallback`, falling back to a timeout), in document order outward from the viewport, and are dropped if a newer placement supersedes them. Until written, an off-screen page keeps its old spacers; nothing between the viewport and those pages moves, because a spacer is the only thing that changes height and all spacers above the viewport are written first (see Scroll and caret).
- **Open.** One measuring pass of the whole document, one placement, one write of all spacers in viewport-first order. The spike measured 1x: 10 / 49 / 102 ms of measuring and 8 / 50 / 111 ms of writing at 100 / 500 / 1,000 pages.
- **Later step, not in this work:** cached block geometry kept between opens, which would allow `content-visibility: auto` on off-screen blocks. The spike measured that `content-visibility` without such a cache makes the measuring pass 30× to 240× slower and gets the page count wrong, so it is out of scope until the cache exists.

## Rendering: decorations

Breaks are drawn with ProseMirror decorations. The document, Markdown, Yjs and undo never see them.

| Break | Decoration |
|---|---|
| Line inside a block pushed to the next page | an **inline widget** at the first position of the pushed line: a full-width float (`float: left; width: 100%`) of the push height, the same mechanism as the old engine's page floats. A float that does not fit beside the line before it goes below that line, so the line before stays an ordinary wrapped line and keeps its justification (a `display: block` span would end it like a paragraph's last line). The widget is `contenteditable=false`, `side: -1`, `marks: []`, `ignoreSelection: true`, and a stable `key` (`page-<n>`), so ProseMirror reuses its DOM when only its height changes. Its height is a CSS variable set on the element, not a new widget |
| Line in a code block | the widget goes **after** the newline that ends the previous line, not before it (spike gap 2: before it, `pre-wrap` renders an extra empty line) |
| Whole box pushed (image, rule, table row, empty paragraph, a block whose first line is pushed) | a **node decoration** on the box itself, never a sibling element (spike gap 3: a sibling between rows breaks `tr + tr { margin-top: -1px }` and adds 1 px per row): `margin-top` = the box's own margin plus the push, marked `data-page-push`. A box whose margin would collapse through the top of its top-level block (a table's first row) moves the block's content with `padding-top` on the block instead (`data-page-pad`), and the block keeps its outer margin, so the block itself stays on its page as with the old floats. Pushes are written at full precision: the browser lays out in 1/64 px, and every measured value is snapped to that grid (under Fit to width a screen distance divided by the scale lands between grid steps) |
| Forced page break | the existing `--page-break-fill` / `--page-break-pull` variables (and `--page-break-label-shift` when it starts inside a band), now set as a node decoration from the list with the exact `page-break-fill` arithmetic (spike gap 1) |
| Page chrome (page edges, the gap in the desk colour, rounded corners) | one widget at the start of the document holding one absolutely placed element per page end, at `top = top margin + body + k × period`. Each has the old engine's structure and classes (`.rm-page-break > .breaker > .rm-page-footer, .rm-pagination-gap, .rm-page-header`; the last page a footer only), so the existing page view styles draw it the same. They take no part in the layout and ignore the pointer. The root's `min-height` ends it at the last page's bottom edge |

Stacked rows keep their node decoration and class from `page-rows`, unchanged (deciding them from the placement data is a later step).

While measuring, every drawn spacer, push, padding and forced-break pull inside a block is taken out of the reading, so a block measures the same with its breaks drawn or not.

The **page count** is `pageCount` from the engine. `use-docs-page-count.ts` reads it from the engine after every transaction (the old engine's count came from its `.rm-page-footer` elements).

## Print and PDF parity

There is no PDF export in the app: PDF is the browser's print to PDF. The old engine's print hid its page elements and let the browser's print engine break the pages from `@page` (`text-editor.css`, print rules).

Print stays as it was (Decisions, Q3): the print copy (`text-editor-print.ts`) drops the engine's drawing (page ends, spacers, pushes, paddings and forced-break fills, whose inline `!important` styles no print stylesheet can override) and the browser breaks the pages from `@page`, with `break-inside: avoid` on rows, headings and images. Its text size is the page size (16 px) in every window. Checked by printing the 100-page book and the shapes document through the app with both engines: the same page count and the same text on every page (a layout-preserving text diff of the PDFs), from a 1,280 px and a 600 px window.

**Later step:** print could break where the screen does, from the same list (a `break-before: page` marker at each pushed atom). Screen and print come from two engines until then, as before.

Headings are not kept with the next line on screen (print has `break-after: avoid` on headings, the old engine's screen does not); this stays as it is (Decisions).

## Narrow windows and phones (shrunk scale)

Fit to width scales the page column with a CSS transform (`use-text-editor-fit-scale.ts`), so the layout stays at paper width and every break should be where it is at full size. The engine works in layout px only: every read is divided by `textEditorScreenScale`. A scale change alone is not a geometry change and does not re-measure.

The old engine did not quite do this: the 100-page book had 144 pages at a 1,280 px window and 128 at 600 px. The cause was the fluid body size (`--text-editor-prose-font-size: clamp(15px, 0.875rem + 0.35vw, 16px)`), 15 px in a narrow window, so the text reflowed. A page is a printed page (Decisions): with pages on, the body size is the print size (16 px) in every window, and a narrow window gives exactly the breaks of a wide one. Print uses the same size.

## Collab: remote edits without a cursor jump

- A remote change arrives as a normal transaction (y-prosemirror). The engine treats it like a local edit: re-measure the changed blocks, reflow from the first one, update decorations. The local selection is untouched because the document does not change for pagination and widgets carry `ignoreSelection`.
- **Scroll (later step, not in this PR).** A remote edit above the viewport can add or remove a page above the reader. As with the old engine, the browser's scroll anchoring handles it today. The design for when it is needed: the engine keeps the reader's content still: before writing, it records the top of the first block in the viewport (layout px) and, after writing, corrects `scrollTop` by its shift. This replaces relying on browser scroll anchoring, which ignores changes inside `contenteditable` in some browsers and is not on in Safari. A local edit at the caret does not trigger the correction (the caret's block is the anchor and it does not move).
- **Caret and selection around spacers.** An inline widget is never selectable and never holds the caret: arrow keys, Home/End, shift-select and drag-select across a page break must behave as in one paragraph. IME composition inside the pushed line must not be broken by a widget update. The widget sits at the line start and keeps its DOM (stable `key`); deferring writes for the block being composed until `compositionend` is a later step if a test finds a break.

## Read-only and viewer

The engine runs the same way in read-only editors: the Docs viewer, version history (`version-markdown-body.tsx`, `editable: false`) and a shared read-only link. Without editing only open, resize, late loads and remote edits trigger it. Remote carets and selections of others are decorations from another plugin and keep working.

## Migration path

- While the PR was built, a per-browser flag (`localStorage` key `wgw.docs.pageEngine`) picked the engine. The last commits make the engine the only one and remove the flag with the library; no kill switch is kept, because it would mean keeping the library.
- `createTextEditorPagination` and `applyTextEditorPageSetup` keep their names and return or configure the engine. The `rm-with-pagination` root class and the `.rm-page-*` class names of the page ends stay, so the page view's styles keep working; only the library's own selectors go.
- The block-on-page diff (for each top-level block, the page of its top and of its bottom, read from the drawn page ends) compares the engine at 1,280 px and 600 px with the library at 1,280 px. The library's breaks are saved in `tools/perf/page-engine/reference/`, recorded before the removal, so the check keeps working. It runs in the bench harness, not in every CI run, because it needs the seeded API.
- The removal took out `tiptap-pagination-plus`, `patches/tiptap-pagination-plus@3.1.0.patch`, the library-only CSS and `page-break-fill`; it waits for Wouter's review (visible UI).

## Acceptance numbers

Measured with the spike harness moved to `tools/perf/page-engine/` (production build, own local stack, seeded books, never a live host). The PR carries a table of before/after: open (editable and pages done) and typing p50/p95 at 1x/4x/6x CPU, at 100/500/1,000 pages, paper A4 and None, plus the block-on-page diff.

| Measure | Target |
|---|---|
| Block-on-page diff, 100/500/1,000-page seed books and the shapes document: engine at 1,280 px against the old engine at 1,280 px, and engine at 600 px against the same reference | **0** differing blocks |
| Pages done after a cold open, 4x CPU | 100 pages **≤ 2 s**; 500 pages **≤ 15 s** |
| Typing, 1,000 pages A4 and None, 1x/4x/6x CPU, key to screen | measured and reported; the cost outside pagination is reported separately (Decisions, Q2) |
| Pagination script per key, 1,000 pages A4, 4x CPU | p95 ≤ 5 ms (spike: 2.8 ms) |
| Layout reads per key | one batched read pass; no read after a write in the same pass |

**Typing and what it depends on.** The spike measured typing on the 1,000-page book at 4x CPU with **no pagination at all** (paper None) at p50 293 ms and p95 1,123 ms: most of a key's cost is outside pagination (Yjs, ProseMirror, React, Docs plugins). The engine is held to its own share (the 5 ms line above); the rest is reported next to it, measured after #3354, which took a hidden editor out of every save.

## Later: margins, headers, footers

Not built in this work. The engine is shaped so they need no rewrite.

- **Page model.** The engine's page is `PageBox` (`text-editor-page-flow.ts`): width, height, four margins, and the heights of a header band and a footer band. The body height that breaks are measured against is the page less margins, header and footer; a page end's band runs from the body's end through the footer, the bottom margin, the gap, the next top margin and the next header. Today `textEditorPageLayout` fills it from the paper setting: 96 px on every side, no header, no footer. Nothing else in the engine holds a page constant.
- **Stored per document,** next to the paper setting it extends (the per-document page setup, `lib/page-format.ts`): margins as four lengths in the document's unit, and a header and a footer as short rich text with fields (page number, page total, title, date), each with a flag for a different first page. Absent means today's defaults, so existing documents stay as they are.
- **Rendering on every page.** Screen: the header and footer of page *n* are drawn in the page-end band before and after it, from one template; only the fields differ per page, so a band costs one small element with the number filled in, and off-screen bands are written in idle time like the other page decorations. Their height is fixed by the setting (a header taller than its band is clipped), so it never needs a measure. Print: the same template goes into `@page` margin boxes where the browser supports them, with `counter(page)` and `counter(pages)` for the numbers, and otherwise into a running element repeated by the print copy at each break.
- **Break measuring.** Headers and footers only change `PageBox`, so the geometry (body height, band height, period) changes and every block is placed again, which is plain arithmetic. No block needs to be measured again unless the left or right margin changes the text width, which works like a paper size change today.

## Technical constraints

- Chromium, Safari and Firefox. The spike measured Chromium only; line-box measuring and caret behaviour around inline widgets must be checked in Safari and Firefox (Playwright WebKit and Firefox in the e2e) before the switch.
- No new dependency.
- Counted source files at or under 800 lines (`.agents/POLICY.md`).
- Decorations only: never a document change, never `addToHistory`, never a Yjs write.

## Edge cases

- Images and web fonts that load late: re-measure the affected blocks (the `load` event in capture phase and `document.fonts.ready`, as today).
- Paper, orientation or pages on/off changed live: full re-measure (new generation), no editor rebuild.
- Justified text: with a `display: block` spacer the line before it would stop justifying, unlike the old engine. The spacer is a full-width float for that reason (Rendering); an e2e checks a justified paragraph split across two pages.
- Mixed fonts, inline images, superscripts on one line: line boundaries at the midpoint between line rects. The comparison check catches a mismatch.
- Right-to-left text: line rects are still top-to-bottom; covered by a unit test on atoms, not by the seed books.
- Table inside a list or quote: rows are boxes of their own there too and get column widths. A table inside a table cell gets none, as today.
- A row taller than a page in a nested table: stays a table row, as today.
- Selection or caret inside a pushed line while the push changes: the selection is untouched (decorations only).
- Hidden pane (zero width): keep the last placement, do not measure.
- Editor unmounted while an idle write is pending: the write is cancelled.

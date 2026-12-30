# Spike: how to rebuild Docs pagination (#3308, Epic #2780)

Spike only. Nothing here is meant for main. Branch `spike/docs-pagination-rebuild`, from main at `3b2fa0a67`
(includes #3348 and #3349; #3353 and #3311 are not on main yet).

## Short answer

Page breaks can be data, and the data matches today's breaks exactly. A JS model built from one
unpaginated measurement reproduces every page break of the float layout: 0 differing blocks at
144, 720 and 1440 A4 pages, and on a document with the shapes the seed books lack. With the
model, pagination costs about **2 ms per key** at 4x CPU on the 1000-page book, compared with
about **215 ms per key** today. An open at 1000 pages needs about **0.2 s** of pagination work
instead of about **13 s**.

**Recommendation: rebuild, don't vendor.** Write our own page engine around this model, step by
step, with the library still running behind a flag until the new engine matches it. Size:
**large** overall, in four medium steps. Details and risks are below.

## Setup

- Production builds (`vite build`, hidden sourcemaps for attribution only), never a dev server.
  Own stack: API from this worktree on a cloned copy of the seeded Book Spike data. The local API
  Markdown cap was raised so the 1000-page book can be copied (local only, not committed).
- Seed books 100/500/1000 (`docs-book-scale` seed). A4, viewport 1280×900, so 144/720/1440 pages.
  The brief's 151/753/1505 come from another window width. An earlier finding still holds: the page
  count depends on the window width (128 pages at 600 px against 144 at 1280).
- Typing: 20 keys in the middle of a long paragraph halfway through the book, at 1x and then 4x
  CPU (CDP throttling). Key latency runs from keydown to after the next paint.
- Break comparison: the `breaks.mjs` / `cmpbreaks` method. For each top-level block, the page of
  its top and the page of its bottom, from the `.breaker` rects.
- Laptop on battery (MacBook, 44% → 24%) for every run, so runs are comparable with each other
  but not with runs made on power. One run per point; the "None" runs bound what any pagination
  change can win.

## Baseline (main): where the time goes

| 1000-page book | A4 (today) | Paper "None" (no pagination) |
|---|---|---|
| Open, editable (1x) | 13.4–14.8 s | 1.6–1.7 s |
| Open, pages settled (1x) | 15.0–19.2 s | n/a |
| Typing 4x, p50 / p95 per key | 628–726 / 1344–1726 ms | 293 / 1123 ms |
| Typing 1x, p50 | 75–77 ms | 57 ms |
| Main-thread CPU per key, 4x | 671 ms | 456 ms |

Open at 100 and 500 pages, A4, 1x: editable 0.67 s / 4.35 s, pages settled 0.90 s / 4.88 s. On this
machine at 1x, the brief's targets (under 2 s at 100 pages, under 15 s at 500) are already met
on main. The 1000-page book is the problem.

**Open, 1000 A4 pages** (CPU profile, inclusive time by owner): 19.9 s of main thread, of which
style recalc took 12.3 s and layout 5.1 s, over **246 forced layouts**. By owner: page-columns
6.8 s (a hidden table copy per table, measured in turn: write, read, write), the library 6.3 s
(it rebuilds the whole page widget, all 1440 page elements, every round), ProseMirror view 2.2 s,
fit-scale 0.9 s.

**Typing, 1000 A4 pages, 4x** (inclusive per key): library 34 ms, page-columns 15 ms,
page-break-fill 14 ms, page-rows 12 ms, so about **75 ms/key of pagination JS**. The rest of the
~215 ms/key gap to "None" is browser work: rendering and hit testing of the float layout, outside
JS. That part cannot be removed while the floats stay.

The remaining ~290 ms/key at 4x in "None" is not pagination: Yjs/y-tiptap, ProseMirror,
React commits, markdown blocks, collab log wire, review markers. Even with no pagination, a
1000-page book is not fast to type in at 4x. That is a separate follow-up.

## Answers

### 1. Can page breaks be data? Yes, and identical.

Today the browser makes the breaks. The library puts one full-width float per page end at the top
of the document. Every line box (and every box with its own layout, such as a table row, an image
or an empty paragraph) that would overlap a page end is pushed below it. No JS decides a break.

The model (`packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts`) does the same in JS:

- Measure the document once **without pages**. Each top-level block becomes a list of atoms: its
  line boxes, or one whole box for an element that keeps its own layout (`display: table`,
  overflow, image, rule).
- Walk the atoms. An atom that overlaps a page-end band moves to the top of the next page's
  content, and everything after it moves with it. An atom taller than a page stays put, as the
  float layout leaves it. Forced page breaks follow the `page-break-fill` rules: fill to the next
  page end, an empty page after two breaks in a row, no extra page at the end.
- The result is a list: "atom k of block X starts page N". Screen spacers, print `break-before`
  and PDF can all come from that one list.

| Book | Pages (float / data) | Blocks | Differing blocks | Line atoms / box atoms |
|---|---|---|---|---|
| 100 | 144 / 144 | 737 | **0** | 4500 / 60 |
| 500 | 720 / 720 | 3711 | **0** | 22552 / 300 |
| 1000 | 1440 / 1440 | 7471 | **0** | 45072 / 600 |
| Shapes doc | 181 / 181 | 258 | **0** | 3757 / 570 |

The shapes document has what the seed books lack: bullet lists, nested ordered lists, a
blockquote, a code block (90 lines), 25 empty paragraphs in a row, a 70-row table, a row taller
than a page (stacked, spanning 4 pages), and forced page breaks (single and two in a row), six
times over.

### 5. Do the breaks stay byte-identical?

Two checks: the computed list, and the list **rendered back to the screen** (floats removed,
one spacer per push: a block-level span at the first character of the pushed line inside the
paragraph, or before a pushed box), then read with the same `breaks.mjs` method.

| | Computed list | Rendered from the list |
|---|---|---|
| 144 / 720 / 1440 pages | identical | **identical** (0 / 0 / 0 blocks; 1405 of 1439 spacers split a paragraph mid-text) |
| Shapes doc | identical | 150 blocks differ, from three rendering gaps (below) |

Identical in both checks: paragraph lines split at every page end, headings, figures, whole
table rows, lists, nested lists, quotes, empty paragraphs, stacked oversize rows.

Identical as data, but not yet when rendered. Each gap is in how the spike draws the spacer, not in the list:

1. **Forced page break**: the spike sets the fill from data, but its pull/fill arithmetic is off,
   so the break's bottom lands one page late. Today's `page-break-fill` logic has the exact rule;
   port it as is.
2. **Code block**: the spacer goes in before the newline that ends the previous line, so `pre-wrap`
   renders an extra empty line. Insert after the newline.
3. **Table rows**: a spacer element between rows breaks `tr + tr { margin-top: -1px }` and adds
   1 px per pushed row. Push boxes with a margin variable on the row itself, not with a sibling.

Two measuring lessons: read the fit scale from `--text-editor-fit-scale`, never from
`offsetWidth` (rounded, and it drifted the 1000-page render by one page from page ~890). Measure
forced breaks with their fill and pull at 0.

Not covered: images taller than a page (capped by `max-height` today), justified text (a
spacer inside a paragraph stops the line before it from justifying), right-to-left text,
Safari and Firefox (Chromium only).

### 2. Incremental: what does a key cost?

Live in the production build, 1000-page book, paper "None" (no floats), with the model running on
every transaction. It re-measures only the changed top-level blocks (one read) and reflows from
the first of them. It stops as soon as the cursor before a later block is where it was, since
everything after is then unchanged.

| 4x CPU | p50 | p95 |
|---|---|---|
| Whole pagination handler per key | **1.8 ms** | 2.8 ms |
| ...re-measure the changed block | 1.7 ms | |
| ...reflow | 0.0 ms | 0.8 ms (max) |
| Blocks placed again | 1 | 1 (163 when a line was added at 1x) |
| Pages whose breaks changed | 1 | 1–4 |
| Key latency, None + model | 287 ms | |
| Key latency, None alone | 293 ms | |
| Key latency, A4 today | 628–726 ms | |

So the model adds about 2 ms per key against about 215 ms today. When a key adds a line, the
change carries on to every later page until a slack point absorbs it: a box pushed to a page top,
a forced break, a chapter start. The reflow is still cheap (all 1440 pages from scratch: 7.5 ms
at 1x, 66 ms at 4x). The write side follows that range: spacers change only on pages whose
breaks changed. Off-screen ones can be written lazily.

Unit tests (`page-flow.test.ts`, 9): line splits, whole boxes, forced breaks, early stop, and 200
random edits where the incremental result always equals a full reflow.

### 3. One read pass, one write pass per key

Shown by the live handler: one layout read for the changed blocks (it reuses the layout the
key's paint needs anyway), arithmetic on cached data, then only the spacer writes for the
changed pages. Today, per key: the library computes the page count twice (`apply` and view
`update`). When the last page is not full (the usual case) it reads every `.breaker` rect (1440
at 1000 pages). page-break-fill, page-columns and page-rows then each read layout again,
interleaved with their writes.

At open: one measuring pass of the whole document (1x: 10 / 49 / 102 ms at 100 / 500 / 1000;
4x at 1000: 399 ms), compute (1x: 0.6 / 1.6 / 7.5 ms), one write of all spacers plus one layout
(1x: 8 / 50 / 111 ms; 4x at 1000: 453 ms). Against today's 246 forced layouts and 12 s of style
recalc, an open at 1000 pages comes out near the "None" open plus ~0.2 s (1x). That is an
estimate from parts: the table column pass (page-columns) still needs its own batched rewrite.

### 4. `content-visibility` for off-screen pages

Measured with `content-visibility: auto` on top-level blocks, paper "None":

| | 500 pages | 1000 pages |
|---|---|---|
| Editable, without / with | 836 / 711 ms | 1679 / 1124 ms |
| Full measuring pass, without / with | 30 ms / **2058 ms** | 62 ms / **14 706 ms** |
| Page count from the measuring pass | right / **wrong** (562 vs 679) | right / **wrong** (1127 vs 1358) |

It saves about 0.5 s at 1000 pages. But skipped blocks report placeholder sizes, and measuring
them forces layout one block at a time. Without floats, one full layout at open is already cheap,
so `content-visibility` is not worth it as a first step. It becomes useful only with **cached
block geometry** (per block node and text width, kept between opens): pages come from the
cache, and blocks are measured again as they are laid out. That is a later step. It is also
impossible with today's floats, which need the whole document laid out.

### 6. Recommendation: rebuild, don't vendor

Why not vendor and replace step by step: the part to replace is the library's core, the floats.
They are what makes breaks need a whole-document layout, what costs ~140 ms/key of browser work,
and what rules out `content-visibility`. Vendoring would let us fix the open (stop rebuilding the
page widget each round, batch page-columns) and the ~75 ms/key of JS, but typing would keep the
float cost. Nothing else in the library is worth keeping: we already override its header/footer,
table CSS and inline styles, and we patch its page count. Identity risk, the main argument for
vendoring, is handled better by a check: the comparison in this spike can run on every change.

Proposed steps, each landing on its own, with the library still the default until step 3:

1. **Engine (medium).** `page-flow` plus measurement as a ProseMirror plugin: atoms per top-level
   block, cached by node identity, re-measured on change, late image/font loads, or width change.
   Plugin state holds the break list. A dev/CI check compares it with the float layout on the
   seed books and the shapes doc (this spike's `sim-page.js`), with zero differing blocks as the
   bar.
2. **Screen (medium).** Render from the list with decorations: an inline widget at the line start
   for a split paragraph, a margin variable for a pushed box, the forced-break fill from data,
   page chrome (gap, shadow) drawn inside the spacer band. Fix the three rendering gaps above.
   page-rows reads the data (an atom taller than the content area), and page-columns measures all
   table copies in one write pass and one read pass. Behind a flag next to the library.
3. **Switch (medium).** Turn the flag on, run the e2e and the visual tests, and remove the library and
   `patches/tiptap-pagination-plus@3.1.0.patch`.
4. **Print and PDF from the same list (medium).** Today print hides the pages and lets the
   browser's print engine break them, so screen and print come from two engines. With data, print
   can force the same breaks (`break-before: page` on the same spacers), so print matches the screen
   exactly. This needs its own comparison with today's print output before it replaces it.

**Risks**

- Caret, selection, IME and arrow keys around inline spacers inside paragraphs. Floats never touch
  the text DOM; spacers do. This is the biggest unknown, and Safari/Firefox were not measured.
- Line boxes are measured from text rects with the line boundary at the midpoint between lines.
  Exact here, but mixed fonts, inline images and superscripts could differ. The CI check catches it.
- Justified text: the last line before a spacer stops justifying (a visual change, not a break change).
- Late layout (images, web fonts) must trigger a re-measure of the affected blocks, as
  page-break-fill does today.
- Today's breaks depend on window width (128 vs 144 pages, an earlier finding). The rebuild keeps
  that unless the page column gets a fixed layout width, which is a separate product decision.
- Per-key typing at 1000 pages stays near 290 ms at 4x even with the new engine. The rest is
  Yjs, ProseMirror, React and Docs plugins: a separate follow-up.

## Files

- `packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts` + `.test.ts`: the model.
- `spike/docs-pagination-rebuild/`:
  - `sim-page.js` + `sim.mjs`: build the list from the live float layout, compare, and render from data. Run `RENDER=1 node sim.mjs <pages> <out>`.
  - `shapes.mjs`: the shapes document.
  - `live-page.js` + `pag.mjs`: open/typing bench. `LIVE=1` runs the model on every key; `CV=1` adds `content-visibility`; `OPEN_ONLY=1 OPEN_PROFILE=1` profiles the open.
  - `incl.mjs`: inclusive CPU time by owner.
  - `lib.mjs`, `cpu.mjs`, `breaks.mjs`: from the `docs-book-scale` spike.
  - `results/`: break lists of main (`breaks-main-*.json`), comparison summaries (`rs-*`, `shapes3-*`), and typing/open runs.
  - Step 4 of `sim-page.js` (`incFromMidMs`, `realignBlocksAfter`) is an early rough cut, replaced by the live handler. Ignore it.

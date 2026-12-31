# Docs page engine: page breaks as data, measured incrementally

Derived from [spec.md](./spec.md). One PR, built as the chunks below in order, each chunk a few small commits that can be reviewed one by one. The flag existed only inside the PR, until the last chunk switched the default and removed the library.

## Goal

Replace `tiptap-pagination-plus` and its `page-break-fill` helper with our own engine (`page-rows` and `page-columns` stay, see the spec). The engine measures the document without pages, works out the breaks in JS, and draws them with decorations. Breaks stay identical to today, and the per-key and open costs of pagination drop to a few ms. See the spec for the rules.

## Budget

Draws from the Epic #2780 performance budget, track 4 (Docs book scale). It displaces the remaining #3308 follow-ups from the book-scale spike (vendoring the library, batching `page-columns` inside the library flow), which this work makes unnecessary.

## Non-goals

- Visible changes to pages: the old engine at full width is the reference (spec, Decisions).
- Headers, footers, page numbers and per-document margins: only the page model allows them (spec, "Later").
- The per-key cost outside pagination: measured and reported, not changed here (spec, Decisions).
- The save path (`use-docs-collab-save.ts`, `docs-collab-save-body.ts`, the save queue): track 1 owns it.

## What exists

- The library is configured with no header, footer or page number; margins are fixed and equal. `path: packages/apps/src/text-editor-core/src/text-editor-pagination.ts:32` (`textEditorPaginationOptions`, `headerLeft: ""` at `:50`).
- Page box: exact paper sizes in CSS px and a 96 px margin. `path: packages/apps/src/lib/page-format.ts:39`, `:47`.
- Paper None maps to layout `continuous`, and pages show only for layout `pages`. `path: packages/apps/src/lib/docs-page-setup.ts:311`; `path: packages/apps/src/text-editor-core/src/use-text-editor-page-setup.ts:10`.
- Forced breaks: fill and pull variables, with `pageEndForBreak` / `breakFillEnd` rules and up to 4 relayout passes. `path: packages/apps/src/text-editor-core/src/text-editor-page-break-fill.ts:24`, `:41`, `:63`.
- Rows taller than a page are stacked by a decoration after a `getBoundingClientRect` pass per row. `path: packages/apps/src/text-editor-core/src/text-editor-page-rows.ts:15`, `:42`.
- Column widths come from a hidden table copy per table, measured one at a time. `path: packages/apps/src/text-editor-core/src/text-editor-page-columns.ts:107`, `:127`.
- Fit to width scales the page column with a transform and exposes the scale in `--text-editor-fit-scale`; print drops the fit. `path: packages/apps/src/text-editor-core/src/text-editor-fit-scale.ts:8`; `path: packages/apps/src/text-editor-core/src/use-text-editor-fit-scale.ts:49`, `:66`.
- The library's page count is patched to divide by the screen scale (#3348). `path: patches/tiptap-pagination-plus@3.1.0.patch` (`screenScaleOf`).
- The page count shown in Docs counts the library's footers. `path: packages/apps/src/docs-core/src/use-docs-page-count.ts:20`.
- Print hides the library's page elements and lets `@page` break the pages; rows, headings and images avoid breaks inside. `path: packages/apps/src/text-editor-core/src/text-editor.css:1360`, `:1389`.
- Pagination is created in one place for every Docs editor (collab editor, plain editor, version history). `path: packages/apps/src/text-editor-core/src/text-editor-extensions.ts:178`; callers `docs-collab/docs-collab-editor.tsx:188`, `src/text-editor.tsx:102`, `src/version-history/version-markdown-body.tsx:37`.
- A prototype placement model with 9 unit tests (line splits, whole boxes, forced breaks, early stop, 200 random edits equal a full reflow). `path: spike/docs-pagination-rebuild` branch, `packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts` (commit `a44759bfe`).
- The spike's results: 0 differing blocks at 144/720/1,440 pages and on the shapes document as data; 1.8 ms p50 / 2.8 ms p95 per key at 4x; three rendering gaps (forced break arithmetic, code block newline, row sibling). `path: spike/docs-pagination-rebuild/REPORT.md` (commit `6ac7e49a2`), sections 1, 2 and 5.
- Typing at 4x on the 1,000-page book with paper None (no pagination): p50 293 ms, p95 1,123 ms. `path: spike/docs-pagination-rebuild/results/typing-none-1000.json` (commit `6ac7e49a2`); REPORT.md "Baseline".
- Page count depends on window width (144 at 1,280 px, 128 at 600 px) on main. `gh issue view 3308`, comment of 2026-12-30:
  > | 1280 px | 144 |
  > | 600 px | 128 |
  > `main` and the scale fix I'm preparing give the same result at each width, block for block.
- No open issue covers the per-key cost outside pagination. `gh api -X GET search/issues -f q='repo:WeGotWorkspace/wegotworkspace is:issue is:open Docs typing long document'` returns these, none of which is that work:
  > 3266 Docs: turn the document into Markdown when saving, not on every key press
  > 3311 Serialise a document once per save, not three times
  > 3308 Docs: incremental pagination, measure only changed and visible pages
  > 2446 Incremental collab saves and epoch compaction for Docs and Sheets

## Considered

- **Vendor the library and replace it step by step** — rejected. The part to replace is its core, the floats: they force a whole-document layout, cost about 140 ms per key of browser work, and rule out `content-visibility`. Nothing else in it is kept today (we override its header/footer, table CSS and inline styles, and patch its page count). The spike's report, section 6.
- **Keep the library and only batch the helper plugins** (`page-columns` in one pass, `page-rows` from data) — rejected as the end state: it saves about 40 ms per key of JS but leaves the float cost and the 246 forced layouts at open. Part of it (the batched column pass) is reused in chunk C.
- **Pages with CSS only** — rejected. CSS Paged Media (`@page`, `break-before`) applies to print only. CSS Regions is not supported in any current browser. Multi-column with one column per page needs `column-height` / `column-wrap` for pages stacked down the screen, which Safari and Firefox do not have; it cannot draw per-page chrome; it still needs a whole-document fragmentation pass per change (the same cost class as the floats) and rules out `content-visibility`; caret and selection across column boundaries in `contenteditable` are poorly tested. Print keeps using CSS, driven by the engine's list (chunk D).
- **Widgets between blocks only, never inside a paragraph** — rejected: it changes where paragraphs split (a whole paragraph would move to the next page), so breaks would no longer match the library or print. 1,405 of 1,439 spacers in the spike split a paragraph mid-text.
- **`content-visibility: auto` for off-screen pages now** — rejected for this work: without cached geometry the measuring pass is 30× to 240× slower and gives the wrong page count (spike section 4). It is a later step.
- **Browser scroll anchoring for remote edits** — rejected as the only mechanism: not on in Safari, and suppressed inside `contenteditable` changes in some cases. The engine corrects `scrollTop` itself (spec, Collab).

## Affected packages

- packages/apps
- root `package.json`, `patches/` (chunk E)
- tools/perf (bench harness)

## Dependencies

1. Chunk A (engine core + harness).
2. Chunk B (rendering) after A.
3. Chunk C (tables) after B: it moves row pushes onto the decoration B adds.
4. Chunk D (print) after C: print reads the complete list.
5. Chunk E (switch and removal) after D. The PR then leaves draft once `ci:local` passes, and waits for Wouter's review.

## Open decisions

None left open. Answered by Wouter on 2026-12-31 and recorded in the spec (Decisions):

- [x] **Q1 — page count per window width:** a page is a printed page. The engine lays out at page width with the print text size, and narrow windows only scale. Parity: identical to the old engine at full width; narrow equal to wide.
- [x] **Q2 — the typing target:** not a product choice. The engine is held to its per-key cost; the rest is reported separately.
- [x] **Q3 — justified text and headings:** no changes. They look as they do with the old engine.
- [x] **Delivery:** one PR, small commits.

## Invariants

- Docs pages look as they did with the old engine (Decisions, Q3). A wrong change would move text or page edges. Proof: `cmd: node tools/perf/page-engine/compare.mjs` (0 differing blocks as drawn) and screenshots of page ends against the old engine (PR body).
- Pagination never changes the document, undo history or Yjs. A wrong change would save page spacers into Markdown or make undo step through them. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine.test.ts` assertion `never changes the document or history`.
- Incremental placement equals a full placement after any edit. A wrong early stop would leave a stale break after a later page. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-flow.test.ts` assertion `random edits: incremental equals full reflow`.
- Forced breaks follow today's rules (empty page after two in a row, no extra page at the end). Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-flow.test.ts` assertions `two forced breaks leave an empty page` and `forced break at the end adds no page`.
- With pages off (paper None) the engine reads no layout. A wrong change would add layout reads to every key for None. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine.test.ts` assertion `reads no layout while pages are off`.
- Breaks match the library block for block on the seed books, as drawn, at 1,280 and 600 px. Proof: `cmd: node tools/perf/page-engine/compare.mjs` (diff 0 against `tools/perf/page-engine/reference/`; needs the local seeded stack).
- The save path is untouched. Proof: `cmd: git diff --stat origin/main -- packages/apps/src/docs-core/src/collab/use-docs-collab-save.ts packages/apps/src/docs-core/src/collab/docs-collab-save-body.ts` is empty on every PR.
- The print copy carries none of the engine's drawing. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine-render.test.ts` assertion `drops page ends, spacers and pushes from a print copy`.

## Chunks

### Chunk A: Engine core

- **id:** `engine-core`
- **Skill:** workspace, testing
- **Inputs:** placement model and tests from the spike — `path: packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts` (spike commit `a44759bfe`); fit scale read — `path: packages/apps/src/text-editor-core/src/text-editor-fit-scale.ts:11`; single creation point — `path: packages/apps/src/text-editor-core/src/text-editor-extensions.ts:178`.
- **Done when:** `text-editor-page-flow.ts` (pure placement with forced-break rules ported from `page-break-fill`), `text-editor-page-measure.ts` (atoms per top-level block, cached by node and width, divided by the screen scale), `text-editor-page-engine.ts` (ProseMirror plugin: measure changed blocks in one read pass, reflow, state = break list and page count), the flag (`text-editor-page-engine-flag.ts`), and `tools/perf/page-engine/` (the spike harness: open/typing bench and block-on-page compare). With the flag on, the engine computes breaks on an unpaginated sheet and exposes them for the compare script; nothing is drawn yet. Compare shows 0 differing blocks as data on 100/500/1,000.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/text-editor-core/src/text-editor-page-` ; `node tools/perf/page-engine/compare.mjs 100 500 1000` ; `pnpm run ci:local`
- **Parallel with:** none

### Chunk B: Rendering

- **id:** `engine-render`
- **Skill:** workspace, apps-ui
- **Inputs:** decoration design and the three rendering gaps — spec "Rendering: decorations"; page chrome CSS — `path: packages/apps/src/text-editor-core/src/text-editor.css:561`; page count — `path: packages/apps/src/docs-core/src/use-docs-page-count.ts:20`.
- **Done when:** inline float widgets and node decorations from the list, page ends as one widget with the old engine's classes, forced-break fill from data, page count from the engine. Rendered breaks match the library on the seed books at 1,280 and 600 px, and screenshots of page ends match the old engine pixel for pixel. Viewport-first writes, scroll correction and IME deferral are later steps (spec): the old engine had none of them.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/text-editor-core/src/text-editor-page-`; `pnpm --dir packages/apps exec playwright test e2e/docs-page-engine.spec.ts`; `node tools/perf/page-engine/compare.mjs`; `pnpm run ci:local`
- **Parallel with:** none

### Chunk C: Tables

- **id:** `engine-tables`
- **Skill:** workspace
- **Inputs:** column measuring — `path: packages/apps/src/text-editor-core/src/text-editor-page-columns.ts:127`; stacked rows — `path: packages/apps/src/text-editor-core/src/text-editor-page-rows.ts:42`; row margin rule — `path: packages/apps/src/text-editor-core/src/text-editor.css:607`.
- **Done when:** rows pushed by a margin on the row (or padding on the table block for its first row); `page-columns` and `page-rows` kept as they are, with the engine measuring tables again when they change. Compare 0 on the shapes document (70-row table, oversize row) and the seed books. One-pass column measuring and stacking from data are later steps (spec).
- **Verify with:** compare on the shapes document; `pnpm run ci:local`
- **Parallel with:** none

### Chunk D: Print

- **id:** `engine-print`
- **Skill:** workspace, testing
- **Inputs:** print frame copy — `path: packages/apps/src/text-editor-core/src/text-editor-print.ts:86`; print CSS — `path: packages/apps/src/text-editor-core/src/text-editor.css:1360`; print e2e — `path: packages/apps/e2e/docs-print.spec.ts:45`.
- **Done when:** the print copy drops the engine's drawing and prints at the page text size; printed PDFs of the 100-page book and the shapes document match the old engine's page for page, from a wide and a narrow window; the print e2e passes. Print breaking from the screen's list is a later step (spec).
- **Verify with:** `pnpm --dir packages/apps exec playwright test e2e/docs-print.spec.ts`; the PDF check in the PR body; `pnpm run ci:local`
- **Parallel with:** none

### Chunk E: Switch and remove the library (Wouter reviews)

- **id:** `engine-switch`
- **Skill:** workspace
- **Inputs:** library and patch — `path: packages/apps/package.json:104`, `path: package.json:118`.
- **Done when:** the engine is the only page engine; the flag, `tiptap-pagination-plus`, its patch, the library-only CSS and `page-break-fill` are removed (the `rm-*` class names the page view styles use stay). Before/after numbers for all sizes and both papers, compare 0, print check and e2e results in the PR body.
- **Verify with:** `pnpm run ci:local`; full e2e; compare script; bench table in the PR body
- **Parallel with:** none

## Test plan

- [ ] Vitest: placement (line splits, whole boxes, oversize atoms, forced-break rules, early stop, random edits vs full reflow), measuring on a fake of rects, plugin never changes doc or history, no layout reads with pages off, print copy without drawing.
- [ ] e2e: caret and selection across a split paragraph, a justified paragraph split across two pages, the page break e2e in two tabs (`e2e/docs-page-break-two-tabs.spec.ts`), print.
- [ ] Bench in the PR body: open (editable, pages done) and typing p50/p95 at 1x/4x/6x, 100/500/1,000 pages, A4 and None; the engine's cost per key; block-on-page diff.
- [ ] Stories: the existing pagination story (`text-editor-pagination.stories.tsx`) on the engine.

## Doc updates (only if user wants)

- `.agents/skills/workspace/collab-hooks.md`: one line on the page engine once the switch lands.
